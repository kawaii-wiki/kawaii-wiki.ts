import { afterAll, beforeAll, describe, test } from 'bun:test'
import { checkCommentRepository } from '../comment-repository-contract.ts'
import { idleIndexer } from '../review-repository-contract.ts'
import { createMysqlCommentRepository } from './repositories/comments.ts'
import { createMysqlNotificationRepository } from './repositories/notifications.ts'
import { createMysqlPageWriteRepository } from './repositories/pages.ts'
import { createMysqlContractDb, testMysqlUrl, type MysqlContractDb } from './test-support.ts'

describe.skipIf(!testMysqlUrl)('mysql comment threads', () => {
  let harness: MysqlContractDb
  beforeAll(async () => { harness = await createMysqlContractDb('kw_comment_contract') }, 30_000)
  afterAll(async () => { await harness?.close() }, 30_000)

  test('keeps threads, anchors, and where comments came from', async () => {
    await checkCommentRepository({
      comments: createMysqlCommentRepository(harness.db),
      notifications: createMysqlNotificationRepository(harness.db),
      pages: createMysqlPageWriteRepository(harness.db, idleIndexer),
    })
  }, 30_000)
})
