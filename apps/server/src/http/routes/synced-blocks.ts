import { t } from 'elysia'
import { MAX_SYNCED_REFERENCES } from '@kawaii-wiki/core'
import { unwrap } from '../errors.ts'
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
