import { t } from 'elysia'
import { createHash } from 'node:crypto'
import {
  can,
  isHiddenBySpace,
  notFound,
  parseJsonStringArray,
  type Principal,
} from '@kawaii-wiki/core'
import type { Services } from '../../services/index.ts'
import type { PageSummary } from '../../services/pages.ts'
import { isUserActive } from '../../services/users.ts'
import type { AutomationEvent } from '../../services/webhooks.ts'
import { audit, type StructuredLogger } from '../../observability/logging.ts'
import { HttpError, unwrap } from '../errors.ts'
import { requireHttpPermission } from '../permissions.ts'
import {
  removedPagePayload,
  runPageWrite,
  valueIfOk,
  type PageChangedAction,
  type PageWriteEffectsInput,
} from '../page-write.ts'
import { commentSnapshot } from '../representations.ts'
import { publicUserProfile } from '../representations.ts'
import type { PageCommands } from '../page-commands.ts'
import type { BaseApp } from '../base.ts'
import type { RequestIpServer } from '../rate-limit.ts'

const pageOf = <T>(items: T[], limit = 100, offset = 0) => {
  const safeLimit = Math.min(Math.max(Math.trunc(limit), 1), 1_000)
  const safeOffset = Math.max(Math.trunc(offset), 0)
  return { items: items.slice(safeOffset, safeOffset + safeLimit), total: items.length, limit: safeLimit, offset: safeOffset }
}

const visiblePages = async (services: Services, principal: Principal | null) =>
  await services.pageAccess.visible(principal, await services.pages.list())

/**
 * Lists return whole pages, as they always did in 1.x. `fields=summary` leaves
 * out the text, which is most of the answer and seldom needed.
 */
/** Someone who can no longer read a page does not change the comments on it, their own included. */
const requireCommentPage = async (services: Services, principal: Principal | null, commentId: string): Promise<void> => {
  unwrap(await services.pageAccess.readExact(principal, unwrap(await services.comments.pathOf(commentId))))
}

const fieldsQuery = { fields: t.Optional(t.Literal('summary')) }
const listedPages = async (services: Services, principal: Principal | null, fields?: 'summary'): Promise<PageSummary[]> =>
  fields === 'summary'
    ? await visiblePages(services, principal)
    : await services.pageAccess.visible(principal, await services.pages.allActive())

const visiblePaths = async (services: Services, principal: Principal | null): Promise<Set<string>> =>
  new Set((await visiblePages(services, principal)).map((page) => page.path))

/** Versions of a page from before it left a space that the reader is not in stay with the people of that space. */
const madeInSight = (services: Services, principal: Principal | null) =>
  async (path: string): Promise<boolean> => !await services.pageAccess.hides(principal, path)

const shareTokenAuditId = (token: string): string =>
  createHash('sha256').update(token).digest('hex').slice(0, 12)

export interface PageRoutesContext {
  readonly logger: StructuredLogger
  readonly commands: PageCommands
  readonly emitPageChanged: (action: PageChangedAction, path: string, from?: string) => void
  readonly pageWriteEffects: (input: PageWriteEffectsInput) => Promise<void>
  readonly publishAutomation: (event: AutomationEvent) => Promise<void>
  readonly enforceCommentLimit: (request: Request, server: RequestIpServer | null | undefined, principal: Principal | null) => void
}

export const createPageRoutes = ({
  logger,
  commands,
  emitPageChanged,
  pageWriteEffects,
  publishAutomation,
  enforceCommentLimit,
}: PageRoutesContext) => (app: BaseApp) =>
  app
    .get('/api/pages', async ({ query, services, principal }) => {
      unwrap(await services.pageAccess.requireRead(principal))
      let listed
      if (query.rows === 'exclude') {
        const rows = await services.bases.rowPages(principal)
        listed = (await services.pageAccess.visible(principal, await services.pages.list())).filter(({ path }) => !rows.has(path))
      } else {
        listed = await listedPages(services, principal, query.fields)
      }
      const result = pageOf(listed, query.limit, query.offset)
      return { pages: result.items, total: result.total, limit: result.limit, offset: result.offset }
    }, {
      query: t.Object({
        limit: t.Optional(t.Numeric()),
        offset: t.Optional(t.Numeric()),
        /** `exclude`: without the pages that are rows of a Base the reader can see, and always as summaries. */
        rows: t.Optional(t.Literal('exclude')),
        ...fieldsQuery,
      }),
    })
    .get('/api/pages/popular', async ({ query, services, principal }) => {
      unwrap(await services.pageAccess.requireRead(principal))
      const readable = new Map(
        (await listedPages(services, principal, query.fields)).map((page) => [page.path, page]),
      )
      return {
        pages: (await services.analytics.popular(query.days, query.limit)).flatMap((insight) => {
          const page = readable.get(insight.path)
          return page ? [{ ...page, views: insight.views, lastViewedAt: insight.lastViewedAt }] : []
        }),
      }
    }, {
      query: t.Object({
        days: t.Optional(t.Numeric()),
        limit: t.Optional(t.Numeric()),
        ...fieldsQuery,
      }),
    })
    .get('/api/users/:id/profile', async ({ params, query, services, principal }) => {
      unwrap(await services.pageAccess.requireRead(principal))
      const user = await services.users.findById(params.id)
      if (!isUserActive(user)) throw new HttpError(notFound('User profile not found'))
      const readablePages = await listedPages(services, principal, query.fields)
      const byPath = new Map(readablePages.map((page) => [page.path, page]))
      const spacePolicy = principal?.policy ?? await services.authz.policy()
      const known = publicUserProfile(user)
      // Which pages of a space somebody marked is for the people of that space.
      const profile = {
        ...known,
        profileFavoritePages: known.profileFavoritePages.filter((path) => byPath.has(path) || !isHiddenBySpace(principal, path, spacePolicy)),
      }
      const favoritePages = profile.profileFavoritePages.flatMap((path) => {
        const page = byPath.get(path)
        return page ? [page] : []
      })
      const authoredPages = readablePages
        .filter((page) => page.authorId === user.id)
        .sort((a, b) => b.updatedAt - a.updatedAt)
        .slice(0, 8)
      return {
        profile,
        favoritePages,
        authoredPages,
      }
    }, {
      params: t.Object({ id: t.String() }),
      query: t.Object(fieldsQuery),
    })
    .get('/api/pages/trash', async ({ query, services, principal }) => {
      requireHttpPermission(principal, 'page:delete')
      const deletable = (await services.pages.trash()).filter((page) => can(principal, 'page:delete', { path: page.path }))
      const result = pageOf(await services.pageAccess.visible(principal, deletable), query.limit, query.offset)
      return { pages: result.items, total: result.total, limit: result.limit, offset: result.offset }
    }, { query: t.Object({ limit: t.Optional(t.Numeric()), offset: t.Optional(t.Numeric()) }) })
    .get('/api/graph', async ({ services, principal }) => {
      unwrap(await services.pageAccess.requireRead(principal))
      const visible = await visiblePaths(services, principal)
      const graph = await services.pages.graph()
      const kindByPath = new Map(graph.nodes.map((node) => [node.path, node.kind]))
      return {
        nodes: graph.nodes.filter((node) => visible.has(node.path) || (node.kind === 'missing' && graph.edges.some((edge) => edge.target === node.path && visible.has(edge.source)))),
        edges: graph.edges.filter((edge) => visible.has(edge.source) && (kindByPath.get(edge.target) === 'missing' || visible.has(edge.target))),
      }
    })
    .get('/api/events/index', async ({ services, principal }) => {
      unwrap(await services.pageAccess.requireRead(principal))
      const visible = await visiblePaths(services, principal)
      return { events: (await services.pages.events()).filter((event) => visible.has(event.sourcePath)) }
    })
    .get('/api/labels', async ({ services, principal }) => {
      unwrap(await services.pageAccess.requireRead(principal))
      const counts = new Map<string, number>()
      for (const page of await visiblePages(services, principal)) {
        for (const label of parseJsonStringArray(page.labels)) counts.set(label, (counts.get(label) ?? 0) + 1)
      }
      return { labels: [...counts].map(([label, count]) => ({ label, count })).sort((a, b) => b.count - a.count || a.label.localeCompare(b.label)) }
    })
    .get('/api/links/broken', async ({ services, principal }) => {
      unwrap(await services.pageAccess.requireRead(principal))
      const readable = await visiblePaths(services, principal)
      return { links: (await services.pages.brokenLinks()).filter((link) => readable.has(link.path)) }
    })
    .get('/api/changes', async ({ query, services, principal }) => {
      unwrap(await services.pageAccess.requireRead(principal))
      return { changes: await services.pageAccess.recentChanges(principal, query.limit, query.before) }
    }, {
      query: t.Object({
        limit: t.Optional(t.Numeric()),
        before: t.Optional(t.Numeric()),
      }),
    })
    .get('/api/redirects', async ({ services, principal }) => ({
      redirects: unwrap(await services.pages.redirects(principal))
        .filter(({ fromPath, toPath }) => [fromPath, toPath].every((path) => can(principal, 'page:read', { path }))),
    }))
    .post('/api/redirects', async ({ body, services, principal }) => {
      const redirect = unwrap(await services.pages.createRedirect(body.fromPath, body.toPath, principal))
      audit(logger, 'page.redirect.create', {
        userId: principal?.id ?? null,
        fromPath: redirect.fromPath,
        toPath: redirect.toPath,
      })
      return { redirect }
    }, {
      body: t.Object({
        fromPath: t.String(),
        toPath: t.String(),
      }),
    })
    .delete('/api/redirects', async ({ query, services, principal }) => {
      const result = unwrap(await services.pages.deleteRedirect(query.fromPath, principal))
      audit(logger, 'page.redirect.delete', {
        userId: principal?.id ?? null,
        fromPath: result.fromPath,
      })
      return result
    }, {
      query: t.Object({ fromPath: t.String() }),
    })
    .post(
      '/api/pages',
      async ({ body, principal }) => unwrap(await commands.create(body, principal)),
      {
        body: t.Object({
          path: t.String(),
          title: t.String(),
          content: t.String(),
          description: t.Optional(t.String()),
          icon: t.Optional(t.String()),
          coverUrl: t.Optional(t.String()),
          coverPosition: t.Optional(t.String()),
          labels: t.Optional(t.Array(t.String())),
          status: t.Optional(t.Union([
            t.Literal('draft'),
            t.Literal('in-review'),
            t.Literal('verified'),
            t.Literal('outdated'),
          ])),
          ownerId: t.Optional(t.Union([t.String(), t.Null()])),
          reviewAt: t.Optional(t.Union([t.Number(), t.Null()])),
          publishAt: t.Optional(t.Union([t.Number(), t.Null()])),
          locale: t.Optional(t.Union([t.String(), t.Null()])),
          navOrder: t.Optional(t.Union([t.Number(), t.Null()])),
          pinned: t.Optional(t.Boolean()),
          expectedUpdatedAt: t.Optional(t.Union([t.Number(), t.Null()])),
        }),
      },
    )
    .post('/api/page/copy', async ({ body, principal }) => body.subtree
      ? unwrap(await commands.copyTree(body.fromPath, body.newPath, principal, body.keepStatus))
      : unwrap(await commands.copy(body.fromPath, body.newPath, principal, body.keepStatus)), {
      body: t.Object({
        fromPath: t.String(),
        newPath: t.String(),
        keepStatus: t.Optional(t.Boolean()),
        /** With the pages below. */
        subtree: t.Optional(t.Boolean()),
      }),
    })
    .post('/api/page/copy/preview', async ({ body, services, principal }) => ({
      preview: unwrap(await services.pageMoves.previewCopy(principal, body.fromPath, body.newPath, body.subtree)),
    }), {
      body: t.Object({ fromPath: t.String(), newPath: t.String(), subtree: t.Optional(t.Boolean()) }),
    })
    .get(
      '/api/page',
      async ({ query, services, principal }) => {
        const { page, redirectedFrom } = unwrap(await services.pageAccess.read(principal, query.path))
        unwrap(services.analytics.recordPageView(page.path, principal))
        return { page, redirectedFrom, review: await services.reviews.summary(page) }
      },
      { query: t.Object({ path: t.String() }) },
    )
    .get(
      '/api/page/insights',
      async ({ query, services, principal }) => {
        const page = unwrap(await services.pageAccess.readExact(principal, query.path))
        return {
          ...await services.analytics.page(page.path),
          ...unwrap(await services.pages.revisionInsights(page.path, madeInSight(services, principal))),
        }
      },
      { query: t.Object({ path: t.String() }) },
    )
    .get(
      '/api/page/share',
      async ({ query, services, principal }) => ({
        share: unwrap(await services.shares.activeForPath(query.path, principal)),
      }),
      { query: t.Object({ path: t.String() }) },
    )
    .post(
      '/api/page/share',
      async ({ body, services, principal }) => {
        const share = unwrap(await services.shares.create(body, principal))
        audit(logger, 'page.share.create', { userId: principal?.id ?? null, path: share.path, shareId: shareTokenAuditId(share.token) })
        return { share }
      },
      {
        body: t.Object({
          path: t.String(),
          expiresAt: t.Optional(t.Union([t.Number(), t.Null()])),
        }),
      },
    )
    .delete(
      '/api/page/share/:token',
      async ({ params, services, principal }) => {
        const share = unwrap(await services.shares.revoke(params.token, principal))
        audit(logger, 'page.share.revoke', { userId: principal?.id ?? null, path: share.path, shareId: shareTokenAuditId(share.token) })
        return { share }
      },
      { params: t.Object({ token: t.String({ minLength: 16 }) }) },
    )
    .get(
      '/api/shared/:token',
      async ({ params, services }) => unwrap(await services.shares.resolve(params.token)),
      { params: t.Object({ token: t.String({ minLength: 16 }) }) },
    )
    .get(
      '/api/page/backlinks',
      async ({ query, services, principal }) => {
        unwrap(await services.pageAccess.requireRead(principal, query.path))
        const visible = await visiblePaths(services, principal)
        return { backlinks: (await services.pages.backlinks(query.path)).filter((link) => visible.has(link.path)) }
      },
      { query: t.Object({ path: t.String() }) },
    )
    .get(
      '/api/page/history',
      async ({ query, services, principal }) => {
        const page = unwrap(await services.pageAccess.readExact(principal, query.path))
        return { revisions: unwrap(await services.pages.history(page.path, madeInSight(services, principal))) }
      },
      { query: t.Object({ path: t.String() }) },
    )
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
        return unwrap(await commands.addComment(body.path, body.body, principal))
      },
      { body: t.Object({ path: t.String(), body: t.String() }) },
    )
    .put(
      '/api/page/comments/:id',
      async ({ params, body, services, principal }) => {
        await requireCommentPage(services, principal, params.id)
        const comment = unwrap(await services.comments.update(params.id, body.body, principal))
        emitPageChanged('updated', comment.path)
        audit(logger, 'comment.update', {
          userId: principal?.id ?? null,
          path: comment.path,
          commentId: comment.id,
          mentions: comment.mentions,
        })
        await publishAutomation({
          type: 'comment.updated',
          actorId: principal?.id ?? null,
          data: { comment: commentSnapshot(comment) },
        })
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
        await requireCommentPage(services, principal, params.id)
        const comment = unwrap(await services.comments.resolve(params.id, principal))
        emitPageChanged('updated', comment.path)
        audit(logger, 'comment.resolve', {
          userId: principal?.id ?? null,
          path: comment.path,
          commentId: comment.id,
        })
        await publishAutomation({
          type: 'comment.resolved',
          actorId: principal?.id ?? null,
          data: { comment: commentSnapshot(comment) },
        })
        return { comment }
      },
      { params: t.Object({ id: t.String() }) },
    )
    .delete(
      '/api/page/comments/:id',
      async ({ params, services, principal }) => {
        await requireCommentPage(services, principal, params.id)
        const result = unwrap(await services.comments.remove(params.id, principal))
        audit(logger, 'comment.delete', { userId: principal?.id ?? null, commentId: result.id })
        await publishAutomation({
          type: 'comment.deleted',
          actorId: principal?.id ?? null,
          data: { comment: result },
        })
        return result
      },
      { params: t.Object({ id: t.String() }) },
    )
    .put(
      '/api/page',
      async ({ query, body: { collabSession, ...patch }, principal }) =>
        unwrap(await commands.update(query.path, patch, principal, collabSession)),
      {
        query: t.Object({ path: t.String() }),
        body: t.Object({
          title: t.Optional(t.String()),
          content: t.Optional(t.String()),
          description: t.Optional(t.String()),
          icon: t.Optional(t.String()),
          coverUrl: t.Optional(t.String()),
          coverPosition: t.Optional(t.String()),
          labels: t.Optional(t.Array(t.String())),
          status: t.Optional(t.Union([
            t.Literal('draft'),
            t.Literal('in-review'),
            t.Literal('verified'),
            t.Literal('outdated'),
          ])),
          ownerId: t.Optional(t.Union([t.String(), t.Null()])),
          reviewAt: t.Optional(t.Union([t.Number(), t.Null()])),
          publishAt: t.Optional(t.Union([t.Number(), t.Null()])),
          locale: t.Optional(t.Union([t.String(), t.Null()])),
          navOrder: t.Optional(t.Union([t.Number(), t.Null()])),
          pinned: t.Optional(t.Boolean()),
          /** The version this edit is based on. The save answers 409 when the page has changed since. */
          expectedUpdatedAt: t.Optional(t.Union([t.Number(), t.Null()])),
          /** The shared editing session whose current text this save contains. */
          collabSession: t.Optional(t.String()),
        }),
      },
    )
    .post(
      '/api/page/restore-revision',
      async ({ body, services, principal }) => {
        const previous = valueIfOk(await services.pages.getByPath(body.path))
        const page = unwrap(await services.pages.restoreRevision(body.path, body.revisionId, principal))
        return runPageWrite(pageWriteEffects, {
          action: 'updated',
          page,
          principal,
          auditAction: 'page.revision.restore',
          auditData: { revisionId: body.revisionId },
          automationType: 'page.updated',
          automationData: { revisionId: body.revisionId },
          previous,
        })
      },
      { body: t.Object({ path: t.String(), revisionId: t.String() }) },
    )
    .post(
      '/api/page/archive',
      async ({ body, services, principal }) => {
        const page = unwrap(await services.pages.archive(body.path, principal))
        return runPageWrite(pageWriteEffects, {
          action: 'deleted',
          page,
          principal,
          auditAction: 'page.archive',
          automationType: 'page.archived',
        })
      },
      { body: t.Object({ path: t.String() }) },
    )
    .post(
      '/api/page/restore',
      async ({ body, services, principal }) => {
        const page = unwrap(await services.pages.restore(body.path, principal))
        return runPageWrite(pageWriteEffects, {
          action: 'created',
          page,
          principal,
          auditAction: 'page.restore',
          automationType: 'page.restored',
        })
      },
      { body: t.Object({ path: t.String() }) },
    )
    .post(
      '/api/page/move',
      async ({ body, principal }) => body.subtree
        ? unwrap(await commands.moveTree(body.oldPath, body.newPath, principal))
        : unwrap(await commands.move(body.oldPath, body.newPath, principal)),
      {
        body: t.Object({
          oldPath: t.String(),
          newPath: t.String(),
          /** With the pages below. */
          subtree: t.Optional(t.Boolean()),
        }),
      },
    )
    .post(
      '/api/page/move/preview',
      async ({ body, services, principal }) => ({
        preview: unwrap(await services.pageMoves.previewMove(principal, body.oldPath, body.newPath, body.subtree)),
      }),
      { body: t.Object({ oldPath: t.String(), newPath: t.String(), subtree: t.Optional(t.Boolean()) }) },
    )
    .delete(
      '/api/page',
      async ({ query, principal }) => unwrap(await commands.remove(query.path, principal)),
      { query: t.Object({ path: t.String() }) },
    )
    .delete(
      '/api/page/purge',
      async ({ query, services, principal }) => {
        const previous = valueIfOk(await services.pages.getByPath(query.path))
        const result = unwrap(await services.pages.purge(query.path, principal))
        await pageWriteEffects({
          action: 'deleted',
          path: result.path,
          principal,
          auditAction: 'page.purge',
          automation: {
            type: 'page.purged',
            actorId: principal?.id ?? null,
            data: {
              path: result.path,
              ...removedPagePayload(previous),
            },
          },
        })
        return result
      },
      { query: t.Object({ path: t.String() }) },
    )
