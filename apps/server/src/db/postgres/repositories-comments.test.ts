import { afterAll, beforeAll, describe, test } from 'bun:test'
import { checkCommentRepository } from '../comment-repository-contract.ts'
import { idleIndexer } from '../review-repository-contract.ts'
import { createPostgresCommentRepository } from './repositories/comments.ts'
import { createPostgresNotificationRepository } from './repositories/notifications.ts'
import { createPostgresPageWriteRepository } from './repositories/pages.ts'
import { createPostgresContractDb, testPostgresUrl, type PostgresContractDb } from './test-support.ts'

describe.skipIf(!testPostgresUrl)('postgres comment threads', () => {
  let harness: PostgresContractDb
  beforeAll(async () => { harness = await createPostgresContractDb('kw_comment_contract') }, 30_000)
  afterAll(async () => { await harness?.close() }, 30_000)

  test('keeps threads, anchors, and where comments came from', async () => {
    await checkCommentRepository({
      comments: createPostgresCommentRepository(harness.db),
      notifications: createPostgresNotificationRepository(harness.db),
      pages: createPostgresPageWriteRepository(harness.db, idleIndexer),
    })
  }, 30_000)
})
