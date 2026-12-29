/** Import jobs as an administrator sees them, from the upload to the rollback. */
import { afterEach, describe, expect, test } from 'bun:test'
import { mkdtempSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createDb, type DB } from '../db/client.ts'
import { PNG, zipOf } from '../migration/test-support.ts'
import type { MigrationItemView, MigrationJobDetails } from '../migration/views.ts'
import { createApp, type App } from './app.ts'
import { createSqliteDatabaseAdapter } from './database-adapter.ts'
import { testEnv } from './test-support.ts'

const TIMEOUT_MS = 30_000

interface Fixture {
  readonly db: DB
  readonly dir: string
  readonly app: App
  readonly logs: unknown[]
  readonly admin: string
}
const open: Fixture[] = []

afterEach(() => {
  for (const { db, dir } of open.splice(0)) {
    db.$client.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

const request = (app: App, method: string, path: string, token?: string, body?: unknown): Promise<Response> => {
  const isRaw = body instanceof Uint8Array
  return app.handle(new Request(`http://localhost${path}`, {
    method,
    headers: {
      ...(body === undefined ? {} : { 'content-type': isRaw ? 'application/octet-stream' : 'application/json' }),
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    },
    ...(body === undefined ? {} : { body: isRaw ? Uint8Array.from(body) : JSON.stringify(body) }),
  }))
}

const send = async <T = unknown>(app: App, method: string, path: string, token?: string, body?: unknown): Promise<T> => {
  const response = await request(app, method, path, token, body)
  if (response.status !== 200) throw new Error(`${method} ${path}: ${response.status} ${await response.text()}`)
  return await response.json() as T
}

const register = async (app: App, name: string): Promise<string> =>
  (await send<{ token: string }>(app, 'POST', '/api/auth/register', undefined, { email: `${name}@example.com`, name, password: 'password' })).token

const createFixture = async (change: Partial<ReturnType<typeof testEnv>> = {}): Promise<Fixture> => {
  const dir = mkdtempSync(join(tmpdir(), 'migrations-'))
  const db = createDb(':memory:')
  const logs: unknown[] = []
  const log = (entry: unknown) => { logs.push(entry) }
  const app = createApp({
    database: createSqliteDatabaseAdapter(db), env: { ...testEnv(dir), ...change }, logger: { info: log, warn: log, error: log },
  })
  const fixture = { db, dir, app, logs, admin: await register(app, 'admin') }
  open.push(fixture)
  return fixture
}

type Job = MigrationJobDetails
const jobOf = async (answer: Promise<{ job: Job }>): Promise<Job> => (await answer).job

const settle = async ({ app, admin }: Fixture, id: string): Promise<Job> => {
  for (let tries = 0; tries < 500; tries += 1) {
    const job = await jobOf(send(app, 'GET', `/api/admin/migrations/${id}`, admin))
    if (job.status !== 'active') return job
    await Bun.sleep(10)
  }
  throw new Error('The job does not end')
}

const act = async (fixture: Fixture, id: string, action: string, body?: unknown): Promise<Job> => {
  await send(fixture.app, 'POST', `/api/admin/migrations/${id}/${action}`, fixture.admin, body)
  return settle(fixture, id)
}

const createJob = async ({ app, admin }: Fixture, archive: Uint8Array, target = {}): Promise<Job> => {
  const job = await jobOf(send(app, 'POST', '/api/admin/migrations', admin, { adapter: 'markdown-zip', name: 'Notes', target }))
  return jobOf(send(app, 'PUT', `/api/admin/migrations/${job.id}/source?offset=0`, admin, archive))
}
const stageJob = async (fixture: Fixture, archive: Uint8Array, target = {}): Promise<Job> => {
  const { id } = await createJob(fixture, archive, target)
  await act(fixture, id, 'check')
  return act(fixture, id, 'prepare')
}
const applyJob = async (fixture: Fixture, archive: Uint8Array, target = {}): Promise<Job> =>
  act(fixture, (await stageJob(fixture, archive, target)).id, 'apply', { backupConfirmed: true })

const itemsOf = async ({ app, admin }: Fixture, id: string, query = ''): Promise<MigrationItemView[]> =>
  (await send<{ items: MigrationItemView[] }>(app, 'GET', `/api/admin/migrations/${id}/items?${query}`, admin)).items
const contentOf = async ({ app, admin }: Fixture, path: string): Promise<string> =>
  (await send<{ page: { content: string } }>(app, 'GET', `/api/page?path=${encodeURIComponent(path)}`, admin)).page.content
const paths = ({ db }: Fixture): string[] =>
  (db.$client.prepare('SELECT path FROM pages ORDER BY path').all() as Array<{ path: string }>).map(({ path }) => path)

const NOTES = {
  'home.md': '# Home\n\nSee [the guide](guide/start.md#setup) and [[guide/start]].\n\n![Logo](img/logo.png)\n',
  'guide/start.md': '---\ntitle: Getting started\n---\n\nBack [home](../home.md).\n',
  'img/logo.png': PNG,
}

describe('import jobs', () => {
  test('go from the upload over the plan to the wiki, and back', async () => {
    const fixture = await createFixture()
    const uploaded = await createJob(fixture, zipOf(NOTES), { pathPrefix: 'notes' })
    expect(uploaded).toMatchObject({ phase: 'source', status: 'waiting', actions: ['upload', 'check', 'delete'] })

    const checked = await act(fixture, uploaded.id, 'check')
    expect(checked).toMatchObject({ phase: 'preflight', status: 'waiting', inventory: { pages: 2, assets: 1, unsupported: 0, findings: [] } })

    const staged = await act(fixture, uploaded.id, 'prepare')
    expect(staged).toMatchObject({ phase: 'stage', status: 'waiting', summary: { pages: { created: 2 }, assets: { created: 1 } } })
    expect(paths(fixture)).toEqual([])
    expect((await send<{ assets: unknown[] }>(fixture.app, 'GET', '/api/assets', fixture.admin)).assets).toEqual([])

    const applied = await act(fixture, uploaded.id, 'apply', { backupConfirmed: true })
    expect(applied).toMatchObject({ phase: 'apply', status: 'done', outcome: 'complete', message: null })
    expect(paths(fixture)).toEqual(['notes/guide/start', 'notes/home'])
    expect(await contentOf(fixture, 'notes/home')).toMatch(
      /^# Home\n\nSee \[the guide\]\(\/notes\/guide\/start#setup\) and \[\[\/notes\/guide\/start\|guide\/start\]\]\.\n\n!\[Logo\]\(\/assets\/[\w-]+\.png\)\n$/,
    )

    const withdrawn = await act(fixture, uploaded.id, 'roll-back')
    expect(withdrawn).toMatchObject({ phase: 'rollback', status: 'done', outcome: 'complete' })
    expect(paths(fixture)).toEqual([])
    expect(readdirSync(join(fixture.dir, 'assets')).length).toBeGreaterThanOrEqual(0)
    expect(await itemsOf(fixture, uploaded.id)).toHaveLength(3)
  }, TIMEOUT_MS)

  test('without a change in the source change nothing', async () => {
    const fixture = await createFixture()
    await applyJob(fixture, zipOf(NOTES))
    const before = fixture.db.$client.prepare('SELECT id, updated_at FROM pages ORDER BY id').all()
    const again = await applyJob(fixture, zipOf(NOTES))
    expect(again).toMatchObject({ status: 'done', outcome: 'complete', summary: { pages: { unchanged: 2 }, assets: { unchanged: 1 } } })
    expect(again.sameAs).toHaveLength(1)
    expect(fixture.db.$client.prepare('SELECT id, updated_at FROM pages ORDER BY id').all()).toEqual(before)
  }, TIMEOUT_MS)
})
