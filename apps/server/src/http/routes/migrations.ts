import { t } from 'elysia'
import { unauthorized, type Principal } from '@kawaii-wiki/core'
import { RESOLVABLE } from '../../migration/plan.ts'
import type { MigrationReport, MigrationService } from '../../migration/service.ts'
import type { BaseApp } from '../base.ts'
import { HttpError, unwrap } from '../errors.ts'

const pageStatusSchema = t.Union([
  t.Literal('draft'),
  t.Literal('in-review'),
  t.Literal('verified'),
  t.Literal('outdated'),
])

const itemStateSchema = t.Union([
  t.Literal('staged'), t.Literal('writing'), t.Literal('written'), t.Literal('applied'), t.Literal('skipped'),
  t.Literal('failed'), t.Literal('withdrawing'), t.Literal('withdrawn'), t.Literal('kept'),
])

const limitSchema = t.Optional(t.Numeric({ minimum: 1, maximum: 200 }))
const offsetSchema = t.Optional(t.Numeric({ minimum: 0 }))

const REPORT_TYPES = { json: 'application/json', csv: 'text/csv', html: 'text/html', log: 'text/plain' } as const

export interface MigrationRoutesContext {
  readonly migrations: MigrationService
}

/** All of these are below `/api/admin`, which only administrators may use. */
const administrator = (principal: Principal | null): Principal => {
  if (!principal) throw new HttpError(unauthorized())
  return principal
}

const download = ({ filename, parts }: MigrationReport, type: keyof typeof REPORT_TYPES): Response => {
  const encoder = new TextEncoder()
  const iterator = parts[Symbol.asyncIterator]()
  const body = new ReadableStream<Uint8Array>({
    async pull(controller) {
      const { done, value } = await iterator.next()
      if (done) controller.close()
      else controller.enqueue(encoder.encode(value))
    },
    async cancel() {
      await iterator.return?.()
    },
  })
  return new Response(body, {
    headers: {
      'content-type': `${REPORT_TYPES[type]}; charset=utf-8`,
      'content-disposition': `attachment; filename="${filename}"`,
      'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'",
      'x-content-type-options': 'nosniff',
      'cache-control': 'no-store',
    },
  })
}

export const createMigrationRoutes = ({ migrations }: MigrationRoutesContext) => (app: BaseApp) =>
  app
    .get('/api/admin/migration-sources', async () => ({
      sources: migrations.adapters(), imported: await migrations.imported(), guestsRead: await migrations.guestsRead(),
    }))
    .get('/api/admin/migration-identities', ({ query }) =>
      migrations.identities({ limit: query.limit ?? 50, offset: query.offset ?? 0 }), {
      query: t.Object({ limit: limitSchema, offset: offsetSchema }),
    })
    .put('/api/admin/migration-identities/:id', async ({ params, body, principal }) =>
      unwrap(await migrations.mapIdentity(params.id, body.userId, administrator(principal))), {
      body: t.Object({ userId: t.Union([t.String({ minLength: 1, maxLength: 200 }), t.Null()]) }),
    })
    .get('/api/admin/migration-groups', ({ query }) =>
      migrations.groups({ limit: query.limit ?? 50, offset: query.offset ?? 0 }), {
      query: t.Object({ limit: limitSchema, offset: offsetSchema }),
    })
    .put('/api/admin/migration-groups/:id', async ({ params, body, principal }) =>
      unwrap(await migrations.mapGroup(params.id, body.groupKey, administrator(principal))), {
      body: t.Object({ groupKey: t.Union([t.String({ minLength: 1, maxLength: 200 }), t.Null()]) }),
    })
    .get('/api/admin/migrations', ({ query }) =>
      migrations.list({ limit: query.limit ?? 50, offset: query.offset ?? 0 }), {
      query: t.Object({ limit: limitSchema, offset: offsetSchema }),
    })
    .post('/api/admin/migrations', async ({ body, principal }) =>
      ({ job: unwrap(await migrations.create(body, administrator(principal))) }), {
      body: t.Object({
        adapter: t.String({ maxLength: 100 }),
        name: t.Optional(t.String({ maxLength: 500 })),
        target: t.Optional(t.Object({
          pathPrefix: t.Optional(t.String({ maxLength: 500 })),
          conflicts: t.Optional(t.Union([t.Literal('keep'), t.Literal('replace'), t.Literal('review')])),
          defaultStatus: t.Optional(pageStatusSchema),
          restrictedSpace: t.Optional(t.String({ maxLength: 200 })),
          mapRestrictions: t.Optional(t.Boolean()),
          mapSpacePermissions: t.Optional(t.Boolean()),
        })),
        continues: t.Optional(t.String({ maxLength: 100 })),
        options: t.Optional(t.Record(t.String(), t.Union([t.String(), t.Boolean()]))),
        secrets: t.Optional(t.Record(t.String(), t.String({ maxLength: 10_000 }))),
      }),
    })
    .get('/api/admin/migrations/:id', async ({ params }) => ({ job: unwrap(await migrations.get(params.id)) }))
    .delete('/api/admin/migrations/:id', async ({ params, principal }) =>
      unwrap(await migrations.remove(params.id, administrator(principal))))
    .put('/api/admin/migrations/:id/source', async ({ params, query, body }) =>
      ({ job: unwrap(await migrations.upload(params.id, query.offset, new Uint8Array(body as ArrayBuffer))) }), {
      parse: 'arrayBuffer',
      query: t.Object({ offset: t.Numeric({ minimum: 0 }) }),
    })
    .post('/api/admin/migrations/:id/check', async ({ params, principal }) =>
      ({ job: unwrap(await migrations.check(params.id, administrator(principal))) }))
    .post('/api/admin/migrations/:id/prepare', async ({ params, principal }) =>
      ({ job: unwrap(await migrations.prepare(params.id, administrator(principal))) }))
    .post('/api/admin/migrations/:id/apply', async ({ params, body, principal }) =>
      ({ job: unwrap(await migrations.apply(params.id, body.backupConfirmed, administrator(principal))) }), {
      body: t.Object({ backupConfirmed: t.Boolean() }),
    })
    .post('/api/admin/migrations/:id/cancel', async ({ params, principal }) =>
      ({ job: unwrap(await migrations.cancel(params.id, administrator(principal))) }))
    .post('/api/admin/migrations/:id/resume', async ({ params, principal }) =>
      ({ job: unwrap(await migrations.resume(params.id, administrator(principal))) }))
    .post('/api/admin/migrations/:id/roll-back', async ({ params, principal }) =>
      ({ job: unwrap(await migrations.rollBack(params.id, administrator(principal))) }))
    .get('/api/admin/migrations/:id/roll-back', async ({ params }) => ({ forecast: unwrap(await migrations.forecastRollBack(params.id)) }))
    .post('/api/admin/migrations/:id/publish', async ({ params, body, principal }) =>
      unwrap(await migrations.publish(params.id, body.after, administrator(principal), body.changedUntil)), {
      body: t.Object({ after: t.Number({ minimum: -1 }), changedUntil: t.Optional(t.Number({ minimum: 0 })) }),
    })
    .get('/api/admin/migrations/:id/items/:itemId/compare', async ({ params }) =>
      unwrap(await migrations.compare(params.id, params.itemId)))
    .get('/api/admin/migrations/:id/items', async ({ params, query }) => {
      const { limit = 50, offset = 0, state, conflicts, ...filter } = query
      return { items: unwrap(await migrations.items(params.id, {
        ...filter,
        ...(state ? { states: [state] } : {}),
        // An archived database has one of these reasons, and nothing to decide.
        ...(conflicts ? { reasons: [...RESOLVABLE], kind: 'page' as const } : {}),
      }, { limit, offset })) }
    }, {
      query: t.Object({
        limit: limitSchema,
        offset: offsetSchema,
        kind: t.Optional(t.Union([t.Literal('page'), t.Literal('asset'), t.Literal('base'), t.Literal('other')])),
        state: t.Optional(itemStateSchema),
        action: t.Optional(t.Union([t.Literal('create'), t.Literal('update'), t.Literal('none')])),
        reason: t.Optional(t.String({ maxLength: 100 })),
        withIssues: t.Optional(t.BooleanString()),
        /** Only conflicts that an administrator can decide either way. */
        conflicts: t.Optional(t.BooleanString()),
      }),
    })
    .patch('/api/admin/migrations/:id/items/:itemId', async ({ params, body, principal }) =>
      ({ item: unwrap(await migrations.decide(params.id, params.itemId, body, administrator(principal))) }), {
      body: t.Object({
        included: t.Optional(t.Boolean()),
        path: t.Optional(t.String({ maxLength: 1_000 })),
        resolution: t.Optional(t.Union([t.Literal('source'), t.Literal('target'), t.Null()])),
      }),
    })
    .get('/api/admin/migrations/:id/log', async ({ params, query }) =>
      query.format === 'text'
        ? download(unwrap(await migrations.logText(params.id)), 'log')
        : { entries: unwrap(await migrations.log(params.id, query.after ?? 0, query.limit ?? 100)) }, {
      query: t.Object({
        after: t.Optional(t.Numeric({ minimum: 0 })),
        limit: limitSchema,
        format: t.Optional(t.Union([t.Literal('json'), t.Literal('text')])),
      }),
    })
    .get('/api/admin/migrations/:id/report', async ({ params, query, request, server }) => {
      const format = query.format ?? 'json'
      // Checking a large job takes longer than a connection may be quiet for.
      server?.timeout(request, 0)
      return download(unwrap(await migrations.report(params.id, format, query.lang ?? 'en', {
        section: query.section, hashFiles: query.files === 'hash',
      })), format)
    }, {
      query: t.Object({
        format: t.Optional(t.Union([t.Literal('json'), t.Literal('csv'), t.Literal('html')])),
        lang: t.Optional(t.Union([t.Literal('en'), t.Literal('ja')])),
        /** `checks` for what has to be seen to before a cut-over; `items` for the report without it. */
        section: t.Optional(t.Union([t.Literal('all'), t.Literal('items'), t.Literal('checks')])),
        /** `hash` reads every imported file back and compares it with what was read from the source. */
        files: t.Optional(t.Literal('hash')),
      }),
    })
