import { t } from 'elysia'
import { AI_QUESTION_MAX_CHARS, type Principal } from '@kawaii-wiki/core'
import { audit, type StructuredLogger } from '../../observability/logging.ts'
import type { AiEnv } from '../../ai/env.ts'
import type { BaseApp } from '../base.ts'
import { unwrap } from '../errors.ts'
import type { RequestIpServer } from '../rate-limit.ts'

export interface AiRoutesContext {
  readonly env: AiEnv | null
  readonly logger: StructuredLogger
  readonly requireSearchRead: (principal: Principal | null) => void
  readonly enforceAiLimit: (request: Request, server: RequestIpServer | null | undefined, principal: Principal | null) => void
  /** A provider was chosen or AI was turned on: there may be pages to embed. */
  readonly indexSoon: () => void
}

/** The most that a request body may hold, whatever the configured limit on text is. */
const MAX_TEXT = 200_000

export const createAiRoutes = ({ env, logger, requireSearchRead, enforceAiLimit, indexSoon }: AiRoutesContext) => (app: BaseApp) => {
  /** Answers can take longer than the server waits on a quiet connection. */
  const wait = (server: { timeout(request: Request, seconds: number): void } | null | undefined, request: Request): void => {
    server?.timeout(request, Math.ceil((env?.timeoutMs ?? 0) / 1000) + 60)
  }
  const provider = { provider: env?.chat.kind, model: env?.chat.model }

  return app
    .get('/api/ai/status', async ({ query, services, principal }) => services.ai.status(principal, query.path), {
      query: t.Object({ path: t.Optional(t.String({ maxLength: 1000 })) }),
    })
    .post('/api/ai/assist', async ({ body, services, principal, request, server }) => {
      enforceAiLimit(request, server, principal)
      wait(server, request)
      const result = unwrap(await services.ai.assist(principal, body, request.signal))
      audit(logger, 'ai.assist', { userId: principal!.id, path: body.path, operation: body.action, ...provider })
      return result
    }, {
      body: t.Object({
        // Spelled out, so that the browser's client keeps the type of each; the service checks the list.
        action: t.Union([t.Literal('rewrite'), t.Literal('summarize'), t.Literal('translate'), t.Literal('continue'), t.Literal('custom')]),
        path: t.String({ maxLength: 1000 }),
        text: t.String({ maxLength: MAX_TEXT }),
        instruction: t.Optional(t.String({ maxLength: 4000 })),
        language: t.Optional(t.String({ maxLength: 100 })),
      }),
    })
    .post('/api/ai/ask', async ({ body, services, principal, request, server }) => {
      requireSearchRead(principal)
      enforceAiLimit(request, server, principal)
      wait(server, request)
      const result = unwrap(await services.ai.ask(principal, body, request.signal))
      audit(logger, 'ai.ask', {
        userId: principal!.id, conversationId: result.conversationId, pageIds: result.citations.map(({ pageId }) => pageId), ...provider,
      })
      return result
    }, {
      body: t.Object({
        question: t.String({ maxLength: AI_QUESTION_MAX_CHARS }),
        conversationId: t.Optional(t.String({ maxLength: 100 })),
        spaceKey: t.Optional(t.String({ maxLength: 200 })),
        pathPrefix: t.Optional(t.String({ maxLength: 1000 })),
      }),
    })
    .post('/api/ai/search', async ({ body, services, principal, request, server }) => {
      requireSearchRead(principal)
      enforceAiLimit(request, server, principal)
      wait(server, request)
      const result = unwrap(await services.ai.search(principal, body, request.signal))
      audit(logger, 'ai.search', { userId: principal!.id, byMeaning: result.byMeaning, results: result.hits.length })
      return result
    }, {
      body: t.Object({
        q: t.String({ maxLength: AI_QUESTION_MAX_CHARS }),
        spaceKey: t.Optional(t.String({ maxLength: 200 })),
        pathPrefix: t.Optional(t.String({ maxLength: 1000 })),
      }),
    })
    .get('/api/ai/conversations', async ({ services, principal }) => ({
      conversations: unwrap(await services.ai.conversations(principal)),
    }))
    .get('/api/ai/conversations/:id', async ({ params, services, principal }) =>
      unwrap(await services.ai.conversation(principal, params.id)))
    .delete('/api/ai/conversations/:id', async ({ params, services, principal }) => {
      unwrap(await services.ai.deleteConversation(principal, params.id))
      audit(logger, 'ai.conversation.delete', { userId: principal!.id, conversationId: params.id })
      return { ok: true as const }
    })
    // The whole /api/admin tree asks for admin:access before a handler runs.
    .get('/api/admin/ai', async ({ services }) => services.ai.admin())
    .put('/api/admin/ai', async ({ body, services, principal }) => {
      unwrap(await services.ai.setEnabled(body.enabled))
      audit(logger, 'ai.settings.update', { userId: principal?.id ?? null, enabled: body.enabled, ...provider })
      indexSoon()
      return services.ai.admin()
    }, { body: t.Object({ enabled: t.Boolean() }) })
    .post('/api/admin/ai/index', async ({ services, principal }) => {
      unwrap(await services.ai.rebuildIndex())
      audit(logger, 'ai.index.rebuild', { userId: principal?.id ?? null })
      indexSoon()
      return services.ai.admin()
    })
}
