/** Bases sent to the fake of Notion, read back, and imported again. */
import { afterEach, describe, expect, test } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createDb, type DB } from '../db/client.ts'
import { createApp } from '../http/app.ts'
import { createSqliteDatabaseAdapter } from '../http/database-adapter.ts'
import { testEnv } from '../http/test-support.ts'
import { notionApiAdapter } from '../migration/adapters/notion-api.ts'
import { type FakeOptions, hex, ID, notion, TOKEN, type Workspace, workspace } from '../migration/notion/test-workspace.ts'
import { createTestProcess, createTestWiki, type TestProcess, valueOf } from '../migration/test-support.ts'
import { markdownFor } from './send.ts'
import { contentOf, createAccount, createSender, differences, importDatabase, seedSample, sendBase, type Connection, type Step, verifyRoundTrip } from './round-trip.ts'

const TIMEOUT_MS = 60_000
/** The rate that Notion allows would make the tests wait. */
const RATE = 1_000
const ADAPTERS = [{ ...notionApiAdapter, requestsPerSecond: undefined }]
const open: Array<{ db: DB; dir: string }> = []

afterEach(() => {
  for (const { db, dir } of open.splice(0)) {
    db.$client.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

const setup = async (space: Workspace = workspace(), options: FakeOptions = {}) => {
  const dir = mkdtempSync(join(tmpdir(), 'notion-send-'))
  const db = createDb(':memory:')
  open.push({ db, dir })
  const wiki = await createTestWiki(createSqliteDatabaseAdapter(db), dir)
  const fake = notion(space, { pageSize: 100, ...options })
  const process = createTestProcess(wiki, { adapters: ADAPTERS, fetcher: fake.fetcher })
  const resolver = async () => ['93.184.216.34']
  const connection: Connection = { token: TOKEN, parent: hex(ID.home), fetcher: fake.fetcher, resolver, requestsPerSecond: RATE }
  return { db, process, wiki, space, requests: fake.requests, connection, sender: createSender(process, connection) }
}

const account = async (process: TestProcess, name: string) => await createAccount(process, name, `${name.toLowerCase()}@example.com`)
const sample = async (process: TestProcess) => await seedSample(process, await account(process, 'Aoi'))

const textOf = (space: Workspace): string => JSON.stringify([space.databases, space.sources, space.pages, space.blocks])
const writesIn = (requests: ReadonlyArray<{ method: string; url: URL }>) =>
  requests.filter(({ method, url }) => method === 'PATCH' || (method === 'POST' && !/\/query$|\/search$/.test(url.pathname)))

describe('a Base sent to Notion', () => {
  test('reads a page of unfinished pictures once', () => {
    const started = performance.now()
    markdownFor('!['.repeat(150_000), '')
    markdownFor('![]('.repeat(100_000), '')
    expect(performance.now() - started).toBeLessThan(2_000)
    expect(markdownFor('a ![diagram](/assets/a.png) b', '')).toBe('a (image: diagram) b')
  }, TIMEOUT_MS)

  test('is told of before anything is written, arrives, and reads back as it is here', async () => {
    const { process, sender, connection, requests, space, wiki } = await setup()
    const { base } = await sample(process)

    const preview = valueOf(await sender.preview(wiki.admin, base.id, connection))
    expect(writesIn(requests)).toEqual([])
    expect(preview).toMatchObject({ parent: { title: 'Home' }, existing: null, rows: 3 })
    expect(preview.columns.find(({ name }) => name === 'Owner')?.kind).toBe('people')
    expect(preview.columns.find(({ name }) => name === 'Blocked by')?.kind).toBe('relation')
    expect(preview.remarks).toEqual([
      { code: 'options-renamed', column: 'Kind', count: 1 },
      { code: 'computed-values', column: 'Twice' },
      { code: 'record-values', column: 'Added' },
      { code: 'pictures-left-out', count: 1 },
    ])

    const report = await sendBase(sender, process, base.id, connection)
    expect(report).toMatchObject({ rows: 3, added: 3, alreadyThere: 0, matching: 3, differingCount: 0, missingCount: 0, extra: 0, textNotSentCount: 0 })
    const written = textOf(space)
    expect(written).toContain('(image: diagram)')
    expect(written).toContain('https://wiki.example.com/team/tasks')
    expect(written).not.toContain('/assets/abc.png')
    expect(written).not.toContain(TOKEN)
  }, TIMEOUT_MS)

  test('passes the round trip that scripts/verify-notion.ts runs against a real workspace', async () => {
    const { process, connection } = await setup()
    const steps: Step[] = []
    const databases: string[] = []
    await verifyRoundTrip(process, connection, (step) => steps.push(step), (url) => databases.push(url))
    expect(steps.filter(({ passed }) => !passed)).toEqual([])
    expect(steps.map(({ what }) => what.split(':')[0])).toEqual([
      'Base to Notion', 'Notion to Base', 'Imported Base to Notion again', 'Import again', 'Sending once more adds nothing',
    ])
    expect(databases).toHaveLength(2)
  }, TIMEOUT_MS)

  test('that was imported from Notion goes back and is imported again as it was', async () => {
    const { process, sender, connection, wiki } = await setup()
    await account(process, 'Aoi')
    const source = await importDatabase(process, `https://www.notion.so/${hex(ID.tasks)}`, TOKEN)
    const report = await sendBase(sender, process, source, connection)
    expect(report).toMatchObject({ rows: 2, matching: 2 })
    const again = await importDatabase(process, report.url, TOKEN)
    const before = await contentOf(process, source)
    expect(before.rows.get('First task')?.size).toBeGreaterThan(3)
    expect(differences(before, await contentOf(process, again), { types: false })).toEqual([])
    expect(valueOf(await wiki.services.bases.list(wiki.admin))).toHaveLength(2)
  }, TIMEOUT_MS)

  test('is not sent twice, and goes on after an answer that got lost', async () => {
    // Notion makes the second row and answers with an error, as when a request times out.
    const { process, sender, connection, space, wiki } = await setup(workspace(), { lost: 2 })
    const { base } = await sample(process)
    const databases = space.databases.length
    const pages = space.pages.length

    await expect(sendBase(sender, process, base.id, connection)).rejects.toThrow('status 500')
    expect(sender.status(wiki.admin, base.id)).toMatchObject({ state: 'failed', failure: { code: 'unavailable' } })
    expect(space.pages).toHaveLength(pages + 2)

    const preview = valueOf(await sender.preview(wiki.admin, base.id, connection))
    expect(preview.existing).toMatchObject({ rows: 2, missing: 1 })
    expect(await sendBase(sender, process, base.id, connection)).toMatchObject({ added: 1, alreadyThere: 2, matching: 3 })
    expect(await sendBase(sender, process, base.id, connection)).toMatchObject({ added: 0, alreadyThere: 3, matching: 3 })
    expect(space.databases).toHaveLength(databases + 1)
    expect(space.pages).toHaveLength(pages + 3)
  }, TIMEOUT_MS)

  test('can be stopped while it is sending, and goes on later', async () => {
    const { process, sender, connection, space, wiki } = await setup()
    const { base } = await sample(process)
    const pages = space.pages.length
    let stopping: Promise<unknown> | undefined
    let rows = 0
    const slow = createSender(process, {
      ...connection,
      // Stops while the first row is being made: Notion takes it all the same.
      fetcher: async (url, init, pinned) => {
        if (init?.method === 'POST' && String(url).endsWith('/pages') && (rows += 1) === 1) stopping = slow.stop(wiki.admin, base.id)
        return await connection.fetcher!(url, init, pinned)
      },
    })
    const preview = valueOf(await slow.preview(wiki.admin, base.id, connection))
    valueOf(await slow.send(wiki.admin, base.id, { ...connection, confirm: preview.confirm }))
    await slow.settled(base.id)
    await stopping
    expect(slow.status(wiki.admin, base.id)).toMatchObject({
      state: 'failed', failure: { code: 'stopped' }, parent: { title: 'Home' }, url: expect.stringContaining('notion.so'),
    })
    expect(space.pages).toHaveLength(pages + 1)
    // Only the one who sent is told where it went.
    expect(slow.status({ id: 'other', role: 'admin' }, base.id)).not.toHaveProperty('url')
    expect(await sendBase(sender, process, base.id, connection)).toMatchObject({ added: 2, alreadyThere: 1, matching: 3 })
    expect(space.pages).toHaveLength(pages + 3)
  }, TIMEOUT_MS)

  test('leaves what was changed in Notion as it is, and says that it differs', async () => {
    const { process, sender, connection, space } = await setup()
    const { base } = await sample(process)
    await sendBase(sender, process, base.id, connection)
    const second = space.pages.find((page) => JSON.stringify(page.properties).includes('"Second"'))! as any
    second.properties.Note.rich_text = [{ plain_text: 'changed there', text: { content: 'changed there' } }]
    second.properties['Blocked by'].relation = []

    const report = await sendBase(sender, process, base.id, connection)
    // The link that was taken away is set again; the text that somebody wrote stays.
    expect(report).toMatchObject({ added: 0, matching: 2, differing: [{ title: 'Second', columns: ['Note'], url: expect.stringMatching(/notion\.so\/[0-9a-f]{32}$/) }] })
  }, TIMEOUT_MS)

  test('links to another Base once that one is there, and has relations of more than 25 rows', async () => {
    const { process, sender, connection, wiki } = await setup()
    const { services, admin } = wiki
    valueOf(await services.pages.create({ path: 'team/projects', title: 'Projects', content: '' }, admin))
    valueOf(await services.pages.create({ path: 'team/work', title: 'Work', content: '' }, admin))
    const projects = valueOf(await services.bases.create(admin, { page: 'team/projects', name: 'Projects' }))
    const work = valueOf(await services.bases.create(admin, { page: 'team/work', name: 'Work' }))
    const made = valueOf(await services.bases.addProperty(admin, work.id, {
      name: 'Projects', type: 'relation', config: { relation: { base: projects.id } }, expectedVersion: work.schemaVersion,
    }))
    const ids: string[] = []
    for (let index = 0; index < 30; index += 1) {
      ids.push(valueOf(await services.bases.addRow(admin, projects.id, { title: `P${index}` })).page.id)
    }
    valueOf(await services.bases.addRow(admin, work.id, { title: 'All of them', values: { [made.property.id]: ids } }))

    const early = valueOf(await sender.preview(admin, work.id, connection))
    expect(early.remarks).toContainEqual({ code: 'relation-target-not-sent', column: 'Projects', names: ['Projects'] })

    await sendBase(sender, process, projects.id, connection)
    const preview = valueOf(await sender.preview(admin, work.id, connection))
    expect(preview.columns).toContainEqual({ name: 'Projects', kind: 'relation' })
    expect(await sendBase(sender, process, work.id, connection)).toMatchObject({ matching: 1, unlinked: 0 })
    expect(await sendBase(sender, process, work.id, connection)).toMatchObject({ added: 0, matching: 1 })
  }, TIMEOUT_MS)

  test('holds only what the sender may read', async () => {
    const { process, sender, connection, space, wiki } = await setup()
    const { services, admin } = wiki
    const mia = await account(process, 'Mia')
    const ren = await account(process, 'Ren')
    valueOf(await services.pages.create({ path: 'team/pay', title: 'Pay', content: '' }, admin))
    let base = valueOf(await services.bases.create(admin, { page: 'team/pay', name: 'Pay' }))
    const salary = valueOf(await services.bases.addProperty(admin, base.id, {
      name: 'Salary', type: 'number', access: { users: [mia.id], groups: [] }, expectedVersion: base.schemaVersion,
    }))
    base = salary.base
    valueOf(await services.bases.addRow(admin, base.id, { title: 'Open row', values: { [salary.property.id]: 4242 } }))
    const hidden = valueOf(await services.bases.addRow(admin, base.id, { title: 'Hidden row', content: 'hidden words' })).page
    valueOf(await services.restrictions.set(admin, hidden.path, {
      scope: 'subtree', members: [{ subjectType: 'user', subjectId: mia.id, role: 'editor' }],
    }, true))

    const asRen = await services.authz.principalForUser(ren)
    const preview = valueOf(await sender.preview(asRen, base.id, connection))
    expect(preview).toMatchObject({ rows: 1, columns: [{ name: 'Name', kind: 'title' }] })
    valueOf(await sender.send(asRen, base.id, { ...connection, confirm: preview.confirm }))
    await sender.settled(base.id)
    expect(sender.status(asRen, base.id)).toMatchObject({ state: 'done', report: { rows: 1, matching: 1 } })
    // Another administrator is told how it went, not the names of the rows.
    expect(sender.status(admin, base.id)).not.toHaveProperty('report')
    const written = textOf(space)
    for (const secret of ['Hidden row', 'hidden words', '4242', 'Salary']) expect(written).not.toContain(secret)
  }, TIMEOUT_MS)

  test('says what Notion refuses without saying the token, and needs the preview that is being confirmed', async () => {
    const { process, sender, connection, wiki, requests } = await setup()
    const { base } = await sample(process)
    const wrong = { ...connection, token: 'ntn_another/secret+token' }
    const refused = await sender.preview(wiki.admin, base.id, wrong)
    expect(refused).toMatchObject({ ok: false, error: { field: 'notion-unauthorized' } })
    expect(JSON.stringify(refused)).not.toContain(wrong.token)

    const stale = await sender.send(wiki.admin, base.id, { ...connection, confirm: 'no preview' })
    expect(stale).toMatchObject({ ok: false, error: { kind: 'conflict' } })
    expect(writesIn(requests)).toEqual([])
  }, TIMEOUT_MS)

  test('is for administrators over HTTP, and the token reaches neither the log nor the database', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'notion-send-http-'))
    const db = createDb(':memory:')
    open.push({ db, dir })
    const logs: unknown[] = []
    const log = (entry: object) => { logs.push(entry) }
    const space = workspace()
    const app = createApp({
      database: createSqliteDatabaseAdapter(db), env: testEnv(dir), logger: { info: log, warn: log, error: log },
      webhookFetcher: notion(space).fetcher, webhookResolver: async () => ['93.184.216.34'],
    })
    const call = (method: string, path: string, token?: string, body?: unknown) => app.handle(new Request(`http://localhost${path}`, {
      method, headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
      ...(body ? { body: JSON.stringify(body) } : {}),
    }))
    const register = async (name: string) => (await (await call('POST', '/api/auth/register', undefined, { email: `${name}@example.com`, name, password: 'password' })).json()).token as string
    const admin = await register('admin')
    const reader = await register('reader')
    const done = async (path: string, body: unknown) => {
      const response = await call('POST', path, admin, body)
      expect(response.status).toBe(200)
      return await response.json()
    }
    await done('/api/pages', { path: 'books', title: 'Books', content: 'x', status: 'verified' })
    const { base } = await done('/api/bases', { page: 'books', name: 'Books' })
    await done(`/api/bases/${base.id}/rows`, { title: 'One' })

    const input = { token: TOKEN, parent: `https://www.notion.so/Home-${hex(ID.home)}` }
    // A request that is refused for its shape does not say the token back.
    for (const parent of ['x'.repeat(2_001), undefined]) {
      const refused = await call('POST', `/api/admin/bases/${base.id}/notion/preview`, admin, { ...input, parent })
      expect(refused.status).toBe(422)
      expect(await refused.text()).not.toContain(TOKEN)
    }
    expect((await call('POST', `/api/admin/bases/${base.id}/notion/preview`, reader, input)).status).toBe(403)
    expect((await call('GET', `/api/admin/bases/${base.id}/notion`)).status).toBe(403)
    const preview = await (await call('POST', `/api/admin/bases/${base.id}/notion/preview`, admin, input)).json()
    expect(preview).toMatchObject({ rows: 1 })
    expect((await call('POST', `/api/admin/bases/${base.id}/notion/send`, admin, { ...input, confirm: preview.confirm })).status).toBe(200)
    let status = { state: 'running' }
    for (let tries = 0; status.state === 'running' && tries < 500; tries += 1) {
      await Bun.sleep(20)
      status = await (await call('GET', `/api/admin/bases/${base.id}/notion`, admin)).json()
    }
    expect(status).toMatchObject({ state: 'done', report: { matching: 1 } })

    const rowsOf = (sql: string): unknown[] => db.$client.prepare(sql).all()
    const stored = (rowsOf(`SELECT name FROM sqlite_master WHERE type = 'table'`) as Array<{ name: string }>)
      .map(({ name }) => JSON.stringify(rowsOf(`SELECT * FROM "${name}"`))).join()
    expect(stored).not.toContain(TOKEN)
    expect(JSON.stringify(logs)).not.toContain(TOKEN)
  }, TIMEOUT_MS)
})
