/** What every driver's AI repository has to do the same way. */
import { expect, test } from 'bun:test'
import type { AiRepository, AiUsageRecord } from '../repositories/ai.ts'

const usage = (id: string, over: Partial<AiUsageRecord> = {}): AiUsageRecord => ({
  id, userId: 'u1', kind: 'ask', provider: 'openai', model: 'm', createdAt: 100,
  durationMs: null, inputTokens: null, outputTokens: null, status: 'pending', ...over,
})

export const aiRepositoryContract = (repository: () => AiRepository): void => {
  test('the index keeps one entry per page and lets one instance take it', async () => {
    const ai = repository()
    expect(await ai.claimIndex('p1', 100, 200)).toBe(true)
    expect(await ai.claimIndex('p1', 150, 250)).toBe(false)
    expect(await ai.claimIndex('p1', 200, 300)).toBe(true)
    const chunks = JSON.stringify([{ h: 'x'.repeat(43), v: 'y'.repeat(100_000) }])
    await ai.saveIndex({ pageId: 'p1', version: 1_700_000_000_000, model: 'openai:e', attempts: 0, nextAttemptAt: 0, chunks })
    await ai.saveIndex({ pageId: 'p2', version: 2, model: 'openai:e', attempts: 1, nextAttemptAt: 5, chunks: '[]' })
    expect((await ai.indexStates()).sort((a, b) => a.pageId.localeCompare(b.pageId))).toEqual([
      { pageId: 'p1', version: 1_700_000_000_000, model: 'openai:e', attempts: 0, nextAttemptAt: 0 },
      { pageId: 'p2', version: 2, model: 'openai:e', attempts: 1, nextAttemptAt: 5 },
    ])
    expect((await ai.indexEntries(['p1', 'missing']))[0]?.chunks).toBe(chunks)
    await ai.removeIndex(['p1'])
    expect((await ai.indexStates()).map(({ pageId }) => pageId)).toEqual(['p2'])
    await ai.clearIndex()
    expect(await ai.indexStates()).toEqual([])
    expect(await ai.indexEntries([])).toEqual([])
  })

  test('usage counts what a limit counts', async () => {
    const ai = repository()
    await ai.insertUsage(usage('a'))
    await ai.insertUsage(usage('b', { userId: 'u2' }))
    await ai.insertUsage(usage('c', { userId: null, kind: 'index' }))
    await ai.insertUsage(usage('d', { status: 'refused' }))
    await ai.insertUsage(usage('e', { createdAt: 1 }))
    expect(await ai.countUsage(50, { userId: 'u1' })).toBe(1)
    expect(await ai.countUsage(50, 'requests')).toBe(2)
    expect(await ai.countUsage(50, 'index')).toBe(1)
    await ai.finishUsage('a', { status: 'ok', durationMs: 20, inputTokens: 5, outputTokens: 7 })
    await ai.finishUsage('b', { status: 'ok', durationMs: 30, inputTokens: null, outputTokens: 2 })
    expect((await ai.usageTotals(50)).find(({ kind, status }) => kind === 'ask' && status === 'ok'))
      .toEqual({ kind: 'ask', provider: 'openai', model: 'm', status: 'ok', requests: 2, durationMs: 50, inputTokens: 5, outputTokens: 9 })
    await ai.deleteUsageBefore(50)
    expect(await ai.countUsage(0, { userId: 'u1' })).toBe(1)
  })

  test('conversations hold their messages and go with them', async () => {
    const ai = repository()
    await ai.insertConversation({ id: 'c1', userId: 'u1', title: '最初の質問', createdAt: 1, updatedAt: 1 })
    await ai.insertConversation({ id: 'c2', userId: 'u1', title: 'Second', createdAt: 2, updatedAt: 2 })
    await ai.insertConversation({ id: 'c3', userId: 'u2', title: 'Other', createdAt: 3, updatedAt: 3 })
    await ai.insertMessages([
      { id: 'm1', conversationId: 'c1', position: 0, role: 'user', content: 'Q', sources: '{"used":[]}', createdAt: 1 },
      { id: 'm2', conversationId: 'c1', position: 1, role: 'assistant', content: 'A'.repeat(100_000), sources: '{"used":["p"]}', createdAt: 1 },
      { id: 'm3', conversationId: 'c3', position: 0, role: 'assistant', content: 'B', sources: '{"used":[]}', createdAt: 3 },
    ])
    await ai.touchConversation('c1', 10)
    expect((await ai.listConversations('u1', 10)).map(({ id }) => id)).toEqual(['c1', 'c2'])
    expect((await ai.findConversation('c1'))?.title).toBe('最初の質問')
    expect((await ai.listMessages('c1')).map(({ id }) => id)).toEqual(['m1', 'm2'])
    expect((await ai.listAnswers('', 10)).map(({ id }) => id)).toEqual(['m2', 'm3'])
    expect((await ai.listAnswers('m2', 10)).map(({ id }) => id)).toEqual(['m3'])
    await ai.eraseMessage('m2')
    expect((await ai.listAnswers('', 10)).map(({ id }) => id)).toEqual(['m3'])
    await ai.deleteConversationsBefore(5)
    expect((await ai.listConversations('u1', 10)).map(({ id }) => id)).toEqual(['c1'])
    expect(await ai.listMessages('c3')).toEqual([])
    await ai.deleteConversation('c1')
    expect(await ai.findConversation('c1')).toBeUndefined()
    expect(await ai.listMessages('c1')).toEqual([])
  })
}
