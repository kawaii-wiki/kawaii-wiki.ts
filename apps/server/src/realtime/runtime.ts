import type { Principal } from '@kawaii-wiki/core'
import type { DB } from '../db/client.ts'
import type { RealtimeEnv } from '../env.ts'
import { createDbEventBus, createEventBus, type EventBus } from './bus.ts'
import { createPresence, dedupeViewers, type ViewerMode } from './presence.ts'
import { createCollabHub, type CollabConn, type CollabOptions, type CollabSeed } from './collab.ts'

export const createRealtimeBus = (db: DB, env: RealtimeEnv): EventBus =>
  env.eventBus === 'db'
    ? createDbEventBus(db, {
        sourceId: env.instanceId,
        pollIntervalMs: env.pollIntervalMs,
      })
    : createEventBus()

export interface PresenceSocket {
  send(data: string): unknown
  close(code: number, reason: string): unknown
}

export const createPresenceRuntime = () => {
  const presence = createPresence()
  const sockets = new Map<string, PresenceSocket>()
  const readers = new Map<string, { readonly path: string; readonly principal: Principal | null }>()

  const broadcast = (path: string): void => {
    const viewers = presence.list(path)
    const message = JSON.stringify({ type: 'presence', path, viewers: dedupeViewers(viewers) })
    for (const viewer of viewers) sockets.get(viewer.id)?.send(message)
  }

  const leave = (id: string): void => {
    sockets.delete(id)
    readers.delete(id)
    const path = presence.leave(id)
    if (path) broadcast(path)
  }

  return {
    open(
      id: string,
      socket: PresenceSocket,
      path: string,
      identity: { name?: string; mode?: ViewerMode },
      principal: Principal | null = null,
    ): void {
      sockets.set(id, socket)
      readers.set(id, { path, principal })
      presence.join(path, id, {
        userId: principal?.id ?? null,
        name: (identity.name ?? '').trim() || 'Anonymous',
        mode: identity.mode ?? 'viewing',
      })
      broadcast(path)
    },
    close: leave,
    /** Send away whoever may not read the page any more. */
    async recheck(canRead: (principal: Principal | null, path: string) => Promise<boolean>): Promise<void> {
      await Promise.all([...readers].map(async ([id, { principal, path }]) => {
        if (await canRead(principal, path)) return
        const socket = sockets.get(id)
        leave(id)
        socket?.close(1008, 'Read access required')
      }))
    },
  }
}

const toBytes = (message: unknown): Uint8Array | null => {
  if (message instanceof Uint8Array) return message
  if (message instanceof ArrayBuffer) return new Uint8Array(message)
  if (ArrayBuffer.isView(message)) {
    const view = message as ArrayBufferView
    return new Uint8Array(view.buffer, view.byteOffset, view.byteLength)
  }
  return null
}

/** Enough for the handshake. The sender is not known yet, so do not keep more. */
const MAX_EARLY_MESSAGES = 8
const MAX_EARLY_MESSAGE_BYTES = 64 * 1024

export const createCollabRuntime = (options: CollabOptions = {}) => {
  const hub = createCollabHub(options)
  const conns = new Map<string, { room: string; conn: CollabConn; principal: Principal; refuse: () => void }>()
  const connecting = new Map<string, Uint8Array[]>()

  const close = (id: string): void => {
    connecting.delete(id)
    const entry = conns.get(id)
    if (!entry) return
    hub.close(entry.room, entry.conn)
    conns.delete(id)
  }

  return {
    /**
     * Call when the socket opens, before checking who it is. The client starts
     * its handshake at once, and never repeats it.
     */
    connecting(id: string): void {
      connecting.set(id, [])
    },
    /** Resolves to false when `roomId` names a room that no longer exists. */
    async open(
      id: string,
      room: string,
      send: (data: Uint8Array) => unknown,
      readPage: () => Promise<CollabSeed>,
      principal: Principal,
      roomId?: string | null,
      /** Closes the socket when `recheck` finds that this person may not edit any more. */
      refuse: () => void = () => undefined,
    ): Promise<boolean> {
      const page = await hub.prepare(room, readPage, roomId)
      const early = connecting.get(id)
      if (!early) return true // the socket closed in the meantime
      connecting.delete(id)
      const conn: CollabConn = { send: (data) => void send(data) }
      if (!hub.open(room, conn, () => page, principal, roomId)) return false
      conns.set(id, { room, conn, principal, refuse })
      for (const bytes of early) hub.message(room, conn, bytes)
      return true
    },
    message(id: string, message: unknown): void {
      const entry = conns.get(id)
      const early = connecting.get(id)
      const bytes = entry || early ? toBytes(message) : null
      if (!bytes) return
      if (entry) hub.message(entry.room, entry.conn, bytes)
      else if (early && early.length < MAX_EARLY_MESSAGES && bytes.length <= MAX_EARLY_MESSAGE_BYTES) early.push(new Uint8Array(bytes))
    },
    close,
    /** Ask again who may edit. `renew` gives the principal of now, or null when they may not. */
    async recheck(renew: (principal: Principal, room: string) => Promise<Principal | null>): Promise<void> {
      await Promise.all([...conns].map(async ([id, entry]) => {
        const principal = await renew(entry.principal, entry.room)
        if (conns.get(id) !== entry) return
        if (principal) {
          entry.principal = principal
          hub.renew(entry.room, entry.conn, principal)
          return
        }
        close(id)
        entry.refuse()
      }))
    },
    baseVersion: hub.baseVersion,
    saved: hub.saved,
    stop: hub.stop,
  }
}
