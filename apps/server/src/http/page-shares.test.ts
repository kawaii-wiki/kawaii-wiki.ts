/** A public link is for the page that somebody shared, and never for another one that comes to its path. */
import { afterEach, describe, expect, test } from 'bun:test'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { eq } from 'drizzle-orm'
import { pageShares } from '../db/schema.ts'
import { closeWikis, createWiki, type Account, type Json, type Wiki } from './mcp-test-support.ts'

const TIMEOUT_MS = 30_000
afterEach(closeWikis)

const setUp = async () => {
  const wiki = createWiki()
  const { token } = await wiki.account('admin')
  const post = (path: string, body: Json): Promise<Json> => wiki.must('POST', path, token, body)
  return {
    wiki,
    add: (path: string, content = `Text of ${path}`) => post('/api/pages', { path, title: path, content, status: 'verified' }),
    share: async (path: string): Promise<string> => ((await post('/api/page/share', { path })).share as Json).token as string,
    linkOf: async (path: string): Promise<unknown> =>
      ((await wiki.must('GET', `/api/page/share?path=${path}`, token)).share as Json | null)?.token ?? null,
    move: (oldPath: string, newPath: string, subtree = false) => post('/api/page/move', { oldPath, newPath, subtree }),
    endedBy: async (oldPath: string, newPath: string, subtree = false): Promise<unknown[]> =>
      (((await post('/api/page/move/preview', { oldPath, newPath, subtree })).preview as Json).shares as Json[]).map(({ path }) => path),
    archive: (path: string) => post('/api/page/archive', { path }),
    restore: (path: string) => post('/api/page/restore', { path }),
    remove: (path: string) => wiki.must('DELETE', `/api/page?path=${path}`, token),
    purge: (path: string) => wiki.must('DELETE', `/api/page/purge?path=${path}`, token),
  }
}

/** What somebody without an account gets for a link. */
const open = async (wiki: Wiki, token: string): Promise<unknown> => {
  const { status, body } = await wiki.request('GET', `/api/shared/${token}`)
  return status === 200 ? (body.page as Json).content : status
}

describe('a public link', () => {
  test('ends when its page moves, also within a space, and does not open the next page there', async () => {
    const { wiki, add, share, linkOf, move, endedBy } = await setUp()
    for (const path of ['docs/a', 'docs/a/b', 'docs/a/c', 'docs/other']) await add(path)
    const [root, below, other] = [await share('docs/a'), await share('docs/a/b'), await share('docs/other')]
    expect(await open(wiki, root)).toBe('Text of docs/a')
    expect(await endedBy('docs/a', 'docs/new', true)).toEqual(['docs/a', 'docs/a/b'])
    await move('docs/a', 'docs/new', true)
    expect([await open(wiki, root), await open(wiki, below), await open(wiki, other)]).toEqual([404, 404, 'Text of docs/other'])

    for (const path of ['docs/a', 'docs/a/b']) await add(path, 'Not for everyone')
    expect([await open(wiki, root), await open(wiki, below)]).toEqual([404, 404])
    expect([await linkOf('docs/a'), await linkOf('docs/new')]).toEqual([null, null])
    const next = await share('docs/a')
    expect(next).not.toBe(root)
    expect([await open(wiki, next), await open(wiki, root)]).toEqual(['Not for everyone', 404])

    // The way back does not bring the old link back.
    await move('docs/other', 'docs/away')
    await move('docs/away', 'docs/other')
    expect([await open(wiki, other), await linkOf('docs/other')]).toEqual([404, null])
  }, TIMEOUT_MS)

  test('does not open an older page that moves to the path of the one that was shared', async () => {
    const { wiki, add, share, linkOf, move } = await setUp()
    await add('docs/older', 'Not for everyone')
    await add('docs/a')
    const link = await share('docs/a')
    await move('docs/a', 'docs/b')
    await move('docs/older', 'docs/a')
    expect([await open(wiki, link), await linkOf('docs/a')]).toEqual([404, null])
  }, TIMEOUT_MS)

  test('does not open a page that is written anew after the shared one was deleted for good', async () => {
    const { wiki, add, share, linkOf, remove, purge } = await setUp()
    await add('docs/a')
    const link = await share('docs/a')
    await remove('docs/a')
    await purge('docs/a')
    await add('docs/a', 'Not for everyone')
    expect([await open(wiki, link), await linkOf('docs/a')]).toEqual([404, null])
  }, TIMEOUT_MS)

  test('works again when its page comes back from the trash or the archive', async () => {
    const { wiki, add, share, linkOf, remove, archive, restore } = await setUp()
    await add('docs/a')
    const link = await share('docs/a')
    for (const leave of [remove, archive]) {
      await leave('docs/a')
      expect(await open(wiki, link)).toBe(404)
      await restore('docs/a')
      expect([await open(wiki, link), await linkOf('docs/a')]).toEqual(['Text of docs/a', link])
    }
    expect(await share('docs/a')).toBe(link)
  }, TIMEOUT_MS)

  test('that was left behind before the upgrade opens nothing, and makes room for a new one', async () => {
    const { wiki, add, share, linkOf, move, endedBy } = await setUp()
    /** What older versions did: the page went, and the link stayed. */
    const leaveBehind = async (path: string): Promise<string> => {
      await add(path)
      const link = await share(path)
      await move(path, `${path}-gone`)
      wiki.db.update(pageShares).set({ revokedAt: null }).where(eq(pageShares.token, link)).run()
      return link
    }
    await add('docs/older', 'Not for everyone')
    const links = [await leaveBehind('docs/written'), await leaveBehind('docs/moved')]
    await Bun.sleep(5)
    await add('docs/written', 'Not for everyone')
    await move('docs/older', 'docs/moved')
    wiki.db.update(pageShares).set({ revokedAt: null }).run()
    for (const [index, path] of ['docs/written', 'docs/moved'].entries()) {
      expect([path, await open(wiki, links[index]!), await linkOf(path), await endedBy(path, 'docs/next')]).toEqual([path, 404, null, []])
      const next = await share(path)
      expect(links).not.toContain(next)
      expect([await open(wiki, next), await linkOf(path), await open(wiki, links[index]!)]).toEqual(['Not for everyone', next, 404])
    }
  }, TIMEOUT_MS)
})

describe('a public link with subpages', () => {
  const setUpTree = async (env?: Parameters<typeof createWiki>[0]) => {
    const wiki = createWiki(env)
    const admin = await wiki.account('admin')
    const editor = await wiki.editor(admin, 'editor')
    const post = (path: string, body: Json, account: Account = admin): Promise<Json> => wiki.must('POST', path, account.token, body)
    const add = (path: string, more: Json = {}, account: Account = admin) =>
      post('/api/pages', { path, title: path, content: `Text of ${path}`, status: 'verified', ...more }, account)
    const share = async (path: string, more: Json = {}, account: Account = admin): Promise<string> =>
      ((await post('/api/page/share', { path, includeSubpages: true, ...more }, account)).share as Json).token as string
    const change = (token: string, more: Json) => wiki.must('PATCH', `/api/page/share/${token}`, admin.token, more)
    const move = (oldPath: string, newPath: string) => post('/api/page/move', { oldPath, newPath })
    const restrict = (path: string, scope = 'page') =>
      wiki.must('PUT', '/api/page/access', admin.token, { path, scope, members: [{ subjectType: 'user', subjectId: admin.id, role: 'full' }] })
    /** The paths that the link opens below its page. */
    const below = async (token: string): Promise<unknown> => {
      const { status, body } = await wiki.request('GET', `/api/shared/${token}`)
      return status === 200 ? (body.pages as Json[]).map(({ path }) => path).sort() : status
    }
    const idOf = async (path: string): Promise<string> =>
      ((await wiki.must('GET', `/api/page?path=${path}`, admin.token)).page as Json).id as string
    const status = async (url: string, token?: string): Promise<number> =>
      (await wiki.app.handle(new Request(`http://localhost${url}`, { headers: token ? { authorization: `Bearer ${token}` } : {} }))).status
    const upload = async (path: string): Promise<string> => {
      const form = new FormData()
      form.set('file', new File(['a,b'], 'table.csv', { type: 'text/csv' }))
      form.set('path', path)
      const response = await wiki.app.handle(new Request('http://localhost/api/assets', {
        method: 'POST', headers: { authorization: `Bearer ${admin.token}` }, body: form,
      }))
      const url = (await response.json() as Json).url as string
      await wiki.must('PUT', `/api/page?path=${path}`, admin.token, { content: `[file](${url})` })
      return url
    }
    return { wiki, admin, editor, post, add, share, change, move, restrict, below, idOf, status, upload }
  }

  test('opens only the pages below that anybody may read', async () => {
    const { wiki, admin, add, share, change, restrict, below, idOf } = await setUpTree()
    for (const path of ['docs/a', 'docs/a/open', 'docs/a/open/deeper', 'docs/a/own', 'docs/a/team', 'docs/a/team/plan', 'docs/a/ruled', 'docs/ab']) await add(path)
    await add('docs/a/draft', { status: 'draft' })
    await add('docs/a/later', { publishAt: Date.now() + 3_600_000 })
    const plain = await share('docs/a', { includeSubpages: false })
    expect(await below(plain)).toEqual([])
    const ids = await Promise.all(['docs/a/own', 'docs/a/team/plan', 'docs/a/draft', 'docs/ab', 'docs/a/open'].map(idOf))
    expect((await wiki.request('GET', `/api/shared/${plain}/pages/${ids[4]}`)).status).toBe(404)

    await change(plain, { includeSubpages: true })
    await restrict('docs/a/own')
    await restrict('docs/a/team', 'subtree')
    await wiki.must('POST', '/api/admin/page-rules', admin.token, {
      subjectType: 'anonymous', action: 'page:read', effect: 'deny', matcher: 'exact', pattern: 'docs/a/ruled',
    })
    expect(await below(plain)).toEqual(['docs/a/open', 'docs/a/open/deeper'])
    for (const id of ids.slice(0, 4)) expect((await wiki.request('GET', `/api/shared/${plain}/pages/${id}`)).status).toBe(404)
    const shown = (await wiki.must('GET', `/api/shared/${plain}/pages/${ids[4]}`)).page as Json
    expect(shown.content).toBe('Text of docs/a/open')
    // Nothing of the pages that stay closed is in what the link answers.
    const answer = JSON.stringify((await wiki.must('GET', `/api/shared/${plain}`)))
    for (const path of ['docs/a/own', 'docs/a/team', 'docs/a/draft', 'docs/a/later', 'docs/a/ruled', 'docs/ab']) expect(answer).not.toContain(path)
    expect((await wiki.must('GET', '/api/page/share?path=docs/a', admin.token)).share).toMatchObject({ subpages: { open: 2 } })
  }, TIMEOUT_MS)

  test('leaves out every page that moves in, out or within, until somebody shares it again', async () => {
    const { wiki, add, share, change, move, below, idOf } = await setUpTree()
    for (const path of ['docs/a', 'docs/a/stays', 'docs/a/leaves', 'docs/a/renamed', 'docs/outside']) await add(path)
    const link = await share('docs/a')
    const [leaves, outside] = [await idOf('docs/a/leaves'), await idOf('docs/outside')]
    await move('docs/a/leaves', 'docs/gone')
    await move('docs/a/renamed', 'docs/a/new-name')
    await move('docs/outside', 'docs/a/leaves')
    await add('docs/a/written-later')
    expect(await below(link)).toEqual(['docs/a/stays', 'docs/a/written-later'])
    for (const id of [leaves, outside]) expect((await wiki.request('GET', `/api/shared/${link}/pages/${id}`)).status).toBe(404)

    await change(link, { includeSubpages: false })
    await change(link, { includeSubpages: true })
    expect(await below(link)).toEqual(['docs/a/leaves', 'docs/a/new-name', 'docs/a/stays', 'docs/a/written-later'])
  }, TIMEOUT_MS)

  test('opens what its maker may read, and only the shared page once their account is closed', async () => {
    const { wiki, admin, editor, add, share, below } = await setUpTree()
    for (const path of ['docs/a', 'docs/a/b', 'docs/a/c']) await add(path)
    const link = await share('docs/a', {}, editor)
    await wiki.must('POST', '/api/admin/page-rules', admin.token, {
      subjectType: 'user', subjectId: editor.id, action: 'page:read', effect: 'deny', matcher: 'exact', pattern: 'docs/a/c',
    })
    expect(await below(link)).toEqual(['docs/a/b'])
    await wiki.must('POST', '/api/admin/users/deactivate', admin.token, { userId: editor.id })
    expect(await below(link)).toEqual([])
  }, TIMEOUT_MS)

  test('serves the files of the pages that it opens and no others, also on a private wiki', async () => {
    const { wiki, admin, add, share, change, restrict, upload, status } = await setUpTree((env) => ({ ...env, auth: { ...env.auth, privateWiki: true } }))
    for (const path of ['docs/a', 'docs/a/b', 'docs/a/closed', 'docs/other']) await add(path)
    const files = [await upload('docs/a'), await upload('docs/a/b'), await upload('docs/a/closed'), await upload('docs/other')]
    const link = await share('docs/a')
    await restrict('docs/a/closed')
    const through = (url: string, token = link): string => `/api/shared/${token}${url}`
    expect(await Promise.all(files.map((url) => status(through(url))))).toEqual([200, 200, 404, 404])
    expect(await Promise.all(files.map(async (url) => await status(url) === 200))).toEqual([false, false, false, false])
    // The small picture beside a file is not reached on its own.
    expect(await status(`${files[2]!.replace(/\.[a-z]+$/, '')}.thumb.webp`)).not.toBe(200)

    await change(link, { includeSubpages: false })
    expect(await Promise.all(files.map((url) => status(through(url))))).toEqual([200, 404, 404, 404])
    await wiki.must('DELETE', `/api/page/share/${link}`, admin.token)
    expect(await status(through(files[0]!))).toBe(404)
  }, TIMEOUT_MS)

  test('stops at once when public links are turned off, for the space or the site', async () => {
    const { wiki, admin, add, share, upload, status, below } = await setUpTree()
    await wiki.must('POST', '/api/spaces', admin.token, { key: 'team', name: 'Team' })
    for (const path of ['team/a', 'team/a/b']) await add(path)
    const file = await upload('team/a/b')
    const link = await share('team/a')
    const answers = async () => [await below(link), await status(`/api/shared/${link}${file}`)]
    for (const [turnOff, turnOn] of [
      [['PATCH', '/api/spaces/team', { publicSharing: false }], ['PATCH', '/api/spaces/team', { publicSharing: true }]],
      [['PUT', '/api/admin/settings', { publicSharing: false }], ['PUT', '/api/admin/settings', { publicSharing: true }]],
    ] as const) {
      expect(await answers()).toEqual([['team/a/b'], 200])
      await wiki.must(turnOff[0], turnOff[1], admin.token, turnOff[2])
      expect(await answers()).toEqual([404, 404])
      expect((await wiki.request('POST', '/api/page/share', admin.token, { path: 'team/a/b' })).status).toBe(403)
      await wiki.must(turnOn[0], turnOn[1], admin.token, turnOn[2])
    }
    expect(await answers()).toEqual([['team/a/b'], 200])
  }, TIMEOUT_MS)

  test('ends for good when its page is restricted, and a new address ends the old one', async () => {
    const { wiki, admin, add, share, restrict, below } = await setUpTree()
    for (const path of ['docs/a', 'docs/a/b']) await add(path)
    const link = await share('docs/a')
    const next = ((await wiki.must('POST', `/api/page/share/${link}/rotate`, admin.token)).share as Json).token as string
    expect(next).not.toBe(link)
    expect([await below(link), await below(next)]).toEqual([404, ['docs/a/b']])

    await restrict('docs', 'subtree')
    expect(await below(next)).toBe(404)
    expect((await wiki.request('POST', '/api/page/share', admin.token, { path: 'docs/a' })).status).toBe(403)
    await wiki.must('DELETE', '/api/page/access?path=docs', admin.token)
    expect(await below(next)).toBe(404)
    const events = ((await wiki.must('GET', '/api/admin/audit?limit=50', admin.token)).events as Json[]).map(({ action }) => action)
    expect(events).toContain('page.share.rotate')
  }, TIMEOUT_MS)

  test('asks search engines to stay away unless somebody wants it listed', async () => {
    const { wiki, add, share, change, idOf } = await setUpTree((env) => {
      mkdirSync(env.webDistDir, { recursive: true })
      writeFileSync(join(env.webDistDir, 'index.html'), '<!doctype html><html><head><title>t</title></head><body></body></html>')
      return env
    })
    for (const path of ['docs/a', 'docs/a/b']) await add(path)
    const link = await share('docs/a')
    const shell = async (suffix = '') => {
      const response = await wiki.app.handle(new Request(`http://localhost/_share/${link}${suffix}`))
      return { robots: response.headers.get('x-robots-tag'), html: await response.text() }
    }
    expect(await shell()).toMatchObject({ robots: 'noindex' })
    expect((await shell()).html).toContain('<meta name="robots" content="noindex" />')
    expect((await shell(`/${await idOf('docs/a/b')}`)).html).toContain('<title>docs/a/b · ')
    await change(link, { allowIndexing: true })
    expect(await shell()).toMatchObject({ robots: null })
    expect((await shell()).html).not.toContain('noindex')
  }, TIMEOUT_MS)

  test('opens below only what whoever switched subpages on can read', async () => {
    const { wiki, admin, editor, add, share, change, below } = await setUpTree()
    for (const path of ['docs/a', 'docs/a/open', 'docs/a/kept']) await add(path)
    await wiki.must('POST', '/api/admin/page-rules', admin.token, {
      subjectType: 'group', subjectId: 'editors', action: 'page:read', effect: 'deny', matcher: 'prefix', pattern: 'docs/a/kept',
    })
    const link = await share('docs/a', { includeSubpages: false })
    const asEditor = (more: Json) => wiki.must('PATCH', `/api/page/share/${link}`, editor.token, more)

    // Nobody takes the link over with another change, or by naming themselves.
    await asEditor({ allowIndexing: true, createdBy: editor.id })
    expect((await wiki.must('GET', '/api/page/share?path=docs/a', admin.token)).share).toMatchObject({ createdBy: admin.id })

    await asEditor({ includeSubpages: true })
    expect(await below(link)).toEqual(['docs/a/open'])
    await change(link, { includeSubpages: false })
    await change(link, { includeSubpages: true })
    expect(await below(link)).toEqual(['docs/a/kept', 'docs/a/open'])
  }, TIMEOUT_MS)

  test('limits how often links are changed', async () => {
    const { wiki, admin, add, share } = await setUpTree()
    await add('docs/a')
    const link = await share('docs/a')
    const statuses: number[] = []
    for (let attempt = 0; attempt < 31; attempt += 1) {
      statuses.push((await wiki.request('PATCH', `/api/page/share/${link}`, admin.token, { allowIndexing: false })).status)
    }
    expect(statuses.filter((status) => status === 200)).toHaveLength(29)
    expect(statuses.at(-1)).toBe(429)
  }, TIMEOUT_MS)
})
