/** What someone may no longer see must not come back through another door. */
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

type Answer = { readonly status: number; readonly body: any; readonly disposition?: string | null }

const start = async () => {
  const dir = mkdtempSync(join(tmpdir(), 'access-http-'))
  mkdirSync(join(dir, 'web-dist'), { recursive: true })
  writeFileSync(join(dir, 'web-dist', 'index.html'), '<!doctype html><html><head><title>t</title></head><body></body></html>')
  const db = createDb(':memory:', { ftsTokenizer: 'unicode61' })
  const app = createApp({ database: createSqliteDatabaseAdapter(db), env: testEnv(dir), logger: { info: () => {}, warn: () => {}, error: () => {} } })
  opened.push({ db, app, dir })
  const as = (token?: string) => async (method: string, path: string, body?: unknown): Promise<Answer> => {
    const form = body instanceof FormData
    const response = await app.handle(new Request(`http://localhost${path}`, {
      method,
      headers: { ...(body === undefined || form ? {} : { 'content-type': 'application/json' }), ...(token ? { authorization: `Bearer ${token}` } : {}) },
      ...(body === undefined ? {} : { body: form ? body : JSON.stringify(body) }),
    }))
    const text = await response.text()
    const disposition = response.headers.get('content-disposition')
    return { status: response.status, body: response.headers.get('content-type')?.includes('json') ? JSON.parse(text) : text, disposition }
  }
  const register = async (name: string) => {
    const { body } = await as()('POST', '/api/auth/register', { email: `${name}@example.com`, name, password: 'password' })
    return { id: body.user.id as string, send: as(body.token) }
  }
  const admin = await register('admin')
  const must = async (answer: Promise<Answer>): Promise<any> => {
    const { status, body } = await answer
    if (status !== 200) throw new Error(`${status} ${JSON.stringify(body)}`)
    return body
  }
  const hide = (user: { id: string }, pattern: string) =>
    must(admin.send('POST', '/api/admin/page-rules', { subjectType: 'user', subjectId: user.id, action: 'page:read', effect: 'deny', matcher: 'prefix', pattern }))
  const page = (path: string, more: Record<string, unknown> = {}) =>
    must(admin.send('POST', '/api/pages', { path, title: path, content: 'x', status: 'verified', ...more }))
  return { as, register, admin, must, hide, page }
}

test('a comment is not changed by someone who can no longer read its page', async () => {
  const { register, hide, page, must } = await start()
  const writer = await register('writer')
  await page('notes')
  const comment = await must(writer.send('POST', '/api/page/comments', { path: 'notes', body: 'Mine' }))
  const id = comment.id ?? comment.comment.id
  expect((await writer.send('PUT', `/api/page/comments/${id}`, { body: 'Still mine' })).status).toBe(200)
  await hide(writer, 'notes')
  expect((await writer.send('PUT', `/api/page/comments/${id}`, { body: 'Added later' })).status).toBe(403)
  expect((await writer.send('POST', `/api/page/comments/${id}/resolve`)).status).toBe(403)
  expect((await writer.send('DELETE', `/api/page/comments/${id}`)).status).toBe(403)
}, TIMEOUT_MS)

test('the comments of a page that shows none are not found by searching', async () => {
  const { admin, page, must } = await start()
  await page('notes')
  await must(admin.send('POST', '/api/page/comments', { path: 'notes', body: 'zebrafish' }))
  const found = async (): Promise<number> => (await must(admin.send('GET', '/api/search?q=zebrafish'))).total
  expect(await found()).toBe(1)
  await must(admin.send('PUT', '/api/page?path=notes', { labels: ['kawaii-wiki-comments-off'] }))
  expect(await found()).toBe(0)
  await must(admin.send('PUT', '/api/page?path=notes', { labels: [] }))
  expect(await found()).toBe(1)
}, TIMEOUT_MS)

test('the author filter of the search does not look at e-mail addresses', async () => {
  const { admin, page, must } = await start()
  await page('notes', { content: 'zebrafish' })
  const by = async (author: string): Promise<number> => (await must(admin.send('GET', `/api/search?q=zebrafish&author=${author}`))).total
  expect(await by('admin')).toBe(1)
  expect(await by('example.com')).toBe(0)
}, TIMEOUT_MS)

test('creating or moving onto a page one may not know of does not say that it is there', async () => {
  const { register, hide, page, must, admin } = await start()
  const writer = await register('writer')
  await must(admin.send('PUT', '/api/admin/users/role', { userId: writer.id, role: 'editor' }))
  await page('plans/secret')
  await page('plans/mine')
  await hide(writer, 'plans/secret')
  const created = await writer.send('POST', '/api/pages', { path: 'plans/secret', title: 'x', content: 'x' })
  expect(created.status).toBe(403)
  expect(JSON.stringify(created.body)).not.toContain('already exists')
  const moved = await writer.send('POST', '/api/page/move', { oldPath: 'plans/mine', newPath: 'plans/secret' })
  expect(moved.status).toBe(403)
  expect(JSON.stringify(moved.body)).not.toContain('already exists')
}, TIMEOUT_MS)

test('a file in the trash is opened only by those who can bring it back', async () => {
  const { admin, register, must } = await start()
  const reader = await register('reader')
  const form = new FormData()
  form.set('file', new File(['notes'], 'メモ.txt', { type: 'text/plain' }))
  const uploaded = await must(admin.send('POST', '/api/assets', form))
  const asset = uploaded.asset ?? uploaded
  const url = new URL(asset.url, 'http://localhost').pathname
  const opened = await reader.send('GET', url)
  expect(opened.status).toBe(200)
  // The download is saved under the name the file was uploaded with.
  expect(opened.disposition).toContain(`filename*=UTF-8''${encodeURIComponent('メモ.txt')}`)
  await must(admin.send('DELETE', `/api/assets/${asset.id}`))
  expect((await reader.send('GET', url)).status).toBe(404)
  expect((await admin.send('GET', url)).status).toBe(200)
}, TIMEOUT_MS)
