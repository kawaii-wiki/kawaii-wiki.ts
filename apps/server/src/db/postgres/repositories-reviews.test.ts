import { afterAll, beforeAll, describe, test } from 'bun:test'
import { checkReviewRepository, idleIndexer } from '../review-repository-contract.ts'
import { createPostgresAdminRepository } from './repositories/admin.ts'
import { createPostgresNotificationRepository } from './repositories/notifications.ts'
import { createPostgresPageWriteRepository } from './repositories/pages.ts'
import { createPostgresReviewRepository } from './repositories/reviews.ts'
import { createPostgresContractDb, testPostgresUrl, type PostgresContractDb } from './test-support.ts'

describe.skipIf(!testPostgresUrl)('postgres review storage', () => {
  let harness: PostgresContractDb
  beforeAll(async () => { harness = await createPostgresContractDb('kw_review_contract') }, 30_000)
  afterAll(async () => { await harness?.close() }, 30_000)

  test('submits, decides, reminds, and forgets', async () => {
    await checkReviewRepository({
      reviews: createPostgresReviewRepository(harness.db),
      pages: createPostgresPageWriteRepository(harness.db, idleIndexer),
      admin: createPostgresAdminRepository(harness.db),
      notifications: createPostgresNotificationRepository(harness.db),
    })
  }, 30_000)
})
