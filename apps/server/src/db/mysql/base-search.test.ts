/** The values of Bases in the search of the wiki, with MySQL. Env-gated. */
import { afterAll, afterEach, beforeAll, describe } from 'bun:test'
import { baseValueSearchTests } from '../../http/base-search-contract.ts'
import { closeWikis, createWiki } from '../../http/mcp-test-support.ts'
import { createMysqlDatabaseAdapter } from '../../http/mysql-adapter.ts'
import { createMysqlContractDb, testMysqlUrl, type MysqlContractDb } from './test-support.ts'

describe.skipIf(!testMysqlUrl)('mysql search in the values of Bases', () => {
  let harness: MysqlContractDb
  beforeAll(async () => { harness = await createMysqlContractDb('kw_base_search') }, 30_000)
  afterEach(closeWikis)
  afterAll(async () => { await harness?.close() }, 30_000)

  baseValueSearchTests(async () => {
    await harness.reset()
    return createWiki(undefined, { database: createMysqlDatabaseAdapter(harness.client) })
  })
})
