import { t } from 'elysia'
import { type Principal, requirePermission, unauthorized } from '@kawaii-wiki/core'
import type { Services } from '../../services/index.ts'
import { isPublished } from '../../services/page-access.ts'
import type { EventBus, WikiEvent } from '../../realtime/bus.ts'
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
}

/** y-websocket reconnects after other codes, but not after 44xx. */
export const COLLAB_REFUSED = 4403
export const COLLAB_ROOM_GONE = 4409

/** The event as this principal may see it, or null when it would reveal a hidden page. */
const visibleEvent = async (services: Services, principal: Principal, event: WikiEvent): Promise<WikiEvent | null> => {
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
}: RealtimeRoutesContext) => (app: BaseApp) =>
  app
    .post('/api/realtime/ticket', ({ principal }) => mintRealtimeTicket(principal))
    .get('/api/events', async ({ request, query, principal }) => {
      const realtimePrincipal = principal ?? await consumeRealtimeTicket(query.ticket)
      if (!realtimePrincipal) throw new HttpError(unauthorized())
      requireHttpPermission(realtimePrincipal, 'page:read')

      const encoder = new TextEncoder()
      let unsubscribe: (() => void) | null = null
      let pending: Promise<void> = Promise.resolve()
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
          sse(': connected\n\n')
          unsubscribe = bus.subscribe((event) => {
            // Events carry paths, so each reader only gets the ones they may see. The chain keeps their order.
            pending = pending
              .then(async () => {
                const visible = await visibleEvent(services, realtimePrincipal, event)
                if (visible) sse(`data: ${JSON.stringify(visible)}\n\n`)
              })
              .catch(() => undefined)
          })
          heartbeat = setInterval(() => sse(': ping\n\n'), 25000)
          request.signal.addEventListener('abort', () => {
            cleanup()
            try {
              controller.close()
            } catch {
              /* already closed */
            }
          })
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
          const page = await services.pages.findAny(path)
          const readable = page
            ? await services.pageAccess.canSee(principal, page)
            : await services.pageAccess.canReadPath(principal, path)
          if (!readable) {
            ws.close(1008, principal ? 'Read access required' : 'Authentication required')
            return
          }
          const user = principal ? await services.users.findById(principal.id) : null
          presenceRuntime.open(ws.id, ws, path, {
            name: user?.name ?? 'Guest',
            userId: principal?.id,
            mode,
          })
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
          const editable = (await services.pages.getByPath(room)).ok && requirePermission(principal, 'page:update', { path: room }).ok
          if (!editable) {
            ws.close(COLLAB_REFUSED, 'This page cannot be edited')
            return
          }
          const readPage = async (): Promise<CollabSeed> => {
            const { content: text, updatedAt } = unwrap(await services.pages.getByPath(room))
            return { text, updatedAt }
          }
          if (!await collab.open(ws.id, room, (data) => ws.raw.send(data), readPage, principal, ws.data.query.session)) {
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
