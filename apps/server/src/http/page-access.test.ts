/**
 * No route may reveal a page that the reader cannot see. The sweep below calls
 * every GET route of the app, so a new route is covered without a new test.
 */
import { afterEach, describe, expect, test } from 'bun:test'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pdfFile } from '../attachments/test-support.ts'
import { PDF_MIME } from '../attachments/types.ts'
import { wordsOf } from '../attachments/words.ts'
import { createDb, type DB } from '../db/client.ts'
import { createSqliteAssetTextRepository } from '../db/repositories/asset-texts.ts'
import { createSqliteDatabaseAdapter } from './database-adapter.ts'
import { createApp, type App } from './app.ts'
import { createRateLimiter } from './rate-limit.ts'
import { testEnv } from './test-support.ts'
import type { Env } from '../env.ts'

const TIMEOUT_MS = 30_000
const png = Uint8Array.from(atob(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
), (char) => char.charCodeAt(0))

const open: Array<{ db: DB; app: App; dir: string }> = []

const createFixture = (change: (env: Env) => Env = (env) => env): App => {
  const dir = mkdtempSync(join(tmpdir(), 'page-access-'))
  mkdirSync(join(dir, 'web-dist'), { recursive: true })
  writeFileSync(join(dir, 'web-dist', 'index.html'), '<!doctype html><html><head><title>t</title></head><body></body></html>')
  const db = createDb(':memory:', { ftsTokenizer: 'unicode61' })
  const app = createApp({
    database: createSqliteDatabaseAdapter(db),
    env: change(testEnv(dir)),
    logger: { info: () => {}, warn: () => {}, error: () => {} },
    // A refused request would hide what the route answers.
    rateLimiterFactory: () => createRateLimiter(Number.MAX_SAFE_INTEGER, TIMEOUT_MS),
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

const request = (app: App, method: string, path: string, options: { token?: string; body?: unknown } = {}): Promise<Response> =>
  app.handle(new Request(`http://localhost${path}`, {
    method,
    headers: {
      ...(options.body === undefined ? {} : { 'content-type': 'application/json' }),
      ...(options.token ? { authorization: `Bearer ${options.token}` } : {}),
    },
    ...(options.body === undefined ? {} : { body: JSON.stringify(options.body) }),
  }))

const send = async (app: App, method: string, path: string, body: unknown, token: string): Promise<any> => {
  const response = await request(app, method, path, { body, token })
  if (response.status !== 200) throw new Error(`${method} ${path}: ${response.status} ${await response.text()}`)
  return await response.json()
}

const register = async (app: App, email: string): Promise<{ token: string; user: { id: string } }> =>
  await (await request(app, 'POST', '/api/auth/register', { body: { email, name: email, password: 'password' } })).json() as any

const upload = async (app: App, token: string, filename: string, folder: string, bytes = png, type = 'image/png', path?: string): Promise<{ id: string; url: string }> => {
  const form = new FormData()
  form.set('file', new File([bytes], filename, { type }))
  form.set('folder', folder)
  if (path) form.set('path', path)
  const response = await app.handle(new Request('http://localhost/api/assets', {
    method: 'POST', headers: { authorization: `Bearer ${token}` }, body: form,
  }))
  expect(response.status).toBe(200)
  return await response.json() as { id: string; url: string }
}

/** Store the text of an attachment as the background worker does. */
const readText = async (app: App, assetId: string, text: string): Promise<void> => {
  const texts = createSqliteAssetTextRepository(open.find((fixture) => fixture.app === app)!.db)
  await texts.enqueueMissing([PDF_MIME], 1, 0)
  await texts.claim(assetId, 'claim', 0, 0)
  await texts.finish(assetId, 'claim', {
    state: 'done', reason: null, hash: null, extractor: 1, text, words: wordsOf(text), truncated: false, finishedAt: 0,
  })
}

const SECRETS = ['HIDDEN-TITLE', 'HIDDEN-BODY', 'HIDDEN-ATTACHMENT', 'HIDDEN-SPACE', 'HIDDEN-BASE', 'hidden-file']
const PATH_TOKEN = 'hidden-path'

const allowReviews = (app: App, admin: { token: string }): Promise<unknown> =>
  send(app, 'POST', '/api/admin/review-policies', {
    pathPrefix: '', requiredApprovals: 1, separateDuties: false, reviewers: [], validDays: null, remindDays: 14,
  }, admin.token)

/** Everything a hidden page touches: body, label, comment, asset, the text of an attachment, link, revision, review, Base and an old path. */
const addHiddenPage = async (
  app: App,
  admin: { token: string },
  path: string,
  status: string,
  { author = admin, oldPath = `old/${path}`, shownInOpenPage = true }: {
    author?: { token: string }
    oldPath?: string
    /** Off where the test compares what the open page answered before. */
    shownInOpenPage?: boolean
  } = {},
): Promise<string[]> => {
  const asset = await upload(app, author.token, 'hidden-file.png', 'hidden-file-folder', undefined, undefined, oldPath)
  const attachment = await upload(app, author.token, 'hidden-file.pdf', 'hidden-file-folder', pdfFile({ pages: ['x'] }), PDF_MIME, oldPath)
  await readText(app, attachment.id, 'HIDDEN-ATTACHMENT text')
  const files = `![x](${asset.url}) [y](${attachment.url})`
  await send(app, 'POST', '/api/pages', {
    path: oldPath, title: 'HIDDEN-TITLE', content: `HIDDEN-BODY ${files} [[docs/open]]`, status,
  }, author.token)
  await send(app, 'POST', '/api/page/move', { oldPath, newPath: path }, author.token)
  const block = '<!-- kw:synced v=1 id=hidden-block -->\n\nHIDDEN-BODY block [[docs/open]]\n\n<!-- /kw:synced -->'
  const { page: written } = await send(app, 'PUT', `/api/page?path=${path}`, { content: `HIDDEN-BODY 2 ${files} [[docs/open]]\n\n${block}` }, author.token)
  // An open page shows a block of the hidden one.
  if (shownInOpenPage) await request(app, 'PUT', '/api/page?path=docs/open', {
    token: admin.token, body: { content: `open\n\n\`\`\`synced\npage: ${written.id}\nblock: hidden-block\n\`\`\`` },
  })
  await send(app, 'POST', '/api/page/comments', {
    path, body: 'HIDDEN-BODY comment', anchor: { blockId: '', exact: 'HIDDEN-BODY' },
  }, author.token)
  await send(app, 'POST', '/api/page/review/submit', { path, message: 'HIDDEN-BODY message' }, author.token)
  const { base } = await send(app, 'POST', '/api/bases', {
    page: path, name: 'HIDDEN-BASE', properties: [{ name: 'HIDDEN-BASE', type: 'text' }],
  }, author.token)
  await send(app, 'POST', `/api/bases/${base.id}/rows`, { title: 'HIDDEN-TITLE' }, author.token)
  return [oldPath, path, asset.url, attachment.url, `/api/bases/${base.id}`]
}

/** Routes that wait for events or call other sites. */
const SKIPPED = ['/api/events', '/api/unfurl', '/api/youtube/latest', '/api/docs', '/api/openapi.json']

const readableRoutes = (app: App): string[] => {
  const routes = [...new Set(app.routes.filter((route) => route.method === 'GET').map((route) => route.path))]
    .filter((path) => !SKIPPED.some((skipped) => path.startsWith(skipped)))
  expect(routes.length).toBeGreaterThan(25)
  return routes
}
const urlOf = (route: string, value = 'unknown-value-0000'): string => route.replace(/:\w+/g, value).replace('*', 'unknown')

const sweep = async (app: App, hiddenPaths: readonly string[], token?: string): Promise<string[]> => {
  const leaks: string[] = []
  const routes = readableRoutes(app)
  const pagePaths = hiddenPaths.filter((path) => !path.startsWith('/'))
  const names = [
    ...new Set(pagePaths.map((path) => path.split('/')[0]!)),
    ...hiddenPaths.filter((path) => path.startsWith('/api/bases/')).map((path) => path.split('/').at(-1)!),
  ]
  const targets = [
    ...routes.flatMap((route) => {
      const url = urlOf(route)
      return [
        { url: `${url}?q=HIDDEN`, secrets: [...SECRETS, PATH_TOKEN] },
        { url: `${url}?q=HIDDEN&type=attachment`, secrets: [...SECRETS, PATH_TOKEN] },
        ...pagePaths.flatMap((path) => ['', '&format=html', '&format=print'].map((extra) => ({
          // An error may repeat the path that was asked for, so only the content counts here.
          url: `${url}?path=${path}${extra}`, secrets: SECRETS,
        }))),
        ...(url === route ? [] : names.map((name) => ({ url: urlOf(route, name), secrets: SECRETS }))),
      ]
    }),
    ...pagePaths.flatMap((path) => [`/${path}`, `/ui/${path}`].map((url) => ({ url, secrets: SECRETS }))),
    ...['docs/open', ...pagePaths].map((path) => ({ url: `/api/mentions?path=${path}&q=HIDDEN`, secrets: SECRETS })),
  ]
  for (const { url, secrets } of targets) {
    const text = await (await request(app, 'GET', url, { token })).text()
    for (const secret of secrets) if (text.includes(secret)) leaks.push(`${url} → ${secret}`)
  }
  for (const url of hiddenPaths.filter((path) => path.startsWith('/assets/'))) {
    if ((await request(app, 'GET', url, { token })).status === 200) leaks.push(url)
  }
  return leaks
}

describe('page access', () => {
  test('drafts and scheduled pages stay hidden from readers on every route', async () => {
    const app = createFixture()
    const admin = await register(app, 'admin@example.com')
    const viewer = await register(app, 'viewer@example.com')
    await send(app, 'POST', '/api/pages', { path: 'docs/open', title: 'Open', content: 'open', status: 'verified' }, admin.token)
    await allowReviews(app, admin)
    const hidden = await addHiddenPage(app, admin, 'docs/hidden-path', 'draft')

    expect(await sweep(app, hidden)).toEqual([])
    expect(await sweep(app, hidden, viewer.token)).toEqual([])
    // The sweep itself works: an editor of the page does see it.
    expect((await sweep(app, hidden, admin.token)).length).toBeGreaterThan(8)

    await send(app, 'PUT', '/api/page?path=docs/hidden-path', { status: 'verified', publishAt: Date.now() + 3_600_000 }, admin.token)
    expect(await sweep(app, hidden, viewer.token)).toEqual([])

    await send(app, 'PUT', '/api/page?path=docs/hidden-path', { publishAt: null }, admin.token)
    expect((await request(app, 'GET', '/api/page?path=old/docs/hidden-path')).status).toBe(200)
  }, TIMEOUT_MS)

  test('a path rule also applies when the page is reached through its old path', async () => {
    const app = createFixture()
    const admin = await register(app, 'admin@example.com')
    const viewer = await register(app, 'viewer@example.com')
    await send(app, 'POST', '/api/pages', { path: 'docs/open', title: 'Open', content: 'open', status: 'verified' }, admin.token)
    for (const subject of [{ subjectType: 'anonymous' }, { subjectType: 'user', subjectId: viewer.user.id }]) {
      await send(app, 'POST', '/api/admin/page-rules', {
        ...subject, action: 'page:read', effect: 'deny', matcher: 'prefix', pattern: 'team',
      }, admin.token)
    }
    await allowReviews(app, admin)
    const hidden = await addHiddenPage(app, admin, 'team/hidden-path', 'verified')

    expect(await sweep(app, hidden)).toEqual([])
    expect(await sweep(app, hidden, viewer.token)).toEqual([])
    expect((await request(app, 'GET', '/api/page?path=old/team/hidden-path')).status).toBe(404)
  }, TIMEOUT_MS)

  test('a members-only space stays hidden on every route, whatever the role on the site', async () => {
    const app = createFixture()
    const admin = await register(app, 'admin@example.com')
    const editor = await register(app, 'editor@example.com')
    const member = await register(app, 'member@example.com')
    await send(app, 'PUT', '/api/admin/users/role', { userId: editor.user.id, role: 'editor' }, admin.token)
    await send(app, 'POST', '/api/pages', { path: 'docs/open', title: 'Open', content: 'open', status: 'verified' }, admin.token)
    await send(app, 'POST', '/api/spaces', { key: 'team', name: 'HIDDEN-SPACE', description: 'HIDDEN-SPACE', access: 'members' }, admin.token)
    await send(app, 'PUT', '/api/spaces/team/members', { subjectType: 'user', subjectId: member.user.id, role: 'viewer' }, admin.token)
    await allowReviews(app, admin)
    const hidden = await addHiddenPage(app, admin, 'team/hidden-path', 'verified')

    expect(await sweep(app, hidden)).toEqual([])
    expect(await sweep(app, hidden, editor.token)).toEqual([])
    expect((await sweep(app, hidden, member.token)).length).toBeGreaterThan(8)

    // Out of the space, out of everything, at once.
    await send(app, 'DELETE', `/api/spaces/team/members?subjectType=user&subjectId=${member.user.id}`, undefined, admin.token)
    expect(await sweep(app, hidden, member.token)).toEqual([])
    await send(app, 'DELETE', '/api/spaces/team', undefined, admin.token)
    expect((await sweep(app, hidden, admin.token)).filter((leak) => !/^\/api\/(spaces|admin|audit|export|assets)/.test(leak))).toEqual([])
  }, TIMEOUT_MS)

  test('a restricted page stays hidden on every route, and changes no answer for those it leaves out', async () => {
    const app = createFixture()
    const admin = await register(app, 'admin@example.com')
    const editor = await register(app, 'editor@example.com')
    const member = await register(app, 'member@example.com')
    await send(app, 'PUT', '/api/admin/users/role', { userId: editor.user.id, role: 'editor' }, admin.token)
    await send(app, 'POST', '/api/pages', { path: 'docs/open', title: 'Open', content: 'open', status: 'verified' }, admin.token)
    await allowReviews(app, admin)
    await request(app, 'GET', '/api/page?path=docs/open')

    // Counts give a page away as well as names, so whole answers are compared.
    const answers = async (token?: string): Promise<Map<string, string>> => {
      const found = new Map<string, string>()
      for (const route of readableRoutes(app).filter((path) => path !== '/api/admin/audit')) {
        for (const url of [urlOf(route), `${urlOf(route)}?q=HIDDEN`, `${urlOf(route)}?path=docs/open`]) {
          const response = await request(app, 'GET', url, { token })
          found.set(url, `${response.status} ${(await response.text()).replace(/"(exportedAt|serverTime|generatedAt|views|totalViews|lastViewedAt)":("[^"]*"|\d+)/g, '')}`)
        }
      }
      return found
    }
    const before = [await answers(), await answers(editor.token)]

    const hidden = await addHiddenPage(app, admin, 'docs/hidden-path', 'verified', { oldPath: 'docs/old-hidden-path', shownInOpenPage: false })
    await send(app, 'PUT', '/api/page/access', {
      path: 'docs/hidden-path', scope: 'subtree', members: [{ subjectType: 'user', subjectId: member.user.id, role: 'viewer' }],
    }, admin.token)

    for (const [index, token] of [undefined, editor.token].entries()) {
      expect(await sweep(app, hidden, token)).toEqual([])
      const after = await answers(token)
      expect([...after].filter(([url, answer]) => before[index]!.get(url) !== answer).map(([url]) => url)).toEqual([])
    }
    // The sweep itself works: somebody whom the restriction names does see the page.
    expect((await sweep(app, hidden, member.token)).length).toBeGreaterThan(8)

    // Out of the restriction, out of everything, at once.
    await send(app, 'PUT', '/api/page/access', {
      path: 'docs/hidden-path', scope: 'subtree', members: [{ subjectType: 'user', subjectId: admin.user.id, role: 'full' }],
    }, admin.token)
    expect(await sweep(app, hidden, member.token)).toEqual([])
  }, TIMEOUT_MS * 2)

  test('a personal space changes no answer for anybody else, administrators included', async () => {
    const app = createFixture()
    const admin = await register(app, 'admin@example.com')
    const owner = await register(app, 'owner@example.com')
    await send(app, 'PUT', '/api/admin/users/role', { userId: owner.user.id, role: 'editor' }, admin.token)
    await send(app, 'PUT', '/api/admin/settings', { personalSpaces: true }, admin.token)
    await send(app, 'POST', '/api/pages', { path: 'docs/open', title: 'Open', content: 'open', status: 'verified' }, admin.token)
    await allowReviews(app, admin)

    await request(app, 'GET', '/api/page?path=docs/open')

    // Counts give a space away as well as names, so whole answers are compared. Reading adds views and audit entries.
    // The audit log has a test of its own in spaces.test.ts.
    const answers = async (token?: string): Promise<Map<string, string>> => {
      const found = new Map<string, string>()
      for (const route of readableRoutes(app).filter((path) => path !== '/api/admin/audit')) {
        for (const url of [urlOf(route), `${urlOf(route)}?q=HIDDEN`, `${urlOf(route)}?path=docs/open`]) {
          const response = await request(app, 'GET', url, { token })
          found.set(url, `${response.status} ${(await response.text()).replace(/"(exportedAt|serverTime|generatedAt|views|totalViews|lastViewedAt)":("[^"]*"|\d+)/g, '')}`)
        }
      }
      return found
    }
    const before = [await answers(), await answers(admin.token)]

    const { space } = await send(app, 'POST', '/api/spaces/personal', { name: 'HIDDEN-SPACE' }, owner.token)
    expect(space.key).toMatch(/^~[0-9a-f]{16}$/)
    const hidden = await addHiddenPage(app, admin, `${space.key}/hidden-path`, 'verified', { author: owner, oldPath: `${space.key}/old`, shownInOpenPage: false })
    await send(app, 'POST', '/api/pages', { path: `${space.key}/trash`, title: 'HIDDEN-TITLE', content: 'HIDDEN-BODY' }, owner.token)
    await send(app, 'DELETE', `/api/page?path=${space.key}/trash`, undefined, owner.token)

    for (const [index, token] of [undefined, admin.token].entries()) {
      const after = await answers(token)
      const changed = [...after].filter(([url, answer]) => before[index]!.get(url) !== answer).map(([url]) => url)
      expect(changed).toEqual([])
      expect(await sweep(app, hidden, token)).toEqual([])
      expect([...after.values()].filter((answer) => answer.includes(space.key))).toEqual([])
    }
    expect((await sweep(app, hidden, owner.token)).length).toBeGreaterThan(8)
  }, TIMEOUT_MS)

  test('a private wiki reveals nothing without signing in, including asset names', async () => {
    const app = createFixture((env) => ({ ...env, auth: { ...env.auth, privateWiki: true } }))
    const admin = await register(app, 'admin@example.com')
    await send(app, 'POST', '/api/pages', { path: 'docs/open', title: 'Open', content: 'open', status: 'verified' }, admin.token)
    await allowReviews(app, admin)
    const hidden = await addHiddenPage(app, admin, 'docs/hidden-path', 'verified')

    expect(await sweep(app, hidden)).toEqual([])
    for (const path of ['/api/assets', '/api/assets/folders', '/api/assets/usage']) {
      expect((await request(app, 'GET', path)).status).toBe(401)
    }
  }, TIMEOUT_MS)

  test('hidden pages cannot be copied, commented on or moved into by people without access', async () => {
    const app = createFixture()
    const admin = await register(app, 'admin@example.com')
    const viewer = await register(app, 'viewer@example.com')
    await send(app, 'POST', '/api/pages', { path: 'docs/draft', title: 'D', content: 'x' }, admin.token)
    const rule = (action: string, effect: string, pattern: string) => send(app, 'POST', '/api/admin/page-rules', {
      subjectType: 'user', subjectId: viewer.user.id, action, effect, matcher: 'prefix', pattern,
    }, admin.token)
    await rule('page:write', 'allow', 'mine')
    await send(app, 'POST', '/api/pages', { path: 'mine/a', title: 'A', content: 'a', status: 'verified' }, viewer.token)

    const copy = await request(app, 'POST', '/api/page/copy', { token: viewer.token, body: { fromPath: 'docs/draft', newPath: 'mine/stolen' } })
    expect(copy.status).toBe(404)
    const comment = await request(app, 'POST', '/api/page/comments', { token: viewer.token, body: { path: 'docs/draft', body: 'hi' } })
    expect(comment.status).toBe(404)
    const move = await request(app, 'POST', '/api/page/move', { token: viewer.token, body: { oldPath: 'mine/a', newPath: 'docs/a' } })
    expect(move.status).toBe(403)
  }, TIMEOUT_MS)

  test('an asset of a page the admin cannot read is not reported as unused', async () => {
    const app = createFixture()
    const admin = await register(app, 'admin@example.com')
    const asset = await upload(app, admin.token, 'used.png', '')
    await send(app, 'POST', '/api/pages', { path: 'team/a', title: 'A', content: `![x](${asset.url})`, status: 'verified' }, admin.token)
    await send(app, 'POST', '/api/admin/page-rules', {
      subjectType: 'user', subjectId: admin.user.id, action: 'page:read', effect: 'deny', matcher: 'prefix', pattern: 'team',
    }, admin.token)
    const orphans = await (await request(app, 'GET', '/api/assets/orphans', { token: admin.token })).json() as { assets: unknown[] }
    expect(orphans.assets).toEqual([])
  }, TIMEOUT_MS)

  test('change events only reach people who may see the page', async () => {
    const app = createFixture()
    const admin = await register(app, 'admin@example.com')
    const viewer = await register(app, 'viewer@example.com')
    await send(app, 'POST', '/api/admin/page-rules', {
      subjectType: 'user', subjectId: viewer.user.id, action: 'page:read', effect: 'deny', matcher: 'prefix', pattern: 'team',
    }, admin.token)

    const stream = await request(app, 'GET', '/api/events', { token: viewer.token })
    const reader = stream.body!.getReader()
    await reader.read() // the connection comment
    await send(app, 'POST', '/api/pages', { path: 'docs/draft', title: 'D', content: 'x' }, admin.token)
    await send(app, 'POST', '/api/pages', { path: 'team/plan', title: 'P', content: 'x', status: 'verified' }, admin.token)
    await send(app, 'POST', '/api/pages', { path: 'docs/a', title: 'A', content: 'x', status: 'verified' }, admin.token)
    await send(app, 'POST', '/api/page/move', { oldPath: 'docs/a', newPath: 'team/a' }, admin.token)

    const events: unknown[] = []
    while (events.length < 2) {
      const { value } = await reader.read()
      for (const line of new TextDecoder().decode(value).split('\n')) {
        if (line.startsWith('data: ')) events.push(JSON.parse(line.slice(6)))
      }
    }
    await reader.cancel()
    expect(events).toEqual([
      { type: 'page:changed', action: 'created', path: 'docs/a' },
      { type: 'page:changed', action: 'deleted', path: 'docs/a' },
    ])
  }, TIMEOUT_MS)

  test('unknown API routes answer 404 for every method', async () => {
    const app = createFixture()
    for (const method of ['GET', 'POST', 'PUT', 'PATCH', 'DELETE']) {
      expect((await request(app, method, '/api/no-such-route')).status).toBe(404)
    }
    const broken = await app.handle(new Request('http://localhost/api/auth/login', {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: '{',
    }))
    expect(broken.status).toBe(400)
  }, TIMEOUT_MS)
})

test('a save based on an older version is refused, also when two arrive together', async () => {
  const app = createFixture()
  const { token } = await register(app, 'admin@example.com')
  const { page } = await send(app, 'POST', '/api/pages', { path: 'docs/a', title: 'A', content: 'first' }, token)
  const save = (content: string, expectedUpdatedAt?: number | null) =>
    request(app, 'PUT', '/api/page?path=docs/a', { token, body: { content, expectedUpdatedAt } })

  const answers = await Promise.all([save('one', page.updatedAt), save('two', page.updatedAt)])
  expect(answers.map((answer) => answer.status).sort()).toEqual([200, 409])
  const saved = (await answers.find((answer) => answer.status === 200)!.json()).page
  expect(saved.updatedAt).toBeGreaterThan(page.updatedAt)

  const late = await save('late', page.updatedAt)
  expect(late.status).toBe(409)
  expect((await late.json()).error.kind).toBe('conflict')
  expect((await send(app, 'GET', '/api/page?path=docs/a', undefined, token)).page.content).toBe(saved.content)

  expect((await save('three', saved.updatedAt)).status).toBe(200)
  expect((await save('without a version')).status).toBe(200) // API clients may still choose the last write
}, TIMEOUT_MS)
