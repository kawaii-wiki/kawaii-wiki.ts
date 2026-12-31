import { t } from 'elysia'
import { CSV_LIMITS, type Principal, conflict } from '@kawaii-wiki/core'
import type { PageRecord } from '../../repositories/pages.ts'
import { HttpError, unwrap } from '../errors.ts'
import { contentDisposition } from '../content-disposition.ts'
import type { RequestIpServer } from '../rate-limit.ts'
import type { BaseApp } from '../base.ts'
import { runPageWrite, type PageWriteEffectsInput } from '../page-write.ts'
import type { StructuredLogger } from '../../observability/logging.ts'

/** A query that takes longer is logged, so that a Base that has grown too large is noticed. */
const SLOW_QUERY_MS = 1_000

export interface BaseRoutesContext {
  readonly logger: StructuredLogger
  readonly pageWriteEffects: (input: PageWriteEffectsInput) => Promise<void>
  readonly enforceBaseLimit: (kind: 'query' | 'export' | 'import' | 'button', request: Request, server: RequestIpServer | null | undefined, principal: Principal | null) => void
}

const baseId = t.Object({ id: t.String() })
const propertyId = t.Object({ id: t.String(), propertyId: t.String() })
const rowId = t.Object({ id: t.String(), rowId: t.String() })
const viewId = t.Object({ viewId: t.String() })
const templateId = t.Object({ id: t.String(), templateId: t.String() })
const template = {
  title: t.Optional(t.String()),
  content: t.Optional(t.String()),
  values: t.Optional(t.Record(t.String(), t.Unknown())),
}
const kind = t.Union([t.Literal('page'), t.Literal('inline')])
const after = t.Optional(t.Union([t.String(), t.Null()]))
const property = { name: t.String(), type: t.String(), config: t.Optional(t.Unknown()), access: t.Optional(t.Unknown()) }
/** Filters, sort orders and settings are checked against the properties of the Base, with a message that names what is wrong. */
const checkedLater = t.Optional(t.Unknown())

/** Which rows are meant, and in which order. */
const selection = {
  view: t.Optional(t.String()),
  filter: checkedLater,
  sorts: checkedLater,
  search: t.Optional(t.String()),
  timeZone: t.Optional(t.String()),
}

const withoutHtml = ({ renderedHtml: _html, toc: _toc, ...page }: PageRecord) => page

export const createBaseRoutes = ({ logger, pageWriteEffects, enforceBaseLimit }: BaseRoutesContext) => (app: BaseApp) =>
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
        locked: t.Optional(t.Boolean()),
        defaultTemplate: t.Optional(t.Union([t.String(), t.Null()])),
        rowLayout: checkedLater,
        expectedRowLayout: checkedLater,
      }),
    })
    .delete('/api/bases/:id', async ({ params, services, principal }) => unwrap(await services.bases.remove(principal, params.id)), { params: baseId })

    .get('/api/bases/:id/properties/:propertyId/access', async ({ params, services, principal }) =>
      unwrap(await services.bases.audience(principal, params.id, params.propertyId)), { params: propertyId })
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
        access: checkedLater,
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
    .post('/api/bases/:id/query', async ({ params, body, services, principal, request, server }) => {
      enforceBaseLimit('query', request, server, principal)
      const started = performance.now()
      const result = await services.bases.query(principal, params.id, body)
      const milliseconds = Math.round(performance.now() - started)
      if (milliseconds >= SLOW_QUERY_MS) {
        // No values or filter texts: a log is read by others than the person who asked.
        logger.warn({
          type: 'bases', action: 'slow_query', baseId: params.id, milliseconds, refused: !result.ok,
          sorted: body.sorts !== undefined, grouped: body.groupBy !== undefined, totals: body.aggregates !== undefined, filtered: body.filter !== undefined,
          view: body.view,
        })
      }
      return unwrap(result)
    }, {
      params: baseId,
      body: t.Object({
        ...selection,
        groupBy: checkedLater,
        aggregates: checkedLater,
        group: t.Optional(t.Array(t.Union([t.String(), t.Null()]))),
        cursor: t.Optional(t.Union([t.String(), t.Null()])),
        limit: t.Optional(t.Number()),
        count: t.Optional(t.Boolean()),
        range: checkedLater,
        groupDates: t.Optional(t.String()),
      }),
    })
    .post('/api/bases/:id/export', async ({ params, body, services, principal, request, server }) => {
      enforceBaseLimit('export', request, server, principal)
      const { name, csv } = unwrap(await services.bases.exportCsv(principal, params.id, body))
      return new Response(csv, {
        headers: { 'content-type': 'text/csv; charset=utf-8', 'content-disposition': contentDisposition('attachment', `${name}.csv`), 'x-content-type-options': 'nosniff' },
      })
    }, {
      params: baseId,
      body: t.Object({ ...selection, columns: t.Optional(t.Array(t.String())) }),
    })
    .post('/api/bases/:id/import', async ({ params, body, services, principal, request, server }) => {
      enforceBaseLimit('import', request, server, principal)
      const run = async () => {
        const result = await services.bases.importCsv(principal, params.id, body)
        if (!result.ok) return result
        const { pages, ...answer } = result.value
        for (const page of pages) {
          await runPageWrite(pageWriteEffects, {
            action: 'created', page, principal, auditAction: 'page.create', auditData: { source: 'csv', base: params.id, importId: body.importId }, automationType: 'page.created',
          })
        }
        return { ok: true as const, value: answer }
      }
      if (body.dryRun || !body.importId || !principal) return unwrap(await run())
      // The answer can get lost after the rows were created. The same part, sent again, creates none twice.
      const part = `base-import:${params.id}:${body.importId}:${body.firstRow ?? 1}`
      const outcome = await services.idempotency.once(principal.id, part, JSON.stringify([body.columns, body.rows, body.format]), run)
      switch (outcome.kind) {
        case 'done': return outcome.value
        case 'failed': throw new HttpError(outcome.error)
        case 'mismatch': throw new HttpError(conflict('This part of the import was sent before with other rows'))
        case 'unfinished': throw new HttpError(conflict('This part of the import is still running, or it stopped halfway; look at the rows before you import it again'))
      }
    }, {
      params: baseId,
      body: t.Object({
        columns: t.Array(t.Union([t.String(), t.Null(), t.Object({ name: t.String(), type: t.String() })]), { maxItems: CSV_LIMITS.columns }),
        rows: t.Array(t.Array(t.String()), { maxItems: CSV_LIMITS.rows }),
        format: t.Optional(t.Object({ dateOrder: t.Optional(t.String()), decimal: t.Optional(t.String()), timeZone: t.Optional(t.String()) })),
        firstRow: t.Optional(t.Integer({ minimum: 1 })),
        importId: t.Optional(t.String({ minLength: 1, maxLength: 100 })),
        dryRun: t.Optional(t.Boolean()),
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
      body: t.Object({
        title: t.String(), content: t.Optional(t.String()), values: t.Optional(t.Record(t.String(), t.Unknown())), after,
        template: t.Optional(t.Union([t.String(), t.Null()])),
      }),
    })
    .get('/api/bases/:id/templates', async ({ params, services, principal }) => unwrap(await services.bases.templates(principal, params.id)), { params: baseId })
    .post('/api/bases/:id/templates', async ({ params, body, services, principal }) =>
      unwrap(await services.bases.saveTemplate(principal, params.id, null, body)), {
      params: baseId,
      body: t.Object({ name: t.String(), ...template }),
    })
    .patch('/api/bases/:id/templates/:templateId', async ({ params, body, services, principal }) =>
      unwrap(await services.bases.saveTemplate(principal, params.id, params.templateId, body)), {
      params: templateId,
      body: t.Object({ name: t.Optional(t.String()), ...template }),
    })
    .delete('/api/bases/:id/templates/:templateId', async ({ params, services, principal }) =>
      unwrap(await services.bases.removeTemplate(principal, params.id, params.templateId)), { params: templateId })
    .post('/api/bases/:id/rows/:rowId/buttons/:propertyId', async ({ params, body, services, principal, request, server }) => {
      enforceBaseLimit('button', request, server, principal)
      const press = async () => {
        let made = 0
        const result = await services.bases.pressButton(principal, params.id, params.rowId, params.propertyId, async (page) => {
          made += 1
          await runPageWrite(pageWriteEffects, {
            action: 'created', page, principal, auditAction: 'page.create', auditData: { source: 'button', base: params.id }, automationType: 'page.created',
          })
        })
        // Rows that were made stay. Thrown, the refusal leaves the requestId taken, so that sending it again makes none twice.
        if (!result.ok && made) throw new HttpError(result.error)
        return result
      }
      if (!body.requestId || !principal) return unwrap(await press())
      let answer: Extract<Awaited<ReturnType<typeof press>>, { ok: true }>['value'] | undefined
      // Only which rows were made is kept, so that a repeated press says nothing that may not be seen any more.
      const run = async () => {
        const result = await press()
        if (!result.ok) return result
        answer = result.value
        return { ok: true as const, value: result.value.created }
      }
      // A press whose answer got lost can be sent again without doing everything a second time.
      const part = `base-button:${params.id}:${params.rowId}:${body.requestId}`
      const outcome = await services.idempotency.once(principal.id, part, params.propertyId, run)
      switch (outcome.kind) {
        case 'done': {
          if (answer) return answer
          const { row, references } = unwrap(await services.bases.row(principal, params.id, params.rowId))
          const seen = await Promise.all(outcome.value.map(async ({ base, id }) => await services.bases.canSee(principal, base, id)))
          return { row, references, created: outcome.value.filter((_, index) => seen[index]) }
        }
        case 'failed': throw new HttpError(outcome.error)
        case 'mismatch': throw new HttpError(conflict('This request was used for another button'))
        case 'unfinished': throw new HttpError(conflict('The button is still running, or it stopped halfway; look at the rows before you press it again'))
      }
    }, {
      params: t.Object({ id: t.String(), rowId: t.String(), propertyId: t.String() }),
      body: t.Object({ requestId: t.Optional(t.String({ minLength: 1, maxLength: 100 })) }),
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
        before: t.Optional(t.String()),
        expected: t.Optional(t.Record(t.String(), t.Unknown())),
        expectedVersion: t.Optional(t.Number()),
      }),
    })
    .delete('/api/bases/:id/rows/:rowId', async ({ params, services, principal }) => unwrap(await services.bases.releaseRow(principal, params.id, params.rowId)), { params: rowId })
