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
}

export const createPresenceRuntime = () => {
  const presence = createPresence()
  const sockets = new Map<string, PresenceSocket>()

  const broadcast = (path: string): void => {
    const viewers = presence.list(path)
    const message = JSON.stringify({ type: 'presence', path, viewers: dedupeViewers(viewers) })
    for (const viewer of viewers) sockets.get(viewer.id)?.send(message)
  }

  return {
    open(
      id: string,
      socket: PresenceSocket,
      path: string,
      identity: { name?: string; userId?: string; mode?: ViewerMode },
    ): void {
      sockets.set(id, socket)
      presence.join(path, id, {
        userId: identity.userId ?? null,
        name: (identity.name ?? '').trim() || 'Anonymous',
        mode: identity.mode ?? 'viewing',
      })
      broadcast(path)
    },
    close(id: string): void {
      sockets.delete(id)
      const path = presence.leave(id)
      if (path) broadcast(path)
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
  const conns = new Map<string, { room: string; conn: CollabConn; principal: Principal }>()
  const connecting = new Map<string, Uint8Array[]>()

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
    ): Promise<boolean> {
      const page = await hub.prepare(room, readPage, roomId)
      const early = connecting.get(id)
      if (!early) return true // the socket closed in the meantime
      connecting.delete(id)
      const conn: CollabConn = { send: (data) => void send(data) }
      if (!hub.open(room, conn, () => page, principal, roomId)) return false
      conns.set(id, { room, conn, principal })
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
    close(id: string): void {
      connecting.delete(id)
      const entry = conns.get(id)
      if (!entry) return
      hub.close(entry.room, entry.conn)
      conns.delete(id)
    },
    baseVersion: hub.baseVersion,
    saved: hub.saved,
    stop: hub.stop,
  }
}
