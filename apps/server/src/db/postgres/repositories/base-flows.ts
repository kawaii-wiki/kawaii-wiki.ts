import { and, asc, count, desc, eq, gt, isNotNull, isNull, lt, lte, sql } from 'drizzle-orm'
import type { PostgresDb } from '../client.ts'
import { baseAutomationRuns, baseAutomations, baseForms } from '../schema.ts'
import type { BaseAutomationRunRecord, BaseFlowRepository, BaseFormRecord } from '../../../repositories/base-flows.ts'

const formOf = (row: typeof baseForms.$inferSelect | undefined): BaseFormRecord | undefined => row as BaseFormRecord | undefined
const runOf = (row: typeof baseAutomationRuns.$inferSelect): BaseAutomationRunRecord => row as BaseAutomationRunRecord

/** PostgreSQL implementation of the driver-neutral contract of forms and automations. */
export const createPostgresBaseFlowRepository = (db: PostgresDb): BaseFlowRepository => ({
  async findForm(viewId) {
    const [row] = await db.select().from(baseForms).where(eq(baseForms.viewId, viewId)).limit(1)
    return formOf(row)
  },
  async findFormByToken(token) {
    const [row] = await db.select().from(baseForms).where(eq(baseForms.token, token)).limit(1)
    return formOf(row)
  },
  async saveForm(record) {
    await db.insert(baseForms).values(record).onConflictDoUpdate({ target: baseForms.viewId, set: record })
  },
  async removeForm(viewId) {
    await db.delete(baseForms).where(eq(baseForms.viewId, viewId))
  },
  async takeAnswer(viewId) {
    const taken = await db.update(baseForms).set({ submissions: sql`${baseForms.submissions} + 1` })
      .where(and(eq(baseForms.viewId, viewId), lt(baseForms.submissions, baseForms.maxSubmissions)))
      .returning({ viewId: baseForms.viewId })
    return taken.length > 0
  },

  async returnAnswer(viewId) {
    await db.update(baseForms).set({ submissions: sql`${baseForms.submissions} - 1` }).where(and(eq(baseForms.viewId, viewId), gt(baseForms.submissions, 0)))
  },

  async listAutomations(baseId) {
    return db.select().from(baseAutomations).where(eq(baseAutomations.baseId, baseId)).orderBy(asc(baseAutomations.createdAt), asc(baseAutomations.id))
  },
  async findAutomation(id) {
    const [row] = await db.select().from(baseAutomations).where(eq(baseAutomations.id, id)).limit(1)
    return row
  },
  async saveAutomation(record) {
    await db.insert(baseAutomations).values(record).onConflictDoUpdate({ target: baseAutomations.id, set: record })
  },
  async removeAutomation(id) {
    await db.delete(baseAutomationRuns).where(eq(baseAutomationRuns.automationId, id))
    await db.delete(baseAutomations).where(eq(baseAutomations.id, id))
  },

  async addRun(record) {
    const added = await db.insert(baseAutomationRuns).values(record).onConflictDoNothing().returning({ id: baseAutomationRuns.id })
    return added.length > 0
  },
  async findRun(id) {
    const [row] = await db.select().from(baseAutomationRuns).where(eq(baseAutomationRuns.id, id)).limit(1)
    return row && runOf(row)
  },
  async listRuns(baseId, limit) {
    const rows = await db.select().from(baseAutomationRuns).where(eq(baseAutomationRuns.baseId, baseId))
      .orderBy(desc(baseAutomationRuns.createdAt), desc(baseAutomationRuns.id)).limit(limit)
    return rows.map(runOf)
  },
  async listDueRuns(now, limit) {
    const rows = await db.select().from(baseAutomationRuns)
      .where(and(isNotNull(baseAutomationRuns.nextAttemptAt), lte(baseAutomationRuns.nextAttemptAt, now)))
      .orderBy(asc(baseAutomationRuns.nextAttemptAt), asc(baseAutomationRuns.createdAt)).limit(limit)
    return rows.map(runOf)
  },
  async claimRun(id, now, leaseUntil) {
    const claimed = await db.update(baseAutomationRuns).set({ nextAttemptAt: leaseUntil })
      .where(and(eq(baseAutomationRuns.id, id), lte(baseAutomationRuns.nextAttemptAt, now)))
      .returning({ id: baseAutomationRuns.id })
    return claimed.length > 0
  },
  async updateRun(id, changes) {
    await db.update(baseAutomationRuns).set(changes).where(eq(baseAutomationRuns.id, id))
  },
  async countRunsOfOrigin(originId) {
    const [row] = await db.select({ total: count() }).from(baseAutomationRuns).where(eq(baseAutomationRuns.originId, originId))
    return Number(row?.total ?? 0)
  },
  async pruneRuns(before) {
    await db.delete(baseAutomationRuns).where(and(isNull(baseAutomationRuns.nextAttemptAt), lt(baseAutomationRuns.updatedAt, before)))
  },
})
