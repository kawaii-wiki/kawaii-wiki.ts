import { afterAll, beforeAll, describe, test } from 'bun:test'
import { checkReviewRepository, idleIndexer } from '../review-repository-contract.ts'
import { createMysqlAdminRepository } from './repositories/admin.ts'
import { createMysqlNotificationRepository } from './repositories/notifications.ts'
import { createMysqlPageWriteRepository } from './repositories/pages.ts'
import { createMysqlReviewRepository } from './repositories/reviews.ts'
import { createMysqlContractDb, testMysqlUrl, type MysqlContractDb } from './test-support.ts'

describe.skipIf(!testMysqlUrl)('mysql review storage', () => {
  let harness: MysqlContractDb
  beforeAll(async () => { harness = await createMysqlContractDb('kw_review_contract') }, 30_000)
  afterAll(async () => { await harness?.close() }, 30_000)

  test('submits, decides, reminds, and forgets', async () => {
    await checkReviewRepository({
      reviews: createMysqlReviewRepository(harness.db),
      pages: createMysqlPageWriteRepository(harness.db, idleIndexer),
      admin: createMysqlAdminRepository(harness.db),
      notifications: createMysqlNotificationRepository(harness.db),
    })
  }, 30_000)
})
