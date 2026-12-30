import { and, asc, count, desc, eq, gt, isNotNull, isNull, lt, lte, sql } from 'drizzle-orm'
import type { DB } from '../client.ts'
import { baseAutomationRuns, baseAutomations, baseForms } from '../schema.ts'
import type { BaseAutomationRunRecord, BaseFlowRepository, BaseFormRecord } from '../../repositories/base-flows.ts'

const formOf = (row: typeof baseForms.$inferSelect | undefined): BaseFormRecord | undefined => row as BaseFormRecord | undefined
const runOf = (row: typeof baseAutomationRuns.$inferSelect): BaseAutomationRunRecord => row as BaseAutomationRunRecord

export const createSqliteBaseFlowRepository = (db: DB): BaseFlowRepository => ({
  async findForm(viewId) {
    return formOf(db.select().from(baseForms).where(eq(baseForms.viewId, viewId)).get())
  },
  async findFormByToken(token) {
    return formOf(db.select().from(baseForms).where(eq(baseForms.token, token)).get())
  },
  async saveForm(record) {
    db.insert(baseForms).values(record).onConflictDoUpdate({ target: baseForms.viewId, set: record }).run()
    await db.$syncAfterWrite?.()
  },
  async removeForm(viewId) {
    db.delete(baseForms).where(eq(baseForms.viewId, viewId)).run()
    await db.$syncAfterWrite?.()
  },
  async takeAnswer(viewId) {
    const taken = db.update(baseForms).set({ submissions: sql`${baseForms.submissions} + 1` })
      .where(and(eq(baseForms.viewId, viewId), lt(baseForms.submissions, baseForms.maxSubmissions)))
      .returning({ viewId: baseForms.viewId }).all().length > 0
    await db.$syncAfterWrite?.()
    return taken
  },

  async returnAnswer(viewId) {
    db.update(baseForms).set({ submissions: sql`${baseForms.submissions} - 1` }).where(and(eq(baseForms.viewId, viewId), gt(baseForms.submissions, 0))).run()
    await db.$syncAfterWrite?.()
  },

  async listAutomations(baseId) {
    return db.select().from(baseAutomations).where(eq(baseAutomations.baseId, baseId)).orderBy(asc(baseAutomations.createdAt), asc(baseAutomations.id)).all()
  },
  async findAutomation(id) {
    return db.select().from(baseAutomations).where(eq(baseAutomations.id, id)).get()
  },
  async saveAutomation(record) {
    db.insert(baseAutomations).values(record).onConflictDoUpdate({ target: baseAutomations.id, set: record }).run()
    await db.$syncAfterWrite?.()
  },
  async removeAutomation(id) {
    db.delete(baseAutomationRuns).where(eq(baseAutomationRuns.automationId, id)).run()
    db.delete(baseAutomations).where(eq(baseAutomations.id, id)).run()
    await db.$syncAfterWrite?.()
  },

  async addRun(record) {
    const added = db.insert(baseAutomationRuns).values(record).onConflictDoNothing().returning({ id: baseAutomationRuns.id }).all().length > 0
    await db.$syncAfterWrite?.()
    return added
  },
  async findRun(id) {
    const row = db.select().from(baseAutomationRuns).where(eq(baseAutomationRuns.id, id)).get()
    return row && runOf(row)
  },
  async listRuns(baseId, limit) {
    return db.select().from(baseAutomationRuns).where(eq(baseAutomationRuns.baseId, baseId))
      .orderBy(desc(baseAutomationRuns.createdAt), desc(baseAutomationRuns.id)).limit(limit).all().map(runOf)
  },
  async listDueRuns(now, limit) {
    return db.select().from(baseAutomationRuns)
      .where(and(isNotNull(baseAutomationRuns.nextAttemptAt), lte(baseAutomationRuns.nextAttemptAt, now)))
      .orderBy(asc(baseAutomationRuns.nextAttemptAt), asc(baseAutomationRuns.createdAt)).limit(limit).all().map(runOf)
  },
  async claimRun(id, now, leaseUntil) {
    const claimed = db.update(baseAutomationRuns).set({ nextAttemptAt: leaseUntil })
      .where(and(eq(baseAutomationRuns.id, id), lte(baseAutomationRuns.nextAttemptAt, now)))
      .returning({ id: baseAutomationRuns.id }).all().length > 0
    await db.$syncAfterWrite?.()
    return claimed
  },
  async updateRun(id, changes) {
    db.update(baseAutomationRuns).set(changes).where(eq(baseAutomationRuns.id, id)).run()
    await db.$syncAfterWrite?.()
  },
  async countRunsOfOrigin(originId) {
    return db.select({ total: count() }).from(baseAutomationRuns).where(eq(baseAutomationRuns.originId, originId)).get()?.total ?? 0
  },
  async pruneRuns(before) {
    db.delete(baseAutomationRuns).where(and(isNull(baseAutomationRuns.nextAttemptAt), lt(baseAutomationRuns.updatedAt, before))).run()
    await db.$syncAfterWrite?.()
  },
})
