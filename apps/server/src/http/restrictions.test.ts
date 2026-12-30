/** Restrictions over HTTP: who they let in, how to get back in, and what moves, copies and backups do to them. */
import { afterEach, describe, expect, test } from 'bun:test'
import { createServices } from '../db/services.ts'
import { createEventBus } from '../realtime/bus.ts'
import { createGitSyncHandlers } from '../storage/git-sync.ts'
import { callTool, closeWikis, createWiki, type Account, type Json } from './mcp-test-support.ts'

const TIMEOUT_MS = 30_000
afterEach(closeWikis)

type Role = 'viewer' | 'editor' | 'full'
const user = ({ id }: Account, role: Role): Json => ({ subjectType: 'user', subjectId: id, role })

const setUp = async () => {
  const wiki = createWiki()
  const admin = await wiki.account('admin')
  const editor = await wiki.editor(admin, 'editor')
  const other = await wiki.editor(admin, 'other')
  const viewer = await wiki.account('viewer')
  const addPage = async (path: string, more: Json = {}, author = admin): Promise<Json> =>
    (await wiki.must('POST', '/api/pages', author.token, { path, title: path, content: `Text of ${path}`, status: 'verified', ...more })).page as Json
  const restrict = (path: string, members: Json[], { scope = 'page', by = admin, confirm }: { scope?: string; by?: Account; confirm?: boolean } = {}) =>
    wiki.request('PUT', '/api/page/access', by.token, { path, scope, members, ...(confirm === undefined ? {} : { confirm }) })
  const readStatus = async (path: string, account?: Account): Promise<number> =>
    (await wiki.request('GET', `/api/page?path=${path}`, account?.token)).status
  const pagesSeenBy = async (account?: Account): Promise<unknown[]> =>
    ((await wiki.must('GET', '/api/pages', account?.token)).pages as Json[]).map(({ path }) => path).sort()
  return { wiki, admin, editor, other, viewer, addPage, restrict, readStatus, pagesSeenBy }
}

const messageOf = (answer: { status: number; body: Json }): unknown[] => [answer.status, (answer.body.error as Json | undefined)?.message]

describe('a restriction', () => {
  test('answers the same way on every way to the page', async () => {
    const { wiki, admin, editor, other, viewer, addPage, restrict, readStatus, pagesSeenBy } = await setUp()
    await addPage('docs/open')
    await addPage('docs/plan')
    await addPage('docs/plan/part')
    await wiki.must('POST', '/api/page/comments', admin.token, { path: 'docs/plan', body: 'A note' })
    expect((await restrict('docs/plan', [user(editor, 'editor'), user(viewer, 'viewer')], { scope: 'subtree' })).status).toBe(200)

    expect([await readStatus('docs/plan', editor), await readStatus('docs/plan', viewer), await readStatus('docs/plan', other), await readStatus('docs/plan')])
      .toEqual([200, 200, 404, 404])
    expect(await pagesSeenBy(other)).toEqual(['docs/open'])
    expect((await wiki.must('GET', '/api/spaces/docs', other.token)).space).toMatchObject({ pages: 1 })

    // Somebody who is left out learns the same from a restricted page as from one that does not exist.
    for (const [method, path, body] of [
      ['PUT', '/api/page?path=docs/plan', { content: 'x' }],
      ['DELETE', '/api/page?path=docs/plan', undefined],
      ['POST', '/api/page/archive', { path: 'docs/plan' }],
      ['POST', '/api/page/move', { oldPath: 'docs/plan', newPath: 'docs/away' }],
      ['POST', '/api/page/copy', { fromPath: 'docs/plan', newPath: 'docs/mine' }],
      ['POST', '/api/page/comments', { path: 'docs/plan', body: 'x' }],
      ['GET', '/api/page/history?path=docs/plan', undefined],
      ['GET', '/api/page/comments?path=docs/plan', undefined],
      ['GET', '/api/export/page?path=docs/plan', undefined],
      ['GET', '/api/page/insights?path=docs/plan', undefined],
      ['GET', '/api/page/access?path=docs/plan', undefined],
    ] as const) {
      const hidden = await wiki.request(method, path, other.token, body)
      const missing = await wiki.request(method, path.replace('docs/plan', 'docs/none'), other.token, body && JSON.parse(JSON.stringify(body).replace('docs/plan', 'docs/none')))
      expect([method, path, hidden.status]).toEqual([method, path, missing.status])
      expect([method, path, hidden.status >= 400]).toEqual([method, path, true])
    }
    // Nor is it refused in another way, which would say that there is something.
    for (const [method, path, body] of [
      ['POST', '/api/pages', { path: 'docs/plan/new', title: 'N', content: '' }],
      ['POST', '/api/page/watch', { path: 'docs/plan', watching: true }],
      ['GET', '/api/page/watch?path=docs/plan', undefined],
      ['GET', '/api/page/share?path=docs/plan', undefined],
      ['POST', '/api/page/share', { path: 'docs/plan' }],
      ['POST', '/api/import/markdown', { path: 'docs/plan', content: 'x' }],
    ] as const) {
      expect([method, path, (await wiki.request(method, path, other.token, body)).status]).toEqual([method, path, 404])
    }

    // A role in the restriction is the most that somebody may do.
    expect((await wiki.request('PUT', '/api/page?path=docs/plan', viewer.token, { content: 'x' })).status).toBe(403)
    expect((await wiki.request('PUT', '/api/page?path=docs/plan', editor.token, { content: 'x' })).status).toBe(200)
    expect((await restrict('docs/plan', [user(editor, 'full')], { by: editor })).status).toBe(403)
    expect((await restrict('docs/plan/part', [user(editor, 'full')], { by: editor })).status).toBe(403)

    // MCP keys are held like their owners.
    const keys = { other: await wiki.key(other), editor: await wiki.key(editor) }
    expect((await callTool(wiki, keys.other, 'get_page', { path: 'docs/plan' })).refusal).toContain('There is no page at "docs/plan"')
    expect((await callTool(wiki, keys.editor, 'get_page', { path: 'docs/plan' })).refusal).toBeNull()
  }, TIMEOUT_MS)

  test('keeps the views that a restricted page holds, also those on an open Base', async () => {
    const { wiki, admin, editor, other, addPage, restrict } = await setUp()
    await addPage('docs/table')
    await addPage('docs/report')
    const base = (await wiki.must('POST', '/api/bases', admin.token, { page: 'docs/table' })).base as Json
    const view = (await wiki.must('POST', `/api/bases/${base.id}/views`, admin.token, { name: 'For the report', config: {}, page: 'docs/report' })).view as Json
    expect((await restrict('docs/report', [user(editor, 'editor')])).status).toBe(200)

    expect((await wiki.request('GET', `/api/base-views/${view.id}`, editor.token)).status).toBe(200)
    for (const method of ['GET', 'DELETE']) {
      expect([method, (await wiki.request(method, `/api/base-views/${view.id}`, other.token)).status]).toEqual([method, 404])
    }
    expect((await wiki.request('GET', `/api/bases/${base.id}`, other.token)).status).toBe(200)
  }, TIMEOUT_MS)

  test('holds with the ones above, and shows who it names only to those who may change it', async () => {
    const { wiki, admin, editor, other, addPage, restrict, readStatus } = await setUp()
    await addPage('docs/a')
    await addPage('docs/a/b')
    await restrict('docs/a', [user(editor, 'editor'), user(other, 'viewer')], { scope: 'subtree' })
    await restrict('docs/a/b', [user(editor, 'viewer')])
    expect([await readStatus('docs/a/b', editor), await readStatus('docs/a/b', other), await readStatus('docs/a', other)]).toEqual([200, 404, 200])
    expect((await wiki.request('PUT', '/api/page?path=docs/a/b', editor.token, { content: 'x' })).status).toBe(403)

    expect((await wiki.must('GET', '/api/page/access?path=docs/a/b', editor.token)).access).toEqual({
      path: 'docs/a/b',
      restriction: { scope: 'page', members: null },
      inherited: [{ path: 'docs/a', title: 'docs/a', members: null }],
      canManage: false,
    })
    expect((await wiki.must('GET', '/api/page/access?path=docs/a/b', admin.token)).access).toMatchObject({
      canManage: true,
      restriction: { members: [{ subjectId: editor.id, role: 'viewer', name: 'editor', active: true }] },
      inherited: [{ path: 'docs/a', members: [{ name: 'editor' }, { name: 'other' }] }],
    })
    expect(messageOf(await restrict('docs/a', []))).toEqual([422, 'A restriction needs at least one person or group'])
    expect(messageOf(await restrict('docs/a', [{ subjectType: 'everyone', role: 'full' }]))).toEqual([422, 'Everyone can have the editor role at most'])
    expect(messageOf(await restrict('docs/a', [{ subjectType: 'group', subjectId: 'guests', role: 'viewer' }]))).toEqual([422, 'Unknown person or group'])
    expect((await restrict('docs/none', [user(editor, 'full')])).status).toBe(404)
  }, TIMEOUT_MS)

  test('warns whoever would lock themselves out, and whoever manages the space can let them back in', async () => {
    const { wiki, admin, editor, other, addPage, restrict, readStatus } = await setUp()
    await addPage('docs/a', {}, editor)
    const change = { path: 'docs/a', scope: 'page', members: [user(other, 'full')] }
    expect((await wiki.must('POST', '/api/page/access/preview', editor.token, change)).impact).toMatchObject({
      lockout: { read: true, edit: true, manage: true },
      // The editor, and the viewer. The administrator is held by no restriction.
      loseReading: 2,
      loseEditing: 1,
      gainReading: 0,
    })
    expect(messageOf(await restrict('docs/a', change.members, { by: editor })))
      .toEqual([409, 'This change takes away some of your own access; confirm it to go on'])
    expect(await readStatus('docs/a', editor)).toBe(200)
    expect((await restrict('docs/a', change.members, { by: editor, confirm: true })).status).toBe(200)
    expect(await readStatus('docs/a', editor)).toBe(404)

    // Full access to the space is above every restriction.
    expect((await restrict('docs/a', [user(editor, 'full'), user(other, 'full')])).status).toBe(200)
    expect(await readStatus('docs/a', editor)).toBe(200)
    expect((await wiki.request('DELETE', '/api/page/access?path=docs/a', admin.token)).status).toBe(200)
    expect((await wiki.request('DELETE', '/api/page/access?path=docs/a', admin.token)).status).toBe(404)
  }, TIMEOUT_MS)

  test('on a whole space is for the people who manage it, and a personal space has none', async () => {
    const { wiki, admin, editor, addPage, restrict } = await setUp()
    await wiki.must('PUT', '/api/admin/settings', admin.token, { personalSpaces: true })
    await wiki.must('POST', '/api/spaces', admin.token, { key: 'team', name: 'Team' })
    await addPage('team')
    expect(messageOf(await restrict('team', [user(editor, 'full')], { scope: 'subtree', by: editor })))
      .toEqual([403, 'Only people who manage the space can restrict all of it'])
    expect((await restrict('team', [user(editor, 'full')], { scope: 'page', by: editor })).status).toBe(200)

    const key = ((await wiki.must('POST', '/api/spaces/personal', editor.token, { name: 'Mine' })).space as Json).key as string
    await addPage(`${key}/a`, {}, editor)
    expect(messageOf(await restrict(`${key}/a`, [user(editor, 'full')], { by: editor }))).toEqual([409, 'A personal space has no restrictions'])
    expect((await restrict(`${key}/a`, [user(admin, 'full')])).status).toBe(404)
  }, TIMEOUT_MS)

  test('can be explained to whoever manages the space, and is in the audit log', async () => {
    const { wiki, admin, editor, other, addPage, restrict } = await setUp()
    await addPage('docs/a')
    await restrict('docs', [user(editor, 'viewer')], { scope: 'subtree' })
    const explain = async (userId: string | null, by = admin) =>
      (await wiki.request('GET', `/api/page/access/explain?path=docs/a${userId ? `&userId=${userId}` : ''}`, by.token))

    expect((await explain(editor.id)).body.check).toMatchObject({
      person: { id: editor.id, name: 'editor', active: true },
      basis: { siteRole: 'editor', spaceRole: null, passesRestrictions: false, restrictions: [{ path: 'docs', scope: 'subtree', role: 'viewer' }] },
      actions: { read: true, update: false, restrict: false },
    })
    expect((await explain(other.id)).body.check).toMatchObject({ basis: { restrictions: [{ role: null }] }, actions: { read: false, update: false } })
    expect((await explain(admin.id)).body.check).toMatchObject({ basis: { spaceRole: 'full', passesRestrictions: true }, actions: { read: true, restrict: true } })
    expect((await explain(null)).body.check).toMatchObject({ person: null, actions: { read: false }, publicLinks: [] })
    expect((await explain(other.id, editor)).status).toBe(403)

    const events = (await wiki.must('GET', '/api/admin/audit?limit=50', admin.token)).events as Json[]
    expect(events.find(({ action }) => action === 'page.restriction.set')).toBeDefined()
  }, TIMEOUT_MS)

  test('reaches live updates at once, and says nothing about a page that moves away with it', async () => {
    const { wiki, admin, editor, other, addPage, restrict } = await setUp()
    await addPage('docs/plan')
    await restrict('docs/plan', [user(editor, 'full')])
    const response = await wiki.app.handle(new Request('http://localhost/api/events', { headers: { authorization: `Bearer ${other.token}` } }))
    const reader = response.body!.getReader()
    await reader.read() // the connection comment

    await wiki.must('PUT', '/api/page?path=docs/plan', admin.token, { content: 'new' })
    await wiki.must('POST', '/api/page/move', admin.token, { oldPath: 'docs/plan', newPath: 'docs/elsewhere' })
    await addPage('docs/open')

    const events: unknown[] = []
    while (!events.some((event) => (event as Json).path === 'docs/open')) {
      const { value } = await reader.read()
      for (const line of new TextDecoder().decode(value).split('\n')) {
        if (line.startsWith('data: ')) events.push(JSON.parse(line.slice(6)))
      }
    }
    await reader.cancel()
    expect(events).toEqual([{ type: 'page:changed', action: 'created', path: 'docs/open' }])
  }, TIMEOUT_MS)

  test('goes along with its page, and a copy of it stays restricted', async () => {
    const { wiki, admin, editor, other, addPage, restrict, readStatus } = await setUp()
    for (const path of ['docs/plan', 'docs/plan/part']) await addPage(path)
    await restrict('docs/plan', [user(editor, 'viewer')], { scope: 'subtree' })

    await wiki.must('POST', '/api/page/move', admin.token, { oldPath: 'docs/plan', newPath: 'team/plan', subtree: true })
    expect([await readStatus('team/plan', other), await readStatus('team/plan/part', other), await readStatus('team/plan/part', editor)]).toEqual([404, 404, 200])

    // A copy of a page from below takes what it has from above, and is for whoever made it.
    const preview = (await wiki.must('POST', '/api/page/copy/preview', editor.token, { fromPath: 'team/plan/part', newPath: 'docs/copy' })).preview as Json
    expect(preview.publicAfter).toBe(false)
    await wiki.must('POST', '/api/page/copy', editor.token, { fromPath: 'team/plan/part', newPath: 'docs/copy' })
    expect([await readStatus('docs/copy', other), await readStatus('docs/copy'), await readStatus('docs/copy', editor)]).toEqual([404, 404, 200])
    expect((await wiki.request('PUT', '/api/page?path=docs/copy', editor.token, { content: 'mine' })).status).toBe(200)

    await wiki.must('POST', '/api/page/copy', admin.token, { fromPath: 'team/plan', newPath: 'docs/tree', subtree: true, keepStatus: true })
    expect([await readStatus('docs/tree', other), await readStatus('docs/tree/part', other), await readStatus('docs/tree/part', editor)]).toEqual([404, 404, 200])

    // What a page only has from above stays there, and the dialog says who it opens to.
    const out = (await wiki.must('POST', '/api/page/move/preview', admin.token, { oldPath: 'team/plan/part', newPath: 'docs/part' })).preview as Json
    expect(out.access).toMatchObject({ publicBefore: false, publicAfter: true, loseReading: 0 })
    expect((out.access as Json).gainReading).toBeGreaterThan(0)
    await wiki.must('POST', '/api/page/move', admin.token, { oldPath: 'team/plan/part', newPath: 'docs/part' })
    expect(await readStatus('docs/part', other)).toBe(200)
  }, TIMEOUT_MS)

  test('ends with its page when that is deleted for good', async () => {
    const { wiki, admin, editor, other, addPage, restrict, readStatus } = await setUp()
    await addPage('docs/plan')
    await restrict('docs/plan', [user(editor, 'full')])
    await wiki.must('DELETE', '/api/page?path=docs/plan', admin.token)
    expect((await wiki.request('GET', '/api/pages/trash', other.token)).body.pages).toEqual([])
    expect((await wiki.request('POST', '/api/page/restore', other.token, { path: 'docs/plan' })).status).toBe(404)
    await wiki.must('DELETE', '/api/page/purge?path=docs/plan', admin.token)
    await addPage('docs/plan')
    expect(await readStatus('docs/plan', other)).toBe(200)
  }, TIMEOUT_MS)

  test('is in a backup of a space, and an import sets it before the pages arrive', async () => {
    const { wiki, admin, editor, other, addPage, restrict, readStatus } = await setUp()
    for (const key of ['team', 'next']) await wiki.must('POST', '/api/spaces', admin.token, { key, name: key })
    await addPage('team/plan')
    await restrict('team/plan', [user(editor, 'editor'), { subjectType: 'user', subjectId: other.id, role: 'viewer' }])
    const backup = await wiki.must('GET', '/api/spaces/team/export', admin.token)
    expect(backup.restrictions).toEqual([expect.objectContaining({ path: 'team/plan', scope: 'page' })])

    const gone = [{ path: 'team/plan', scope: 'page', members: [user(editor, 'editor'), { subjectType: 'user', subjectId: 'nobody', role: 'viewer' }] }]
    const answer = await wiki.must('POST', '/api/spaces/next/import', admin.token, { pages: backup.pages, restrictions: gone })
    expect(answer.restrictions).toEqual({ restored: 1, skippedMembers: ['user:nobody'] })
    expect([await readStatus('next/plan', other), await readStatus('next/plan', editor)]).toEqual([404, 200])

    const site = await wiki.must('GET', '/api/export/site', admin.token)
    expect((site.restrictions as Json[]).map(({ path }) => path).sort()).toEqual(['next/plan', 'team/plan'])
    // Twice changes nothing.
    expect((await wiki.must('POST', '/api/import/site', admin.token, { pages: site.pages, restrictions: site.restrictions })).restrictions)
      .toEqual({ restored: 0, skippedMembers: [] })
  }, TIMEOUT_MS)

  test('goes to the new name of a file that Git renames', async () => {
    const { wiki, admin, editor, other, addPage, restrict, readStatus } = await setUp()
    await addPage('docs/plan')
    await restrict('docs', [user(editor, 'full')], { scope: 'subtree' })
    const handlers = createGitSyncHandlers({ services: createServices(wiki.db), bus: createEventBus() })
    await handlers.remove('docs/plan', true, 'open/plan')
    await handlers.upsert('open/plan', { title: 'Plan', description: '', content: 'Text of docs/plan' }, true)
    expect([await readStatus('open/plan', other), await readStatus('open/plan', editor), await readStatus('open/plan', admin)]).toEqual([404, 200, 200])
  }, TIMEOUT_MS)
})
