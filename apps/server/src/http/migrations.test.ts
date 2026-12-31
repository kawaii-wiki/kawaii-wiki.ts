/** Import jobs as an administrator sees them, from the upload to the rollback. */
import { afterEach, describe, expect, test } from 'bun:test'
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { userMention } from '@kawaii-wiki/core'
import { createDb, type DB } from '../db/client.ts'
import { xmlExport } from '../migration/confluence/test-space.ts'
import { PNG, zipOf } from '../migration/test-support.ts'
import type { MigrationImportedView, MigrationItemView, MigrationJobDetails } from '../migration/views.ts'
import { createApp, type App, type AppDeps } from './app.ts'
import { createSqliteDatabaseAdapter } from './database-adapter.ts'
import { testEnv } from './test-support.ts'

const TIMEOUT_MS = 30_000

interface Fixture {
  readonly db: DB
  readonly dir: string
  readonly app: App
  readonly logs: Array<Record<string, unknown>>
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

const startApp = (db: DB, dir: string, logs: Array<Record<string, unknown>>, change: Partial<AppDeps> = {}): App => {
  const log = (entry: object) => { logs.push({ ...entry }) }
  return createApp({ database: createSqliteDatabaseAdapter(db), env: testEnv(dir), logger: { info: log, warn: log, error: log }, ...change })
}

const createFixture = async (change: Partial<AppDeps> = {}): Promise<Fixture> => {
  const dir = mkdtempSync(join(tmpdir(), 'migrations-'))
  const db = createDb(':memory:')
  const logs: Array<Record<string, unknown>> = []
  const app = startApp(db, dir, logs, change)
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

const guestsRead = async ({ app, admin }: Fixture): Promise<boolean> =>
  (await send<{ guestsRead: boolean }>(app, 'GET', '/api/admin/migration-sources', admin)).guestsRead

const importedInto = async ({ app, admin }: Fixture): Promise<MigrationImportedView[]> =>
  (await send<{ imported: MigrationImportedView[] }>(app, 'GET', '/api/admin/migration-sources', admin)).imported

const createJob = async ({ app, admin }: Fixture, archive: Uint8Array, target = {}, continues?: string): Promise<Job> => {
  const job = await jobOf(send(app, 'POST', '/api/admin/migrations', admin, { adapter: 'markdown-zip', name: 'Notes', target, continues }))
  return jobOf(send(app, 'PUT', `/api/admin/migrations/${job.id}/source?offset=0`, admin, archive))
}
const stageJob = async (fixture: Fixture, archive: Uint8Array, target = {}, continues?: string): Promise<Job> => {
  const { id } = await createJob(fixture, archive, target, continues)
  await act(fixture, id, 'check')
  return act(fixture, id, 'prepare')
}
const applyJob = async (fixture: Fixture, archive: Uint8Array, target = {}, continues?: string): Promise<Job> =>
  act(fixture, (await stageJob(fixture, archive, target, continues)).id, 'apply', { backupConfirmed: true })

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

    const base = `/api/admin/migrations/${uploaded.id}`
    expect(await send(fixture.app, 'GET', `${base}/roll-back`, fixture.admin))
      .toEqual({ forecast: { pages: { removed: 2, restored: 0 }, unpublished: { count: 0, examples: [] }, kept: [], files: 1, databases: { removed: 0, kept: 0 } } })
    expect(await send(fixture.app, 'POST', `${base}/publish`, fixture.admin, { after: -1 })).toEqual({ published: 2, failed: 0, next: null })
    expect((await request(fixture.app, 'POST', `${base}/publish`, fixture.admin, { after: -2 })).status).toBeGreaterThanOrEqual(400)

    const withdrawn = await act(fixture, uploaded.id, 'roll-back')
    expect(withdrawn).toMatchObject({ phase: 'rollback', status: 'done', outcome: 'complete' })
    expect(paths(fixture)).toEqual([])
    expect((await send<{ assets: unknown[] }>(fixture.app, 'GET', '/api/assets', fixture.admin)).assets).toEqual([])
    expect((await itemsOf(fixture, uploaded.id, 'state=withdrawn&kind=page')).map(({ path }) => path)).toEqual(['notes/home', 'notes/guide/start'])

    // Every step has one entry, and the pages are in the report instead.
    const events = fixture.logs.filter(({ type, action }) => type === 'audit' && String(action).startsWith('migration.'))
    expect(events.map(({ action, phase }) => (phase ? `${action} ${phase}` : action))).toEqual([
      'migration.create', 'migration.check', 'migration.prepare', 'migration.apply', 'migration.finish apply', 'migration.publish', 'migration.roll_back',
      'migration.finish rollback',
    ])
    expect(events[4]).toMatchObject({ outcome: 'complete', pages: { created: 2 }, assets: { created: 1 } })
  }, TIMEOUT_MS)

  test('run with an API key of an administrator for as long as the key is valid', async () => {
    const fixture = await createFixture()
    const { app, admin } = fixture
    const { apiKey, secret } = await send<{ apiKey: { id: string }; secret: string }>(app, 'POST', '/api/admin/api-keys', admin, { name: 'Import', role: 'admin' })
    const first = await stageJob({ ...fixture, admin: secret }, zipOf(NOTES))
    expect(await act({ ...fixture, admin: secret }, first.id, 'apply', { backupConfirmed: true })).toMatchObject({ status: 'done', outcome: 'complete' })

    const second = await stageJob(fixture, zipOf({ 'later.md': 'Later' }))
    await send(app, 'DELETE', `/api/admin/api-keys/${apiKey.id}`, admin)
    fixture.db.$client.prepare("UPDATE migration_jobs SET phase = 'apply', status = 'active', actor_id = ?, next_attempt_at = 0 WHERE id = ?")
      .run(`api-key:${apiKey.id}`, second.id)
    // Another job wakes the runner, which then also finds this one.
    await stageJob(fixture, zipOf(NOTES))
    expect(await settle(fixture, second.id)).toMatchObject({ phase: 'apply', status: 'failed', reason: 'actor' })
    expect(paths(fixture)).toEqual(['guide/start', 'home'])
    expect(await act(fixture, second.id, 'resume')).toMatchObject({ status: 'done', outcome: 'complete' })
  }, TIMEOUT_MS)

  test('without a change in the source change nothing', async () => {
    const fixture = await createFixture()
    await applyJob(fixture, zipOf(NOTES))
    const before = fixture.db.$client.prepare('SELECT id, updated_at FROM pages ORDER BY id').all()
    const [notes] = await importedInto(fixture)
    expect(notes).toMatchObject({ adapter: 'markdown-zip', name: 'Notes', pathPrefix: '', pages: 2, assets: 1 })
    const again = await applyJob(fixture, zipOf(NOTES), {}, notes!.id)
    expect(again).toMatchObject({ status: 'done', outcome: 'complete', continues: { name: 'Notes', importedAt: notes!.importedAt }, summary: { pages: { unchanged: 2 }, assets: { unchanged: 1 } } })
    expect(again.sameAs).toHaveLength(1)
    expect(fixture.db.$client.prepare('SELECT id, updated_at FROM pages ORDER BY id').all()).toEqual(before)
  }, TIMEOUT_MS)

  test('do not take another archive for a newer version because its files have the same names', async () => {
    const fixture = await createFixture()
    await applyJob(fixture, zipOf({ 'README.md': 'Team A' }))
    const other = await applyJob(fixture, zipOf({ 'README.md': 'Team B' }))
    expect(other).toMatchObject({ outcome: 'partial', continues: null, summary: { pages: { conflicts: 1, updated: 0 } } })
    expect((await itemsOf(fixture, other.id)).map(({ path, reason }) => [path, reason])).toEqual([['readme', 'path-taken']])
    expect(await contentOf(fixture, 'readme')).toBe('Team A')
    const unknown = await request(fixture.app, 'POST', '/api/admin/migrations', fixture.admin, { adapter: 'markdown-zip', continues: 'unknown' })
    expect([unknown.status, await unknown.json()]).toMatchObject([422, { error: { field: 'continues' } }])
  }, TIMEOUT_MS)

  test('leave comments at their text, and tell nobody about the people that a text mentions', async () => {
    const fixture = await createFixture()
    const { app, admin } = fixture
    const [rita, sam] = [await register(app, 'rita'), await register(app, 'sam')]
    const mentionsOf = async (token: string): Promise<string[]> =>
      (await send<{ notifications: Array<{ kind: string; path: string }> }>(app, 'GET', '/api/notifications', token)).notifications
        .filter(({ kind }) => kind === 'mention').map(({ path }) => path)
    const mention = async (token: string): Promise<string> => {
      const { user } = await send<{ user: { id: string; name: string } }>(app, 'GET', '/api/auth/me', token)
      return userMention(user)
    }
    const [toRita, toSam] = [await mention(rita), await mention(sam)]
    const thread = async () =>
      (await send<{ comments: Array<{ body: string; anchor: { exact: string; state: string } }> }>(app, 'GET', '/api/page/comments?path=plan', rita)).comments
        .map(({ body, anchor }) => [body, anchor.exact, anchor.state])

    await applyJob(fixture, zipOf({ 'plan.md': `Ask ${toRita} about the rollback.\n` }), { defaultStatus: 'verified' })
    await send(app, 'POST', '/api/page/comments', rita, { path: 'plan', body: 'Which one?', anchor: { blockId: 'p-000000', exact: 'the rollback' } })
    const newer = await applyJob(fixture, zipOf({ 'plan.md': `# Plan\n\nAsk ${toSam} first.\n\nAsk ${toRita} about the rollback.\n` }), {}, (await importedInto(fixture))[0]!.id)
    expect(newer).toMatchObject({ outcome: 'complete', summary: { pages: { updated: 1 } } })
    expect(await thread()).toEqual([['Which one?', 'the rollback', 'attached']])

    expect(await act(fixture, newer.id, 'roll-back')).toMatchObject({ status: 'done', outcome: 'complete' })
    expect(await contentOf(fixture, 'plan')).toBe(`Ask ${toRita} about the rollback.\n`)
    expect(await thread()).toEqual([['Which one?', 'the rollback', 'attached']])

    await send(app, 'POST', '/api/pages', admin, { path: 'written', title: 'Written', content: `Ask ${toRita} and ${toSam}.`, status: 'verified' })
    expect([await mentionsOf(rita), await mentionsOf(sam)]).toEqual([['written'], ['written']])
  }, TIMEOUT_MS)

  test('need a confirmed backup, and steps in the right order', async () => {
    const fixture = await createFixture()
    const { app, admin } = fixture
    const { id } = await createJob(fixture, zipOf(NOTES))
    const status = async (action: string, body?: unknown) => (await request(app, 'POST', `/api/admin/migrations/${id}/${action}`, admin, body)).status
    expect(await status('prepare')).toBe(409)
    expect(await status('roll-back')).toBe(409)
    await act(fixture, id, 'check')
    await act(fixture, id, 'prepare')
    expect(await status('apply', { backupConfirmed: false })).toBe(422)
    expect(await status('apply', {})).toBe(422)
    expect(paths(fixture)).toEqual([])
    expect((await request(app, 'GET', '/api/admin/migrations/unknown', admin)).status).toBe(404)
  }, TIMEOUT_MS)

  test('go on after a restart of the server', async () => {
    const fixture = await createFixture()
    const { id } = await stageJob(fixture, zipOf(NOTES))
    // What a server leaves behind that dies while it applies a job.
    fixture.db.$client.exec(`UPDATE migration_jobs SET phase = 'apply', status = 'active', claim_id = 'dead', next_attempt_at = 1, attempts = 1,
      actor_id = (SELECT id FROM users)`)
    const app = startApp(fixture.db, fixture.dir, fixture.logs)
    const { id: other } = await createJob({ ...fixture, app }, zipOf(NOTES))
    await send(app, 'POST', `/api/admin/migrations/${other}/check`, fixture.admin)
    expect(await settle({ ...fixture, app }, id)).toMatchObject({ phase: 'apply', status: 'done', outcome: 'complete' })
    expect(paths(fixture)).toEqual(['guide/start', 'home'])
  }, TIMEOUT_MS)

  test('says whether pages can be read without signing in', async () => {
    const fixture = await createFixture()
    expect(await guestsRead(fixture)).toBe(true)
    await send(fixture.app, 'PUT', '/api/admin/settings', fixture.admin, { privateWiki: true })
    expect(await guestsRead(fixture)).toBe(false)
  })

  test('are for administrators only, also what they have read so far', async () => {
    const fixture = await createFixture()
    const { app, dir, admin } = fixture
    const { id } = await stageJob(fixture, zipOf({ ...NOTES, 'secret.md': 'HIDDEN-BODY' }))
    const [item] = await itemsOf(fixture, id)
    const editor = await register(app, 'editor')
    const base = `/api/admin/migrations/${id}`
    const routes: Array<[string, string, unknown?]> = [
      ['GET', '/api/admin/migration-sources'], ['GET', '/api/admin/migrations'], ['POST', '/api/admin/migrations', { adapter: 'markdown-zip' }],
      ['GET', base], ['DELETE', base], ['PUT', `${base}/source?offset=0`, new Uint8Array([1])], ['POST', `${base}/check`], ['POST', `${base}/prepare`],
      ['POST', `${base}/apply`, { backupConfirmed: true }], ['POST', `${base}/cancel`], ['POST', `${base}/resume`], ['POST', `${base}/roll-back`],
      ['GET', `${base}/roll-back`], ['POST', `${base}/publish`, { after: -1 }], ['GET', `${base}/items/${item!.id}/compare`],
      ['GET', `${base}/items`], ['PATCH', `${base}/items/${item!.id}`, { included: false }], ['GET', `${base}/log`], ['GET', `${base}/log?format=text`],
      ['GET', `${base}/report`], ['GET', `${base}/report?format=html`],
      ['GET', '/api/admin/migration-identities'], ['PUT', '/api/admin/migration-identities/anyone', { userId: null }],
      ['GET', '/api/admin/migration-groups'], ['PUT', '/api/admin/migration-groups/any', { groupKey: null }],
    ]
    for (const [method, path, body] of routes) {
      for (const token of [undefined, editor]) expect([path, (await request(app, method, path, token, body)).status]).toEqual([path, 403])
    }
    expect((await jobOf(send(app, 'GET', base, admin))).status).toBe('waiting')

    // Nothing of it is in a page, a search, an asset or a download.
    for (const token of [undefined, editor, admin]) {
      for (const path of ['/api/pages', '/api/search?q=BODY', '/api/graph', '/feed.xml', '/api/admin/pages', '/api/export/site', '/api/assets']) {
        expect(await (await request(app, 'GET', path, token)).text()).not.toContain('HIDDEN')
      }
    }
    const names = readdirSync(join(dir, 'migrations'))
    expect(names.length).toBeGreaterThan(1)
    for (const name of names) {
      const [key = '', rest = ''] = name.split(/\.(.*)/)
      for (const path of [name, `migrations/${name}`, `migrations/${key}/${rest}`, `..%2Fmigrations%2F${name}`, `migrations%2F${key}%2F${rest}`]) {
        expect([path, (await request(app, 'GET', `/assets/${path}`, admin)).status]).toEqual([path, 404])
      }
    }
    const details = JSON.stringify([await send(app, 'GET', base, admin), await send(app, 'GET', '/api/admin/migrations', admin)])
    for (const name of names) expect(details).not.toContain(name.split('.')[0]!)
  }, TIMEOUT_MS)

  test('brought pages whose comments, history and names a later restriction closes', async () => {
    const fixture = await createFixture()
    const { app, admin } = fixture
    const join_ = (name: string) => send<{ token: string; user: { id: string } }>(
      app, 'POST', '/api/auth/register', undefined, { email: `${name}@example.com`, name, password: 'password' },
    )
    const named = await join_('named')
    const other = await join_('other')
    const { id } = await jobOf(send(app, 'POST', '/api/admin/migrations', admin, {
      adapter: 'confluence-xml', options: { history: true }, target: { defaultStatus: 'verified' },
    }))
    await send(app, 'PUT', `/api/admin/migrations/${id}/source?offset=0`, admin, xmlExport())
    await act(fixture, id, 'check')
    await act(fixture, id, 'prepare')
    await act(fixture, id, 'apply', { backupConfirmed: true })

    const ask = async (token: string, path: string): Promise<{ status: number; text: string }> => {
      const response = await request(app, 'GET', path, token)
      return { status: response.status, text: await response.text() }
    }
    const ofThePage = ['/api/page?path=docs/guide', '/api/page/comments?path=docs/guide', '/api/page/history?path=docs/guide']
    const statuses = async (token: string) => await Promise.all(ofThePage.map(async (path) => (await ask(token, path)).status))
    // What the comments of the source say, which only the page's readers may find.
    const found = async (token: string) => (await ask(token, '/api/search?q=knows')).text.includes('docs/guide')
    expect(await statuses(other.token)).toEqual([200, 200, 200])
    expect(await found(other.token)).toBe(true)

    await send(app, 'PUT', '/api/page/access', admin, {
      path: 'docs/guide', scope: 'page', members: [{ subjectType: 'user', subjectId: named.user.id, role: 'viewer' }],
    })
    expect(await statuses(other.token)).toEqual([404, 404, 404])
    expect(await found(other.token)).toBe(false)
    expect(await statuses(named.token)).toEqual([200, 200, 200])
    expect((await ask(named.token, ofThePage[1]!)).text).toContain('Aoi')
    // What the job itself tells, with the titles and names of the source, stays with administrators.
    for (const path of [`/api/admin/migrations/${id}/items`, `/api/admin/migrations/${id}/report`, '/api/admin/migration-identities']) {
      expect((await ask(named.token, path)).status).toBe(403)
    }
  }, TIMEOUT_MS)

  test('send their report and log as downloads that run nothing', async () => {
    const fixture = await createFixture()
    const { id } = await applyJob(fixture, zipOf({ 'a.md': '---\ntitle: <script>alert(1)</script>\n---\nText' }))
    for (const [path, type] of [['report', 'application/json'], ['report?format=csv', 'text/csv'], ['report?format=html&lang=ja', 'text/html'], ['log?format=text', 'text/plain']]) {
      const response = await request(fixture.app, 'GET', `/api/admin/migrations/${id}/${path}`, fixture.admin)
      expect(response.headers.get('content-type')).toBe(`${type}; charset=utf-8`)
      expect(response.headers.get('content-disposition')).toStartWith('attachment; filename="import-')
      const text = await response.text()
      expect(text.length).toBeGreaterThan(50)
      if (type === 'text/html') expect(text).not.toContain('<script>')
    }
    const { entries } = await send<{ entries: Array<{ code: string }> }>(fixture.app, 'GET', `/api/admin/migrations/${id}/log`, fixture.admin)
    expect(entries.map(({ code }) => code)).toEqual(['preflight-waiting', 'stage-waiting', 'apply-done'])
  }, TIMEOUT_MS)

  test('tell each webhook about each page once', async () => {
    const received: Array<{ type: string; path: string }> = []
    const fixture = await createFixture({
      webhookResolver: async () => ['93.184.216.34'],
      webhookFetcher: async (_url, init) => {
        const { type, data } = JSON.parse(String(init?.body)) as { type: string; data: { page?: { path: string }; asset?: { filename: string } } }
        received.push({ type, path: data.page?.path ?? data.asset?.filename ?? '' })
        return new Response('ok')
      },
    })
    await send(fixture.app, 'POST', '/api/admin/webhooks', fixture.admin, {
      targetUrl: 'https://example.com/hook', secret: 'signing-secret', eventTypes: ['page.created', 'page.updated', 'page.deleted', 'asset.uploaded'],
    })
    await applyJob(fixture, zipOf(NOTES))
    for (let tries = 0; received.length < 3 && tries < 200; tries += 1) await Bun.sleep(10)
    expect(received).toEqual([
      { type: 'asset.uploaded', path: 'logo.png' }, { type: 'page.created', path: 'home' }, { type: 'page.created', path: 'guide/start' },
    ])
  }, TIMEOUT_MS)
})

describe('where pages came from', () => {
  test('is part of a backup, so that a restored wiki updates the same pages', async () => {
    const source = await createFixture()
    await applyJob(source, zipOf(NOTES))
    await send(source.app, 'PUT', '/api/page?path=home', source.admin, { content: 'Changed by a person' })
    const backup = await send<{ pages: Array<{ path: string; origins: object[] }> }>(source.app, 'GET', '/api/export/site', source.admin)
    expect(backup.pages.find(({ path }) => path === 'home')?.origins).toMatchObject([{ externalId: 'page:home.md', unchanged: false }])
    expect(JSON.stringify(backup)).not.toContain('jobId')

    const target = await createFixture()
    await send(target.app, 'POST', '/api/import/site', target.admin, { pages: backup.pages })
    const again = await send<typeof backup>(target.app, 'GET', '/api/export/site', target.admin)
    expect(again.pages.map(({ path, origins }) => ({ path, origins }))).toEqual(backup.pages.map(({ path, origins }) => ({ path, origins })))

    // The jobs are not in the backup, so the name of the import is gone.
    const [earlier] = await importedInto(target)
    expect(earlier).toMatchObject({ adapter: 'markdown-zip', name: null, pages: 2 })
    const job = await applyJob(target, zipOf({ ...NOTES, 'home.md': '# Home 2\n', 'guide/start.md': '# Start 2\n' }), {}, earlier!.id)
    const items = await itemsOf(target, job.id, 'kind=page')
    expect(items.map(({ path, state, reason }) => [path, state, reason])).toEqual([['home', 'skipped', 'changed-here'], ['guide/start', 'applied', null]])
    expect(paths(target)).toEqual(['guide/start', 'home'])
  }, TIMEOUT_MS)

  test('is only taken from a backup as far as it makes sense', async () => {
    const fixture = await createFixture()
    const { app, admin, db } = fixture
    const origins = [null, 5, {}, { source: 'x', externalId: 'y', sourceHash: 'a', appliedHash: 'b', url: 'javascript:alert(1)', metadata: 'no', importedAt: 'no' }]
    const { results } = await send<{ results: Array<{ ok: boolean }> }>(app, 'POST', '/api/import/site', admin, {
      pages: [{ path: 'a', title: 'A', content: 'A', labels: '[]', origins }],
    })
    expect(results).toMatchObject([{ ok: true }])
    expect(db.$client.prepare('SELECT source, url, metadata, target_version, imported_at FROM content_origins').all())
      .toEqual([{ source: 'x', url: null, metadata: '{}', target_version: 0, imported_at: 0 }])
    expect(await importedInto(fixture)).toEqual([])
  }, TIMEOUT_MS)

  test('is known for a full archive of another wiki, with labels, order and files', async () => {
    const source = await createFixture()
    await send(source.app, 'POST', '/api/pages', source.admin, { path: 'docs/a', title: 'A', content: '[B](/docs/b) [[docs/b]]', labels: ['x'], navOrder: 2, status: 'verified' })
    await send(source.app, 'POST', '/api/pages', source.admin, { path: 'docs/b', title: 'B', content: 'B', status: 'verified' })
    const archive = new Uint8Array(await (await request(source.app, 'GET', '/api/export/site?format=zip', source.admin)).arrayBuffer())
    const target = await createFixture()
    expect((await applyJob(target, archive)).outcome).toBe('complete')
    const pick = async ({ app, admin }: Fixture) => {
      const { page } = await send<{ page: Record<string, unknown> }>(app, 'GET', '/api/page?path=docs/a', admin)
      const { title, content, labels, navOrder, status } = page
      return { title, content, labels, navOrder, status }
    }
    expect(await pick(target)).toEqual(await pick(source))
    expect(readFileSync(join(target.dir, 'migrations', readdirSync(join(target.dir, 'migrations'))[0]!)).equals(archive)).toBe(true)
  }, TIMEOUT_MS)
})

describe('import jobs and spaces', () => {
  const account = async ({ app }: Fixture, name: string): Promise<{ token: string; id: string }> => {
    const { token, user } = await send<{ token: string; user: { id: string } }>(app, 'POST', '/api/auth/register', undefined, {
      email: `${name}@example.com`, name, password: 'password',
    })
    return { token, id: user.id }
  }
  const foldersOf = ({ db }: Fixture): Array<[string, string]> =>
    (db.$client.prepare('SELECT filename, folder FROM assets WHERE deleted_at IS NULL ORDER BY filename').all() as Array<{ filename: string; folder: string }>)
      .map(({ filename, folder }) => [filename, folder])
  const addressesOf = ({ db }: Fixture): string[] =>
    (db.$client.prepare('SELECT storage_name FROM assets').all() as Array<{ storage_name: string }>).map(({ storage_name: name }) => `/assets/${name}`)
  /** Everything that an administrator can read about a job. */
  const wordsOf = async ({ app, admin }: Fixture, id: string): Promise<string> => {
    const base = `/api/admin/migrations/${id}`
    const texts = ['', '/items', '/log', '/log?format=text', '/report', '/report?format=csv'].map(async (part) => (await request(app, 'GET', `${base}${part}`, admin)).text())
    return (await Promise.all([...texts, request(app, 'GET', '/api/admin/migration-sources', admin).then((answer) => answer.text())])).join('\n')
  }

  test('keep the files of a space for members in it, and take them back from there', async () => {
    const fixture = await createFixture()
    const { app, admin } = fixture
    const viewer = await account(fixture, 'viewer')
    await send(app, 'POST', '/api/spaces', admin, { key: 'team', name: 'Team', access: 'members' })
    const statusOf = async (path: string, token?: string) => (await request(app, 'GET', path, token)).status

    // `unused.png` is on no page, so only its folder says where it belongs.
    const into = await applyJob(fixture, zipOf({ ...NOTES, 'img/unused.png': PNG }), { pathPrefix: 'team' })
    expect(into.outcome).toBe('complete')
    expect(foldersOf(fixture)).toEqual([['logo.png', 'team/img'], ['unused.png', 'team/img']])
    for (const address of addressesOf(fixture)) {
      expect([await statusOf(address), await statusOf(address, viewer.token), await statusOf(address, admin)]).toEqual([404, 404, 200])
    }
    expect(await act(fixture, into.id, 'roll-back')).toMatchObject({ outcome: 'complete', summary: { pages: { withdrawn: 2 }, assets: { withdrawn: 2, kept: 0 } } })
    expect(foldersOf(fixture)).toEqual([])

    // Without a folder for the import, the folders in the archive name the spaces.
    const top = await applyJob(fixture, zipOf({ 'team/a.md': '![](../pics/used.png)', 'team/b.png': PNG, 'pics/used.png': PNG, 'pics/other.png': PNG }))
    expect(foldersOf(fixture)).toEqual([['b.png', 'team'], ['other.png', 'pics'], ['used.png', 'team/pics']])
    expect(await act(fixture, top.id, 'roll-back')).toMatchObject({ outcome: 'complete', summary: { assets: { withdrawn: 3, kept: 0 } } })

    // Whoever files one elsewhere has changed it.
    const moved = await applyJob(fixture, zipOf({ 'x.md': 'X', 'x.png': PNG }), { pathPrefix: 'team' })
    const [file] = (await send<{ assets: Array<{ id: string }> }>(app, 'GET', '/api/assets', admin)).assets
    await send(app, 'PATCH', `/api/assets/${file!.id}`, admin, { folder: 'kept' })
    expect(await act(fixture, moved.id, 'roll-back')).toMatchObject({ outcome: 'partial', summary: { assets: { withdrawn: 0, kept: 1 } } })
    expect(foldersOf(fixture)).toEqual([['x.png', 'team/kept']])
  }, TIMEOUT_MS)

  test('take a page that somebody moved into a personal space for gone, and tell nobody where it is', async () => {
    const fixture = await createFixture()
    const { app, admin, db } = fixture
    const owner = await account(fixture, 'owner')
    await send(app, 'PUT', '/api/admin/users/role', admin, { userId: owner.id, role: 'editor' })
    await send(app, 'PUT', '/api/admin/settings', admin, { personalSpaces: true })
    const { space } = await send<{ space: { key: string } }>(app, 'POST', '/api/spaces/personal', owner.token, { name: 'Mine' })
    const first = await applyJob(fixture, zipOf(NOTES))
    const [source] = await importedInto(fixture)

    // Planned as an update, and gone when the import comes to it.
    const files = { ...NOTES, 'home.md': '# Home 2\n\n![Logo](img/logo.png)\n', 'guide/start.md': '# Start 2\n\nBack [home](../home.md).\n' }
    const staged = await stageJob(fixture, zipOf(files), { conflicts: 'replace' }, source!.id)
    expect((await itemsOf(fixture, staged.id, 'kind=page')).map(({ path, action }) => [path, action])).toEqual([['home', 'update'], ['guide/start', 'update']])
    await send(app, 'POST', '/api/page/move', owner.token, { oldPath: 'home', newPath: `${space.key}/home` })
    expect(foldersOf(fixture)).toEqual([['logo.png', `${space.key}/img`]])
    const mine = () => send<{ page: { id: string; content: string; updatedAt: number } }>(app, 'GET', `/api/page?path=${space.key}/home`, owner.token)
    const before = await mine()

    // An archive without the page cannot link to it any more.
    const without = await applyJob(fixture, zipOf({ 'guide/start.md': '# Start 1\n\nBack [home](../home.md).\n' }), { conflicts: 'replace' }, source!.id)
    expect((await itemsOf(fixture, without.id)).map(({ path, issues }) => [path, issues.map(({ code }) => code)])).toEqual([['guide/start', ['link-removed']]])
    expect(await contentOf(fixture, 'guide/start')).toContain('[home](../home.md)')

    // It is not brought back where others can read it, and its file does not come a second time.
    const second = await act(fixture, staged.id, 'apply', { backupConfirmed: true })
    expect(second).toMatchObject({ outcome: 'partial', summary: { pages: { updated: 1, conflicts: 1 }, assets: { conflicts: 1 } } })
    expect(paths(fixture)).toEqual(['guide/start', `${space.key}/home`])
    expect(await contentOf(fixture, 'guide/start')).toContain('[home](../home.md)')

    // The page and its file are no longer the business of the first import.
    await act(fixture, first.id, 'roll-back')
    expect((await itemsOf(fixture, first.id)).map(({ title, state, reason }) => [title, state, reason]).sort()).toEqual([
      ['Getting started', 'kept', 'imported-again'], ['home', 'withdrawn', 'already-gone'], ['logo.png', 'withdrawn', 'already-gone'],
    ])
    expect(await mine()).toEqual(before)
    expect(db.$client.prepare('SELECT count(*) AS n FROM assets WHERE deleted_at IS NULL').get()).toEqual({ n: 1 })
    for (const { id } of [first, without, second]) expect(await wordsOf(fixture, id)).not.toContain(space.key)

    // Every administrator can read a job, so none goes into a personal space, not even their own.
    const own = (await send<{ space: { key: string } }>(app, 'POST', '/api/spaces/personal', admin, { name: 'Mine' })).space.key
    const refusalOf = async (method: string, path: string, body: unknown) => {
      const answer = await request(app, method, path, admin, body)
      return [answer.status, (await answer.json() as { error: { message: string } }).error.message]
    }
    const refused = [422, 'An import cannot go into a personal space']
    expect(await refusalOf('POST', '/api/admin/migrations', { adapter: 'markdown-zip', target: { pathPrefix: `${own}/in` } })).toEqual(refused)
    const last = await stageJob(fixture, zipOf({ 'c.md': 'C', [`${own}/d.md`]: 'D', [`${own}/d.png`]: PNG }))
    const items = await itemsOf(fixture, last.id)
    expect(items.map(({ title, action, reason }) => [title, action, reason])).toEqual([['c', 'create', null], ['d', 'none', 'space-closed'], ['d.png', 'none', 'space-closed']])
    expect(await refusalOf('PATCH', `/api/admin/migrations/${last.id}/items/${items[0]!.id}`, { path: `${own}/c` })).toEqual(refused)
  }, TIMEOUT_MS)

  test('say in the preview that nothing goes into an archived space', async () => {
    const fixture = await createFixture()
    const { app, admin } = fixture
    const first = await applyJob(fixture, zipOf({ 'old/a.md': 'A', 'old/b.md': 'B' }))
    const [source] = await importedInto(fixture)
    const linkFrom = async (path: string): Promise<string> => {
      await applyJob(fixture, zipOf({ [`${path}.md`]: '[A](../old/a.md)' }), {}, source!.id)
      return await contentOf(fixture, path)
    }
    await send(app, 'POST', '/api/spaces/old/archive', admin)
    const files = zipOf({ 'old/a.md': 'A', 'old/b.md': 'B2', 'old/c.md': 'C', 'old/x.png': PNG, 'new/d.md': 'D' })
    const staged = await stageJob(fixture, files, { conflicts: 'replace' }, source!.id)
    const planned = [
      ['old/a', 'none', 'unchanged'], ['old/b', 'none', 'space-closed'], ['old/c', 'none', 'space-closed'], [null, 'none', 'space-closed'], ['new/d', 'create', null],
    ]
    const planOf = async () => new Set((await itemsOf(fixture, staged.id)).map(({ path, action, reason }) => JSON.stringify([path, action, reason])))
    expect(await planOf()).toEqual(new Set(planned.map((item) => JSON.stringify(item))))
    expect(await act(fixture, staged.id, 'apply', { backupConfirmed: true })).toMatchObject({ outcome: 'partial', summary: { pages: { created: 1, unchanged: 1, failed: 2 } } })
    expect(paths(fixture)).toEqual(['new/d', 'old/a', 'old/b'])
    expect(await contentOf(fixture, 'old/b')).toBe('B')

    // Links lead to an archived page, but not to one that nobody can open. A rollback finds both.
    expect(await linkFrom('new/e')).toBe('[A](/old/a)')
    await send(app, 'DELETE', '/api/spaces/old', admin)
    expect(await linkFrom('new/f')).toBe('[A](../old/a.md)')
    expect(await act(fixture, first.id, 'roll-back')).toMatchObject({ outcome: 'complete', summary: { pages: { withdrawn: 2 } } })
    expect(paths(fixture)).toEqual(['new/d', 'new/e', 'new/f'])
  }, TIMEOUT_MS)
})
