/** Writing to one Base at once, with SQLite and libSQL: a server of its own where the address of one is set. */
import { afterAll, afterEach, describe } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createDb, createLibsqlDb, type DB } from '../db/client.ts'
import { baseConcurrencyTests } from './base-concurrency-contract.ts'
import { createSqliteDatabaseAdapter } from './database-adapter.ts'
import { closeWikis, createWiki } from './mcp-test-support.ts'

const directory = mkdtempSync(join(tmpdir(), 'base-concurrency-'))
const opened: DB[] = []
let files = 0

afterEach(() => {
  closeWikis()
  for (const db of opened.splice(0)) db.$client.close()
})
afterAll(() => rmSync(directory, { recursive: true, force: true }))

/** The one database of a libSQL server serves every test: each starts with no rows in it. */
const empty = (db: DB): void => {
  const tables = db.$client.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE 'pages_fts_%' AND name NOT LIKE 'asset_words_%' AND name NOT LIKE '_litestream%' AND name <> 'schema_migrations'").all() as { name: string }[]
  db.$client.exec('PRAGMA foreign_keys = OFF;')
  for (const { name } of tables) db.$client.prepare(`DELETE FROM "${name}"`).run()
  db.$client.exec('PRAGMA foreign_keys = ON;')
  db.$client.sync?.()
}

const wikiOn = (db: DB) => {
  opened.push(db)
  return createWiki(undefined, { database: createSqliteDatabaseAdapter(db) })
}

describe('writing at once, one server on SQLite', () => {
  baseConcurrencyTests(() => [createWiki()])
})

describe('writing at once, two servers on one SQLite file', () => {
  baseConcurrencyTests(() => {
    const file = join(directory, `${files += 1}.sqlite`)
    return [wikiOn(createDb(file)), wikiOn(createDb(file))]
  })
})

describe('writing at once, one server on libSQL', () => {
  baseConcurrencyTests(() => [wikiOn(createLibsqlDb({ driver: 'libsql', url: ':memory:', authToken: null, replicaPath: null }))])
})

// One server of the wiki only: several would each read from a replica of their own, which sees what
// the others wrote late. That is no way to run the wiki.
const external = process.env.KAWAII_WIKI_TEST_LIBSQL_URL?.trim()
describe.skipIf(!external)('writing at once, one server on a libSQL server', () => {
  baseConcurrencyTests(() => {
    const db = createLibsqlDb({ driver: 'libsql', url: external!, authToken: null, replicaPath: join(directory, `replica-${files += 1}.db`) })
    empty(db)
    return [wikiOn(db)]
  })
})
