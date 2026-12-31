import { and, asc, count, desc, eq, gt, gte, inArray, isNotNull, lt, lte, ne, sql } from 'drizzle-orm'
import type { DB } from '../client.ts'
import { aiConversations, aiIndex, aiMessages, aiUsage } from '../schema.ts'
import type { AiRepository, AiUsageScope } from '../../repositories/ai.ts'

const scoped = (scope: AiUsageScope) =>
  scope === 'index'
    ? eq(aiUsage.kind, 'index')
    : scope === 'requests'
      ? ne(aiUsage.kind, 'index')
      : and(eq(aiUsage.userId, scope.userId), isNotNull(aiUsage.userId))

/** SQLite/libSQL implementation of the driver-neutral AI contract. */
export const createSqliteAiRepository = (db: DB): AiRepository => ({
  async indexStates() {
    return db.select({
      pageId: aiIndex.pageId, version: aiIndex.version, model: aiIndex.model,
      attempts: aiIndex.attempts, nextAttemptAt: aiIndex.nextAttemptAt,
    }).from(aiIndex).all()
  },
  async indexEntries(pageIds) {
    if (!pageIds.length) return []
    return db.select().from(aiIndex).where(inArray(aiIndex.pageId, [...pageIds])).all()
  },
  async claimIndex(pageId, now, until) {
    db.insert(aiIndex).values({ pageId, version: 0, model: '', attempts: 0, nextAttemptAt: 0, chunks: '[]' })
      .onConflictDoNothing().run()
    const claimed = db.update(aiIndex).set({ nextAttemptAt: until })
      .where(and(eq(aiIndex.pageId, pageId), lte(aiIndex.nextAttemptAt, now)))
      .returning({ pageId: aiIndex.pageId }).all()
    await db.$syncAfterWrite?.()
    return claimed.length > 0
  },
  async saveIndex(entry) {
    db.insert(aiIndex).values(entry).onConflictDoUpdate({ target: aiIndex.pageId, set: entry }).run()
    await db.$syncAfterWrite?.()
  },
  async removeIndex(pageIds) {
    if (!pageIds.length) return
    db.delete(aiIndex).where(inArray(aiIndex.pageId, [...pageIds])).run()
    await db.$syncAfterWrite?.()
  },
  async clearIndex() {
    db.delete(aiIndex).run()
    await db.$syncAfterWrite?.()
  },

  async insertUsage(record) {
    db.insert(aiUsage).values(record).run()
    await db.$syncAfterWrite?.()
  },
  async finishUsage(id, result) {
    db.update(aiUsage).set(result).where(eq(aiUsage.id, id)).run()
    await db.$syncAfterWrite?.()
  },
  async countUsage(since, scope) {
    const row = db.select({ count: count() }).from(aiUsage)
      .where(and(gte(aiUsage.createdAt, since), ne(aiUsage.status, 'refused'), scoped(scope))).get()
    return row?.count ?? 0
  },
  async usageTotals(since) {
    return db.select({
      kind: aiUsage.kind, provider: aiUsage.provider, model: aiUsage.model, status: aiUsage.status,
      requests: count(),
      durationMs: sql<number>`coalesce(sum(${aiUsage.durationMs}), 0)`.mapWith(Number),
      inputTokens: sql<number>`coalesce(sum(${aiUsage.inputTokens}), 0)`.mapWith(Number),
      outputTokens: sql<number>`coalesce(sum(${aiUsage.outputTokens}), 0)`.mapWith(Number),
    }).from(aiUsage).where(gte(aiUsage.createdAt, since))
      .groupBy(aiUsage.kind, aiUsage.provider, aiUsage.model, aiUsage.status)
      .orderBy(asc(aiUsage.kind), asc(aiUsage.model), asc(aiUsage.status))
      .all()
  },
  async deleteUsageBefore(time) {
    db.delete(aiUsage).where(lt(aiUsage.createdAt, time)).run()
    await db.$syncAfterWrite?.()
  },

  async insertConversation(record) {
    db.insert(aiConversations).values(record).run()
    await db.$syncAfterWrite?.()
  },
  async findConversation(id) {
    return db.select().from(aiConversations).where(eq(aiConversations.id, id)).get()
  },
  async listConversations(userId, limit) {
    return db.select().from(aiConversations).where(eq(aiConversations.userId, userId))
      .orderBy(desc(aiConversations.updatedAt), desc(aiConversations.id)).limit(limit).all()
  },
  async touchConversation(id, updatedAt) {
    db.update(aiConversations).set({ updatedAt }).where(eq(aiConversations.id, id)).run()
    await db.$syncAfterWrite?.()
  },
  async listMessages(conversationId) {
    return db.select().from(aiMessages).where(eq(aiMessages.conversationId, conversationId))
      .orderBy(asc(aiMessages.position), asc(aiMessages.id)).all()
  },
  async insertMessages(records) {
    if (!records.length) return
    db.insert(aiMessages).values([...records]).run()
    await db.$syncAfterWrite?.()
  },
  async listAnswers(afterId, limit) {
    return db.select().from(aiMessages)
      .where(and(gt(aiMessages.id, afterId), eq(aiMessages.role, 'assistant'), ne(aiMessages.content, '')))
      .orderBy(asc(aiMessages.id)).limit(limit).all()
  },
  async eraseMessage(id) {
    db.update(aiMessages).set({ content: '' }).where(eq(aiMessages.id, id)).run()
    await db.$syncAfterWrite?.()
  },
  async deleteConversation(id) {
    db.transaction((tx) => {
      tx.delete(aiMessages).where(eq(aiMessages.conversationId, id)).run()
      tx.delete(aiConversations).where(eq(aiConversations.id, id)).run()
    })
    await db.$syncAfterWrite?.()
  },
  async deleteConversationsBefore(time) {
    const old = db.select({ id: aiConversations.id }).from(aiConversations).where(lt(aiConversations.updatedAt, time))
    db.transaction((tx) => {
      tx.delete(aiMessages).where(inArray(aiMessages.conversationId, old)).run()
      tx.delete(aiConversations).where(lt(aiConversations.updatedAt, time)).run()
    })
    await db.$syncAfterWrite?.()
  },
})
