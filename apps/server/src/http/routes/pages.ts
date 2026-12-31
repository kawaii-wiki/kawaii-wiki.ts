import { t } from 'elysia'
import { createHash } from 'node:crypto'
import {
  can,
  isHidden,
  notFound,
  parseJsonStringArray,
  type Principal,
  restrictionsAt,
} from '@kawaii-wiki/core'
import type { Services } from '../../services/index.ts'
import type { PageSummary } from '../../services/pages.ts'
import type { SharedPage } from '../../services/shares.ts'
import { isUserActive } from '../../services/users.ts'
import { audit, type StructuredLogger } from '../../observability/logging.ts'
import { HttpError, unwrap } from '../errors.ts'
import { requireHttpPermission } from '../permissions.ts'
import type { RequestIpServer } from '../rate-limit.ts'
import {
  removedPagePayload,
  runPageWrite,
  valueIfOk,
  type PageWriteEffectsInput,
} from '../page-write.ts'
import { publicUserProfile } from '../representations.ts'
import type { PageCommands } from '../page-commands.ts'
import type { BaseApp } from '../base.ts'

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

/** Marks the pages that a restriction holds on, in a list of pages that the reader can see anyway. */
const markRestricted = async <T extends { readonly path: string }>(services: Services, listed: readonly T[]): Promise<Array<T & { restricted?: true }>> => {
  const { restrictions } = await services.authz.policy()
  return listed.map((page) => restrictionsAt(page.path, restrictions).length ? { ...page, restricted: true as const } : page)
}

/** Pages that a link to them must not give away: to this reader, such a link leads nowhere. */
const hiddenPaths = async (services: Services, principal: Principal | null): Promise<Set<string>> => {
  const policy = principal?.policy ?? await services.authz.policy()
  return new Set((await services.pages.list()).map(({ path }) => path).filter((path) => isHidden(principal, path, policy)))
}

/** A link shows a synced block only when it opens the page that the block comes from. */
const readThroughLink = async (services: Services, shared: SharedPage): Promise<SharedPage> => {
  const open = new Set([shared.root.id, ...shared.pages.map(({ id }) => id)])
  return { ...shared, page: { ...shared.page, renderedHtml: await services.syncedBlocks.inlineOpen(open, shared.page.renderedHtml) } }
}

const restrictionBody = {
  path: t.String(),
  scope: t.Union([t.Literal('page'), t.Literal('subtree')]),
  members: t.Array(t.Object({
    subjectType: t.Union([t.Literal('user'), t.Literal('group'), t.Literal('everyone')]),
    subjectId: t.Optional(t.Union([t.String(), t.Null()])),
    role: t.Union([t.Literal('viewer'), t.Literal('editor'), t.Literal('full')]),
  }), { maxItems: 200 }),
}

export interface PageRoutesContext {
  /** Public links have their own limits, for those who read through one and those who change them. */
  readonly enforceShareLimit: (
    kind: 'read' | 'write',
    request: Request,
    server: RequestIpServer | null | undefined,
    principal: Principal | null,
  ) => void
  readonly logger: StructuredLogger
  readonly commands: PageCommands
  readonly pageWriteEffects: (input: PageWriteEffectsInput) => Promise<void>
}

export const createPageRoutes = ({
  logger,
  commands,
  pageWriteEffects,
  enforceShareLimit,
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
      return { pages: await markRestricted(services, result.items), total: result.total, limit: result.limit, offset: result.offset }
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
        profileFavoritePages: known.profileFavoritePages.filter((path) => byPath.has(path) || !isHidden(principal, path, spacePolicy)),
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
      const hidden = await hiddenPaths(services, principal)
      const graph = await services.pages.graph()
      // A page that is hidden from this reader looks like one that nobody has written yet.
      const nodes = graph.nodes.map((node) => hidden.has(node.path)
        ? { path: node.path, title: node.path.split('/').at(-1) ?? node.path, kind: 'missing' as const }
        : node)
      const kindByPath = new Map(nodes.map((node) => [node.path, node.kind]))
      const edges = graph.edges.filter((edge) => visible.has(edge.source) && (kindByPath.get(edge.target) === 'missing' || visible.has(edge.target)))
      const linked = new Set(edges.map((edge) => edge.target))
      return {
        nodes: nodes.filter((node) => visible.has(node.path) || (node.kind === 'missing' && linked.has(node.path))),
        edges,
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
      return { links: (await services.pages.brokenLinks(await hiddenPaths(services, principal))).filter((link) => readable.has(link.path)) }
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
      '/api/page/access',
      async ({ query, services, principal }) => ({ access: unwrap(await services.restrictions.view(principal, query.path)) }),
      { query: t.Object({ path: t.String() }) },
    )
    .put(
      '/api/page/access',
      async ({ body, services, principal }) => {
        const access = unwrap(await services.restrictions.set(principal, body.path, body, body.confirm))
        audit(logger, 'page.restriction.set', {
          userId: principal?.id ?? null,
          path: access.path,
          scope: body.scope,
          members: body.members.map(({ subjectType, subjectId, role }) => `${subjectType}:${subjectId ?? ''}:${role}`),
        })
        return { access }
      },
      { body: t.Object({ ...restrictionBody, confirm: t.Optional(t.Boolean()) }) },
    )
    .delete(
      '/api/page/access',
      async ({ query, services, principal }) => {
        const access = unwrap(await services.restrictions.remove(principal, query.path, query.confirm === 'true'))
        audit(logger, 'page.restriction.remove', { userId: principal?.id ?? null, path: access.path })
        return { access }
      },
      { query: t.Object({ path: t.String(), confirm: t.Optional(t.String()) }) },
    )
    .post(
      '/api/page/access/preview',
      async ({ body, services, principal }) => {
        // Without members the question is what taking the restriction away would do.
        const input = body.members && body.scope ? { scope: body.scope, members: body.members } : null
        return { impact: unwrap(await services.restrictions.preview(principal, body.path, input)) }
      },
      {
        body: t.Object({
          path: restrictionBody.path,
          scope: t.Optional(restrictionBody.scope),
          members: t.Optional(restrictionBody.members),
        }),
      },
    )
    .get(
      '/api/page/access/candidates',
      async ({ query, services, principal }) => ({ subjects: unwrap(await services.restrictions.candidates(principal, query.path)) }),
      { query: t.Object({ path: t.String() }) },
    )
    .get(
      '/api/page/access/explain',
      async ({ query, services, principal }) => ({
        check: unwrap(await services.restrictions.explain(principal, query.path, query.userId || null)),
      }),
      { query: t.Object({ path: t.String(), userId: t.Optional(t.String()) }) },
    )
    .get(
      '/api/page/share',
      async ({ query, services, principal }) => ({
        share: unwrap(await services.shares.activeForPath(query.path, principal)),
        openedBy: unwrap(await services.shares.openedBy(query.path, principal)),
        blockedBy: unwrap(await services.shares.blockedBy(query.path, principal)),
        // Blocks of other pages, which a link does not show unless it opens their source too.
        borrows: await services.syncedBlocks.borrows(principal, query.path, unwrap(await services.shares.opensBelow(query.path, principal))),
      }),
      { query: t.Object({ path: t.String() }) },
    )
    .post(
      '/api/page/share',
      async ({ body, services, principal, request, server }) => {
        enforceShareLimit('write', request, server, principal)
        const share = unwrap(await services.shares.create(body, principal))
        audit(logger, 'page.share.create', { userId: principal?.id ?? null, path: share.path, shareId: shareTokenAuditId(share.token) })
        return { share }
      },
      {
        body: t.Object({
          path: t.String(),
          expiresAt: t.Optional(t.Union([t.Number(), t.Null()])),
          includeSubpages: t.Optional(t.Boolean()),
          allowIndexing: t.Optional(t.Boolean()),
        }),
      },
    )
    .patch(
      '/api/page/share/:token',
      async ({ params, body, services, principal, request, server }) => {
        enforceShareLimit('write', request, server, principal)
        const share = unwrap(await services.shares.update(params.token, body, principal))
        audit(logger, 'page.share.update', { userId: principal?.id ?? null, path: share.path, shareId: shareTokenAuditId(share.token), ...body })
        return { share }
      },
      {
        params: t.Object({ token: t.String({ minLength: 16 }) }),
        body: t.Object({
          expiresAt: t.Optional(t.Union([t.Number(), t.Null()])),
          includeSubpages: t.Optional(t.Boolean()),
          allowIndexing: t.Optional(t.Boolean()),
        }),
      },
    )
    .post(
      '/api/page/share/:token/rotate',
      async ({ params, services, principal, request, server }) => {
        enforceShareLimit('write', request, server, principal)
        const share = unwrap(await services.shares.rotate(params.token, principal))
        audit(logger, 'page.share.rotate', {
          userId: principal?.id ?? null,
          path: share.path,
          shareId: shareTokenAuditId(share.token),
          replaced: shareTokenAuditId(params.token),
        })
        return { share }
      },
      { params: t.Object({ token: t.String({ minLength: 16 }) }) },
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
      async ({ params, services, request, server, set }) => {
        enforceShareLimit('read', request, server, null)
        // What a link opens can change at any time.
        set.headers['cache-control'] = 'private, no-store'
        return await readThroughLink(services, unwrap(await services.shares.resolve(params.token)))
      },
      { params: t.Object({ token: t.String({ minLength: 16 }) }) },
    )
    .get(
      '/api/shared/:token/pages/:id',
      async ({ params, services, request, server, set }) => {
        enforceShareLimit('read', request, server, null)
        set.headers['cache-control'] = 'private, no-store'
        return await readThroughLink(services, unwrap(await services.shares.resolve(params.token, params.id)))
      },
      { params: t.Object({ token: t.String({ minLength: 16 }), id: t.String() }) },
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
          imported: true,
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
        const held = (await services.authz.policy()).restrictions
        const result = unwrap(await services.pages.purge(query.path, principal))
        await pageWriteEffects({
          action: 'deleted',
          path: result.path,
          held,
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
