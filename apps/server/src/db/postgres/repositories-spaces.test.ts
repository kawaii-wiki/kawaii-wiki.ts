import { afterAll, beforeAll, describe, test } from 'bun:test'
import { idleIndexer } from '../review-repository-contract.ts'
import { checkPageTreeWrites, checkSpaceRepository } from '../space-store-contract.ts'
import { createPostgresPageShareRepository } from './repositories/page-shares.ts'
import { createPostgresPageWriteRepository } from './repositories/pages.ts'
import { createPostgresSpaceRepository } from './repositories/spaces.ts'
import { createPostgresContractDb, testPostgresUrl, type PostgresContractDb } from './test-support.ts'

describe.skipIf(!testPostgresUrl)('postgres space store', () => {
  let harness: PostgresContractDb
  beforeAll(async () => { harness = await createPostgresContractDb('kw_space_contract') }, 30_000)
  afterAll(async () => { await harness?.close() }, 30_000)

  test('keeps spaces, members and the access revision together', async () => {
    await checkSpaceRepository(createPostgresSpaceRepository(harness.db))
  }, 30_000)

  test('moves and creates page trees completely or not at all', async () => {
    await checkPageTreeWrites(createPostgresPageWriteRepository(harness.db, idleIndexer), createPostgresPageShareRepository(harness.db))
  }, 30_000)
})
