/** Bases over HTTP: who may do what, what the others are told, and what a backup brings back. */
import { afterEach, expect, test } from 'bun:test'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createDb, type DB } from '../db/client.ts'
import { type App, createApp } from './app.ts'
import { createSqliteDatabaseAdapter } from './database-adapter.ts'
import { testEnv } from './test-support.ts'

const TIMEOUT_MS = 30_000
const opened: Array<{ db: DB; app: App; dir: string }> = []
afterEach(() => {
  for (const { db, app, dir } of opened.splice(0)) {
    app.server?.stop(true)
    db.$client.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

type Answer = { readonly status: number; readonly body: any }
type Send = (method: string, path: string, body?: unknown) => Promise<Answer>

const start = async (options: Pick<NonNullable<Parameters<typeof createApp>[0]>, 'webhookFetcher' | 'webhookResolver'> = {}) => {
  const dir = mkdtempSync(join(tmpdir(), 'bases-http-'))
  mkdirSync(join(dir, 'web-dist'), { recursive: true })
  writeFileSync(join(dir, 'web-dist', 'index.html'), '<!doctype html><html><head><title>t</title></head><body></body></html>')
  const db = createDb(':memory:', { ftsTokenizer: 'unicode61' })
  const app = createApp({ database: createSqliteDatabaseAdapter(db), env: testEnv(dir), logger: { info: () => {}, warn: () => {}, error: () => {} }, ...options })
  opened.push({ db, app, dir })
  const request = (token: string | undefined, method: string, path: string, body?: unknown): Promise<Response> => app.handle(new Request(`http://localhost${path}`, {
    method,
    headers: { ...(body === undefined ? {} : { 'content-type': 'application/json' }), ...(token ? { authorization: `Bearer ${token}` } : {}) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  }))
  const as = (token?: string): Send => async (method, path, body) => {
    const response = await request(token, method, path, body)
    const text = await response.text()
    return { status: response.status, body: text ? JSON.parse(text) : null }
  }
  const register = async (name: string): Promise<{ id: string; token: string; send: Send }> => {
    const { body } = await as()('POST', '/api/auth/register', { email: `${name}@example.com`, name, password: 'password' })
    return { id: body.user.id, token: body.token, send: as(body.token) }
  }
  const admin = await register('admin')
  const must = async (answer: Promise<Answer>): Promise<any> => {
    const { status, body } = await answer
    if (status !== 200) throw new Error(`${status} ${JSON.stringify(body)}`)
    return body
  }
  const hide = async (user: { id: string }, pattern: string) => {
    await must(admin.send('POST', '/api/admin/page-rules', { subjectType: 'user', subjectId: user.id, action: 'page:read', effect: 'deny', matcher: 'prefix', pattern }))
  }
  return { app, request, as, register, admin, must, hide }
}

/** "books" with three rows, one of them below a path that can be hidden. */
const library = async (context: Awaited<ReturnType<typeof start>>) => {
  const { admin, must } = context
  await must(admin.send('POST', '/api/pages', { path: 'books', title: 'Books', content: 'x', status: 'verified' }))
  const { base } = await must(admin.send('POST', '/api/bases', {
    page: 'books', properties: [{ name: 'Pages', type: 'number' }, { name: 'Next', type: 'page' }, { name: 'Tag', type: 'select', config: { options: [{ id: 'new', name: 'New' }] } }],
  }))
  const [pages, next, tag] = base.properties.map(({ id }: { id: string }) => id)
  const add = async (title: string, values: Record<string, unknown>) => (await must(admin.send('POST', `/api/bases/${base.id}/rows`, { title, values }))).row
  const first = await add('First', { [pages]: 100, [tag]: 'new' })
  const secret = await add('Secret', { [pages]: 7 })
  const second = await add('Second', { [pages]: 200, [next]: [first.id, secret.id] })
  return { base, pages, next, tag, first, second, secret }
}

test('a reader gets no trace of a hidden row, and cannot change anything', async () => {
  const context = await start()
  const { admin, as, register, hide, must } = context
  const reader = await register('reader')
  const { base, pages, next, second, secret, first } = await library(context)
  await hide(reader, 'books/secret')

  const answers = await Promise.all([
    reader.send('POST', `/api/bases/${base.id}/query`, { count: true, aggregates: [{ property: pages, function: 'sum' }] }),
    reader.send('GET', `/api/bases/${base.id}`), reader.send('GET', `/api/bases/${base.id}/rows/${second.id}`),
    reader.send('GET', '/api/bases'), reader.send('GET', '/api/page/bases?path=books'), reader.send('GET', '/api/page/bases?path=books/second'),
  ])
  expect(answers.map(({ status }) => status)).toEqual(answers.map(() => 200))
  expect(JSON.stringify(answers)).not.toContain('Secret')
  expect(answers[0]!.body).toMatchObject({ total: 2, aggregates: [{ value: 300 }], references: { pages: { [first.id]: { title: 'First' } } } })
  expect(answers[2]!.body.row.values[next]).toEqual([first.id, secret.id])
  expect((await reader.send('GET', `/api/bases/${base.id}/rows/${secret.id}`)).status).toBe(404)
  // The answer is the same whether there is such a page or not.
  const [existing, missing] = await Promise.all(['books/secret', 'books/secret/none'].map((path) => reader.send('GET', `/api/page/bases?path=${path}`)))
  expect(existing).toEqual(missing!)

  const view = `/api/base-views/${base.views[0].id}`
  const writes: Array<[string, string, unknown?]> = [
    ['PATCH', `/api/bases/${base.id}`, { name: 'x' }], ['DELETE', `/api/bases/${base.id}`], ['POST', '/api/bases', { page: 'books' }],
    ['POST', `/api/bases/${base.id}/properties`, { name: 'x', type: 'text', expectedVersion: 1 }], ['PATCH', `/api/bases/${base.id}/properties/${pages}`, { name: 'x', expectedVersion: 1 }],
    ['DELETE', `/api/bases/${base.id}/properties/${pages}?expectedVersion=1`], ['POST', `/api/bases/${base.id}/views`, { name: 'x' }],
    ['PATCH', view, { name: 'x', expectedVersion: 1 }], ['DELETE', view], ['GET', `/api/bases/${base.id}/people?q=a`],
    ['POST', `/api/bases/${base.id}/rows`, { title: 'x' }], ['POST', `/api/bases/${base.id}/rows/adopt`, { path: 'books/second' }],
    ['PATCH', `/api/bases/${base.id}/rows/${second.id}`, { values: { [pages]: 1 } }], ['DELETE', `/api/bases/${base.id}/rows/${second.id}`],
    ['POST', `/api/bases/${base.id}/import`, { columns: ['title'], rows: [['x']] }], ['POST', `/api/bases/${base.id}/import`, { columns: ['title'], rows: [['x']], dryRun: true }],
  ]
  for (const [method, path, body] of writes) expect([method, path, (await reader.send(method, path, body)).status]).toEqual([method, path, 403])

  // Someone who may not see the page of the Base learns nothing at all.
  const stranger = await register('stranger')
  await hide(stranger, 'books')
  expect((await stranger.send('GET', '/api/bases')).body).toEqual({ bases: [] })
  const known = writes.filter(([, path]) => path !== '/api/bases')
  for (const [method, path, body] of [...known, ['GET', `/api/bases/${base.id}`], ['GET', view], ['POST', `/api/bases/${base.id}/query`, {}], ['POST', `/api/bases/${base.id}/export`, {}]] as typeof writes) {
    expect([method, path, (await stranger.send(method, path, body)).status]).toEqual([method, path, 404])
  }
  await must(admin.send('PUT', '/api/admin/settings', { privateWiki: true }))
  expect((await as()('GET', `/api/bases/${base.id}`)).status).toBe(401)
  expect((await as()('GET', '/api/bases')).status).toBe(401)
}, TIMEOUT_MS)

test('the interface can tell rows from pages, and Bases in the text from the others', async () => {
  const context = await start()
  const { admin, register, hide, must } = context
  const reader = await register('reader')
  const { base, first } = await library(context)
  const paths = async (send: Send, query: string): Promise<string[]> => (await must(send('GET', `/api/pages${query}`))).pages.map(({ path }: { path: string }) => path).sort()
  expect((await paths(admin.send, '')).filter((path) => path.startsWith('books'))).toEqual(['books', 'books/first', 'books/second', 'books/secret'])
  const listed = await must(admin.send('GET', '/api/pages?rows=exclude'))
  expect(listed.pages.map(({ path }: { path: string }) => path)).toContain('books')
  expect(listed.pages.filter(({ path }: { path: string }) => path.startsWith('books/'))).toEqual([])
  expect(listed.total).toBe(listed.pages.length)
  expect(listed.pages[0]).not.toHaveProperty('content')
  await hide(reader, 'books')
  expect(await paths(reader.send, '?rows=exclude')).not.toContain('books')

  const inText = async (): Promise<boolean[]> => (await must(admin.send('GET', '/api/page/bases?path=books'))).bases.map((item: { inText: boolean }) => item.inText)
  expect(await inText()).toEqual([false])
  await must(admin.send('PUT', '/api/page?path=books', { content: `\`\`\`base\nview: ${base.views[0].id}\n\`\`\`` }))
  expect(await inText()).toEqual([true])

  // A page that is chosen as a value can be found by its title or its path, but only by people who may see it.
  const found = async (send: Send, search: string): Promise<string[]> => (await must(send('GET', `/api/bases/${base.id}/pages?q=${encodeURIComponent(search)}`))).pages.map(({ path }: { path: string }) => path)
  expect(await found(admin.send, 'FIRST')).toEqual(['books/first'])
  expect(await found(admin.send, 'books/se')).toEqual(expect.arrayContaining(['books/second', 'books/secret']))
  const editor = await register('editor')
  await hide(editor, 'books/secret')
  expect(await found(editor.send, 'books/se')).toEqual(['books/second'])
  await must(admin.send('DELETE', `/api/page?path=${first.path}`))
  expect(await found(admin.send, 'first')).toEqual([])
}, TIMEOUT_MS)

test('changes reach those who may see them, and the audit log', async () => {
  const context = await start()
  const { admin, request, register, hide, must } = context
  const reader = await register('reader')
  const { base, pages, first, secret } = await library(context)
  await hide(reader, 'books/secret')
  const stream = await request(reader.token, 'GET', '/api/events')
  const events = stream.body!.getReader()
  await events.read()
  await must(admin.send('PATCH', `/api/bases/${base.id}/rows/${secret.id}`, { values: { [pages]: 8 } }))
  await must(admin.send('PATCH', `/api/bases/${base.id}/rows/${first.id}`, { values: { [pages]: 101 } }))
  const { value } = await events.read()
  await events.cancel()
  expect(JSON.parse(new TextDecoder().decode(value).replace('data: ', ''))).toEqual({ type: 'base:changed', base: base.id, row: first.id })

  const log = await must(admin.send('GET', '/api/admin/audit?limit=100&action=base.row.update'))
  const updates = (Object.values(log).find(Array.isArray) ?? []) as Array<{ action: string }>
  expect(updates).toHaveLength(2)
  expect(JSON.stringify(updates)).toContain('101')
}, TIMEOUT_MS)

test('a backup brings a Base back, also on another server', async () => {
  const context = await start()
  const { admin, must } = context
  const { base, pages, next, second, first } = await library(context)
  await must(admin.send('POST', '/api/pages', { path: 'later', title: 'Later', content: 'x', status: 'verified', publishAt: 4_102_444_800_000, reviewAt: 4_102_444_800_001 }))
  const { view } = await must(admin.send('POST', `/api/bases/${base.id}/views`, { name: 'Thick', page: 'later', config: { filter: { property: pages, operator: 'gt', value: 150 } } }))
  const backup = await must(admin.send('GET', '/api/export/site'))
  const all = async (send: Send) => (await must(send('POST', `/api/bases/${base.id}/query`, {})))
  const before = await all(admin.send)

  const elsewhere = await start()
  const restored = await elsewhere.must(elsewhere.admin.send('POST', '/api/import/site', { pages: backup.pages, bases: backup.bases }))
  expect(restored.results.every(({ ok }: { ok: boolean }) => ok)).toBe(true)
  expect(restored.bases).toEqual([{ id: base.id, name: 'Books', ok: true, rows: 3, skippedRows: 0, skippedValues: 0, keptRows: 0 }])
  const after = await all(elsewhere.admin.send)
  const cells = ({ rows }: typeof before) => rows.map(({ path, title, values }: any) => [path, title, values[pages]])
  expect(cells(after)).toEqual(cells(before))
  // The pages have new ids, and the links between the rows follow them.
  const linked = after.rows.find(({ title }: { title: string }) => title === 'Second').values[next].map((id: string) => after.references.pages[id].path)
  expect(linked).toEqual(['books/first', 'books/secret'])
  expect((await elsewhere.must(elsewhere.admin.send('POST', `/api/bases/${base.id}/query`, { view: view.id }))).rows).toHaveLength(1)
  // A page that is planned for later stays unpublished.
  expect((await elsewhere.must(elsewhere.admin.send('GET', '/api/page?path=later'))).page).toMatchObject({ publishAt: 4_102_444_800_000, reviewAt: 4_102_444_800_001 })
  expect((await elsewhere.as()('GET', '/api/page?path=later')).status).toBe(404)

  // On the same server, it undoes what happened since; with "skip", it leaves the Base alone.
  await must(admin.send('PATCH', `/api/bases/${base.id}/rows/${first.id}`, { values: { [pages]: 1 } }))
  await must(admin.send('DELETE', `/api/bases/${base.id}/rows/${second.id}`))
  await must(admin.send('POST', '/api/import/site', { ...backup, conflictPolicy: 'skip' }))
  expect((await all(admin.send)).rows).toHaveLength(2)
  await must(admin.send('POST', '/api/import/site', backup))
  expect(cells(await all(admin.send))).toEqual(cells(before))

  // A damaged one does not replace what is there.
  const damaged = { ...backup.bases[0], views: [] }
  const refused = await must(admin.send('POST', '/api/import/site', { pages: [], bases: [damaged] }))
  expect(refused.bases).toMatchObject([{ ok: false, error: 'The backup of this Base is damaged' }])
  expect(cells(await all(admin.send))).toEqual(cells(before))
}, TIMEOUT_MS)

test('a file goes out and comes back, with nothing in it that the reader may not see', async () => {
  const context = await start()
  const { admin, request, register, hide, must } = context
  const reader = await register('reader')
  const { base, pages, next, tag, second } = await library(context)
  await hide(reader, 'books/secret')
  const download = async (token: string, body: unknown = {}) => {
    const response = await request(token, 'POST', `/api/bases/${base.id}/export`, body)
    const bytes = new Uint8Array(await response.arrayBuffer())
    return { response, bytes, lines: new TextDecoder().decode(bytes).trimEnd().split('\r\n') }
  }

  const { response, bytes, lines } = await download(reader.token)
  expect(response.headers.get('content-type')).toBe('text/csv; charset=utf-8')
  expect(response.headers.get('content-disposition')).toContain('filename="Books.csv"')
  expect(bytes.slice(0, 3)).toEqual(new Uint8Array([0xef, 0xbb, 0xbf]))
  expect(lines).toEqual(['Title,Pages,Next,Tag', 'First,100,,New', 'Second,200,books/first,'])
  expect((await download(admin.token)).lines).toContain('Second,200,"books/first, books/secret",')
  // The rows and columns that were asked for, in this order.
  const some = { columns: [tag, pages], sorts: [{ property: pages, direction: 'desc' }], filter: { property: pages, operator: 'gt', value: 50 } }
  expect((await download(reader.token, some)).lines).toEqual(['Title,Tag,Pages', 'Second,,200', 'First,New,100'])
  expect((await download(reader.token, { columns: ['none'] })).response.status).toBe(422)
  const log = await must(admin.send('GET', '/api/admin/audit?limit=100&action=base.export'))
  expect((Object.values(log).find(Array.isArray) ?? [])).toHaveLength(3)

  // Coming back: a dry run says what does not fit, and creates nothing.
  const path = `/api/bases/${base.id}/import`
  const file = { columns: ['title', pages, next, tag, null], firstRow: 5, importId: 'one', rows: [
    ['Third', '1,000', 'books/first', 'New', 'ignored'], ['', '1', '', '', ''], ['Fourth', 'many', 'Second', 'Old', ''], ['Fifth', '', 'nowhere', '', ''],
  ] }
  const dry = await must(admin.send('POST', path, { ...file, dryRun: true }))
  expect(dry).toMatchObject({ created: 3, skipped: 1, problemCount: 3, newOptions: [[], [], [], ['Old'], []] })
  expect(dry.problems).toEqual([
    { row: 6, column: 0, text: '', message: 'The row has no title' },
    { row: 7, column: 1, text: 'many', message: '"Pages" needs a number' },
    { row: 8, column: 2, text: 'nowhere', message: '"Next" needs the paths or titles of pages' },
  ])
  const rows = async (send: Send) => (await must(send('POST', `/api/bases/${base.id}/query`, {}))).rows
  expect(await rows(admin.send)).toHaveLength(3)

  const done = await must(admin.send('POST', path, file))
  expect(done).toMatchObject({ created: 3, skipped: 1, problemCount: 4 })
  expect(done).not.toHaveProperty('pages')
  // The answer was lost, and the same part is sent again.
  expect(await must(admin.send('POST', path, file))).toEqual(done)
  expect((await admin.send('POST', path, { ...file, rows: [['Other', '', '', '', '']] })).status).toBe(409)
  const after = await rows(admin.send)
  expect(after).toHaveLength(6)
  const [third, fourth] = after.slice(3)
  expect(third).toMatchObject({ title: 'Third', path: 'books/third', values: { [pages]: 1000, [tag]: 'new' } })
  expect(third.values[next]).toHaveLength(1)
  expect(fourth.values).toEqual({ [next]: [second.id] })
  const created = JSON.stringify(await must(admin.send('GET', '/api/admin/audit?limit=100&action=page.create')))
  expect(created.match(/"importId/g) ?? created.match(/importId/g)).toHaveLength(3)

  // A page that the editor may not see is not found, whichever way it is named.
  const editor = await register('editor')
  await must(admin.send('PUT', '/api/admin/users/role', { userId: editor.id, role: 'editor' }))
  await hide(editor, 'books/secret')
  const names = { columns: ['title', next], rows: [['a', 'books/secret'], ['b', 'Secret'], ['c', 'no such page']], dryRun: true }
  const answers = (await must(editor.send('POST', path, names))).problems
  expect(answers.map(({ message }: { message: string }) => message)).toEqual(Array(3).fill('"Next" needs the paths or titles of pages'))
  expect((await must(admin.send('POST', path, names))).problemCount).toBe(1)

  // What makes no sense is refused as a whole.
  for (const columns of [[pages], ['title', 'title'], ['title', pages, pages], ['title', 'none'], ['title', { name: 'New', type: 'text' }]]) {
    expect({ columns, status: (await admin.send('POST', path, { columns, rows: [['x']] })).status }).toEqual({ columns, status: 422 })
  }
  expect((await admin.send('POST', path, { columns: ['title'], rows: Array(101).fill(['x']) })).status).toBe(422)
  expect((await admin.send('POST', path, { columns: ['title'], rows: [['x']], format: { dateOrder: 'dym' } })).status).toBe(422)
  expect(await rows(admin.send)).toHaveLength(6)
}, TIMEOUT_MS)

test('webhooks hear of changes to a Base, and nothing of a file that is saved from it', async () => {
  const sent: Array<{ type: string; data: any }> = []
  const context = await start({
    webhookFetcher: async (_url, init) => {
      sent.push(JSON.parse(String(init.body)))
      return new Response('ok', { status: 202 })
    },
    webhookResolver: async () => ['93.184.216.34'],
  })
  const { admin, request, must } = context
  await must(admin.send('POST', '/api/admin/webhooks', { name: 'All', targetUrl: 'https://hooks.example.com/wiki', secret: 'quiet-secret', eventTypes: ['*'] }))
  const { base, pages, first } = await library(context)
  await must(admin.send('PATCH', `/api/bases/${base.id}/rows/${first.id}`, { values: { [pages]: 120 } }))
  expect((await request(admin.token, 'POST', `/api/bases/${base.id}/export`, {})).status).toBe(200)
  // Delivery runs beside the request that made the change.
  for (let waited = 0; waited < 100 && !sent.some(({ type }) => type === 'base.row.update'); waited += 1) await Bun.sleep(20)
  const update = sent.find(({ type }) => type === 'base.row.update')!
  expect(update.data).toMatchObject({ base: { id: base.id, page: 'books' }, page: { id: first.id, path: first.path }, changes: { after: { Pages: 120 } } })
  expect(sent.map(({ type }) => type)).toEqual(expect.arrayContaining(['base.create', 'base.row.create', 'page.created']))
  expect(sent.some(({ type }) => type === 'base.export')).toBe(false)
}, TIMEOUT_MS)

test('no route tells a reader anything of a row that is hidden from them', async () => {
  const context = await start()
  const { admin, register, hide, must } = context
  const reader = await register('reader')
  const { base, pages, tag, secret } = await library(context)
  await hide(reader, 'books/secret')

  const query = `/api/bases/${base.id}/query`
  const answers: Array<[string, Answer]> = []
  const ask = async (method: string, path: string, body?: unknown): Promise<any> => {
    const answer = await reader.send(method, path, body)
    answers.push([`${method} ${path} ${JSON.stringify(body ?? '')}`, answer])
    return answer.body
  }
  await ask('GET', `/api/bases/${base.id}`)
  expect(await ask('POST', query, { count: true, sorts: [{ property: pages, direction: 'asc' }], aggregates: [{ property: pages, function: 'sum' }] }))
    .toMatchObject({ total: 2, aggregates: [{ value: 300 }] })
  await ask('POST', query, { groupBy: [tag] })
  expect(await ask('POST', query, { count: true, filter: { property: pages, operator: 'is', value: 7 } })).toMatchObject({ total: 0, rows: [] })
  expect(await ask('POST', query, { count: true, search: 'Secret' })).toMatchObject({ total: 0, rows: [] })
  expect((await reader.send('GET', `/api/bases/${base.id}/rows/${secret.id}`)).status).toBe(404)
  expect((await reader.send('PATCH', `/api/bases/${base.id}/rows/${secret.id}`, { values: { [pages]: 1 } })).status).toBe(404)
  await ask('GET', '/api/page/bases?path=books')
  await ask('GET', '/api/pages?rows=exclude')
  await ask('GET', `/api/bases/${base.id}/pages?q=secret`)
  await ask('GET', '/api/search?q=Secret')
  for (const [request, answer] of answers) {
    // A search says back what was searched for; that is the reader's own word, not the row's.
    const { query: _asked, ...body } = answer.body
    const text = JSON.stringify(body)
    expect([request, answer.status]).toEqual([request, 200])
    expect([request, text.includes('books/secret') || text.includes('"Secret"') ? text : '']).toEqual([request, ''])
  }
  const csv = await context.request(reader.token, 'POST', `/api/bases/${base.id}/export`, {})
  expect(await csv.text()).not.toMatch(/Secret|books\/secret|,7,/)

  // The routes are part of the description of the API.
  const described = await must(admin.send('GET', '/api/openapi.json'))
  expect(Object.keys(described.paths)).toEqual(expect.arrayContaining(['/api/bases/{id}/query', '/api/bases/{id}/export', '/api/bases/{id}/rows/{rowId}']))
}, TIMEOUT_MS)

test('templates, the lock and buttons over HTTP, and in a backup', async () => {
  const context = await start()
  const { admin, must } = context
  const { base, pages, first } = await library(context)
  const bases = `/api/bases/${base.id}`
  const { template } = await must(admin.send('POST', `${bases}/templates`, { name: 'Novel', title: 'New novel', content: '# Notes', values: { [pages]: 300 } }))
  await must(admin.send('PATCH', `${bases}/templates/${template.id}`, { name: 'Long novel' }))
  await must(admin.send('PATCH', bases, { defaultTemplate: template.id }))
  const made = await must(admin.send('POST', `${bases}/rows`, { title: '' }))
  expect([made.row.title, made.row.values[pages], made.page.content]).toEqual(['New novel', 300, '# Notes'])
  expect((await must(admin.send('POST', `${bases}/rows`, { title: 'Bare', template: null }))).row.values).toEqual({})

  const { property } = await must(admin.send('POST', `${bases}/properties`, {
    name: 'Copy', type: 'button', config: { button: { actions: [{ type: 'add_row', base: base.id, title: 'Pressed' }] } }, expectedVersion: 1,
  }))
  const press = `${bases}/rows/${first.id}/buttons/${property.id}`
  const count = async (): Promise<number> => (await must(admin.send('POST', `${bases}/query`, { search: 'Pressed' }))).rows.length
  const once = await must(admin.send('POST', press, { requestId: 'press-1' }))
  // Sent again, as after a lost answer, it says the same and makes nothing more.
  expect(await must(admin.send('POST', press, { requestId: 'press-1' }))).toEqual(once)
  expect(await count()).toBe(1)
  await must(admin.send('POST', press, { requestId: 'press-2' }))
  expect(await count()).toBe(2)
  expect((await context.as()('POST', press, {})).status).toBeGreaterThanOrEqual(401)

  await must(admin.send('PATCH', bases, { locked: true }))
  expect((await admin.send('POST', `${bases}/properties`, { name: 'No', type: 'text', expectedVersion: 2 })).status).toBe(409)

  const backup = await must(admin.send('GET', '/api/export/site'))
  const elsewhere = await start()
  const restored = await elsewhere.must(elsewhere.admin.send('POST', '/api/import/site', { pages: backup.pages, bases: backup.bases }))
  expect(restored.bases).toMatchObject([{ ok: true, skippedValues: 0 }])
  expect((await elsewhere.must(elsewhere.admin.send('GET', bases))).base).toMatchObject({ locked: true, defaultTemplate: template.id })
  expect((await elsewhere.must(elsewhere.admin.send('GET', `${bases}/templates`))).templates).toMatchObject([{ name: 'Long novel', values: { [pages]: 300 } }])

  await must(admin.send('PATCH', bases, { locked: false }))
  await must(admin.send('DELETE', `${bases}/templates/${template.id}`))
  expect((await must(admin.send('GET', `${bases}/templates`))).templates).toEqual([])
}, TIMEOUT_MS)

test('a space for members only keeps its Base from everybody else, on every path', async () => {
  const context = await start()
  const { admin, request, register, must } = context
  const member = await register('member')
  const outsider = await register('outsider')
  await must(admin.send('POST', '/api/spaces', { key: 'team', name: 'Team', access: 'members' }))
  await must(admin.send('PUT', '/api/spaces/team/members', { subjectType: 'user', subjectId: member.id, role: 'viewer' }))
  const make = async (path: string, name: string) => {
    await must(admin.send('POST', '/api/pages', { path, title: name, content: 'x', status: 'verified' }))
    const { base } = await must(admin.send('POST', '/api/bases', { page: path, name, properties: [{ name: 'Note', type: 'text' }, { name: 'Link', type: 'page' }] }))
    return { id: base.id as string, view: base.views[0].id as string, note: base.properties[0].id as string, link: base.properties[1].id as string }
  }
  const closed = await make('team/plans', 'Plans')
  const open = await make('board', 'Board')
  const { row } = await must(admin.send('POST', `/api/bases/${closed.id}/rows`, { title: 'Quokka merger', values: { [closed.note]: 'wombat budget' } }))
  // A row that everybody sees points into the space, and a page that everybody sees shows its view.
  const { row: pointer } = await must(admin.send('POST', `/api/bases/${open.id}/rows`, { title: 'See the plans', values: { [open.link]: [row.id] } }))
  await must(admin.send('PUT', '/api/page?path=board', { content: `\`\`\`base\nview: ${closed.view}\n\`\`\`` }))

  const hidden = ['Quokka', 'wombat', 'team/plans/quokka']
  // An answer may repeat what was asked, which tells nobody anything.
  const echoed = ['"query":"Quokka"', '"query":"wombat"', `No page at \\"${row.path}\\"`]
  // Read as text, since an export is a file and not JSON.
  const reads = async (token: string): Promise<Array<{ asked: string; status: number; text: string }>> => {
    const asked: Array<[string, string, unknown?]> = [
      ['GET', '/api/bases'], ['GET', `/api/bases/${closed.id}`], ['GET', `/api/base-views/${closed.view}`],
      ['POST', `/api/bases/${closed.id}/query`, { count: true }], ['GET', `/api/bases/${closed.id}/rows/${row.id}`],
      ['GET', `/api/bases/${closed.id}/pages?q=Quokka`], ['POST', `/api/bases/${closed.id}/export`, {}], ['GET', '/api/page/bases?path=team/plans'],
      ['GET', `/api/page?path=${row.path}`], ['GET', '/api/pages'], ['GET', '/api/search?q=Quokka'], ['GET', '/api/search?q=wombat'],
      ['POST', `/api/bases/${open.id}/query`, {}], ['GET', `/api/bases/${open.id}/rows/${pointer.id}`], ['GET', `/api/bases/${open.id}/pages?q=Quokka`],
      ['GET', '/api/page/bases?path=board'], ['GET', '/api/spaces/team/export'],
    ]
    return await Promise.all(asked.map(async ([method, path, body]) => {
      const response = await request(token, method, path, body)
      return { asked: `${method} ${path}`, status: response.status, text: echoed.reduce((text, echo) => text.replace(echo, ''), await response.text()) }
    }))
  }
  const telling = (answers: Awaited<ReturnType<typeof reads>>): string[] => answers.filter(({ text }) => hidden.some((word) => text.includes(word))).map(({ asked }) => asked)

  // A member is told, so the questions are ones that would show it.
  const told = telling(await reads(member.token))
  expect(told).toEqual(expect.arrayContaining([
    `POST /api/bases/${closed.id}/query`, `GET /api/bases/${closed.id}/rows/${row.id}`, 'GET /api/search?q=Quokka', 'GET /api/search?q=wombat', `POST /api/bases/${open.id}/query`,
  ]))

  const answers = await reads(outsider.token)
  expect(telling(answers)).toEqual([])
  for (const { asked, status } of answers.filter(({ asked }) => asked.includes(closed.id) || asked.includes(closed.view))) expect([asked, status]).toEqual([asked, 404])
  // Of the Base itself: not its name, and not that it is there.
  expect(answers.map(({ text }) => text).join('')).not.toContain('Plans')

  // Realtime: the first thing that the others hear of is the change that they may see.
  const stream = await request(outsider.token, 'GET', '/api/events')
  const events = stream.body!.getReader()
  await events.read()
  await must(admin.send('PATCH', `/api/bases/${closed.id}/rows/${row.id}`, { values: { [closed.note]: 'wombat cut' } }))
  await must(admin.send('PATCH', `/api/bases/${open.id}/rows/${pointer.id}`, { values: { [open.note]: 'seen' } }))
  const { value } = await events.read()
  await events.cancel()
  expect(JSON.parse(new TextDecoder().decode(value).replace('data: ', ''))).toEqual({ type: 'base:changed', base: open.id, row: pointer.id })
}, TIMEOUT_MS)
