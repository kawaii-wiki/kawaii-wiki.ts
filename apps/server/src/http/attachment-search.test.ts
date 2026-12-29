/** The text of attachments, from the upload to the search result of every kind of reader. */
import { afterEach, describe, expect, test } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { extractAttachmentText } from '../attachments/extract.ts'
import { docxFile, pdfFile } from '../attachments/test-support.ts'
import { DOCX_MIME, PDF_MIME } from '../attachments/types.ts'
import { processNextAttachment } from '../attachments/worker.ts'
import { createDb, type DB } from '../db/client.ts'
import type { SearchResponse } from '../services/search.ts'
import { createLocalAssetStorage } from '../storage/assets.ts'
import { createApp, type App } from './app.ts'
import { createSqliteDatabaseAdapter, type DatabaseAdapter } from './database-adapter.ts'
import { testEnv } from './test-support.ts'

const TIMEOUT_MS = 30_000
const silent = { info: () => {}, warn: () => {}, error: () => {} }

interface Fixture { readonly db: DB; readonly app: App; readonly dir: string; readonly database: DatabaseAdapter }
const open: Fixture[] = []

const createFixture = (change: Partial<ReturnType<typeof testEnv>> = {}): Fixture => {
  const dir = mkdtempSync(join(tmpdir(), 'attachment-search-'))
  const db = createDb(':memory:')
  const database = createSqliteDatabaseAdapter(db)
  const app = createApp({ database, env: { ...testEnv(dir), ...change }, logger: silent })
  const fixture = { db, app, dir, database }
  open.push(fixture)
  return fixture
}

afterEach(() => {
  for (const { db, app, dir } of open.splice(0)) {
    app.server?.stop(true)
    db.$client.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

/** What the background worker does, without a process for each file. */
const readAttachments = async ({ database, dir }: Fixture): Promise<void> => {
  const deps = {
    texts: database.assetTexts,
    storage: createLocalAssetStorage({ type: 'local', dataDir: dir, publicBaseUrl: null }),
    extract: async (file: Blob, mime: string) => ({ ...await extractAttachmentText(await file.bytes(), mime), hash: 'f'.repeat(64) }),
    extractionTimeoutMs: 1_000,
    logger: silent,
  }
  while (await processNextAttachment(deps, new AbortController().signal));
}

const request = (app: App, method: string, path: string, token?: string, body?: unknown): Promise<Response> =>
  app.handle(new Request(`http://localhost${path}`, {
    method,
    headers: {
      ...(body === undefined ? {} : { 'content-type': 'application/json' }),
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  }))

const send = async <T = unknown>(app: App, method: string, path: string, token: string | undefined, body?: unknown): Promise<T> => {
  const response = await request(app, method, path, token, body)
  if (response.status !== 200) throw new Error(`${method} ${path}: ${response.status} ${await response.text()}`)
  return await response.json() as T
}

const register = async (app: App, name: string): Promise<{ token: string; user: { id: string } }> =>
  await send(app, 'POST', '/api/auth/register', undefined, { email: `${name}@example.com`, name, password: 'password' })

const upload = async (app: App, token: string, name: string, bytes: Uint8Array<ArrayBuffer>, mime: string): Promise<{ id: string; url: string }> => {
  const form = new FormData()
  form.set('file', new File([bytes], name, { type: mime }))
  const response = await app.handle(new Request('http://localhost/api/assets', {
    method: 'POST', headers: { authorization: `Bearer ${token}` }, body: form,
  }))
  if (response.status !== 200) throw new Error(`upload: ${response.status} ${await response.text()}`)
  return await response.json() as { id: string; url: string }
}
const uploadPdf = (app: App, token: string, name: string, text: string) => upload(app, token, name, pdfFile({ pages: [text] }), PDF_MIME)
const uploadDocx = (app: App, token: string, name: string, text: string) => upload(app, token, name, docxFile({ paragraphs: [text] }), DOCX_MIME)

const write = (app: App, token: string, path: string, content: string, more: object = {}) =>
  send(app, 'POST', '/api/pages', token, { path, title: path, content, status: 'verified', ...more })

const search = (app: App, query: string, token?: string): Promise<SearchResponse> =>
  send(app, 'GET', `/api/search?${query}`, token)
const names = ({ hits }: SearchResponse): string[] => hits.map(({ attachment, path }) => `${attachment?.filename ?? 'page'} ${path}`)

describe('searching the text of attachments', () => {
  test('finds PDF and DOCX files on the pages that use them', async () => {
    const fixture = createFixture()
    const { app } = fixture
    const { token } = await register(app, 'admin')
    const pdf = await uploadPdf(app, token, 'contract.pdf', '業務委託契約書の\n内容 <b>zebra</b>')
    const docx = await uploadDocx(app, token, 'minutes.docx', 'Minutes about the zebra')
    await write(app, token, 'docs/legal', `[contract](${pdf.url})`)
    await write(app, token, 'docs/team', `A zebra page with [minutes](${docx.url})`)
    expect(await search(app, 'q=委託契約', token)).toMatchObject({ total: 0, hits: [] })
    await readAttachments(fixture)

    const { hits, total } = await search(app, 'q=委託契約', token)
    expect(total).toBe(1)
    expect(hits[0]).toMatchObject({
      path: 'docs/legal', title: 'docs/legal', kind: 'asset', anchor: 'attachments',
      attachment: { id: pdf.id, filename: 'contract.pdf', mime: PDF_MIME, url: pdf.url },
    })
    // Lines are joined, matches are marked, and markup in the file is only text.
    expect(hits[0]!.snippet).toBe('業務<mark>委託契約</mark>書の内容 &lt;b&gt;zebra&lt;/b&gt;')

    const all = await search(app, 'q=zebra', token)
    expect(names(all).sort()).toEqual(['contract.pdf docs/legal', 'minutes.docx docs/team', 'page docs/team'])
    expect(all.total).toBe(3)
    expect(names(await search(app, 'q=zebra&type=page', token))).toEqual(['page docs/team'])
    expect(names(await search(app, 'q=zebra&type=attachment', token)).sort()).toEqual(['contract.pdf docs/legal', 'minutes.docx docs/team'])
    expect(names(await search(app, 'q=zebra&fileType=docx', token))).toEqual(['minutes.docx docs/team'])
    expect(names(await search(app, 'q=zebra&pathPrefix=docs/l', token))).toEqual(['contract.pdf docs/legal'])
    expect(names(await search(app, 'q=zebra&fileType=pdf&author=admin', token))).toEqual(['contract.pdf docs/legal'])
    expect(names(await search(app, 'q=zebra&fileType=pdf&author=nobody', token))).toEqual([])
    expect(names(await search(app, 'q=zebra&type=attachment&spaceKey=other', token))).toEqual([])
    expect(names(await search(app, 'q=zebra -minutes&type=attachment', token))).toEqual(['contract.pdf docs/legal'])
    expect(names(await search(app, 'q="the zebra"&type=attachment', token))).toEqual(['minutes.docx docs/team'])
    // By name: only when attachments are asked for. Pages with such a file are found anyway.
    expect(names(await search(app, 'q=contract&type=attachment&scope=title', token))).toEqual(['contract.pdf docs/legal'])
    expect(names(await search(app, 'q=zebra&scope=title', token))).toEqual([])
    expect((await request(app, 'GET', '/api/search?q=zebra&fileType=exe', token)).status).toBe(422)

    const first = await search(app, 'q=zebra&limit=2', token)
    const second = await search(app, 'q=zebra&limit=2&offset=2', token)
    expect(first).toMatchObject({ total: 3, hasMore: true, limit: 2, offset: 0 })
    expect(second).toMatchObject({ total: 3, hasMore: false, limit: 2, offset: 2 })
    expect([...names(first), ...names(second)]).toEqual(names(all))
  }, TIMEOUT_MS)

  test('a reader finds a file exactly when they may download it', async () => {
    const fixture = createFixture()
    const { app } = fixture
    const admin = await register(app, 'admin')
    const viewer = await register(app, 'viewer')
    const files = Object.fromEntries(await Promise.all(['shown', 'draft', 'denied', 'both', 'unused'].map(async (name) =>
      [name, await uploadPdf(app, admin.token, `${name}.pdf`, `zebra in ${name}`)] as const)))
    const link = (name: string): string => `[file](${files[name]!.url})`
    await write(app, admin.token, 'docs/open', `${link('shown')} ${link('both')}`)
    await write(app, admin.token, 'docs/draft', link('draft'), { status: 'draft' })
    await write(app, admin.token, 'team/secret', `${link('denied')} ${link('both')}`)
    for (const subject of [{ subjectType: 'anonymous' }, { subjectType: 'user', subjectId: viewer.user.id }]) {
      await send(app, 'POST', '/api/admin/page-rules', admin.token, {
        ...subject, action: 'page:read', effect: 'deny', matcher: 'prefix', pattern: 'team',
      })
    }
    await readAttachments(fixture)

    for (const token of [undefined, viewer.token]) {
      const found = await search(app, 'q=zebra', token)
      expect(names(found).sort()).toEqual(['both.pdf docs/open', 'shown.pdf docs/open'])
      expect(found.total).toBe(2)
      for (const [name, { url }] of Object.entries(files)) {
        if (name === 'unused') continue
        const mayOpen = (await request(app, 'GET', url, token)).status === 200
        expect({ name, found: (await search(app, `q=${name}&fileType=pdf`, token)).total }).toEqual({ name, found: mayOpen ? 1 : 0 })
      }
      // A word that only hidden files have looks exactly like a word that no file has.
      const hidden = await search(app, 'q=denied', token)
      const missing = await search(app, 'q=nowhere', token)
      expect({ ...hidden, query: '' }).toEqual({ ...missing, query: '' })
    }
    expect((await search(app, 'q=zebra', admin.token)).total).toBe(4)
    expect((await search(app, 'q=unused&type=attachment', admin.token)).total).toBe(0)

    // The shared page of the reader is named, not the newer hidden one.
    await send(app, 'PUT', '/api/page?path=team/secret', admin.token, { content: `newer ${link('denied')} ${link('both')}` })
    expect(names(await search(app, 'q=both&fileType=pdf', viewer.token))).toEqual(['both.pdf docs/open'])
    expect(names(await search(app, 'q=both&fileType=pdf', admin.token))).toEqual(['both.pdf team/secret'])
  }, TIMEOUT_MS)

  test('people who may not open attachments do not find them', async () => {
    const fixture = createFixture()
    const { app, db, database, dir } = fixture
    const admin = await register(app, 'admin')
    const viewer = await register(app, 'viewer')
    const file = await uploadPdf(app, admin.token, 'file.pdf', 'zebra')
    await write(app, admin.token, 'docs/open', `[file](${file.url})`)
    await readAttachments(fixture)
    expect((await search(app, 'q=zebra', viewer.token)).total).toBe(1)

    db.$client.prepare("UPDATE permission_grants SET effect = 'deny' WHERE action = 'asset:read' AND coalesce(subject_id, '') <> 'admins'").run()
    const restarted = createApp({ database, env: testEnv(dir), logger: silent })
    for (const token of [undefined, viewer.token]) {
      expect((await request(restarted, 'GET', file.url, token)).status).toBe(403)
      expect(await search(restarted, 'q=zebra', token)).toMatchObject({ total: 0, hits: [] })
      expect(await search(restarted, 'q=zebra&type=attachment', token)).toMatchObject({ total: 0, hits: [] })
    }
    expect((await search(restarted, 'q=zebra', admin.token)).total).toBe(1)
  }, TIMEOUT_MS)

  test('changes of rules, pages and files take effect at once', async () => {
    const fixture = createFixture()
    const { app } = fixture
    const admin = await register(app, 'admin')
    const viewer = await register(app, 'viewer')
    const file = await uploadPdf(app, admin.token, 'file.pdf', 'zebra')
    const found = async (): Promise<number> => (await search(app, 'q=zebra', viewer.token)).total
    await readAttachments(fixture)
    expect(await found()).toBe(0)
    await write(app, admin.token, 'docs/open', `[file](${file.url})`)
    expect(await found()).toBe(1)

    // Permissions
    const { rule } = await send<{ rule: { id: string } }>(app, 'POST', '/api/admin/page-rules', admin.token, {
      subjectType: 'user', subjectId: viewer.user.id, action: 'page:read', effect: 'deny', matcher: 'prefix', pattern: 'docs',
    })
    expect(await found()).toBe(0)
    await send(app, 'DELETE', `/api/admin/page-rules/${rule.id}`, admin.token)
    expect(await found()).toBe(1)

    // The page no longer uses the file, or is a draft, or is gone.
    await send(app, 'PUT', '/api/page?path=docs/open', admin.token, { content: 'no file' })
    expect(await found()).toBe(0)
    await send(app, 'PUT', '/api/page?path=docs/open', admin.token, { content: `[file](${file.url})`, status: 'draft' })
    expect(await found()).toBe(0)
    await send(app, 'PUT', '/api/page?path=docs/open', admin.token, { status: 'verified' })
    expect(await found()).toBe(1)

    // The file is in the trash, comes back, and is deleted for good.
    await send(app, 'DELETE', `/api/assets/${file.id}`, admin.token)
    expect(await found()).toBe(0)
    await send(app, 'POST', `/api/assets/${file.id}/restore`, admin.token)
    expect(await found()).toBe(1)
    await send(app, 'DELETE', `/api/assets/${file.id}`, admin.token)
    await send(app, 'DELETE', `/api/assets/${file.id}/purge`, admin.token)
    expect(await found()).toBe(0)
    for (const table of ['asset_texts', 'asset_words']) {
      expect(fixture.db.$client.prepare(`SELECT count(*) AS left FROM ${table}`).get()).toEqual({ left: 0 })
    }

    // Another file takes its place.
    const replacement = await uploadDocx(app, admin.token, 'file.docx', 'giraffe')
    await send(app, 'PUT', '/api/page?path=docs/open', admin.token, { content: `[file](${replacement.url})` })
    await readAttachments(fixture)
    expect(await found()).toBe(0)
    expect((await search(app, 'q=giraffe', viewer.token)).total).toBe(1)

    await send(app, 'DELETE', '/api/page?path=docs/open', admin.token)
    expect((await search(app, 'q=giraffe', viewer.token)).total).toBe(0)
  }, TIMEOUT_MS)

  test('can be switched off', async () => {
    const fixture = createFixture()
    const { app, database, dir } = fixture
    const { token } = await register(app, 'admin')
    const file = await uploadPdf(app, token, 'file.pdf', 'zebra')
    await write(app, token, 'docs/open', `[file](${file.url})`)
    await readAttachments(fixture)
    const without = createApp({
      database, env: { ...testEnv(dir), attachmentText: { ...testEnv(dir).attachmentText, enabled: false } }, logger: silent,
    })
    expect((await search(app, 'q=zebra', token)).total).toBe(1)
    expect((await search(without, 'q=zebra', token)).total).toBe(0)
    expect((await search(without, 'q=file&type=attachment', token)).hits[0]!.snippet).toBe('<mark>file</mark>.pdf')
    expect(await send(without, 'GET', '/api/admin/attachment-texts', token)).toMatchObject({ enabled: false })
  }, TIMEOUT_MS)
})

describe('administration of attachment text', () => {
  test('shows the state and reason of every file and reads files again', async () => {
    const fixture = createFixture()
    const { app } = fixture
    const admin = await register(app, 'admin')
    const viewer = await register(app, 'viewer')
    await uploadPdf(app, admin.token, 'good.pdf', 'text')
    await upload(app, admin.token, 'scan.pdf', pdfFile({ pages: [''] }), PDF_MIME)
    await upload(app, admin.token, 'locked.pdf', pdfFile({ pages: ['x'], password: 'secret' }), PDF_MIME)
    const broken = await upload(app, admin.token, 'broken.pdf', pdfFile({ pages: ['x'] }).slice(0, 100), PDF_MIME)
    await readAttachments(fixture)

    interface List { enabled: boolean; total: number; counts: object; attachments: Array<Record<string, unknown>> }
    const list = (query = ''): Promise<List> => send(app, 'GET', `/api/admin/attachment-texts${query}`, admin.token)
    const all = await list()
    expect(all).toMatchObject({ enabled: true, total: 4, counts: { done: 1, 'no-text': 1, encrypted: 1, corrupt: 1 } })
    expect(all.attachments).toHaveLength(4)
    expect(JSON.stringify(all)).not.toContain('"text"')
    expect(await list('?state=corrupt')).toMatchObject({
      total: 1,
      attachments: [{ assetId: broken.id, filename: 'broken.pdf', state: 'corrupt', reason: 'damaged', hash: 'f'.repeat(64), attempts: 1, characters: 0 }],
    })
    expect(await list('?limit=1&offset=3')).toMatchObject({ total: 4, attachments: [expect.anything()] })

    const retry = '/api/admin/attachment-texts/retry'
    expect(await send(app, 'POST', retry, admin.token, { states: ['corrupt', 'encrypted'] })).toEqual({ queued: 2 })
    expect(await list('?state=pending')).toMatchObject({ total: 2, attachments: [{ reason: null }, { reason: null }] })
    await readAttachments(fixture)
    expect(await send(app, 'POST', retry, admin.token, { assetIds: [broken.id] })).toEqual({ queued: 1 })
    expect((await request(app, 'POST', retry, admin.token, { states: [] })).status).toBe(422)
    expect((await request(app, 'POST', retry, admin.token, {})).status).toBe(422)

    const { events } = await send<{ events: Array<{ action: string; data: unknown }> }>(app, 'GET', '/api/admin/audit?action=asset.text.retry', admin.token)
    expect(events).toHaveLength(2)

    for (const token of [undefined, viewer.token]) {
      expect((await request(app, 'GET', '/api/admin/attachment-texts', token)).status).toBe(403)
      expect((await request(app, 'POST', retry, token, { states: ['done'] })).status).toBe(403)
    }
  }, TIMEOUT_MS)
})
