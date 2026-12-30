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
 * With `sharing`, the room is one session in the database that every server
 * process can join: each has its own copy of the doc, and `collab-exchange.ts`
 * carries the changes. Every process saves the edits of its own clients, so
 * saves can collide. A save therefore announces the text it is about to write.
 * Whoever finds the page changed can tell the session's own save, which it
 * builds on, from a change by someone outside.
 *
 * The doc's `meta` map tells clients which room they are in (`room`), which page
 * version contains their edits (`updatedAt`), and whether someone changed the
 * page outside the room (`stale`), after which nothing is autosaved.
 *
 * Ported in spirit from y-websocket's `setupWSConnection`, adapted to a small
 * transport-agnostic hub we can unit-/headless-test.
 */
import { createHash } from 'node:crypto'
import * as Y from 'yjs'
import * as syncProtocol from 'y-protocols/sync'
import * as awarenessProtocol from 'y-protocols/awareness'
import * as encoding from 'lib0/encoding'
import * as decoding from 'lib0/decoding'
import type { Principal } from '@kawaii-wiki/core'
import type { CollabChange, CollabSessionRecord } from '../repositories/collab.ts'
import { unrefTimer } from '../utils/timers.ts'
import { createCollabExchange, fromBase64, type CollabSharing, type SharedSession } from './collab-exchange.ts'

const MESSAGE_SYNC = 0
const MESSAGE_AWARENESS = 1

/** Marks changes that came from another server process. */
const REMOTE = Symbol('remote')
/** Clients renew their presence more often than this, so an older one is of someone who left. */
const AWARENESS_MAX_AGE_MS = 30_000
/** How often to redo a save at once when another member's save was first. */
const SAVE_ATTEMPTS = 3
const JOIN_ATTEMPTS = 5

export interface CollabConn {
  send(data: Uint8Array): void
}

interface Room extends SharedSession {
  readonly name: string
  readonly doc: Y.Doc
  readonly conns: Map<CollabConn, Set<number>> // conn → awareness clientIDs it controls
  readonly principals: Map<CollabConn, Principal>
  saveTimer: ReturnType<typeof setTimeout> | null
  firstDirtyAt: number
  /** Clients of this process changed the text since it was last saved here. */
  dirty: boolean
  /** Who made those changes. A save names all of them, not only the last one. */
  editors: Map<string, Principal>
  /** Page versions written by this room. Work based on any of them is part of the shared text. */
  readonly versions: Set<number>
  updatedAt: number | null
  /** Hash of the text in the newest of `versions`. */
  savedHash: string
  /** Hashes of texts that members are saving, or tried to. */
  readonly announced: string[]
  saving: Promise<void> | null
  closeTimer: ReturnType<typeof setTimeout> | null
  lastPrincipal: Principal | null
}

export interface CollabSeed {
  readonly text: string
  readonly updatedAt: number | null
}

export interface CollabPageVersion {
  readonly path: string
  readonly content: string
  readonly updatedAt: number
}

/** The page is no longer at the expected version. `stored` is what it is now, if it still exists. */
export interface CollabConflict {
  readonly stored: Pick<CollabPageVersion, 'content' | 'updatedAt'> | null
}

/** The new page version, a conflict, or nothing when nothing was saved. */
export type CollabPersistResult = number | CollabConflict | null | void

export interface CollabOptions {
  /** Called (debounced) with the latest text so it can be persisted. */
  persist?: (
    room: string,
    text: string,
    expectedUpdatedAt: number | null,
    principal: Principal | null,
    /** Everyone whose changes are in `text` and were not saved before. */
    editors: readonly Principal[],
  ) => CollabPersistResult | Promise<CollabPersistResult>
  /** Share rooms with the other server processes on the same database. */
  sharing?: CollabSharing | null
  /** Idle delay before saving (ms). */
  debounceMs?: number
  /** Hard cap on how long unsaved edits can sit (ms). */
  maxWaitMs?: number
  /** How long an empty room waits for its clients to come back (ms). */
  graceMs?: number
}

export interface CollabHub {
  /**
   * Get the page's room ready to be joined, and return the page. With sharing, call it
   * before `open`: the room may have to be loaded from the database.
   */
  prepare(roomName: string, readPage: () => Promise<CollabSeed>, roomId?: string | null): Promise<CollabSeed>
  /** Join a room. Returns false when `roomId` names a room that no longer exists. */
  open(
    roomName: string,
    conn: CollabConn,
    seed: () => string | CollabSeed,
    principal?: Principal | null,
    roomId?: string | null,
  ): boolean
  message(roomName: string, conn: CollabConn, data: Uint8Array): void
  /** The person behind a connection has other rights now. */
  renew(roomName: string, conn: CollabConn, principal: Principal): void
  /** Edits that are not saved yet are saved by somebody who is still there, if there is anybody. */
  close(roomName: string, conn: CollabConn): void
  /**
   * The version a manual save of `content` should be checked against. An editor
   * that is in sync with room `session` has every autosave in its text already,
   * so those are not conflicts.
   */
  baseVersion(
    current: CollabPageVersion,
    expectedUpdatedAt: number | null,
    session?: string,
    content?: string,
  ): Promise<number | null>
  /** Tell room `session` that one of its editors saved `page` on top of `previous`. */
  saved(page: CollabPageVersion, previous: CollabPageVersion, session: string | undefined, principal: Principal | null): void
  /** Current text of a room (for tests/diagnostics), or null if no such room. */
  text(roomName: string): string | null
  roomCount(): number
  /** Stop background work. Mostly used by tests. */
  stop(): void
}

const hashOf = (text: string): string => createHash('sha256').update(text).digest('hex')

export const createCollabHub = (options: CollabOptions = {}): CollabHub => {
  const rooms = new Map<string, Room>()
  const persist = options.persist
  const sharing = options.sharing ?? null
  const DEBOUNCE_MS = options.debounceMs ?? 1500
  const MAX_WAIT_MS = options.maxWaitMs ?? 8000
  const GRACE_MS = options.graceMs ?? 120_000

  const normalizeSeed = (seed: string | CollabSeed): CollabSeed =>
    typeof seed === 'string' ? { text: seed, updatedAt: null } : seed

  const meta = (room: Room): Y.Map<unknown> => room.doc.getMap('meta')
  const textOf = (room: Room): string => room.doc.getText('content').toString()
  const isStale = (room: Room): boolean => meta(room).get('stale') === true
  const markStale = (room: Room): void => { meta(room).set('stale', true) }

  /** Whether the stored page is this room's work. Labels and the like may differ. */
  const isOwn = (room: Room, stored: { readonly updatedAt: number | null; readonly text: string }): boolean => {
    if (stored.updatedAt === room.updatedAt || (stored.updatedAt !== null && room.versions.has(stored.updatedAt))) return true
    const hash = hashOf(stored.text)
    return hash === room.savedHash || room.announced.includes(hash)
  }

  const recordVersion = (room: Room, updatedAt: number, hash: string): void => {
    const index = room.announced.indexOf(hash)
    if (index >= 0) room.announced.splice(index, 1)
    room.versions.add(updatedAt)
    if (room.updatedAt !== null && updatedAt < room.updatedAt) return
    room.updatedAt = updatedAt
    room.savedHash = hash
  }

  const setVersion = (room: Room, updatedAt: number, text: string): void => {
    const hash = hashOf(text)
    recordVersion(room, updatedAt, hash)
    meta(room).set('updatedAt', updatedAt)
    if (sharing) room.outgoing.push({ kind: 'saved', data: JSON.stringify({ updatedAt, hash }) })
  }

  const discard = (room: Room): void => {
    if (room.closeTimer) clearTimeout(room.closeTimer)
    if (room.saveTimer) clearTimeout(room.saveTimer)
    room.doc.destroy()
    if (rooms.get(room.name) === room) rooms.delete(room.name)
  }

  const applyChange = (room: Room, { kind, data, createdAt }: CollabChange): void => {
    if (kind === 'update') Y.applyUpdate(room.doc, fromBase64(data), REMOTE)
    else if (kind === 'awareness') {
      if (Date.now() - createdAt < AWARENESS_MAX_AGE_MS) awarenessProtocol.applyAwarenessUpdate(room.awareness, fromBase64(data), REMOTE)
    } else if (kind === 'saving') room.announced.push(data)
    else {
      const { updatedAt, hash } = JSON.parse(data) as { updatedAt: number; hash: string }
      recordVersion(room, updatedAt, hash)
    }
  }

  const exchange = sharing && createCollabExchange<Room>(sharing, {
    all: () => [...rooms.values()],
    inUse: () => [...rooms.values()].filter((room) => room.conns.size > 0),
    apply: applyChange,
    ended: markStale,
  })

  /** Let the other processes know that the page may turn up with this text. Also fetches what they did. */
  const announceSave = async (room: Room, text: string): Promise<void> => {
    const hash = hashOf(text)
    room.announced.push(hash)
    if (!exchange) return
    room.outgoing.push({ kind: 'saving', data: hash })
    await exchange.sync()
  }

  /** Returns false when it should be tried again on top of another member's save. */
  const trySave = async (room: Room): Promise<boolean> => {
    const text = textOf(room)
    const expected = room.updatedAt
    const { editors } = room
    if (!persist || isStale(room) || (!room.dirty && !editors.size && hashOf(text) === room.savedHash)) return true
    room.dirty = false
    room.editors = new Map()
    const keepUnsaved = (): void => {
      room.dirty = true
      room.editors = new Map([...editors, ...room.editors])
    }
    try {
      await announceSave(room, text)
      const result = await persist(room.name, text, expected, room.lastPrincipal, [...editors.values()])
      if (typeof result === 'number') setVersion(room, result, text)
      if (typeof result === 'number' || !result) return true
      await exchange?.sync()
      const { stored } = result
      keepUnsaved()
      if (!stored || !isOwn(room, { updatedAt: stored.updatedAt, text: stored.content })) {
        markStale(room)
        return true
      }
      recordVersion(room, stored.updatedAt, hashOf(stored.content))
      return false
    } catch (error) {
      keepUnsaved()
      throw error
    }
  }

  const save = async (room: Room): Promise<void> => {
    for (let attempt = 0; attempt < SAVE_ATTEMPTS; attempt += 1) if (await trySave(room)) return
    scheduleSave(room, room.lastPrincipal)
  }

  /** Persist pending edits. Saves of one room run one after another. */
  const flush = (room: Room): void => {
    if (room.saveTimer) {
      clearTimeout(room.saveTimer)
      room.saveTimer = null
    }
    if (room.firstDirtyAt === 0 || isStale(room)) return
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
    if (!persist || isStale(room)) return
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

  /** A room with an empty document. It is not open to anyone until it is in `rooms`. */
  const createRoom = (name: string, id: string): Room => {
    const doc = new Y.Doc()
    const awareness = new awarenessProtocol.Awareness(doc)
    awareness.setLocalState(null) // the server is not itself a participant

    const room: Room = {
      name,
      id,
      doc,
      awareness,
      conns: new Map(),
      principals: new Map(),
      outgoing: [],
      movedCursors: new Set(),
      cursor: 0,
      seen: new Set(),
      saveTimer: null,
      firstDirtyAt: 0,
      dirty: false,
      editors: new Map(),
      versions: new Set(),
      updatedAt: null,
      savedHash: hashOf(''),
      announced: [],
      saving: null,
      closeTimer: null,
      lastPrincipal: null,
    }

    // Relay document updates to every other connection, and schedule an autosave
    // when the change came from a real client (not the initial DB seed).
    doc.on('update', (update: Uint8Array, origin: unknown) => {
      const encoder = encoding.createEncoder()
      encoding.writeVarUint(encoder, MESSAGE_SYNC)
      syncProtocol.writeUpdate(encoder, update)
      broadcast(room, encoding.toUint8Array(encoder), origin as CollabConn)
      if (sharing && origin !== REMOTE) room.outgoing.push({ kind: 'update', update })
      if (room.conns.has(origin as CollabConn)) {
        const editor = room.principals.get(origin as CollabConn) ?? null
        room.dirty = true
        if (editor) room.editors.set(editor.id, editor)
        scheduleSave(room, editor)
      }
    })

    // Relay awareness changes; track which clientIDs each connection owns.
    awareness.on(
      'update',
      (changes: { added: number[]; updated: number[]; removed: number[] }, origin: unknown) => {
        const present = changes.added.concat(changes.updated)
        const owned = room.conns.get(origin as CollabConn)
        if (owned) {
          for (const id of present) owned.add(id)
          for (const id of changes.removed) owned.delete(id)
        }
        const changed = present.concat(changes.removed)
        // Every process notices by itself when a client falls silent.
        if (sharing && origin !== REMOTE && origin !== 'timeout') for (const id of changed) room.movedCursors.add(id)
        const encoder = encoding.createEncoder()
        encoding.writeVarUint(encoder, MESSAGE_AWARENESS)
        encoding.writeVarUint8Array(encoder, awarenessProtocol.encodeAwarenessUpdate(awareness, changed))
        broadcast(room, encoding.toUint8Array(encoder))
      },
    )
    return room
  }

  const seedRoom = (name: string, { text, updatedAt }: CollabSeed): Room => {
    const room = createRoom(name, crypto.randomUUID())
    if (text) room.doc.getText('content').insert(0, text)
    meta(room).set('room', room.id)
    if (updatedAt === null) room.savedHash = hashOf(text)
    else setVersion(room, updatedAt, text)
    return room
  }

  const getRoom = (name: string, seed: () => string | CollabSeed): Room => {
    const existing = rooms.get(name)
    const initial = existing && (existing.conns.size > 0 || existing.saving) ? null : normalizeSeed(seed())
    if (existing) {
      if ((!initial || isOwn(existing, initial)) && !(isStale(existing) && existing.conns.size === 0)) return existing
      // Nobody is in the room, and its text is out of date or could not be saved.
      discard(existing)
    }
    const room = seedRoom(name, initial ?? normalizeSeed(seed()))
    rooms.set(name, room)
    return room
  }

  const waitForClients = (room: Room): void => {
    if (room.closeTimer) clearTimeout(room.closeTimer)
    room.closeTimer = setTimeout(() => {
      if (room.conns.size === 0) discard(room)
    }, GRACE_MS)
    unrefTimer(room.closeTimer)
  }

  /** Make a shared session this process's room for the page. */
  const enter = (room: Room): void => {
    const existing = rooms.get(room.name)
    if (existing && existing !== room) {
      markStale(existing) // tells the clients that are still in it, if any
      discard(existing)
    }
    rooms.set(room.name, room)
    if (room.conns.size === 0) waitForClients(room)
  }

  const restoreRoom = (name: string, stored: CollabSessionRecord): Room => {
    const local = rooms.get(name)
    const room = local?.id === stored.sessionId ? local : createRoom(name, stored.sessionId)
    exchange?.receive(room, stored.changes, applyChange)
    return room
  }

  const turns = new Map<string, Promise<unknown>>()
  /** Run work on one page's session at a time, so that this process never has two rooms for it. */
  const inTurn = <T>(name: string, work: () => Promise<T>): Promise<T> => {
    const turn = (turns.get(name) ?? Promise.resolve()).then(work, work)
    turns.set(name, turn)
    const done = (): void => { if (turns.get(name) === turn) turns.delete(name) }
    turn.then(done, done)
    return turn
  }

  const prepareShared = async (
    { store }: CollabSharing,
    name: string,
    readPage: () => Promise<CollabSeed>,
    roomId: string | null,
  ): Promise<CollabSeed> => {
    let changedOutside: number | null = null
    for (let attempt = 0; attempt < JOIN_ATTEMPTS; attempt += 1) {
      const page = await readPage()
      if ((rooms.get(name)?.conns.size ?? 0) > 0) return page
      const stored = await store.load(name)
      if (stored) {
        const room = restoreRoom(name, stored)
        if (!isStale(room) && isOwn(room, page)) {
          enter(room)
          return page
        }
        if (!isStale(room) && changedOutside !== page.updatedAt) {
          // Or the session started from a newer page than the one we read. Look again to be sure.
          changedOutside = page.updatedAt
          if (rooms.get(name) !== room) room.doc.destroy()
          continue
        }
        discard(room)
      }
      if (roomId) return page // that session is over, and `open` says so
      const room = seedRoom(name, page)
      if (await store.create(name, room.id, exchange?.take(room) ?? [], stored?.sessionId ?? null)) {
        enter(room)
        return page
      }
      room.doc.destroy() // another process was first
    }
    throw new Error(`Could not join the editing session of "${name}"`)
  }

  /** The room of a session that may have its clients on other processes only. */
  const findSession = async (name: string, id: string): Promise<Room | null> => {
    if (sharing && rooms.get(name)?.id !== id) {
      await inTurn(name, async () => {
        const stored = await sharing.store.load(name)
        if (stored?.sessionId === id) enter(restoreRoom(name, stored))
      })
    }
    const room = rooms.get(name)
    return room?.id === id ? room : null
  }

  /** Edits can be left unsaved when a server stops. Save them if nobody else does. */
  const rescueUnsaved = (room: Room, principal: Principal | null): void => {
    const { updatedAt } = room
    if (!persist || hashOf(textOf(room)) === room.savedHash) return
    unrefTimer(setTimeout(() => {
      if (room.conns.size > 0 && room.updatedAt === updatedAt) scheduleSave(room, room.lastPrincipal ?? principal)
    }, 2 * MAX_WAIT_MS))
  }

  return {
    prepare(name, readPage, roomId = null) {
      return sharing ? inTurn(name, () => prepareShared(sharing, name, readPage, roomId)) : readPage()
    },

    open(name, conn, seed, principal = null, roomId = null) {
      if (roomId && rooms.get(name)?.id !== roomId) return false
      const room = sharing ? rooms.get(name) : getRoom(name, seed)
      if (!room) return false
      if (roomId && room.id !== roomId) {
        discard(room) // just created to replace the outdated one, and nobody is in it
        return false
      }
      if (room.closeTimer) clearTimeout(room.closeTimer)
      room.closeTimer = null
      if (room.conns.size === 0) rescueUnsaved(room, principal)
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
      if (!room?.conns.has(conn)) return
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

    renew(name, conn, principal) {
      const room = rooms.get(name)
      if (!room?.conns.has(conn)) return
      room.principals.set(conn, principal)
      if (room.lastPrincipal?.id === principal.id) room.lastPrincipal = principal
    },

    close(name, conn) {
      const room = rooms.get(name)
      if (!room?.conns.has(conn)) return
      const owned = room.conns.get(conn)
      const leaving = room.principals.get(conn)
      room.conns.delete(conn)
      room.principals.delete(conn)
      const [successor] = room.principals.values()
      if (successor && room.lastPrincipal?.id === leaving?.id) room.lastPrincipal = successor
      if (owned && owned.size > 0) {
        awarenessProtocol.removeAwarenessStates(room.awareness, Array.from(owned), null)
      }
      if (room.conns.size > 0) return
      flush(room) // final persist of the session; the room then waits for its clients to come back
      if (!isStale(room) && GRACE_MS > 0) {
        waitForClients(room)
        return
      }
      const leave = (): void => {
        if (room.conns.size === 0) discard(room)
      }
      if (room.saving) void room.saving.then(leave)
      else leave()
    },

    async baseVersion(current, expectedUpdatedAt, session, content) {
      const room = session && expectedUpdatedAt !== null ? await findSession(current.path, session) : null
      if (!room || expectedUpdatedAt === null || isStale(room)) return expectedUpdatedAt
      if (content === undefined) await exchange?.sync()
      else await announceSave(room, content)
      return room.versions.has(expectedUpdatedAt) && isOwn(room, { updatedAt: current.updatedAt, text: current.content })
        ? current.updatedAt
        : expectedUpdatedAt
    },

    saved(page, previous, session, principal) {
      const room = rooms.get(page.path)
      if (!session || room?.id !== session || isStale(room)) return
      if (!isOwn(room, { updatedAt: previous.updatedAt, text: previous.content })) return
      setVersion(room, page.updatedAt, page.content)
      // Someone else's newest edits may not have been in the saved text yet, or not even here.
      if (textOf(room) === page.content) {
        room.dirty = false
        if (principal) room.editors.delete(principal.id) // the revision names them
      }
      if (sharing || room.dirty || room.editors.size || textOf(room) !== page.content) scheduleSave(room, principal)
    },

    text(name) {
      const room = rooms.get(name)
      return room ? textOf(room) : null
    },
    roomCount() {
      return rooms.size
    },
    stop() {
      exchange?.close()
      for (const room of rooms.values()) discard(room)
    },
  }
}
