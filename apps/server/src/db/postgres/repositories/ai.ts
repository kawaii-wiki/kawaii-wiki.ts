import { and, asc, count, desc, eq, gt, gte, inArray, isNotNull, lt, lte, ne, sql } from 'drizzle-orm'
import type { PostgresDb } from '../client.ts'
import { aiConversations, aiIndex, aiMessages, aiUsage } from '../schema.ts'
import type { AiRepository, AiUsageScope } from '../../../repositories/ai.ts'

const scoped = (scope: AiUsageScope) =>
  scope === 'index'
    ? eq(aiUsage.kind, 'index')
    : scope === 'requests'
      ? ne(aiUsage.kind, 'index')
      : and(eq(aiUsage.userId, scope.userId), isNotNull(aiUsage.userId))

/** PostgreSQL implementation of the driver-neutral AI contract. */
export const createPostgresAiRepository = (db: PostgresDb): AiRepository => ({
  async indexStates() {
    return db.select({
      pageId: aiIndex.pageId, version: aiIndex.version, model: aiIndex.model,
      attempts: aiIndex.attempts, nextAttemptAt: aiIndex.nextAttemptAt,
    }).from(aiIndex)
  },
  async indexEntries(pageIds) {
    if (!pageIds.length) return []
    return db.select().from(aiIndex).where(inArray(aiIndex.pageId, [...pageIds]))
  },
  async claimIndex(pageId, now, until) {
    await db.insert(aiIndex).values({ pageId, version: 0, model: '', attempts: 0, nextAttemptAt: 0, chunks: '[]' })
      .onConflictDoNothing()
    const claimed = await db.update(aiIndex).set({ nextAttemptAt: until })
      .where(and(eq(aiIndex.pageId, pageId), lte(aiIndex.nextAttemptAt, now)))
      .returning({ pageId: aiIndex.pageId })
    return claimed.length > 0
  },
  async saveIndex(entry) {
    await db.insert(aiIndex).values(entry).onConflictDoUpdate({ target: aiIndex.pageId, set: entry })
  },
  async removeIndex(pageIds) {
    if (!pageIds.length) return
    await db.delete(aiIndex).where(inArray(aiIndex.pageId, [...pageIds]))
  },
  async clearIndex() {
    await db.delete(aiIndex)
  },

  async insertUsage(record) {
    await db.insert(aiUsage).values(record)
  },
  async finishUsage(id, result) {
    await db.update(aiUsage).set(result).where(eq(aiUsage.id, id))
  },
  async countUsage(since, scope) {
    const [row] = await db.select({ count: count() }).from(aiUsage)
      .where(and(gte(aiUsage.createdAt, since), ne(aiUsage.status, 'refused'), scoped(scope)))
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
  },
  async deleteUsageBefore(time) {
    await db.delete(aiUsage).where(lt(aiUsage.createdAt, time))
  },

  async insertConversation(record) {
    await db.insert(aiConversations).values(record)
  },
  async findConversation(id) {
    const [row] = await db.select().from(aiConversations).where(eq(aiConversations.id, id)).limit(1)
    return row
  },
  async listConversations(userId, limit) {
    return db.select().from(aiConversations).where(eq(aiConversations.userId, userId))
      .orderBy(desc(aiConversations.updatedAt), desc(aiConversations.id)).limit(limit)
  },
  async touchConversation(id, updatedAt) {
    await db.update(aiConversations).set({ updatedAt }).where(eq(aiConversations.id, id))
  },
  async listMessages(conversationId) {
    return db.select().from(aiMessages).where(eq(aiMessages.conversationId, conversationId))
      .orderBy(asc(aiMessages.position), asc(aiMessages.id))
  },
  async insertMessages(records) {
    if (!records.length) return
    await db.insert(aiMessages).values([...records])
  },
  async listAnswers(afterId, limit) {
    return db.select().from(aiMessages)
      .where(and(gt(aiMessages.id, afterId), eq(aiMessages.role, 'assistant'), ne(aiMessages.content, '')))
      .orderBy(asc(aiMessages.id)).limit(limit)
  },
  async eraseMessage(id) {
    await db.update(aiMessages).set({ content: '' }).where(eq(aiMessages.id, id))
  },
  async deleteConversation(id) {
    await db.transaction(async (tx) => {
      await tx.delete(aiMessages).where(eq(aiMessages.conversationId, id))
      await tx.delete(aiConversations).where(eq(aiConversations.id, id))
    })
  },
  async deleteConversationsBefore(time) {
    await db.transaction(async (tx) => {
      const old = tx.select({ id: aiConversations.id }).from(aiConversations).where(lt(aiConversations.updatedAt, time))
      await tx.delete(aiMessages).where(inArray(aiMessages.conversationId, old))
      await tx.delete(aiConversations).where(lt(aiConversations.updatedAt, time))
    })
  },
})
