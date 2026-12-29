import { afterAll, beforeAll, describe, test } from 'bun:test'
import { checkCollabStore } from '../collab-store-contract.ts'
import { createMysqlCollabStore } from './repositories/collab.ts'
import { createMysqlContractDb, testMysqlUrl, type MysqlContractDb } from './test-support.ts'

describe.skipIf(!testMysqlUrl)('mysql shared editing store', () => {
  let harness: MysqlContractDb
  beforeAll(async () => { harness = await createMysqlContractDb('kw_collab_contract') }, 30_000)
  afterAll(async () => { await harness?.close() }, 30_000)

  test('starts, shares, and prunes sessions', async () => {
    await checkCollabStore(createMysqlCollabStore(harness.db))
  }, 30_000)
})
