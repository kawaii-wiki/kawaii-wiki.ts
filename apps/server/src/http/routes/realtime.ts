import { t } from 'elysia'
import { type Principal, can, offersSyncedBlocks, unauthorized } from '@kawaii-wiki/core'
import type { Services } from '../../services/index.ts'
import { isPublished } from '../../services/page-access.ts'
import type { BaseEvent, EventBus, PageEvent, WikiEvent } from '../../realtime/bus.ts'
import { createCollabRuntime, createPresenceRuntime } from '../../realtime/runtime.ts'
import type { CollabSeed } from '../../realtime/collab.ts'
import { HttpError, unwrap } from '../errors.ts'
import { requireHttpPermission } from '../permissions.ts'
import type { BaseApp } from '../base.ts'

export interface RealtimeRoutesContext {
  readonly services: Services
  readonly bus: EventBus
  readonly presenceRuntime: ReturnType<typeof createPresenceRuntime>
  readonly collab: ReturnType<typeof createCollabRuntime>
  readonly mintRealtimeTicket: (principal: Principal | null) => Promise<{ ticket: string; expiresAt: number }>
  readonly consumeRealtimeTicket: (ticket: string | null | undefined) => Promise<Principal | null>
  /** The same person or key with the rights of now, or null when the account is deactivated or the session has ended. */
  readonly renewPrincipal: (principal: Principal) => Promise<Principal | null>
}

/** y-websocket reconnects after other codes, but not after 44xx. */
export const COLLAB_REFUSED = 4403
export const COLLAB_ROOM_GONE = 4409

/** The event as this principal may see it, or null when it would reveal a hidden page. */
const visibleEvent = async (services: Services, principal: Principal, event: PageEvent | BaseEvent): Promise<PageEvent | BaseEvent | null> => {
  // An event about a hidden row would tell that the row exists.
  if (event.type === 'base:changed') return await services.bases.canSee(principal, event.base, event.row) ? event : null
  const page = await services.pages.findAny(event.path)
  const known = page
    ? await services.pageAccess.canKnow(principal, page)
    : await services.pageAccess.canReadPath(principal, event.path)
  const fromReadable = Boolean(event.from) && await services.pageAccess.canReadPath(principal, event.from)
  if (known) return event.from && !fromReadable ? { type: event.type, action: 'created', path: event.path } : event
  // Moved out of sight: to this reader, the page at the old path is gone.
  return event.action === 'moved' && event.from && fromReadable && (!page || isPublished(page))
    ? { type: event.type, action: 'deleted', path: event.from }
    : null
}

export const createRealtimeRoutes = ({
  services,
  bus,
  presenceRuntime,
  collab,
  mintRealtimeTicket,
  consumeRealtimeTicket,
  renewPrincipal,
}: RealtimeRoutesContext) => {
  const canRead = async (principal: Principal | null, path: string): Promise<boolean> => {
    const page = await services.pages.findAny(path)
    return page
      ? await services.pageAccess.canSee(principal, page)
      : await services.pageAccess.canReadPath(principal, path)
  }

  // The page is found by many spellings of its path, and the rules know only one.
  // So a room is the path as the page has it, and nothing else. A page that offers a
  // synced block has no room: a shared session saves what is typed, half typed too.
  const canEdit = async (principal: Principal, room: string): Promise<boolean> => {
    const found = await services.pages.getByPath(room)
    return found.ok && found.value.path === room && !offersSyncedBlocks(found.value.content) && can(principal, 'page:update', { path: room })
  }

  // Connections outlive a request, so somebody who loses access is sent away.
  bus.subscribe((event) => {
    if (event.type !== 'access:changed') return
    void presenceRuntime.recheck(async (principal, path) => {
      const renewed = principal && await renewPrincipal(principal)
      return (!principal || renewed !== null) && await canRead(renewed, path)
    }).catch(() => undefined)
    void collab.recheck(async (principal, room) => {
      const renewed = await renewPrincipal(principal)
      return renewed && await canEdit(renewed, room) ? renewed : null
    }).catch(() => undefined)
  })

  return (app: BaseApp) => app
    .post('/api/realtime/ticket', ({ principal }) => mintRealtimeTicket(principal))
    .get('/api/events', async ({ request, query, principal }) => {
      const realtimePrincipal = principal ?? await consumeRealtimeTicket(query.ticket)
      if (!realtimePrincipal) throw new HttpError(unauthorized())
      requireHttpPermission(realtimePrincipal, 'page:read')

      const encoder = new TextEncoder()
      let unsubscribe: (() => void) | null = null
      let pending: Promise<void> = Promise.resolve()
      let reader = realtimePrincipal
      let heartbeat: ReturnType<typeof setInterval> | null = null
      const cleanup = () => {
        unsubscribe?.()
        unsubscribe = null
        if (heartbeat) clearInterval(heartbeat)
        heartbeat = null
      }
      const stream = new ReadableStream({
        start(controller) {
          const sse = (text: string) => {
            try {
              controller.enqueue(encoder.encode(text))
            } catch {
              cleanup()
            }
          }
          const end = () => {
            cleanup()
            try {
              controller.close()
            } catch {
              /* already closed */
            }
          }
          const send = async (event: WikiEvent): Promise<void> => {
            if (event.type === 'access:changed') {
              const renewed = await renewPrincipal(reader)
              if (!renewed || !can(renewed, 'page:read')) return end()
              reader = renewed
              return sse(`data: ${JSON.stringify(event)}\n\n`)
            }
            // Not every change of the rules is announced, so decide by the ones of now.
            reader = { ...reader, policy: await services.authz.policy() }
            const visible = await visibleEvent(services, reader, event)
            if (visible) sse(`data: ${JSON.stringify(visible)}\n\n`)
          }
          sse(': connected\n\n')
          unsubscribe = bus.subscribe((event) => {
            // Events carry paths, so each reader only gets the ones they may see. The chain keeps their order.
            pending = pending.then(() => send(event)).catch(() => undefined)
          })
          heartbeat = setInterval(() => sse(': ping\n\n'), 25000)
          request.signal.addEventListener('abort', end)
        },
        cancel: cleanup,
      })
      return new Response(stream, {
        headers: {
          'content-type': 'text/event-stream',
          'cache-control': 'no-cache',
          connection: 'keep-alive',
        },
      })
    }, { query: t.Object({ ticket: t.Optional(t.String()) }) })
    .ws('/api/presence', {
      query: t.Object({
        path: t.String(),
        ticket: t.Optional(t.String()),
        name: t.Optional(t.String()),
        userId: t.Optional(t.String()),
        mode: t.Optional(t.Union([t.Literal('viewing'), t.Literal('editing')])),
      }),
      open(ws) {
        void (async () => {
          const { path, ticket, mode } = ws.data.query
          const principal = await consumeRealtimeTicket(ticket)
          if (!await canRead(principal, path)) {
            ws.close(1008, principal ? 'Read access required' : 'Authentication required')
            return
          }
          const user = principal ? await services.users.findById(principal.id) : null
          presenceRuntime.open(ws.id, ws, path, {
            name: user?.name ?? 'Guest',
            mode,
          }, principal)
        })().catch(() => ws.close(1011, 'Presence authentication failed'))
      },
      close(ws) {
        presenceRuntime.close(ws.id)
      },
    })
    .ws('/api/collab/:room', {
      query: t.Object({
        ticket: t.Optional(t.String()),
        /** The room a reconnecting client was in, from the document's `meta` map. */
        session: t.Optional(t.String()),
      }),
      open(ws) {
        collab.connecting(ws.id)
        void (async () => {
          const principal = await consumeRealtimeTicket(ws.data.query.ticket)
          const room = decodeURIComponent(ws.data.params.room)
          if (!principal) {
            // Also a ticket used twice, so the client comes back with a new one.
            ws.close(1008, 'Authentication required')
            return
          }
          if (!await canEdit(principal, room)) {
            ws.close(COLLAB_REFUSED, 'This page cannot be edited')
            return
          }
          const readPage = async (): Promise<CollabSeed> => {
            const { content: text, updatedAt } = unwrap(await services.pages.getByPath(room))
            return { text, updatedAt }
          }
          const refuse = (): void => { ws.close(COLLAB_REFUSED, 'This page cannot be edited') }
          if (!await collab.open(ws.id, room, (data) => ws.raw.send(data), readPage, principal, ws.data.query.session, refuse)) {
            ws.close(COLLAB_ROOM_GONE, 'This editing session has ended')
          }
        })().catch(() => ws.close(1011, 'Collab authentication failed'))
      },
      message(ws, message) {
        collab.message(ws.id, message)
      },
      close(ws) {
        collab.close(ws.id)
      },
    })
}
