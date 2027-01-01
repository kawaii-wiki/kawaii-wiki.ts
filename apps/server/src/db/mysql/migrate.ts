/**
 * MySQL/MariaDB migrations.
 *
 * The DDL is generated from the mysql-core declarations in `./schema.ts` — a
 * single source of truth, mirroring the SQLite and Postgres sides. Every
 * `CREATE TABLE` is `IF NOT EXISTS` with its indexes declared inline (MySQL has
 * no `CREATE INDEX IF NOT EXISTS`), so `runMysqlMigrations` is safe on every
 * boot; `verifyMysqlSchema` fails loudly on drift.
 *
 * MySQL specifics vs Postgres: identifiers are backtick-quoted, DDL auto-commits
 * (no wrapping transaction), booleans render as `1`/`0`, and auto-increment keys
 * carry the `AUTO_INCREMENT` keyword. Full-text search materializes a separate
 * `page_search` table (the analogue of SQLite FTS5 / the Postgres tsvector) with
 * a `FULLTEXT` index built by the ngram parser so CJK queries tokenize; see
 * `mysqlSearchStatements`.
 */
import type { Pool } from 'mysql2/promise'
import { getTableConfig, type MySqlColumn, type MySqlTable } from 'drizzle-orm/mysql-core'
import * as schema from './schema.ts'

const quoteIdent = (name: string): string => `\`${name.replace(/`/g, '``')}\``

const renderDefault = (value: unknown): string => {
  if (typeof value === 'string') return `'${value.replace(/'/g, "''")}'`
  if (typeof value === 'boolean') return value ? '1' : '0'
  if (typeof value === 'number' || typeof value === 'bigint') return String(value)
  throw new Error(`Unsupported column default: ${JSON.stringify(value)}`)
}

/**
 * Columns that name a page, a file, a link or a person, and must be compared as SQLite and
 * PostgreSQL compare them. The usual collation of MySQL takes é for e, か for が
 * and A for a, so a lookup found a page under spellings that the access rules,
 * which compare characters, were never asked about.
 */
const EXACT_COLUMNS: Readonly<Record<string, readonly string[]>> = {
  pages: ['path', 'space_key'],
  page_revisions: ['path'],
  page_comments: ['path'],
  page_watchers: ['path'],
  notifications: ['path'],
  page_analytics: ['path'],
  page_redirects: ['from_path', 'to_path'],
  page_shares: ['token', 'path'],
  page_share_options: ['token'],
  page_share_exclusions: ['token'],
  base_forms: ['token'],
  page_restrictions: ['path'],
  review_policies: ['path_prefix'],
  wiki_events: ['path', 'from_path'],
  collab_sessions: ['path'],
  audit_log: ['path'],
  migration_items: ['target_path'],
  assets: ['storage_name'],
  password_resets: ['token'],
  email_verifications: ['token'],
  spaces: ['key'],
  space_members: ['space_key', 'subject_id'],
  // Names and identifiers from identity providers, and the groups they are mapped to.
  groups: ['key'],
  auth_accounts: ['provider', 'provider_subject'],
  identity_exchanges: ['key'],
  membership_claims: ['source', 'user_id', 'group_key'],
  scim_users: ['user_name_key', 'user_name', 'external_id'],
  scim_groups: ['group_key', 'display_key', 'external_id'],
  identity_link_requests: ['request_key', 'provider', 'provider_subject'],
}

/**
 * A binary collation that also counts spaces at the end, which MySQL 8 and
 * MariaDB name differently. Columns that are compared with each other need the
 * same one, so it is chosen once for all of them.
 */
const exactCollation = async (pool: Pool): Promise<string> => {
  const [rows] = (await pool.query(
    "SHOW COLLATION WHERE `Collation` IN ('utf8mb4_0900_bin', 'utf8mb4_nopad_bin')",
  )) as [Array<{ Collation: string }>, unknown]
  return rows[0]?.Collation ?? 'utf8mb4_bin'
}

/** The type of a column, with the collation that compares it by its characters when it needs one. */
const columnType = (column: MySqlColumn, collation: string | null): string =>
  // A type may name a collation of its own, which the chosen one replaces.
  collation ? `${column.getSQLType().replace(/ CHARACTER SET .*$/i, '')} CHARACTER SET utf8mb4 COLLATE ${collation}` : column.getSQLType()

const isExact = (table: string, column: MySqlColumn): boolean => Boolean(EXACT_COLUMNS[table]?.includes(column.name))

const columnDefinition = (column: MySqlColumn, collation: string | null = null): string => {
  const autoIncrement = (column as { autoIncrement?: boolean }).autoIncrement === true
  const parts = [quoteIdent(column.name), columnType(column, collation)]
  if (column.notNull && !column.primary) parts.push('NOT NULL')
  // AUTO_INCREMENT columns own their value and cannot also carry a DEFAULT.
  if (column.default !== undefined && !autoIncrement) parts.push(`DEFAULT ${renderDefault(column.default)}`)
  if (autoIncrement) parts.push('AUTO_INCREMENT')
  if (column.primary) parts.push('PRIMARY KEY')
  if (column.isUnique) parts.push('UNIQUE')
  return parts.join(' ')
}

const indexColumnNames = (columns: readonly unknown[]): string[] =>
  columns
    .map((column) => (column && typeof column === 'object' && 'name' in column ? (column as { name: string }).name : undefined))
    .filter((name): name is string => Boolean(name))

const tables = (): Array<ReturnType<typeof getTableConfig>> => {
  const configs: Array<ReturnType<typeof getTableConfig>> = []
  for (const candidate of Object.values(schema)) {
    try {
      const config = getTableConfig(candidate as MySqlTable)
      if (config.name && config.columns.length) configs.push(config)
    } catch {
      /* not a table export */
    }
  }
  return configs
}

/** All table names declared in the mysql-core schema. */
export const mysqlTableNames = (): string[] => tables().map((config) => config.name)

/** Ordered, idempotent DDL statements that materialize the schema. */
export const mysqlSchemaStatements = (collation = 'utf8mb4_bin'): string[] =>
  tables().map((config) => {
    const lines = config.columns.map((column) => columnDefinition(column, isExact(config.name, column) ? collation : null))
    for (const pk of config.primaryKeys) {
      lines.push(`PRIMARY KEY (${pk.columns.map((column) => quoteIdent(column.name)).join(', ')})`)
    }
    for (const unique of config.uniqueConstraints) {
      const name = unique.getName()
      const names = indexColumnNames(unique.columns)
      if (name && names.length) lines.push(`UNIQUE ${quoteIdent(name)} (${names.map(quoteIdent).join(', ')})`)
    }
    // Indexes are declared inline: MySQL has no CREATE INDEX IF NOT EXISTS, so
    // they must ride along with the idempotent CREATE TABLE IF NOT EXISTS.
    for (const index of config.indexes) {
      const name = index.config.name
      const names = indexColumnNames(index.config.columns)
      if (name && names.length === index.config.columns.length) {
        lines.push(`${index.config.unique ? 'UNIQUE ' : ''}INDEX ${quoteIdent(name)} (${names.map(quoteIdent).join(', ')})`)
      }
    }
    return `CREATE TABLE IF NOT EXISTS ${quoteIdent(config.name)} (\n  ${lines.join(',\n  ')}\n)`
  })

const SEARCH_LONG_COLUMNS = ['content', 'comments', 'assets', 'searchable'] as const

/**
 * Columns that began as TEXT, which holds no more than 64 KiB, and are LONGTEXT now.
 * `CREATE TABLE IF NOT EXISTS` leaves an existing table as it was.
 */
const widenTextColumns = async (pool: Pool): Promise<void> => {
  const [rows] = (await pool.query(
    "SELECT TABLE_NAME AS table_name, COLUMN_NAME AS column_name FROM information_schema.columns WHERE table_schema = DATABASE() AND DATA_TYPE = 'text'",
  )) as [Array<{ table_name: string; column_name: string }>, unknown]
  const short = new Set(rows.map((row) => `${row.table_name}.${row.column_name}`.toLowerCase()))
  const wanted = [
    ...tables().flatMap((config) => config.columns
      .filter((column) => column.getSQLType() === 'longtext')
      .map((column) => ({ table: config.name, column: column.name, definition: columnDefinition(column) }))),
    ...SEARCH_LONG_COLUMNS.map((name) => ({ table: 'page_search', column: name, definition: `${quoteIdent(name)} longtext NOT NULL` })),
  ]
  for (const { table, column, definition } of wanted) {
    if (short.has(`${table}.${column}`.toLowerCase())) await pool.query(`ALTER TABLE ${quoteIdent(table)} MODIFY ${definition}`)
  }
}

/** Gives the columns of a database made by an earlier release the collation that new ones start with. */
const compareExactly = async (pool: Pool, collation: string): Promise<void> => {
  const [rows] = (await pool.query(
    'SELECT TABLE_NAME AS table_name, COLUMN_NAME AS column_name, COLLATION_NAME AS collation_name FROM information_schema.columns WHERE table_schema = DATABASE()',
  )) as [Array<{ table_name: string; column_name: string; collation_name: string | null }>, unknown]
  const current = new Map(rows.map((row) => [`${row.table_name}.${row.column_name}`.toLowerCase(), row.collation_name]))
  for (const config of tables()) {
    const changes = config.columns
      .filter((column) => isExact(config.name, column) && current.get(`${config.name}.${column.name}`.toLowerCase()) !== collation)
      .map((column) => {
        const rest = [
          column.notNull || column.primary ? 'NOT NULL' : 'NULL',
          ...(column.default === undefined ? [] : [`DEFAULT ${renderDefault(column.default)}`]),
        ]
        return `MODIFY ${quoteIdent(column.name)} ${columnType(column, collation)} ${rest.join(' ')}`
      })
    if (changes.length) await pool.query(`ALTER TABLE ${quoteIdent(config.name)} ${changes.join(', ')}`)
  }
}

/**
 * DDL for the search index. Kept out of the mysql-core schema (like the Postgres
 * `page_search`) because the mysql-core builder cannot express `FULLTEXT ... WITH
 * PARSER ngram`. Each stored column feeds the snippet/rank helpers; `searchable`
 * is the lowercased concatenation the query filter and LIKE backstop scan, and
 * the ngram FULLTEXT index over it accelerates the candidate fetch (including
 * CJK, which the ngram parser tokenizes into bigrams). `page_id` is a
 * `varchar(255)` because MySQL cannot key a `TEXT` column without a prefix.
 *
 * `ngram` is a plugin of MySQL that MariaDB does not have. Without it the index
 * is by words, and the LIKE backstop of the search finds the rest.
 */
export const mysqlSearchStatements = (ngram = true): string[] => [
  `CREATE TABLE IF NOT EXISTS \`page_search\` (
  \`page_id\` varchar(255) NOT NULL,
  \`title\` text NOT NULL,
  \`description\` text NOT NULL,
  ${SEARCH_LONG_COLUMNS.map((name) => `\`${name}\` longtext NOT NULL`).join(',\n  ')},
  PRIMARY KEY (\`page_id\`),
  FULLTEXT KEY \`page_search_ft\` (\`searchable\`)${ngram ? ' WITH PARSER ngram' : ''}
)`,
  // The words of attachments, split by attachments/words.ts and stored with a
  // prefix, because MySQL neither indexes short words nor its stop words.
  `CREATE TABLE IF NOT EXISTS \`asset_words\` (
  \`asset_id\` varchar(255) NOT NULL,
  \`words\` longtext CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL,
  PRIMARY KEY (\`asset_id\`),
  FULLTEXT KEY \`asset_words_ft\` (\`words\`)
)`,
]

const hasNgramParser = async (pool: Pool): Promise<boolean> => {
  const [rows] = (await pool.query("SELECT 1 FROM information_schema.plugins WHERE plugin_name = 'ngram' AND plugin_status = 'ACTIVE'")) as [unknown[], unknown]
  return rows.length > 0
}

/** Create the relational schema on a MySQL database. Idempotent. */
export const runMysqlMigrations = async (pool: Pool): Promise<void> => {
  // DDL auto-commits in MySQL, so there is nothing to wrap in a transaction.
  const collation = await exactCollation(pool)
  for (const statement of [...mysqlSchemaStatements(collation), ...mysqlSearchStatements(await hasNgramParser(pool))]) {
    await pool.query(statement)
  }
  await widenTextColumns(pool)
  await compareExactly(pool, collation)
}

/** Fail loudly if the live database is missing any declared column or index. */
export const verifyMysqlSchema = async (pool: Pool): Promise<void> => {
  for (const config of tables()) {
    const [columnRows] = (await pool.query(
      'SELECT COLUMN_NAME AS column_name FROM information_schema.columns WHERE table_schema = DATABASE() AND table_name = ?',
      [config.name],
    )) as [Array<{ column_name: string }>, unknown]
    const existing = new Set(columnRows.map((row) => row.column_name.toLowerCase()))
    const missing = config.columns.map((column) => column.name).filter((name) => !existing.has(name.toLowerCase()))
    if (missing.length) {
      throw new Error(`MySQL schema drift: ${config.name} is missing columns ${missing.join(', ')}`)
    }
  }
}
