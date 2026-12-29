import { describe, test } from 'bun:test'
import { createLibsqlDb, createSqliteDb } from '../client.ts'
import { checkReviewRepository, idleIndexer } from '../review-repository-contract.ts'
import { createSqliteAdminRepository } from './admin.ts'
import { createSqliteNotificationRepository } from './notifications.ts'
import { createSqlitePageWriteRepository } from './pages.ts'
import { createSqliteReviewRepository } from './reviews.ts'

describe.each([
  ['sqlite', () => createSqliteDb(':memory:')],
  ['libsql', () => createLibsqlDb({ driver: 'libsql', url: ':memory:', authToken: null, replicaPath: null })],
] as const)('%s review storage', (_driver, open) => {
  test('submits, decides, reminds, and forgets', async () => {
    const db = open()
    await checkReviewRepository({
      reviews: createSqliteReviewRepository(db),
      pages: createSqlitePageWriteRepository(db, idleIndexer),
      admin: createSqliteAdminRepository(db),
      notifications: createSqliteNotificationRepository(db),
    })
    db.$client.close()
  })
})
