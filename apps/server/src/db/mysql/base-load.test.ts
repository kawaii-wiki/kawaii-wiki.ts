/** A large Base, with MySQL or MariaDB. Env-gated. */
import { afterAll, afterEach, beforeAll, describe } from 'bun:test'
import { baseLoadTests } from '../../http/base-load-contract.ts'
import { closeWikis, createWiki } from '../../http/mcp-test-support.ts'
import { createMysqlDatabaseAdapter } from '../../http/mysql-adapter.ts'
import { createMysqlContractDb, testMysqlUrl, type MysqlContractDb } from './test-support.ts'

describe.skipIf(!testMysqlUrl)('mysql large Base', () => {
  let harness: MysqlContractDb
  beforeAll(async () => { harness = await createMysqlContractDb('kw_base_load') }, 30_000)
  afterEach(closeWikis)
  afterAll(async () => { await harness?.close() }, 30_000)

  // Fewer rows than with SQLite: each row is several round trips to the server.
  baseLoadTests(() => createWiki(undefined, { database: createMysqlDatabaseAdapter(harness.client) }), 1_000)
})
