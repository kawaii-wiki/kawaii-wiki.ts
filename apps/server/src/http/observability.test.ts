/** `/api/metrics` and tracing through the whole app: off unless asked for, and saying nothing of the wiki. */
import { afterEach, describe, expect, test } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createDb, type DB } from '../db/client.ts'
import { loadEnv } from '../env.ts'
import { createMetrics } from '../observability/metrics.ts'
import { createApp, type App } from './app.ts'
import { createSqliteDatabaseAdapter } from './database-adapter.ts'
import { testEnv } from './test-support.ts'

const silent = { info: () => {}, warn: () => {}, error: () => {} }
const TOKEN = 'metrics-token-for-tests'
const open: { db: DB; app: App; dir: string }[] = []

const start = (observability?: ReturnType<typeof testEnv>['observability']): App => {
  const dir = mkdtempSync(join(tmpdir(), 'observability-'))
  const db = createDb(':memory:')
  const app = createApp({
    database: createSqliteDatabaseAdapter(db), env: { ...testEnv(dir), ...(observability ? { observability } : {}) },
    logger: silent, metrics: createMetrics(),
  })
  open.push({ db, app, dir })
  return app
}

afterEach(() => {
  for (const { db, app, dir } of open.splice(0)) {
    app.server?.stop(true)
    db.$client.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

const call = (app: App, method: string, path: string, token?: string, body?: unknown): Promise<Response> =>
  app.handle(new Request(`http://localhost${path}`, {
    method,
    headers: { ...(body === undefined ? {} : { 'content-type': 'application/json' }), ...(token ? { authorization: `Bearer ${token}` } : {}) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  }))

const writeSomething = async (app: App): Promise<string> => {
  const registered = await (await call(app, 'POST', '/api/auth/register', undefined, {
    email: 'quentin@example.test', name: 'Quentin Hidden', password: 'password-for-tests',
  })).json() as { token: string }
  await call(app, 'POST', '/api/pages', registered.token, { path: 'payroll/severance-plan', title: 'Severance plan', content: 'Nobody may know.' })
  await call(app, 'GET', '/api/page?path=payroll/severance-plan', registered.token)
  await call(app, 'GET', '/api/shared/very-secret-link')
  await call(app, 'GET', '/no-such/private-address?q=very-secret-query')
  return registered.token
}

describe('metrics endpoint', () => {
  test('is not there unless a token is set', async () => {
    const app = start()
    expect((await call(app, 'GET', '/api/metrics')).status).toBe(404)
    expect((await call(app, 'GET', '/api/metrics', TOKEN)).status).toBe(404)
  })

  test('answers its token only, not a signed-in administrator', async () => {
    const app = start({ metricsToken: TOKEN, tracing: null })
    const admin = await writeSomething(app)
    for (const token of [undefined, admin, `${TOKEN}x`, TOKEN.slice(0, -1)]) {
      const refused = await call(app, 'GET', '/api/metrics', token)
      expect(refused.status).toBe(401)
      expect(await refused.text()).not.toContain('kawaii_wiki')
    }
    const allowed = await call(app, 'GET', '/api/metrics', TOKEN)
    expect(allowed.status).toBe(200)
    expect(allowed.headers.get('content-type')).toContain('text/plain')
  })

  test('names routes and statuses, and nothing that is in the wiki', async () => {
    const app = start({ metricsToken: TOKEN, tracing: null })
    await writeSomething(app)
    const text = await (await call(app, 'GET', '/api/metrics', TOKEN)).text()
    expect(text).toContain('kawaii_wiki_http_requests_total{method="POST",route="/api/pages",status="200"} 1')
    expect(text).toContain('route="/api/page",status="200"} 1')
    expect(text).toContain('kawaii_wiki_http_request_duration_seconds_count{method="POST",route="/api/auth/register"} 1')
    for (const secret of ['severance', 'Severance', 'payroll', 'quentin', 'Quentin', 'very-secret', 'private-address', 'no-such', TOKEN]) {
      expect(text).not.toContain(secret)
    }
  })
})

describe('tracing through the app', () => {
  test('sends a request and its data calls to the collector, and nothing of the wiki', async () => {
    const bodies: string[] = []
    const collector = Bun.serve({
      port: 0,
      fetch: async (request) => { bodies.push(await request.text()); return new Response('{}') },
    })
    try {
      const stopping = new AbortController()
      const dir = mkdtempSync(join(tmpdir(), 'observability-'))
      const db = createDb(':memory:')
      const app = createApp({
        database: createSqliteDatabaseAdapter(db),
        env: { ...testEnv(dir), observability: { metricsToken: null, tracing: { endpoint: `http://localhost:${collector.port}/v1/traces`, authorization: null } } },
        logger: silent, metrics: createMetrics(), stopping: stopping.signal,
      })
      open.push({ db, app, dir })
      await writeSomething(app)
      stopping.abort()
      for (let waited = 0; bodies.length === 0 && waited < 100; waited += 1) await Bun.sleep(20)
      const spans = bodies.flatMap((body) => JSON.parse(body).resourceSpans[0].scopeSpans[0].spans as { name: string; kind: number; spanId: string; parentSpanId?: string }[])
      const create = spans.find((span) => span.name === 'POST /api/pages')!
      expect(create).toBeDefined()
      expect(spans.filter((span) => span.parentSpanId === create.spanId).length).toBeGreaterThan(0)
      expect(spans.filter((span) => span.kind === 1).every((span) => /^[A-Za-z]+\.[A-Za-z]+$/.test(span.name))).toBe(true)
      for (const secret of ['severance', 'Severance', 'payroll', 'quentin', 'Quentin', 'very-secret', 'Nobody may know']) {
        expect(bodies.join('')).not.toContain(secret)
      }
    } finally {
      collector.stop(true)
    }
  })
})

describe('settings', () => {
  test('are off by default, and refuse a short token or an address that is no URL', () => {
    expect(loadEnv({}).observability).toEqual({ metricsToken: null, tracing: null })
    expect(loadEnv({ KAWAII_WIKI_METRICS_TOKEN: TOKEN }).observability?.metricsToken).toBe(TOKEN)
    expect(() => loadEnv({ KAWAII_WIKI_METRICS_TOKEN: 'short' })).toThrow('at least 16')
    expect(() => loadEnv({ KAWAII_WIKI_TRACING_ENDPOINT: 'collector:4318' })).toThrow('http or https')
    expect(loadEnv({ OTEL_EXPORTER_OTLP_ENDPOINT: 'http://elsewhere:4318' }).observability?.tracing).toBeNull()
    expect(loadEnv({ KAWAII_WIKI_TRACING_ENDPOINT: 'http://localhost:4318/v1/traces', KAWAII_WIKI_TRACING_AUTHORIZATION: 'Bearer x' }).observability?.tracing)
      .toEqual({ endpoint: 'http://localhost:4318/v1/traces', authorization: 'Bearer x' })
  })
})
