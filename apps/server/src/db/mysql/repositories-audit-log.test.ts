/**
 * MySQL/MariaDB audit-log repository contract — integration. Env-gated.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test'
import { asc } from 'drizzle-orm'
import { createMysqlContractDb, testMysqlUrl, type MysqlContractDb } from './test-support.ts'
import { auditLog } from './schema.ts'
import { createMysqlAuditLogRepository } from './repositories/audit-log.ts'

describe.skipIf(!testMysqlUrl)('mysql audit log repository contract', () => {
  let harness: MysqlContractDb
  beforeAll(async () => { harness = await createMysqlContractDb('kw_audit_log_mysql') }, 30_000)
  beforeEach(async () => { await harness.reset() }, 30_000)
  afterAll(async () => { await harness?.close() }, 30_000)

  const actions = () =>
    harness.db.select({ action: auditLog.action, createdAt: auditLog.createdAt }).from(auditLog).orderBy(asc(auditLog.createdAt))

  test('appends, prunes by retention window, and caps to maxRows', async () => {
    const repo = createMysqlAuditLogRepository(harness.db)

    await repo.record(
      { action: 'page.create', userId: 'u1', path: 'docs/home', data: '{"title":"Home"}', createdAt: 1000 },
      { retentionMs: Number.MAX_SAFE_INTEGER, maxRows: 1_000 },
    )
    expect(await harness.db.select().from(auditLog)).toEqual([
      expect.objectContaining({ action: 'page.create', userId: 'u1', path: 'docs/home', data: '{"title":"Home"}', createdAt: 1000 }),
    ])

    // Retention: a far-newer entry drops the earlier one within its window.
    await repo.record({ action: 'new', userId: null, path: null, data: '{}', createdAt: 1_000_000 }, { retentionMs: 100, maxRows: 1_000 })
    expect(await actions()).toEqual([{ action: 'new', createdAt: 1_000_000 }])

    // Cap: keep only the most-recent maxRows rows.
    await harness.db.delete(auditLog)
    for (const createdAt of [1, 2, 3, 4, 5]) {
      await repo.record({ action: `a${createdAt}`, userId: null, path: null, data: '{}', createdAt }, { retentionMs: Number.MAX_SAFE_INTEGER, maxRows: 3 })
    }
    expect(await actions()).toEqual([
      { action: 'a3', createdAt: 3 },
      { action: 'a4', createdAt: 4 },
      { action: 'a5', createdAt: 5 },
    ])

    // Entries of one millisecond: still no more than maxRows.
    await harness.db.delete(auditLog)
    for (const action of ['a', 'b', 'c', 'd', 'e']) {
      await repo.record({ action, userId: null, path: null, data: '{}', createdAt: 1 }, { retentionMs: Number.MAX_SAFE_INTEGER, maxRows: 3 })
    }
    expect(await actions()).toHaveLength(3)
  }, 30_000)
})
