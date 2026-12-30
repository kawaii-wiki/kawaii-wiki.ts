/** A public link is for the page that somebody shared, and never for another one that comes to its path. */
import { afterEach, describe, expect, test } from 'bun:test'
import { eq } from 'drizzle-orm'
import { pageShares } from '../db/schema.ts'
import { closeWikis, createWiki, type Json, type Wiki } from './mcp-test-support.ts'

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
