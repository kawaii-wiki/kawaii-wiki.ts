import { t } from 'elysia'
import type { Principal } from '@kawaii-wiki/core'
import type { BaseApp } from '../base.ts'

export interface SearchRoutesContext {
  readonly requireSearchRead: (principal: Principal | null) => void
}

export const createSearchRoutes = ({ requireSearchRead }: SearchRoutesContext) => (app: BaseApp) =>
  app.get('/api/search', async ({ query, services, principal }) => {
    requireSearchRead(principal)
    const visible = await services.pageAccess.visible(principal, await services.pages.list())
    const readablePaths = new Set(visible.map((page) => page.path))
    return await services.search.search(
      query.q ?? '',
      {
        limit: query.limit,
        offset: query.offset,
        scope: query.scope,
        sort: query.sort,
        filters: {
          pathPrefix: query.pathPrefix,
          label: query.label,
          status: query.status,
          spaceKey: query.spaceKey,
          locale: query.locale,
          author: query.author,
          updatedAfter: query.updatedAfter,
          updatedBefore: query.updatedBefore,
        },
      },
      {
        readablePaths: [...readablePaths],
        canRead: (path) => readablePaths.has(path),
      },
    )
  }, {
    query: t.Object({
      q: t.Optional(t.String()),
      limit: t.Optional(t.Numeric()),
      offset: t.Optional(t.Numeric()),
      scope: t.Optional(t.Union([t.Literal('all'), t.Literal('title')])),
      sort: t.Optional(t.Union([t.Literal('relevance'), t.Literal('recent')])),
      pathPrefix: t.Optional(t.String()),
      label: t.Optional(t.String()),
      status: t.Optional(t.String()),
      spaceKey: t.Optional(t.String()),
      locale: t.Optional(t.String()),
      author: t.Optional(t.String()),
      updatedAfter: t.Optional(t.Numeric()),
      updatedBefore: t.Optional(t.Numeric()),
    }),
  })
