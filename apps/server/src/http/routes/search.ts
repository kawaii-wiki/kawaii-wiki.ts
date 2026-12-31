import { t } from 'elysia'
import type { Principal } from '@kawaii-wiki/core'
import type { BaseApp } from '../base.ts'

export interface SearchRoutesContext {
  readonly requireSearchRead: (principal: Principal | null) => void
  readonly canReadAssets: (principal: Principal | null) => Promise<boolean>
}

export const createSearchRoutes = ({ requireSearchRead, canReadAssets }: SearchRoutesContext) => (app: BaseApp) =>
  app.get('/api/search', async ({ query, services, principal }) => {
    requireSearchRead(principal)
    const visible = await services.pageAccess.visible(principal, await services.pages.list())
    const readablePaths = new Set(visible.map((page) => page.path))
    const showsComments = await Promise.all(visible.map((page) => services.pageAccess.canReadComments(principal, page.path)))
    return await services.search.search(
      query.q ?? '',
      {
        limit: query.limit,
        offset: query.offset,
        scope: query.scope,
        sort: query.sort,
        type: query.type,
        fileType: query.fileType,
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
        reader: principal,
        readablePaths: [...readablePaths],
        canRead: (path) => readablePaths.has(path),
        commentsHiddenAt: visible.flatMap(({ path }, index) => (showsComments[index] ? [] : [path])),
        attachments: await canReadAssets(principal),
      },
    )
  }, {
    query: t.Object({
      q: t.Optional(t.String()),
      limit: t.Optional(t.Numeric()),
      offset: t.Optional(t.Numeric()),
      scope: t.Optional(t.Union([t.Literal('all'), t.Literal('title')])),
      sort: t.Optional(t.Union([t.Literal('relevance'), t.Literal('recent')])),
      type: t.Optional(t.Union([t.Literal('page'), t.Literal('attachment')])),
      fileType: t.Optional(t.Union([t.Literal('pdf'), t.Literal('docx')])),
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
