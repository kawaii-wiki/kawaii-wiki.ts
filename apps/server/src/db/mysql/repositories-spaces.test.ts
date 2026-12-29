import { afterAll, beforeAll, describe, test } from 'bun:test'
import { idleIndexer } from '../review-repository-contract.ts'
import { checkPageTreeWrites, checkSpaceRepository } from '../space-store-contract.ts'
import { createMysqlPageShareRepository } from './repositories/page-shares.ts'
import { createMysqlPageWriteRepository } from './repositories/pages.ts'
import { createMysqlSpaceRepository } from './repositories/spaces.ts'
import { createMysqlContractDb, testMysqlUrl, type MysqlContractDb } from './test-support.ts'

describe.skipIf(!testMysqlUrl)('mysql space store', () => {
  let harness: MysqlContractDb
  beforeAll(async () => { harness = await createMysqlContractDb('kw_space_contract') }, 30_000)
  afterAll(async () => { await harness?.close() }, 30_000)

  test('keeps spaces, members and the access revision together', async () => {
    await checkSpaceRepository(createMysqlSpaceRepository(harness.db))
  }, 30_000)

  test('moves and creates page trees completely or not at all', async () => {
    await checkPageTreeWrites(createMysqlPageWriteRepository(harness.db, idleIndexer), createMysqlPageShareRepository(harness.db))
  }, 30_000)
})
