import { t } from 'elysia'
import type { PageRecord } from '../../repositories/pages.ts'
import { unwrap } from '../errors.ts'
import type { BaseApp } from '../base.ts'
import { runPageWrite, type PageWriteEffectsInput } from '../page-write.ts'

export interface BaseRoutesContext {
  readonly pageWriteEffects: (input: PageWriteEffectsInput) => Promise<void>
}

const baseId = t.Object({ id: t.String() })
const propertyId = t.Object({ id: t.String(), propertyId: t.String() })
const rowId = t.Object({ id: t.String(), rowId: t.String() })
const viewId = t.Object({ viewId: t.String() })
const kind = t.Union([t.Literal('page'), t.Literal('inline')])
const after = t.Optional(t.Union([t.String(), t.Null()]))
const property = { name: t.String(), type: t.String(), config: t.Optional(t.Unknown()) }
/** Filters, sort orders and settings are checked against the properties of the Base, with a message that names what is wrong. */
const checkedLater = t.Optional(t.Unknown())

const withoutHtml = ({ renderedHtml: _html, toc: _toc, ...page }: PageRecord) => page

export const createBaseRoutes = ({ pageWriteEffects }: BaseRoutesContext) => (app: BaseApp) =>
  app
    .get('/api/bases', async ({ services, principal }) => ({ bases: unwrap(await services.bases.list(principal)) }))
    .post('/api/bases', async ({ body, services, principal }) => ({ base: unwrap(await services.bases.create(principal, body)) }), {
      body: t.Object({
        page: t.String(),
        name: t.Optional(t.String()),
        description: t.Optional(t.String()),
        kind: t.Optional(kind),
        viewName: t.Optional(t.String()),
        properties: t.Optional(t.Array(t.Object(property))),
      }),
    })
    .get('/api/page/bases', async ({ query, services, principal }) => unwrap(await services.bases.ofPage(principal, query.path)), {
      query: t.Object({ path: t.String() }),
    })
    .get('/api/bases/:id', async ({ params, services, principal }) => ({ base: unwrap(await services.bases.get(principal, params.id)) }), { params: baseId })
    .patch('/api/bases/:id', async ({ params, body, services, principal }) => ({ base: unwrap(await services.bases.update(principal, params.id, body)) }), {
      params: baseId,
      body: t.Object({
        name: t.Optional(t.String()),
        description: t.Optional(t.String()),
        kind: t.Optional(kind),
        lifecycle: t.Optional(t.Union([t.Literal('active'), t.Literal('archived')])),
      }),
    })
    .delete('/api/bases/:id', async ({ params, services, principal }) => unwrap(await services.bases.remove(principal, params.id)), { params: baseId })

    .post('/api/bases/:id/properties', async ({ params, body, services, principal }) =>
      unwrap(await services.bases.addProperty(principal, params.id, body)), {
      params: baseId,
      body: t.Object({ ...property, after, expectedVersion: t.Number() }),
    })
    .patch('/api/bases/:id/properties/:propertyId', async ({ params, body, services, principal }) =>
      unwrap(await services.bases.updateProperty(principal, params.id, params.propertyId, body)), {
      params: propertyId,
      body: t.Object({
        name: t.Optional(t.String()),
        type: t.Optional(t.String()),
        config: checkedLater,
        after,
        expectedVersion: t.Number(),
        dryRun: t.Optional(t.Boolean()),
        acceptLoss: t.Optional(t.Boolean()),
      }),
    })
    .delete('/api/bases/:id/properties/:propertyId', async ({ params, query, services, principal }) =>
      ({ base: unwrap(await services.bases.removeProperty(principal, params.id, params.propertyId, query.expectedVersion)) }), {
      params: propertyId,
      query: t.Object({ expectedVersion: t.Numeric() }),
    })

    .post('/api/bases/:id/views', async ({ params, body, services, principal }) =>
      ({ view: unwrap(await services.bases.addView(principal, params.id, body)) }), {
      params: baseId,
      body: t.Object({ name: t.String(), type: t.Optional(t.String()), config: checkedLater, page: t.Optional(t.String()), copyOf: t.Optional(t.String()) }),
    })
    .get('/api/base-views/:viewId', async ({ params, services, principal }) => unwrap(await services.bases.view(principal, params.viewId)), { params: viewId })
    .patch('/api/base-views/:viewId', async ({ params, body, services, principal }) =>
      ({ view: unwrap(await services.bases.updateView(principal, params.viewId, body)) }), {
      params: viewId,
      body: t.Object({ name: t.Optional(t.String()), type: t.Optional(t.String()), config: checkedLater, after, expectedVersion: t.Number() }),
    })
    .delete('/api/base-views/:viewId', async ({ params, services, principal }) => unwrap(await services.bases.removeView(principal, params.viewId)), { params: viewId })

    // A query can be long, so it is sent like a form although it changes nothing.
    .post('/api/bases/:id/query', async ({ params, body, services, principal }) => unwrap(await services.bases.query(principal, params.id, body)), {
      params: baseId,
      body: t.Object({
        view: t.Optional(t.String()),
        filter: checkedLater,
        sorts: checkedLater,
        groupBy: checkedLater,
        aggregates: checkedLater,
        group: t.Optional(t.Array(t.Union([t.String(), t.Null()]))),
        search: t.Optional(t.String()),
        cursor: t.Optional(t.Union([t.String(), t.Null()])),
        limit: t.Optional(t.Number()),
        count: t.Optional(t.Boolean()),
        timeZone: t.Optional(t.String()),
      }),
    })
    .get('/api/bases/:id/people', async ({ params, query, services, principal }) =>
      ({ people: unwrap(await services.bases.people(principal, params.id, query.q ?? '')) }), {
      params: baseId,
      query: t.Object({ q: t.Optional(t.String()) }),
    })
    .get('/api/bases/:id/pages', async ({ params, query, services, principal }) =>
      ({ pages: unwrap(await services.bases.linkable(principal, params.id, query.q ?? '')) }), {
      params: baseId,
      query: t.Object({ q: t.Optional(t.String()) }),
    })
    .post('/api/bases/:id/rows', async ({ params, body, services, principal }) => {
      const { page, row, references } = unwrap(await services.bases.addRow(principal, params.id, body))
      await runPageWrite(pageWriteEffects, { action: 'created', page, principal, auditAction: 'page.create', automationType: 'page.created' })
      return { row, references, page: withoutHtml(page) }
    }, {
      params: baseId,
      body: t.Object({ title: t.String(), content: t.Optional(t.String()), values: t.Optional(t.Record(t.String(), t.Unknown())), after }),
    })
    .post('/api/bases/:id/rows/adopt', async ({ params, body, services, principal }) => unwrap(await services.bases.adoptPage(principal, params.id, body.path)), {
      params: baseId,
      body: t.Object({ path: t.String() }),
    })
    .get('/api/bases/:id/rows/:rowId', async ({ params, services, principal }) => unwrap(await services.bases.row(principal, params.id, params.rowId)), { params: rowId })
    .patch('/api/bases/:id/rows/:rowId', async ({ params, body, services, principal }) =>
      unwrap(await services.bases.updateRow(principal, params.id, params.rowId, body as Parameters<typeof services.bases.updateRow>[3])), {
      params: rowId,
      body: t.Object({
        values: t.Optional(t.Record(t.String(), t.Unknown())),
        after,
        expected: t.Optional(t.Record(t.String(), t.Unknown())),
        expectedVersion: t.Optional(t.Number()),
      }),
    })
    .delete('/api/bases/:id/rows/:rowId', async ({ params, services, principal }) => unwrap(await services.bases.releaseRow(principal, params.id, params.rowId)), { params: rowId })
