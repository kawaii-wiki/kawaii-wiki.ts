/**
 * Collaborative editing relay — implements the y-websocket wire protocol
 * (Yjs sync + awareness) over our own WebSocket endpoint, so the standard
 * `WebsocketProvider` client + `y-codemirror.next` work unchanged.
 *
 * One `Y.Doc` per page ("room"), seeded from the DB on first join. The doc is
 * the live shared buffer. Edits are autosaved, and the normal Save (pages.update)
 * adds a revision.
 *
 * A room outlives its last client for a short while. Two documents seeded
 * separately do not merge: Yjs would keep both texts, and the page would double.
 * So a client that reconnects names the room it was in, and is turned away when
 * that room is gone.
 *
 * The doc's `meta` map tells clients which room they are in (`room`), which page
 * version contains their edits (`updatedAt`), and whether someone changed the
 * page outside the room (`stale`), after which nothing is autosaved.
 *
 * Ported in spirit from y-websocket's `setupWSConnection`, adapted to a small
 * transport-agnostic hub we can unit-/headless-test.
 */
import * as Y from 'yjs'
import * as syncProtocol from 'y-protocols/sync'
import * as awarenessProtocol from 'y-protocols/awareness'
import * as encoding from 'lib0/encoding'
import * as decoding from 'lib0/decoding'
import type { Principal } from '@kawaii-wiki/core'
import { unrefTimer } from '../utils/timers.ts'

const MESSAGE_SYNC = 0
const MESSAGE_AWARENESS = 1

export interface CollabConn {
  send(data: Uint8Array): void
}

interface Room {
  readonly name: string
  readonly id: string
  readonly doc: Y.Doc
  readonly awareness: awarenessProtocol.Awareness
  readonly conns: Map<CollabConn, Set<number>> // conn → awareness clientIDs it controls
  readonly principals: Map<CollabConn, Principal>
  saveTimer: ReturnType<typeof setTimeout> | null
  firstDirtyAt: number
  /** Page versions written by this room. Work based on any of them is part of the shared text. */
  readonly versions: Set<number>
  updatedAt: number | null
  persistedText: string
  saving: Promise<void> | null
  stale: boolean
  closeTimer: ReturnType<typeof setTimeout> | null
  lastPrincipal: Principal | null
}

export interface CollabSeed {
  readonly text: string
  readonly updatedAt: number | null
}

/** The new page version, `conflict` when the page was changed outside the room, or null when nothing was saved. */
export type CollabPersistResult = number | 'conflict' | null | void

export interface CollabPageVersion {
  readonly path: string
  readonly content: string
  readonly updatedAt: number
}

export interface CollabOptions {
  /** Called (debounced) with the latest text so it can be persisted. */
  persist?: (
    room: string,
    text: string,
    expected: { readonly updatedAt: number | null; readonly text: string },
    principal: Principal | null,
  ) => CollabPersistResult | Promise<CollabPersistResult>
  /** Idle delay before saving (ms). */
  debounceMs?: number
  /** Hard cap on how long unsaved edits can sit (ms). */
  maxWaitMs?: number
  /** How long an empty room waits for its clients to come back (ms). */
  graceMs?: number
}

export interface CollabHub {
  /** Join a room. Returns false when `roomId` names a room that no longer exists. */
  open(
    roomName: string,
    conn: CollabConn,
    seed: () => string | CollabSeed,
    principal?: Principal | null,
    roomId?: string | null,
  ): boolean
  message(roomName: string, conn: CollabConn, data: Uint8Array): void
  close(roomName: string, conn: CollabConn): void
  /**
   * The version a manual save should be checked against. An editor that is in
   * sync with room `session` has every autosave in its text already, so those
   * are not conflicts.
   */
  baseVersion(current: CollabPageVersion, expectedUpdatedAt: number | null, session?: string): number | null
  /** Tell room `session` that one of its editors saved `page` on top of `previous`. */
  saved(page: CollabPageVersion, previous: CollabPageVersion, session: string | undefined, principal: Principal | null): void
  /** Current text of a room (for tests/diagnostics), or null if no such room. */
  text(roomName: string): string | null
  roomCount(): number
}

export const createCollabHub = (options: CollabOptions = {}): CollabHub => {
  const rooms = new Map<string, Room>()
  const persist = options.persist
  const DEBOUNCE_MS = options.debounceMs ?? 1500
  const MAX_WAIT_MS = options.maxWaitMs ?? 8000
  const GRACE_MS = options.graceMs ?? 120_000

  const normalizeSeed = (seed: string | CollabSeed): CollabSeed =>
    typeof seed === 'string' ? { text: seed, updatedAt: null } : seed

  const meta = (room: Room): Y.Map<unknown> => room.doc.getMap('meta')

  const setVersion = (room: Room, updatedAt: number, text: string): void => {
    room.versions.add(updatedAt)
    room.updatedAt = updatedAt
    room.persistedText = text
    meta(room).set('updatedAt', updatedAt)
  }

  const discard = (room: Room): void => {
    if (room.closeTimer) clearTimeout(room.closeTimer)
    if (room.saveTimer) clearTimeout(room.saveTimer)
    room.doc.destroy()
    if (rooms.get(room.name) === room) rooms.delete(room.name)
  }

  const save = async (room: Room): Promise<void> => {
    const text = room.doc.getText('content').toString()
    const expected = { updatedAt: room.updatedAt, text: room.persistedText }
    const result = await persist?.(room.name, text, expected, room.lastPrincipal)
    if (typeof result === 'number') setVersion(room, result, text)
    else if (result === 'conflict') {
      // A member's manual save may have landed first. The text is still ours, so try again on top of it.
      if (room.updatedAt !== expected.updatedAt) scheduleSave(room, room.lastPrincipal)
      else {
        room.stale = true
        meta(room).set('stale', true)
      }
    }
  }

  /** Persist pending edits. Saves of one room run one after another. */
  const flush = (room: Room): void => {
    if (room.saveTimer) {
      clearTimeout(room.saveTimer)
      room.saveTimer = null
    }
    if (room.firstDirtyAt === 0 || room.stale) return
    room.firstDirtyAt = 0
    const saving: Promise<void> = (room.saving ?? Promise.resolve())
      .then(() => save(room))
      // The database did not answer. The text is still in the room, so keep trying while someone is there.
      .catch(() => {
        if (room.conns.size > 0) scheduleSave(room, room.lastPrincipal)
      })
      .finally(() => {
        if (room.saving === saving) room.saving = null
      })
    room.saving = saving
  }
  const scheduleSave = (room: Room, principal: Principal | null): void => {
    if (!persist || room.stale) return
    room.lastPrincipal = principal
    if (room.firstDirtyAt === 0) room.firstDirtyAt = Date.now()
    if (room.saveTimer) clearTimeout(room.saveTimer)
    const wait = Math.max(0, Math.min(DEBOUNCE_MS, MAX_WAIT_MS - (Date.now() - room.firstDirtyAt)))
    room.saveTimer = setTimeout(() => flush(room), wait)
  }

  const reply = (conn: CollabConn, encoder: encoding.Encoder): void => {
    conn.send(encoding.toUint8Array(encoder))
  }
  const broadcast = (room: Room, data: Uint8Array, except?: CollabConn): void => {
    for (const conn of room.conns.keys()) if (conn !== except) conn.send(data)
  }

  /** Whether the stored page still has the text this room saved last. Labels and the like may differ. */
  const inStep = (room: Room, stored: CollabPageVersion): boolean =>
    room.versions.has(stored.updatedAt) || stored.content === room.persistedText

  const getRoom = (name: string, seed: () => string | CollabSeed): Room => {
    const existing = rooms.get(name)
    const initial = existing && (existing.conns.size > 0 || existing.saving) ? null : normalizeSeed(seed())
    if (existing) {
      const current = !initial || initial.updatedAt === existing.updatedAt || initial.text === existing.persistedText
      if (current && !(existing.stale && existing.conns.size === 0)) return existing
      // Nobody is in the room, and its text is out of date or could not be saved.
      discard(existing)
    }
    const { text, updatedAt } = initial ?? normalizeSeed(seed())

    const doc = new Y.Doc()
    if (text) doc.getText('content').insert(0, text)
    const awareness = new awarenessProtocol.Awareness(doc)
    awareness.setLocalState(null) // the server is not itself a participant

    const room: Room = {
      name,
      id: crypto.randomUUID(),
      doc,
      awareness,
      conns: new Map(),
      principals: new Map(),
      saveTimer: null,
      firstDirtyAt: 0,
      versions: new Set(),
      updatedAt,
      persistedText: text,
      saving: null,
      stale: false,
      closeTimer: null,
      lastPrincipal: null,
    }
    meta(room).set('room', room.id)
    if (updatedAt !== null) setVersion(room, updatedAt, text)

    // Relay document updates to every other connection, and schedule an autosave
    // when the change came from a real client (not the initial DB seed).
    doc.on('update', (update: Uint8Array, origin: unknown) => {
      const encoder = encoding.createEncoder()
      encoding.writeVarUint(encoder, MESSAGE_SYNC)
      syncProtocol.writeUpdate(encoder, update)
      broadcast(room, encoding.toUint8Array(encoder), origin as CollabConn)
      if (room.conns.has(origin as CollabConn)) {
        scheduleSave(room, room.principals.get(origin as CollabConn) ?? null)
      }
    })

    // Relay awareness changes; track which clientIDs each connection owns.
    awareness.on(
      'update',
      (changes: { added: number[]; updated: number[]; removed: number[] }, origin: unknown) => {
        const owned = room.conns.get(origin as CollabConn)
        if (owned) {
          for (const id of changes.added) owned.add(id)
          for (const id of changes.removed) owned.delete(id)
        }
        const changed = changes.added.concat(changes.updated, changes.removed)
        const encoder = encoding.createEncoder()
        encoding.writeVarUint(encoder, MESSAGE_AWARENESS)
        encoding.writeVarUint8Array(encoder, awarenessProtocol.encodeAwarenessUpdate(awareness, changed))
        broadcast(room, encoding.toUint8Array(encoder))
      },
    )

    rooms.set(name, room)
    return room
  }

  return {
    open(name, conn, seed, principal = null, roomId = null) {
      if (roomId && rooms.get(name)?.id !== roomId) return false
      const room = getRoom(name, seed)
      if (roomId && room.id !== roomId) {
        discard(room) // just created to replace the outdated one, and nobody is in it
        return false
      }
      if (room.closeTimer) clearTimeout(room.closeTimer)
      room.closeTimer = null
      room.conns.set(conn, new Set())
      if (principal) room.principals.set(conn, principal)

      // 1) Kick off sync: send our state vector (SyncStep1).
      const syncEncoder = encoding.createEncoder()
      encoding.writeVarUint(syncEncoder, MESSAGE_SYNC)
      syncProtocol.writeSyncStep1(syncEncoder, room.doc)
      reply(conn, syncEncoder)

      // 2) Send current awareness states so the newcomer sees existing cursors.
      const states = room.awareness.getStates()
      if (states.size > 0) {
        const awEncoder = encoding.createEncoder()
        encoding.writeVarUint(awEncoder, MESSAGE_AWARENESS)
        encoding.writeVarUint8Array(
          awEncoder,
          awarenessProtocol.encodeAwarenessUpdate(room.awareness, Array.from(states.keys())),
        )
        reply(conn, awEncoder)
      }
      return true
    },

    message(name, conn, data) {
      const room = rooms.get(name)
      if (!room) return
      const decoder = decoding.createDecoder(data)
      const messageType = decoding.readVarUint(decoder)
      if (messageType === MESSAGE_SYNC) {
        const encoder = encoding.createEncoder()
        encoding.writeVarUint(encoder, MESSAGE_SYNC)
        // origin = conn so our doc.on('update') won't echo back to the sender.
        syncProtocol.readSyncMessage(decoder, encoder, room.doc, conn)
        if (encoding.length(encoder) > 1) reply(conn, encoder)
      } else if (messageType === MESSAGE_AWARENESS) {
        awarenessProtocol.applyAwarenessUpdate(room.awareness, decoding.readVarUint8Array(decoder), conn)
      }
    },

    close(name, conn) {
      const room = rooms.get(name)
      if (!room) return
      const owned = room.conns.get(conn)
      room.conns.delete(conn)
      room.principals.delete(conn)
      if (owned && owned.size > 0) {
        awarenessProtocol.removeAwarenessStates(room.awareness, Array.from(owned), null)
      }
      if (room.conns.size > 0) return
      flush(room) // final persist of the session; the room then waits for its clients to come back
      const leave = (): void => {
        if (room.conns.size === 0) discard(room)
      }
      if (room.stale || GRACE_MS <= 0) {
        if (room.saving) void room.saving.then(leave)
        else leave()
        return
      }
      room.closeTimer = setTimeout(leave, GRACE_MS)
      unrefTimer(room.closeTimer)
    },

    baseVersion(current, expectedUpdatedAt, session) {
      const room = rooms.get(current.path)
      if (room?.id !== session || !room || room.stale || expectedUpdatedAt === null) return expectedUpdatedAt
      return room.versions.has(expectedUpdatedAt) && inStep(room, current) ? current.updatedAt : expectedUpdatedAt
    },

    saved(page, previous, session, principal) {
      const room = rooms.get(page.path)
      if (room?.id !== session || !room || room.stale || !inStep(room, previous)) return
      setVersion(room, page.updatedAt, page.content)
      // Someone else's newest edits may not have been in the saved text yet.
      if (room.doc.getText('content').toString() !== page.content) scheduleSave(room, principal)
    },

    text(name) {
      const room = rooms.get(name)
      return room ? room.doc.getText('content').toString() : null
    },
    roomCount() {
      return rooms.size
    },
  }
}
