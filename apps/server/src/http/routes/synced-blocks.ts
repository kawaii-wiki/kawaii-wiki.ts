import { t } from 'elysia'
import { MAX_SYNCED_REFERENCES, unauthorized } from '@kawaii-wiki/core'
import { HttpError, unwrap } from '../errors.ts'
import type { BaseApp } from '../base.ts'

const name = t.String({ maxLength: 64 })

export const createSyncedBlockRoutes = () => (app: BaseApp) => app
  // A page can name many blocks, so they are sent like a form although nothing changes.
  .post('/api/synced-blocks/resolve', async ({ body, services, principal }) => {
    unwrap(await services.pageAccess.requireRead(principal))
    return { blocks: await services.syncedBlocks.resolve(principal, body.blocks) }
  }, {
    body: t.Object({ blocks: t.Array(t.Object({ page: name, block: name }), { maxItems: MAX_SYNCED_REFERENCES }) }),
  })
  .get('/api/synced-blocks', async ({ query, services, principal }) =>
    unwrap(await services.syncedBlocks.blocksOf(principal, query.path)), {
    query: t.Object({ path: t.String() }),
  })
  // How many pages will look different, asked before something is done to the sources.
  .post('/api/synced-blocks/impact', async ({ body, services, principal }) => {
    unwrap(await services.pageAccess.requireRead(principal))
    return await services.syncedBlocks.impact(principal, body)
  }, {
    body: t.Object({
      paths: t.Array(t.String({ maxLength: 1024 }), { maxItems: 500 }),
      subtree: t.Optional(t.Boolean()),
      blocks: t.Optional(t.Array(name, { maxItems: 500 })),
    }),
  })
  // For somebody who is writing a page, so it is not open to visitors.
  .get('/api/synced-blocks/search', async ({ query, services, principal }) => {
    if (!principal) throw new HttpError(unauthorized())
    unwrap(await services.pageAccess.requireRead(principal))
    return await services.syncedBlocks.search(principal, query.q ?? '', query.except)
  }, {
    query: t.Object({ q: t.Optional(t.String({ maxLength: 200 })), except: t.Optional(name) }),
  })
