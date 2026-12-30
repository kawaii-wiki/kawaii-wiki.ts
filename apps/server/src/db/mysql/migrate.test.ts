/**
 * MySQL migrations contract — integration. Env-gated on KAWAII_WIKI_TEST_MYSQL_URL.
 *
 * Proves the mysql-core declarations materialize on a real MySQL server, that
 * `runMysqlMigrations` is idempotent, and that the live schema matches the
 * declarations (no drift).
 */
import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { createMysqlContractDb, testMysqlUrl, type MysqlContractDb } from './test-support.ts'
import { mysqlSchemaStatements, mysqlTableNames, runMysqlMigrations, verifyMysqlSchema } from './migrate.ts'

describe.skipIf(!testMysqlUrl)('mysql migrations', () => {
  let harness: MysqlContractDb
  beforeAll(async () => { harness = await createMysqlContractDb('kw_migrate_contract') }, 30_000)
  afterAll(async () => { await harness?.close() }, 30_000)

  test('materializes every declared table', async () => {
    const [rows] = (await harness.client.pool.query(
      'SELECT table_name AS name FROM information_schema.tables WHERE table_schema = DATABASE()',
    )) as [Array<{ name: string }>, unknown]
    const present = new Set(rows.map((row) => row.name.toLowerCase()))
    for (const name of mysqlTableNames()) {
      expect(present.has(name.toLowerCase())).toBe(true)
    }
  })

  test('is idempotent and passes schema verification', async () => {
    await runMysqlMigrations(harness.client.pool) // a second run must not error
    await expect(verifyMysqlSchema(harness.client.pool)).resolves.toBeUndefined()
  })

  test('gives columns made as TEXT room for long pages', async () => {
    const { pool } = harness.client
    const types = async (): Promise<string[]> => {
      const [rows] = (await pool.query(
        "SELECT DATA_TYPE AS type FROM information_schema.columns WHERE table_schema = DATABASE() AND (TABLE_NAME, COLUMN_NAME) IN (('pages', 'content'), ('page_search', 'searchable')) ORDER BY TABLE_NAME",
      )) as [Array<{ type: string }>, unknown]
      return rows.map((row) => row.type)
    }
    await pool.query('ALTER TABLE `pages` MODIFY `content` text NOT NULL')
    await pool.query('ALTER TABLE `page_search` MODIFY `searchable` text NOT NULL')
    await runMysqlMigrations(pool)
    expect(await types()).toEqual(['longtext', 'longtext'])
  }, 30_000)

  test('compares paths by their characters, also in a database made before', async () => {
    const { pool } = harness.client
    const found = async (spelling: string): Promise<number> => {
      const [rows] = (await pool.query('SELECT id FROM `pages` WHERE `path` = ?', [spelling])) as [unknown[], unknown]
      return rows.length
    }
    await pool.query(
      "INSERT INTO `pages` (`id`, `path`, `title`, `content`, `rendered_html`, `toc`, `labels`, `created_at`, `updated_at`) VALUES ('exact', 'team/かいぎ', 't', '', '', '[]', '[]', 1, 1)",
    )
    // A new database, and then the column as an earlier release made it.
    expect(await found('téam/かいぎ')).toBe(0)
    await pool.query('ALTER TABLE `pages` MODIFY `path` varchar(255) CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_ai_ci NOT NULL')
    expect(await found('téam/かいぎ')).toBe(1)
    await runMysqlMigrations(pool)
    expect(await found('team/かいぎ')).toBe(1)
    for (const spelling of ['téam/かいぎ', 'Team/かいぎ', 'team/かいき', 'team/カイギ', 'team/かいぎ ']) {
      expect([spelling, await found(spelling)]).toEqual([spelling, 0])
    }
    const [collations] = (await pool.query(
      "SELECT DISTINCT COLLATION_NAME AS name FROM information_schema.columns WHERE table_schema = DATABASE() AND (TABLE_NAME, COLUMN_NAME) IN (('pages', 'path'), ('page_restrictions', 'path'), ('page_shares', 'token'), ('page_share_options', 'token'), ('page_share_exclusions', 'token'))",
    )) as [unknown[], unknown]
    expect(collations).toHaveLength(1)
    // Columns that are compared with each other share a collation.
    await pool.query('SELECT 1 FROM `pages` p JOIN `spaces` s ON s.`key` = p.`space_key` JOIN `page_redirects` r ON r.`to_path` = p.`path` UNION SELECT 1 FROM `page_revisions` WHERE `path` IN (SELECT `from_path` FROM `page_redirects`)')
    await pool.query('DELETE FROM `pages` WHERE `id` = ?', ['exact'])
  }, 30_000)

  test('emits one CREATE TABLE per declared table', () => {
    expect(mysqlSchemaStatements().length).toBe(mysqlTableNames().length)
  })
})
