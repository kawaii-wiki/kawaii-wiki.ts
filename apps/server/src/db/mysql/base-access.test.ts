/** Limited columns of Bases, with MySQL. Env-gated. */
import { afterAll, afterEach, beforeAll, describe } from 'bun:test'
import { baseColumnAccessTests } from '../../http/base-access-contract.ts'
import { closeWikis, createWiki } from '../../http/mcp-test-support.ts'
import { createMysqlDatabaseAdapter } from '../../http/mysql-adapter.ts'
import { createMysqlContractDb, testMysqlUrl, type MysqlContractDb } from './test-support.ts'

describe.skipIf(!testMysqlUrl)('mysql limited columns of Bases', () => {
  let harness: MysqlContractDb
  beforeAll(async () => { harness = await createMysqlContractDb('kw_base_access') }, 30_000)
  afterEach(closeWikis)
  afterAll(async () => { await harness?.close() }, 30_000)

  baseColumnAccessTests(async () => {
    await harness.reset()
    return createWiki(undefined, { database: createMysqlDatabaseAdapter(harness.client) })
  })
})
