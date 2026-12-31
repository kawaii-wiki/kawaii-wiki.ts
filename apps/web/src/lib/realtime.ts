/**
 * Realtime client — subscribes to the server's SSE stream (`/api/events`) and
 * fans its events out to in-app listeners. Reconnects mint fresh
 * realtime tickets, so consumed one-time ticket URLs are never retried.
 */
import { Api, getToken } from './api'
import { API_BASE_URL } from './url'
import { readonly, ref } from 'vue'

export interface WikiEvent {
  type: 'page:changed'
  action: 'created' | 'updated' | 'moved' | 'deleted'
  path: string
  from?: string
}

/** A Base changed, or only one of its rows. */
export interface BaseEvent {
  type: 'base:changed'
  base: string
  row?: string
}

type Listener = (event: WikiEvent) => void

const listeners = new Set<Listener>()
const accessListeners = new Set<() => void>()
const baseListeners = new Set<(event: BaseEvent) => void>()
export type RealtimeStatus = 'connecting' | 'connected' | 'reconnecting' | 'offline'
const status = ref<RealtimeStatus>(typeof navigator !== 'undefined' && navigator.onLine === false ? 'offline' : 'connecting')
export const realtimeStatus = readonly(status)
let source: EventSource | null = null
let opening = false
let reconnectTimer: ReturnType<typeof setTimeout> | null = null
/** The page has been left. It may be kept in the back/forward cache, where it must hold no stream. */
let left = false

const clearReconnect = (): void => {
  if (!reconnectTimer) return
  clearTimeout(reconnectTimer)
  reconnectTimer = null
}

const scheduleReconnect = (): void => {
  if (reconnectTimer || left) return
  status.value = typeof navigator !== 'undefined' && navigator.onLine === false ? 'offline' : 'reconnecting'
  reconnectTimer = setTimeout(() => {
    reconnectTimer = null
    void openRealtime()
  }, 2000)
}

export function connectRealtime(): void {
  if (source || opening || left) return
  clearReconnect()
  status.value = 'connecting'
  void openRealtime()
}

const realtimeUrl = async (): Promise<string | null> => {
  const token = getToken()
  const url = new URL('/api/events', API_BASE_URL)
  if (!token) return url.toString()
  try {
    const ticket = await Api.realtimeTicket()
    url.searchParams.set('ticket', ticket.ticket)
    return url.toString()
  } catch {
    return null
  }
}

/** Every open browser hears of a change of access at once, so they do not all ask at once. */
const ACCESS_CHANGE_SPREAD_MS = 2_000
let accessTimer: ReturnType<typeof setTimeout> | null = null

const announceAccessChange = (): void => {
  if (accessTimer) return
  accessTimer = setTimeout(() => {
    accessTimer = null
    for (const listener of accessListeners) listener()
  }, Math.random() * ACCESS_CHANGE_SPREAD_MS)
}

const openRealtime = async (): Promise<void> => {
  if (source || opening || left) return
  opening = true
  const url = await realtimeUrl()
  opening = false
  if (left) return
  if (!url) {
    scheduleReconnect()
    return
  }
  if (source) return
  const next = new EventSource(url)
  source = next
  next.onopen = () => {
    if (source === next) status.value = 'connected'
  }
  next.onmessage = (msg) => {
    try {
      const event = JSON.parse(msg.data) as WikiEvent | BaseEvent | { type: 'access:changed' }
      if (event?.type === 'page:changed') {
        for (const listener of listeners) listener(event)
      } else if (event?.type === 'access:changed') {
        announceAccessChange()
      } else if (event?.type === 'base:changed') {
        for (const listener of baseListeners) listener(event)
      }
    } catch {
      /* ignore malformed frames */
    }
  }
  next.onerror = () => {
    if (source !== next) return
    next.close()
    source = null
    scheduleReconnect()
  }
}

if (typeof window !== 'undefined') {
  window.addEventListener('offline', () => {
    status.value = 'offline'
  })
  window.addEventListener('online', () => {
    if (!source) {
      clearReconnect()
      status.value = 'connecting'
      void openRealtime()
    }
  })
  // A stream holds one of the few connections a browser keeps per server. A page
  // left for another one and kept whole would hold it on, and after a handful of
  // pages nothing else from the wiki would load.
  window.addEventListener('pagehide', () => {
    left = true
    clearReconnect()
    source?.close()
    source = null
  })
  window.addEventListener('pageshow', (event) => {
    if (!left) return
    left = false
    status.value = 'connecting'
    void openRealtime()
    // Nothing was heard while the page was away, so what it shows may be old.
    if (event.persisted) announceAccessChange()
  })
}

export function onWikiEvent(listener: Listener): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

/** Somebody changed who can read or edit what. It does not say what changed. */
export function onAccessChange(listener: () => void): () => void {
  accessListeners.add(listener)
  return () => {
    accessListeners.delete(listener)
  }
}

export function onBaseEvent(listener: (event: BaseEvent) => void): () => void {
  baseListeners.add(listener)
  return () => {
    baseListeners.delete(listener)
  }
}
