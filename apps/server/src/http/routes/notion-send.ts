/** Sending a Base to Notion. All of it is below `/api/admin`, which only administrators may use. */
import { t } from 'elysia'
import { unwrap } from '../errors.ts'
import type { BaseApp } from '../base.ts'
import type { NotionSendService } from '../../notion-send/service.ts'

const params = t.Object({ id: t.String({ maxLength: 100 }) })
const connection = { token: t.String({ maxLength: 1_000 }), parent: t.String({ maxLength: 2_000 }) }

export const createNotionSendRoutes = ({ notion }: { readonly notion: NotionSendService }) => (app: BaseApp) =>
  app
    .get('/api/admin/bases/:id/notion', ({ params, principal }) => notion.status(principal, params.id), { params })
    .post('/api/admin/bases/:id/notion/stop', ({ params, principal }) => notion.stop(principal, params.id), { params })
    .post('/api/admin/bases/:id/notion/preview', async ({ params, body, principal }) =>
      unwrap(await notion.preview(principal, params.id, body)), { params, body: t.Object(connection) })
    .post('/api/admin/bases/:id/notion/send', async ({ params, body, principal }) =>
      unwrap(await notion.send(principal, params.id, body)), { params, body: t.Object({ ...connection, confirm: t.String({ maxLength: 100 }) }) })
