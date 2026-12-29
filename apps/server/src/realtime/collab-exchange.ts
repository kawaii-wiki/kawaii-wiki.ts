/**
 * Carries the changes of shared editing sessions between server processes,
 * through a log in the database that every process appends to and polls.
 */
import * as Y from 'yjs'
import * as awarenessProtocol from 'y-protocols/awareness'
import type { CollabChange, CollabChangeRecord, CollabStore } from '../repositories/collab.ts'
import { unrefTimer } from '../utils/timers.ts'

export interface CollabSharing {
  readonly store: CollabStore
  /** How quickly this process sees the changes of others. */
  readonly pollIntervalMs?: number
  /** How often to report which sessions are in use, and to delete the ones that are not. */
  readonly upkeepIntervalMs?: number
  /** How long an unused session can still be joined, by people reconnecting after a restart for example. */
  readonly retentionMs?: number
}

type OutgoingChange =
  | { readonly kind: 'update'; readonly update: Uint8Array }
  | { readonly kind: 'saving' | 'saved'; readonly data: string }

/** What the exchange keeps for each session that this process takes part in. */
export interface SharedSession {
  readonly id: string
  readonly awareness: awarenessProtocol.Awareness
  /** Changes made here that the log does not have yet. */
  readonly outgoing: OutgoingChange[]
  /** Clients whose presence changed here since the last exchange. */
  readonly movedCursors: Set<number>
  /** Every change up to `cursor` has arrived, and the later ones in `seen`. */
  cursor: number
  readonly seen: Set<number>
}

export interface CollabExchange {
  /** Send and fetch once. Resolves when changes made before the call are stored and earlier ones by others have arrived. */
  sync(): Promise<void>
  /** Take the outgoing changes of a session, in the form that the store wants. */
  take(session: SharedSession): CollabChange[]
  /** Apply stored changes that have not arrived yet. */
  receive<S extends SharedSession>(session: S, changes: readonly CollabChangeRecord[], apply: (session: S, change: CollabChange) => void): void
  close(): void
}

/**
 * A change can become visible after one with a higher id, when two processes
 * write at the same moment. Read this far back again to catch it.
 */
const SETTLE_MS = 15_000

export const toBase64 = (bytes: Uint8Array): string => Buffer.from(bytes).toString('base64')
export const fromBase64 = (text: string): Uint8Array => new Uint8Array(Buffer.from(text, 'base64'))

export const createCollabExchange = <S extends SharedSession>(
  { store, pollIntervalMs = 250, upkeepIntervalMs = 30_000, retentionMs = 300_000 }: CollabSharing,
  sessions: {
    all(): S[]
    inUse(): S[]
    apply(session: S, change: CollabChange): void
    /** The session no longer exists in the store: another process started a new one for this page. */
    ended(session: S): void
  },
): CollabExchange => {
  const sourceId = crypto.randomUUID()

  const take = (session: SharedSession): CollabChange[] => {
    const change = (kind: CollabChange['kind'], data: string): CollabChange =>
      ({ sessionId: session.id, sourceId, kind, data, createdAt: Date.now() })
    const changes: CollabChange[] = []
    let updates: Uint8Array[] = []
    const endUpdates = (): void => {
      if (updates.length) changes.push(change('update', toBase64(Y.mergeUpdates(updates))))
      updates = []
    }
    for (const outgoing of session.outgoing.splice(0)) {
      if (outgoing.kind === 'update') updates.push(outgoing.update)
      else {
        endUpdates()
        changes.push(change(outgoing.kind, outgoing.data))
      }
    }
    endUpdates()
    if (session.movedCursors.size) {
      changes.push(change('awareness', toBase64(awarenessProtocol.encodeAwarenessUpdate(session.awareness, [...session.movedCursors]))))
      session.movedCursors.clear()
    }
    return changes
  }

  const receive: CollabExchange['receive'] = (session, changes, apply) => {
    const settledBefore = Date.now() - SETTLE_MS
    let settled = session.cursor
    for (const change of changes) {
      if (change.createdAt < settledBefore) settled = Math.max(settled, change.id)
      if (change.id <= session.cursor || session.seen.has(change.id)) continue
      session.seen.add(change.id)
      try {
        apply(session, change)
      } catch {
        /* one unreadable change must not hold back the others */
      }
    }
    session.cursor = settled
    for (const id of session.seen) if (id <= settled) session.seen.delete(id)
  }

  const exchange = async (): Promise<void> => {
    const current = sessions.all()
    if (!current.length) return
    const waiting = current.map((session) => ({ session, outgoing: [...session.outgoing] }))
    const changes = current.flatMap(take)
    try {
      await store.append(changes)
    } catch (error) {
      for (const { session, outgoing } of waiting) session.outgoing.unshift(...outgoing)
      throw error
    }
    const arrived = await store.listSince(current.map(({ id, cursor }) => ({ sessionId: id, afterId: cursor })), sourceId)
    for (const session of current) {
      receive(session, arrived.filter(({ sessionId }) => sessionId === session.id), sessions.apply)
    }
  }

  let running: Promise<void> | null = null
  let next: Promise<void> | null = null
  const sync = (): Promise<void> => {
    if (!running) {
      running = exchange().finally(() => { running = null })
      return running
    }
    // The exchange under way may have missed what the caller waits for.
    next ??= running.catch(() => undefined).then(() => {
      next = null
      return sync()
    })
    return next
  }

  const upkeep = async (): Promise<void> => {
    const used = sessions.inUse()
    const existing = new Set(await store.touch(used.map(({ id }) => id), Date.now()))
    for (const session of used) if (!existing.has(session.id)) sessions.ended(session)
    await store.prune(Date.now() - retentionMs)
  }

  const pollTimer = setInterval(() => {
    // Failed changes stay in `outgoing`, so the next round sends them.
    if (!running) sync().catch(() => undefined)
  }, Math.max(25, pollIntervalMs))
  unrefTimer(pollTimer)
  const upkeepTimer = setInterval(() => void upkeep().catch(() => undefined), upkeepIntervalMs)
  unrefTimer(upkeepTimer)

  return {
    sync,
    take,
    receive,
    close() {
      clearInterval(pollTimer)
      clearInterval(upkeepTimer)
    },
  }
}
