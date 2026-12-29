import { t } from 'elysia'
import type { Principal } from '@kawaii-wiki/core'
import type { CommentView } from '../../services/comments.ts'
import type { AutomationEvent } from '../../services/webhooks.ts'
import { audit, type StructuredLogger } from '../../observability/logging.ts'
import { unwrap } from '../errors.ts'
import type { PageCommands } from '../page-commands.ts'
import type { PageChangedAction } from '../page-write.ts'
import type { RequestIpServer } from '../rate-limit.ts'
import { commentSnapshot } from '../representations.ts'
import type { BaseApp } from '../base.ts'

const commentPlaceSchema = t.Object({
  blockId: t.String({ maxLength: 255 }),
  /** The selected words. Without them the comment is about the whole block. */
  exact: t.Optional(t.String({ maxLength: 20_000 })),
  /** What stands before and after them, to tell equal words apart. */
  prefix: t.Optional(t.String({ maxLength: 1000 })),
  suffix: t.Optional(t.String({ maxLength: 1000 })),
})

export interface CommentRoutesContext {
  readonly logger: StructuredLogger
  readonly commands: Pick<PageCommands, 'addComment'>
  readonly emitPageChanged: (action: PageChangedAction, path: string) => void
  readonly publishAutomation: (event: AutomationEvent) => Promise<void>
  readonly enforceCommentLimit: (
    request: Request,
    server: RequestIpServer | null | undefined,
    principal: Principal | null,
    scope?: 'comment:create' | 'comment:change',
  ) => void
}

export const createCommentRoutes = ({
  logger,
  commands,
  emitPageChanged,
  publishAutomation,
  enforceCommentLimit,
}: CommentRoutesContext) => {
  const commentChanged = async (
    action: 'update' | 'resolve' | 'reopen' | 'attach',
    event: 'comment.updated' | 'comment.resolved' | 'comment.reopened',
    comment: CommentView,
    principal: Principal | null,
    auditData: Record<string, unknown> = {},
  ): Promise<void> => {
    emitPageChanged('updated', comment.path)
    audit(logger, `comment.${action}`, { userId: principal?.id ?? null, path: comment.path, commentId: comment.id, ...auditData })
    await publishAutomation({ type: event, actorId: principal?.id ?? null, data: { comment: commentSnapshot(comment) } })
  }

  return (app: BaseApp) =>
    app
      .get(
        '/api/page/comments',
        async ({ query, services, principal }) => {
          const page = unwrap(await services.pageAccess.readExact(principal, query.path))
          const policy = unwrap(await services.comments.policy(page.path, principal))
          return { comments: policy.visible ? unwrap(await services.comments.list(page.path)) : [], policy }
        },
        { query: t.Object({ path: t.String() }) },
      )
      .post(
        '/api/page/comments',
        async ({ body, principal, request, server }) => {
          enforceCommentLimit(request, server, principal)
          const { path, ...comment } = body
          return unwrap(await commands.addComment(path, comment, principal))
        },
        {
          body: t.Object({
            path: t.String(),
            body: t.String(),
            threadId: t.Optional(t.Nullable(t.String())),
            anchor: t.Optional(t.Nullable(commentPlaceSchema)),
          }),
        },
      )
      .put(
        '/api/page/comments/:id',
        async ({ params, body, services, principal, request, server }) => {
          enforceCommentLimit(request, server, principal, 'comment:change')
          const { comment, previousBody } = unwrap(await services.comments.update(params.id, body.body, principal))
          await services.notifications.notifyComment({ comment, actorId: principal?.id ?? null, previousBody })
          await commentChanged('update', 'comment.updated', comment, principal, { mentions: comment.mentions })
          return { comment }
        },
        {
          params: t.Object({ id: t.String() }),
          body: t.Object({ body: t.String() }),
        },
      )
      .post(
        '/api/page/comments/:id/resolve',
        async ({ params, services, principal }) => {
          const comment = unwrap(await services.comments.resolve(params.id, principal))
          await commentChanged('resolve', 'comment.resolved', comment, principal)
          return { comment }
        },
        { params: t.Object({ id: t.String() }) },
      )
      .post(
        '/api/page/comments/:id/reopen',
        async ({ params, services, principal }) => {
          const comment = unwrap(await services.comments.reopen(params.id, principal))
          await commentChanged('reopen', 'comment.reopened', comment, principal)
          return { comment }
        },
        { params: t.Object({ id: t.String() }) },
      )
      .put(
        '/api/page/comments/:id/anchor',
        async ({ params, body, services, principal, request, server }) => {
          enforceCommentLimit(request, server, principal, 'comment:change')
          const comment = unwrap(await services.comments.attach(params.id, body, principal))
          await commentChanged('attach', 'comment.updated', comment, principal)
          return { comment }
        },
        { params: t.Object({ id: t.String() }), body: commentPlaceSchema },
      )
      .delete(
        '/api/page/comments/:id',
        async ({ params, services, principal }) => {
          const result = unwrap(await services.comments.remove(params.id, principal))
          emitPageChanged('updated', result.path)
          audit(logger, 'comment.delete', { userId: principal?.id ?? null, path: result.path, commentId: result.id })
          await publishAutomation({
            type: 'comment.deleted',
            actorId: principal?.id ?? null,
            data: { comment: result },
          })
          return result
        },
        { params: t.Object({ id: t.String() }) },
      )
      .get(
        '/api/mentions',
        async ({ query, services, principal }) =>
          unwrap(await services.mentions.suggest(principal, { path: query.path, query: query.q, inComment: query.in === 'comment' })),
        {
          query: t.Object({
            path: t.String(),
            q: t.String({ maxLength: 100 }),
            in: t.Optional(t.Union([t.Literal('page'), t.Literal('comment')])),
          }),
        },
      )
}
