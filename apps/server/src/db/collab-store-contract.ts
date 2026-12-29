/** What every driver's shared editing store must do. Called from each driver's own test file. */
import { expect } from 'bun:test'
import type { CollabChange, CollabStore } from '../repositories/collab.ts'

const change = (sessionId: string, sourceId: string, data: string, more: Partial<CollabChange> = {}): CollabChange =>
  ({ sessionId, sourceId, kind: 'update', data, createdAt: Date.now(), ...more })
const dataOf = (changes: readonly { readonly data: string }[]): string[] => changes.map(({ data }) => data)

export const checkCollabStore = async (store: CollabStore): Promise<void> => {
  expect(await store.load('docs/a')).toBeUndefined()

  // Only one process starts a session, and only one replaces it.
  const started = await Promise.all(['one', 'two'].map((id) => store.create('docs/a', id, [change(id, id, `${id} first`), change(id, id, `${id} second`)], null)))
  expect(started.filter(Boolean)).toHaveLength(1)
  const first = (await store.load('docs/a'))!
  expect(dataOf(first.changes)).toEqual([`${first.sessionId} first`, `${first.sessionId} second`])
  expect(await store.create('docs/a', 'late', [change('late', 'a', 'x')], 'not the current one')).toBe(false)
  expect(await store.create('docs/a', 's', [change('s', 'a', 'seed')], first.sessionId)).toBe(true)
  expect(await store.create('docs/a', 'late', [change('late', 'a', 'x')], first.sessionId)).toBe(false)
  expect(await store.create('docs/b', 't', [change('t', 'b', 'other page')], null)).toBe(true)

  // Every process gets what the others wrote, in order, for all its sessions at once.
  const large = 'x'.repeat(100_000)
  await store.append([change('s', 'b', '1'), change('s', 'a', 'own'), change('s', 'b', large, { kind: 'saving' })])
  await store.append([])
  const session = (await store.load('docs/a'))!
  expect(session.sessionId).toBe('s')
  expect(dataOf(session.changes)).toEqual(['seed', '1', 'own', large])
  expect(session.changes[3]).toMatchObject({ sessionId: 's', sourceId: 'b', kind: 'saving' })
  const seen = await store.listSince([{ sessionId: 's', afterId: session.changes[0]!.id }, { sessionId: 't', afterId: 0 }], 'a')
  expect(dataOf(seen)).toEqual(['other page', '1', large])
  expect(dataOf(await store.listSince([{ sessionId: 's', afterId: session.changes[1]!.id }], 'a'))).toEqual([large])
  expect(await store.listSince([], 'a')).toEqual([])

  // Unused sessions go, with their changes. Used ones only lose old cursors.
  const now = Date.now()
  await store.append([
    change('s', 'b', 'old cursor', { kind: 'awareness', createdAt: now - 60_000 }),
    change('s', 'b', 'old edit', { createdAt: now - 60_000 }),
    change('t', 'b', 'unused edit', { createdAt: now - 60_000 }),
  ])
  expect(await store.touch([], now)).toEqual([])
  expect((await store.touch(['s', 'gone'], now + 60_000))).toEqual(['s'])
  await store.prune(now + 30_000)
  expect(await store.load('docs/b')).toBeUndefined()
  expect(await store.listSince([{ sessionId: 't', afterId: 0 }], 'a')).toEqual([])
  expect(dataOf((await store.load('docs/a'))!.changes)).toEqual(['seed', '1', 'own', large, 'old edit'])
}
