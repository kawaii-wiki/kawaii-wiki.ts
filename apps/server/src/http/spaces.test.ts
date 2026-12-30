/** Spaces over HTTP: how they live, who gets in, and what moves, copies, exports and administrators do to them. */
import { afterEach, describe, expect, test } from 'bun:test'
import { pageCommentReplies, pageComments, pageCommentSources, wikiEvents } from '../db/schema.ts'
import { closeWikis, callTool, createWiki, type Account, type Json, type Wiki } from './mcp-test-support.ts'

const TIMEOUT_MS = 30_000
afterEach(closeWikis)

const upload = async ({ app }: Wiki, { token }: Account, place: Readonly<Record<string, string>>): Promise<{ status: number; body: Json }> => {
  const form = new FormData()
  form.set('file', new File(['name,size'], 'SECRET-FILE.csv', { type: 'text/csv' }))
  for (const [name, value] of Object.entries(place)) form.set(name, value)
  const response = await app.handle(new Request('http://localhost/api/assets', { method: 'POST', headers: { authorization: `Bearer ${token}` }, body: form }))
  return { status: response.status, body: await response.json() as Json }
}
const uploadTo = async (wiki: Wiki, account: Account, path: string): Promise<Json> => {
  const { status, body } = await upload(wiki, account, { path })
  if (status !== 200) throw new Error(`upload to ${path}: ${status} ${JSON.stringify(body)}`)
  return body
}
const fileStatus = async ({ app }: Wiki, url: unknown, token?: string): Promise<number> =>
  (await app.handle(new Request(`http://localhost${String(url)}`, { headers: token ? { authorization: `Bearer ${token}` } : {} }))).status

const setUp = async (options: Parameters<typeof createWiki>[1] = {}, change?: Parameters<typeof createWiki>[0]) => {
  const wiki = createWiki(change, options)
  const admin = await wiki.account('admin')
  const editor = await wiki.editor(admin, 'editor')
  const viewer = await wiki.account('viewer')
  const addPage = async (path: string, more: Json = {}, author = admin): Promise<Json> =>
    (await wiki.must('POST', '/api/pages', author.token, { path, title: path, content: `Text of ${path}`, status: 'verified', ...more })).page as Json
  const addSpace = async (key: string, more: Json = {}, author = admin): Promise<Json> =>
    (await wiki.must('POST', '/api/spaces', author.token, { key, name: key, ...more })).space as Json
  const setRole = (key: string, { id }: Account, role: string, by = admin) =>
    wiki.request('PUT', `/api/spaces/${key}/members`, by.token, { subjectType: 'user', subjectId: id, role })
  const removeMember = (key: string, { id }: Account, by = admin) =>
    wiki.request('DELETE', `/api/spaces/${key}/members?subjectType=user&subjectId=${id}`, by.token)
  const addBase = async (page: string, author = admin): Promise<{ id: string; note: string; view: string }> => {
    const base = (await wiki.must('POST', '/api/bases', author.token, { page, name: `Base of ${page}`, properties: [{ name: 'Note', type: 'text' }] })).base as Json
    return { id: base.id as string, note: (base.properties as Json[])[0]!.id as string, view: (base.views as Json[])[0]!.id as string }
  }
  const allowPersonal = () => wiki.must('PUT', '/api/admin/settings', admin.token, { personalSpaces: true })
  const openPersonal = async (owner: Account, name = 'My notes'): Promise<string> =>
    ((await wiki.must('POST', '/api/spaces/personal', owner.token, { name })).space as Json).key as string
  return { wiki, admin, editor, viewer, addPage, addSpace, setRole, removeMember, addBase, allowPersonal, openPersonal }
}

const spacesOf = async (wiki: Wiki, token?: string, query = ''): Promise<Json[]> =>
  (await wiki.request('GET', `/api/spaces${query}`, token)).body.spaces as Json[]
const keysOf = async (wiki: Wiki, token?: string, query = ''): Promise<unknown[]> => (await spacesOf(wiki, token, query)).map(({ key }) => key)
const statusOf = async (wiki: Wiki, path: string, token?: string): Promise<number> => (await wiki.request('GET', path, token)).status
const reasonOf = (answer: { status: number; body: Json }): unknown[] => [answer.status, (answer.body.error as Json | undefined)?.message]
const auditOf = async (wiki: Wiki, admin: Account): Promise<Json[]> =>
  (await wiki.must('GET', '/api/admin/audit?limit=200', admin.token)).events as Json[]

describe('spaces', () => {
  test('a wiki without configured spaces works as before, and keeps its keys', async () => {
    const { wiki, admin, editor, viewer, addPage } = await setUp()
    await addPage('docs/a', {}, editor)
    await addPage('about')
    expect(await spacesOf(wiki, viewer.token)).toEqual([
      expect.objectContaining({ key: 'about', name: 'about', pages: 1, updatedAt: expect.any(Number), type: 'team', access: 'site', role: 'viewer', createdAt: null }),
      expect.objectContaining({ key: 'docs', name: 'docs', pages: 1, role: 'viewer', createdAt: null }),
    ])
    expect((await wiki.must('GET', '/api/page?path=docs/a', viewer.token)).page).toMatchObject({ path: 'docs/a', spaceKey: 'docs' })
    expect((await wiki.request('PUT', '/api/page?path=docs/a', viewer.token, { content: 'x' })).status).toBe(403)

    // Giving it a name changes nothing about the pages.
    await wiki.must('PATCH', '/api/spaces/docs', admin.token, { name: 'Handbook' })
    expect((await wiki.must('GET', '/api/spaces/docs')).space).toMatchObject({ key: 'docs', name: 'Handbook', pages: 1, access: 'site' })
    expect((await wiki.request('PUT', '/api/page?path=docs/a', editor.token, { content: 'x' })).status).toBe(200)
  }, TIMEOUT_MS)

  test('a space lives without pages, and goes through archive, deletion, restore and purge', async () => {
    const { wiki, admin, editor, viewer, addPage, addSpace } = await setUp()
    await addPage('docs/home')
    await addSpace('team', { name: 'Team', icon: '🌱' }, editor)
    expect((await spacesOf(wiki, viewer.token)).find(({ key }) => key === 'team')).toMatchObject({ name: 'Team', pages: 0, state: 'active' })
    expect(reasonOf(await wiki.request('POST', '/api/spaces', editor.token, { key: 'team', name: 'Again' }))).toEqual([409, 'The key "team" is already in use'])
    expect(reasonOf(await wiki.request('POST', '/api/spaces', editor.token, { key: 'docs', name: 'Docs' }))).toEqual([409, 'The key "docs" is already in use'])
    expect(reasonOf(await wiki.request('POST', '/api/spaces', editor.token, { key: 'api', name: 'API' }))).toEqual([422, 'This key is reserved'])
    expect((await wiki.request('POST', '/api/spaces', viewer.token, { key: 'mine', name: 'Mine' })).status).toBe(403)

    await addPage('team/a', {}, editor)
    await wiki.must('POST', '/api/spaces/team/archive', editor.token)
    expect(await statusOf(wiki, '/api/page?path=team/a', viewer.token)).toBe(200)
    for (const [method, path, body] of [
      ['PUT', '/api/page?path=team/a', { content: 'x' }],
      ['DELETE', '/api/page?path=team/a', undefined],
      ['POST', '/api/pages', { path: 'team/b', title: 'B', content: '' }],
      ['POST', '/api/page/move', { oldPath: 'team/a', newPath: 'docs/a' }],
      ['POST', '/api/page/move', { oldPath: 'docs/home', newPath: 'team/home' }],
      ['POST', '/api/page/comments', { path: 'team/a', body: 'x' }],
    ] as const) expect([method, path, (await wiki.request(method, path, admin.token, body)).status]).toEqual([method, path, 403])

    await wiki.must('POST', '/api/spaces/team/unarchive', editor.token)
    await wiki.must('DELETE', '/api/spaces/team', editor.token)
    for (const token of [undefined, viewer.token, admin.token]) {
      expect(await statusOf(wiki, '/api/page?path=team/a', token)).toBe(404)
      expect(await keysOf(wiki, token)).toEqual(['docs'])
    }
    expect(await keysOf(wiki, viewer.token, '?state=deleted')).toEqual([])
    expect(await keysOf(wiki, editor.token, '?state=deleted')).toEqual(['team'])
    await wiki.must('POST', '/api/spaces/team/restore', editor.token)
    expect(await statusOf(wiki, '/api/page?path=team/a', viewer.token)).toBe(200)

    expect((await wiki.request('DELETE', '/api/spaces/team/purge', admin.token)).status).toBe(409)
    await wiki.must('DELETE', '/api/spaces/team', editor.token)
    expect((await wiki.request('DELETE', '/api/spaces/team/purge', editor.token)).status).toBe(403)
    expect(await wiki.must('DELETE', '/api/spaces/team/purge', admin.token)).toEqual({ key: 'team', pages: 1 })
    expect(await keysOf(wiki, admin.token, '?state=deleted')).toEqual([])
    await addPage('team/a', {}, editor) // the key is free again
    expect((await spacesOf(wiki, admin.token)).find(({ key }) => key === 'team')).toMatchObject({ createdAt: null, name: 'team' })

    const actions = (await auditOf(wiki, admin)).map(({ action }) => action)
    for (const action of ['space.create', 'space.archive', 'space.unarchive', 'space.delete', 'space.restore', 'space.purge']) expect(actions).toContain(action)
  }, TIMEOUT_MS)

  test('the space of the home page stays open and stays', async () => {
    const { wiki, admin, addPage } = await setUp()
    await addPage('home')
    const refuse = async (method: string, path: string, body?: Json) => reasonOf(await wiki.request(method, path, admin.token, body))
    expect((await spacesOf(wiki)).find(({ key }) => key === 'home')).toMatchObject({ type: 'default' })
    expect(await refuse('PATCH', '/api/spaces/home', { access: 'members' })).toEqual([409, 'The space of the home page has to stay open to the site'])
    expect(await refuse('POST', '/api/spaces/home/archive')).toEqual([409, 'The space of the home page cannot be archived or deleted'])
    expect(await refuse('DELETE', '/api/spaces/home')).toEqual([409, 'The space of the home page cannot be archived or deleted'])
  }, TIMEOUT_MS)

  test('one membership decides the same in the API, search, lists, events, export and MCP', async () => {
    const { wiki, admin, editor, viewer, addPage, addSpace, setRole, removeMember } = await setUp()
    await addPage('docs/open', { content: 'needle' })
    await addSpace('team', { access: 'members' })
    await addPage('team/a', { content: 'needle' })
    const editorKey = await wiki.key(editor)
    const viewerKey = await wiki.key(viewer)

    const seenBy = async ({ token }: Account, key: typeof editorKey) => {
      const search = await wiki.must('GET', '/api/search?q=needle', token)
      const mcp = await callTool(wiki, key, 'list_spaces')
      return {
        page: await statusOf(wiki, '/api/page?path=team/a', token),
        list: ((await wiki.must('GET', '/api/pages', token)).pages as Json[]).length,
        search: [(search.hits as Json[]).length, search.total],
        spaces: (await keysOf(wiki, token)).length,
        mcp: [(mcp.data.spaces as Json[]).length, (await callTool(wiki, key, 'get_page', { path: 'team/a' })).refusal === null],
        export: await statusOf(wiki, '/api/spaces/team/export', token),
        edit: (await wiki.request('PUT', '/api/page?path=team/a', token, { content: 'needle' })).status,
        members: await statusOf(wiki, '/api/spaces/team/members', token),
      }
    }
    const outside = { page: 404, list: 1, search: [1, 1], spaces: 1, mcp: [1, false], export: 404, edit: 404, members: 404 }
    const inside = { page: 200, list: 2, search: [2, 2], spaces: 2, mcp: [2, true], export: 403, edit: 403, members: 403 }
    expect(await seenBy(editor, editorKey)).toEqual(outside)
    expect(await seenBy(viewer, viewerKey)).toEqual(outside)

    await setRole('team', viewer, 'viewer')
    expect(await seenBy(viewer, viewerKey)).toEqual(inside)
    await setRole('team', viewer, 'editor')
    expect(await seenBy(viewer, viewerKey)).toEqual({ ...inside, edit: 200 })
    await setRole('team', viewer, 'full')
    expect(await seenBy(viewer, viewerKey)).toEqual({ ...inside, edit: 200, export: 200, members: 200 })
    expect((await removeMember('team', viewer)).status).toBe(200)
    expect(await seenBy(viewer, viewerKey)).toEqual(outside)

    // Through a group, and through everyone who is signed in.
    await wiki.must('PUT', '/api/spaces/team/members', admin.token, { subjectType: 'group', subjectId: 'editors', role: 'viewer' })
    expect(await seenBy(editor, editorKey)).toEqual(inside)
    expect(await seenBy(viewer, viewerKey)).toEqual(outside)
    await wiki.must('PUT', '/api/spaces/team/members', admin.token, { subjectType: 'everyone', role: 'viewer' })
    expect(await seenBy(viewer, viewerKey)).toEqual(inside)
    expect(await statusOf(wiki, '/api/page?path=team/a')).toBe(404)
  }, TIMEOUT_MS)

  test('public links end at once when a space turns them off', async () => {
    const { wiki, admin, addPage } = await setUp()
    await addPage('docs/a')
    const { share } = await wiki.must('POST', '/api/page/share', admin.token, { path: 'docs/a' }) as { share: Json }
    expect(await statusOf(wiki, `/api/shared/${share.token}`)).toBe(200)
    await wiki.must('PATCH', '/api/spaces/docs', admin.token, { publicSharing: false })
    expect(await statusOf(wiki, `/api/shared/${share.token}`)).toBe(404)
    expect(reasonOf(await wiki.request('POST', '/api/page/share', admin.token, { path: 'docs/a' }))).toEqual([403, 'Public links are turned off in this space'])
    await wiki.must('PATCH', '/api/spaces/docs', admin.token, { publicSharing: true })
    expect(await statusOf(wiki, `/api/shared/${share.token}`)).toBe(200)
  }, TIMEOUT_MS)

  test('closing a space ends its public links, unless the same change keeps them on purpose', async () => {
    const { wiki, admin, editor, addPage, setRole } = await setUp()
    const share = async (path: string) =>
      `/api/shared/${((await wiki.must('POST', '/api/page/share', admin.token, { path })).share as Json).token}`
    for (const path of ['docs/a', 'open/a']) await addPage(path)
    const [ended, kept] = [await share('docs/a'), await share('open/a')]

    expect((await wiki.must('PATCH', '/api/spaces/docs', admin.token, { access: 'members' })).space).toMatchObject({ access: 'members', publicSharing: false })
    expect(await statusOf(wiki, ended)).toBe(404)
    expect((await auditOf(wiki, admin)).find(({ action }) => action === 'space.update')).toMatchObject({
      data: expect.objectContaining({ access: 'members', publicSharing: false }),
    })
    await setRole('docs', editor, 'editor')
    expect(reasonOf(await wiki.request('POST', '/api/page/share', editor.token, { path: 'docs/a' }))).toEqual([403, 'Public links are turned off in this space'])

    await wiki.must('PATCH', '/api/spaces/open', admin.token, { access: 'members', publicSharing: true })
    expect(await statusOf(wiki, kept)).toBe(200)
    // Saying again that a closed space is closed decides nothing new.
    await wiki.must('PATCH', '/api/spaces/open', admin.token, { access: 'members', name: 'Open' })
    expect(await statusOf(wiki, kept)).toBe(200)
  }, TIMEOUT_MS)

  test('the AI policy is stored and starts at off', async () => {
    const { wiki, admin, addSpace } = await setUp()
    expect(await addSpace('team')).toMatchObject({ aiPolicy: 'off' })
    expect((await wiki.must('PATCH', '/api/spaces/team', admin.token, { aiPolicy: 'local' })).space).toMatchObject({ aiPolicy: 'local' })
    expect((await wiki.request('PATCH', '/api/spaces/team', admin.token, { aiPolicy: 'cloud' })).status).toBe(422)
  }, TIMEOUT_MS)

  test('administrators set the order, and pages that nobody set up as a space stay out of it', async () => {
    const { wiki, admin, editor, addPage, addSpace } = await setUp()
    for (const key of ['a', 'b', 'c']) await addSpace(key)
    await addPage('about')
    await wiki.must('PUT', '/api/spaces/order', admin.token, { keys: ['c', 'a'] })
    expect((await spacesOf(wiki, editor.token)).map(({ key, position }) => [key, position])).toEqual([['c', 1], ['a', 2], ['b', 3], ['about', 0]])
    expect((await wiki.request('PUT', '/api/spaces/order', editor.token, { keys: ['a'] })).status).toBe(403)
  }, TIMEOUT_MS)
})

describe('the last administrator of a space', () => {
  const LAST = 'A space needs at least one person with full access; give it to somebody else first'

  test('cannot leave, be removed or be given a lower role', async () => {
    const { wiki, editor, viewer, addSpace, setRole, removeMember } = await setUp()
    await addSpace('team', { access: 'members' }, editor)
    expect(reasonOf(await removeMember('team', editor, editor))).toEqual([409, LAST])
    expect(reasonOf(await setRole('team', editor, 'viewer', editor))).toEqual([409, LAST])
    await setRole('team', viewer, 'editor', editor)
    expect(reasonOf(await removeMember('team', editor, editor))).toEqual([409, LAST])

    await setRole('team', viewer, 'full', editor)
    expect((await removeMember('team', editor, editor)).status).toBe(200)
    expect(await statusOf(wiki, '/api/spaces/team', editor.token)).toBe(404)
    expect((await wiki.must('GET', '/api/spaces/team', viewer.token)).space).toMatchObject({ role: 'full', owner: null })
  }, TIMEOUT_MS)

  test('stays when two people remove each other at the same time', async () => {
    const { wiki, admin, editor, viewer, addSpace, setRole, removeMember } = await setUp()
    await addSpace('team', { access: 'members' }, editor)
    await setRole('team', viewer, 'full', editor)
    const answers = await Promise.all([removeMember('team', viewer, editor), removeMember('team', editor, viewer)])
    expect(answers.map(({ status }) => status).sort()[0]).toBe(200)
    const { members } = await wiki.must('GET', '/api/spaces/team/members', admin.token) as { members: Json[] }
    expect(members.filter(({ role }) => role === 'full')).toHaveLength(1)
  }, TIMEOUT_MS)

  test('is whoever closes a space that nobody else could manage', async () => {
    const { wiki, admin, addPage } = await setUp()
    await addPage('docs/a')
    await wiki.must('PATCH', '/api/spaces/docs', admin.token, { access: 'members' })
    expect((await wiki.must('GET', '/api/spaces/docs/members', admin.token)).members).toEqual([
      expect.objectContaining({ subjectType: 'user', subjectId: admin.id, role: 'full' }),
    ])
  }, TIMEOUT_MS)

  test('is replaced by the administrators of the site when the account or the group goes', async () => {
    const { wiki, admin, editor, viewer, addSpace } = await setUp()
    await addSpace('one', { access: 'members' }, editor)
    await addSpace('two', { access: 'members' })
    await wiki.must('POST', '/api/admin/groups', admin.token, { key: 'leads', name: 'Leads' })
    await wiki.must('POST', '/api/admin/groups/members', admin.token, { userId: viewer.id, groupKey: 'leads' })
    await wiki.must('PUT', '/api/spaces/two/members', admin.token, { subjectType: 'group', subjectId: 'leads', role: 'full' })
    await wiki.must('DELETE', `/api/spaces/two/members?subjectType=user&subjectId=${admin.id}`, admin.token)
    const fullIn = async (key: string) => ((await wiki.must('GET', `/api/spaces/${key}/members`, admin.token)).members as Json[])
      .filter(({ role }) => role === 'full').map(({ subjectType, subjectId }) => `${subjectType}:${subjectId}`).sort()

    expect(await fullIn('two')).toEqual(['group:leads'])
    await wiki.must('DELETE', `/api/admin/groups/members?userId=${viewer.id}&groupKey=leads`, admin.token)
    expect(await fullIn('two')).toEqual(['group:admins', 'group:leads'])
    await wiki.must('POST', '/api/admin/users/deactivate', admin.token, { userId: editor.id })
    expect(await fullIn('one')).toEqual(['group:admins', `user:${editor.id}`])
    expect((await auditOf(wiki, admin)).filter(({ action }) => action === 'space.admin.replace')).toHaveLength(2)
  }, TIMEOUT_MS)

  test('everyone cannot be one, and unknown members are refused', async () => {
    const { wiki, admin, addSpace } = await setUp()
    await addSpace('team')
    const add = async (body: Json) => reasonOf(await wiki.request('PUT', '/api/spaces/team/members', admin.token, body))
    expect(await add({ subjectType: 'everyone', role: 'full' })).toEqual([422, 'Everyone can edit at most, not manage the space'])
    expect(await add({ subjectType: 'user', subjectId: 'nobody', role: 'viewer' })).toEqual([422, 'User not found'])
    expect(await add({ subjectType: 'group', subjectId: 'guests', role: 'viewer' })).toEqual([422, 'Group not found'])
  }, TIMEOUT_MS)
})

describe('moves and copies between spaces', () => {
  test('the preview tells what the move then does to links, subpages, access and public links', async () => {
    const { wiki, admin, editor, addPage, addSpace } = await setUp()
    await addPage('docs/guide', { content: 'See [[docs/guide/setup]]' })
    await addPage('docs/guide/setup')
    await addPage('docs/index', { content: 'Read [[docs/guide]]' })
    await addSpace('team', { access: 'members' })
    await wiki.must('PUT', '/api/spaces/team/members', admin.token, { subjectType: 'group', subjectId: 'editors', role: 'viewer' })
    const { share } = await wiki.must('POST', '/api/page/share', admin.token, { path: 'docs/guide' }) as { share: Json }
    const move = { oldPath: 'docs/guide', newPath: 'team/guide', subtree: true }

    const { preview } = await wiki.must('POST', '/api/page/move/preview', admin.token, move) as { preview: Json }
    expect(preview).toMatchObject({
      crossesSpaces: true,
      fromSpace: 'docs',
      toSpace: 'team',
      pages: [{ from: 'docs/guide', to: 'team/guide' }, { from: 'docs/guide/setup', to: 'team/guide/setup' }],
      conflicts: [],
      refused: [],
      links: { rewritten: [], redirected: [{ path: 'docs/index' }], broken: [], toPersonal: [], redirects: true },
      // The viewer loses reading, the editor editing. The administrator keeps both.
      access: { gainReading: 0, loseReading: 1, gainEditing: 0, loseEditing: 1, publicBefore: true, publicAfter: false },
      shares: [{ path: 'docs/guide' }],
      historyHidden: false,
    })
    expect(await statusOf(wiki, '/api/page?path=docs/guide/setup')).toBe(200) // nothing has happened yet

    expect((await wiki.request('POST', '/api/page/move', editor.token, move)).status).toBe(403)
    const moved = await wiki.must('POST', '/api/page/move', admin.token, move)
    expect((moved.pages as Json[]).map(({ path, spaceKey }) => [path, spaceKey])).toEqual([['team/guide', 'team'], ['team/guide/setup', 'team']])
    expect(((await wiki.must('GET', '/api/page?path=docs/index', admin.token)).page as Json).content).toBe('Read [[docs/guide]]')
    expect(((await wiki.must('GET', '/api/page?path=team/guide', admin.token)).page as Json).content).toBe('See [[team/guide/setup]]')
    expect(((await wiki.must('GET', '/api/page?path=docs/guide/setup', editor.token)).page as Json).path).toBe('team/guide/setup')
    for (const path of ['/api/page?path=docs/guide', '/api/page?path=team/guide', `/api/shared/${share.token}`]) expect(await statusOf(wiki, path)).toBe(404)
  }, TIMEOUT_MS)

  test('links in other pages follow, but not in an archived space, and not where others would read a closed path', async () => {
    const { wiki, admin, addPage, addSpace } = await setUp()
    for (const path of ['docs/a', 'docs/b', 'docs/c']) await addPage(path)
    for (const path of ['docs/index', 'old/index', 'hr/index']) await addPage(path, { content: '[[docs/a]] [[docs/b]] [[docs/c]]' })
    await addSpace('empty')
    await wiki.must('POST', '/api/spaces/old/archive', admin.token)
    await wiki.must('PATCH', '/api/spaces/hr', admin.token, { access: 'members' })
    const contentOf = async (path: string) => ((await wiki.must('GET', `/api/page?path=${path}`, admin.token)).page as Json).content
    const move = async (oldPath: string, newPath: string) => {
      const { links } = (await wiki.must('POST', '/api/page/move/preview', admin.token, { oldPath, newPath })).preview as { links: Record<string, Json[]> }
      await wiki.must('POST', '/api/page/move', admin.token, { oldPath, newPath })
      return [links.rewritten!.map(({ path }) => path), links.redirected!.map(({ path }) => path)]
    }

    expect(await move('docs/a', 'empty/a')).toEqual([['docs/index', 'hr/index'], ['old/index']])
    expect(await move('docs/b', 'hr/layoffs')).toEqual([['hr/index'], ['docs/index', 'old/index']])
    // The new address within the closed space is as secret as the first one.
    expect(await move('hr/layoffs', 'hr/layoffs-in-may')).toEqual([['hr/index'], []])
    expect(await contentOf('old/index')).toBe('[[docs/a]] [[docs/b]] [[docs/c]]')
    expect(await contentOf('docs/index')).toBe('[[empty/a]] [[docs/b]] [[docs/c]]')
    expect(await contentOf('hr/index')).toBe('[[empty/a]] [[hr/layoffs-in-may]] [[docs/c]]')
    // For those who may open the page the old address still leads there.
    expect(((await wiki.must('GET', '/api/page?path=docs/b', admin.token)).page as Json).path).toBe('hr/layoffs-in-may')
    expect(await statusOf(wiki, '/api/page?path=docs/b')).toBe(404)
  }, TIMEOUT_MS)

  test('all pages move or none, and the preview names what stands in the way', async () => {
    const { wiki, admin, editor, addPage } = await setUp()
    for (const path of ['docs/a', 'docs/a/locked', 'docs/b', 'team/b', 'team/gone']) await addPage(path)
    await wiki.must('DELETE', '/api/page?path=team/gone', admin.token)
    await wiki.deny(admin, 'page:move', 'docs/a/locked')
    const preview = async (body: Json, by = editor) => (await wiki.must('POST', '/api/page/move/preview', by.token, body)).preview as Json

    expect(await preview({ oldPath: 'docs/a', newPath: 'team/a', subtree: true })).toMatchObject({ refused: [{ path: 'docs/a/locked' }] })
    expect((await wiki.request('POST', '/api/page/move', editor.token, { oldPath: 'docs/a', newPath: 'team/a', subtree: true })).status).toBe(403)
    expect(await statusOf(wiki, '/api/page?path=docs/a')).toBe(200)
    expect(await statusOf(wiki, '/api/page?path=team/a')).toBe(404)

    expect(await preview({ oldPath: 'docs/b', newPath: 'team/b' })).toMatchObject({ conflicts: [{ path: 'team/b', inTrash: false }] })
    expect(await preview({ oldPath: 'docs/b', newPath: 'team/gone' })).toMatchObject({ conflicts: [{ path: 'team/gone', inTrash: true }] })
    expect((await wiki.request('POST', '/api/page/move', editor.token, { oldPath: 'docs/b', newPath: 'team/b' })).status).toBe(409)
    expect((await wiki.request('POST', '/api/page/move', editor.token, { oldPath: 'docs/a', newPath: 'docs/a/b', subtree: true })).status).toBe(422)
  }, TIMEOUT_MS)

  test('a copy takes the subpages along as drafts, and stays readable to its author only', async () => {
    const { wiki, admin, editor, viewer, addPage } = await setUp()
    for (const path of ['docs/a', 'docs/a/b']) await addPage(path)
    const body = { fromPath: 'docs/a', newPath: 'team/a', subtree: true }
    expect((await wiki.must('POST', '/api/page/copy/preview', editor.token, body)).preview).toMatchObject({ pages: [{ to: 'team/a' }, { to: 'team/a/b' }], publicAfter: true })
    const { pages } = await wiki.must('POST', '/api/page/copy', editor.token, body) as { pages: Json[] }
    expect(pages.map(({ path, status, authorId }) => [path, status, authorId])).toEqual([['team/a', 'draft', editor.id], ['team/a/b', 'draft', editor.id]])
    expect(await statusOf(wiki, '/api/page?path=team/a', viewer.token)).toBe(404)
    expect((await wiki.request('POST', '/api/page/copy', editor.token, body)).status).toBe(409)
    expect(await statusOf(wiki, '/api/page?path=docs/a', admin.token)).toBe(200)
  }, TIMEOUT_MS)
})

describe('files of a space for members', () => {
  const link = ({ url }: Json): Json => ({ content: `[file](${String(url)})` })
  const namesOf = async (wiki: Wiki, { token }: Account): Promise<unknown[]> =>
    ((await wiki.must('GET', '/api/assets', token)).assets as Json[]).map(({ filename }) => filename)

  test('are changed by those who can edit there, whatever their role on the site is', async () => {
    const { wiki, admin, editor, viewer, addPage, addSpace, setRole } = await setUp()
    await addSpace('team', { access: 'members' })
    for (const person of [editor, viewer]) await setRole('team', person, 'editor')
    await addPage('team/a')
    const [used, unused] = [await uploadTo(wiki, editor, 'team/a'), await uploadTo(wiki, editor, 'team/a')]
    await wiki.must('PUT', '/api/page?path=team/a', admin.token, link(used))
    const attempt = async (person: Account, { id }: Json) => [
      (await wiki.request('PATCH', `/api/assets/${id}`, person.token, { filename: 'renamed.csv' })).status,
      (await wiki.request('PATCH', `/api/assets/${id}`, person.token, { folder: 'elsewhere' })).status,
      (await wiki.request('DELETE', `/api/assets/${id}`, person.token)).status,
    ]

    // The editor of the site uploaded both files, and is only a viewer of the space now.
    await setRole('team', editor, 'viewer')
    expect(await attempt(editor, used)).toEqual([403, 403, 403])
    expect((await attempt(editor, unused)).every((status) => status !== 200)).toBe(true)
    expect(await fileStatus(wiki, used.url, admin.token)).toBe(200)
    // The viewer of the site can edit in the space. A file that is moved elsewhere stays in the space.
    const { asset } = await wiki.must('PATCH', `/api/assets/${used.id}`, viewer.token, { folder: 'elsewhere' }) as { asset: Json }
    expect(asset.folder).toBe('team/elsewhere')
    expect(await attempt(viewer, unused)).toEqual([200, 200, 200])
    expect((await upload(wiki, editor, { path: 'team/a' })).status).toBe(403)
    const own = await uploadTo(wiki, editor, 'docs/a')
    expect((await wiki.request('PATCH', `/api/assets/${own.id}`, editor.token, { folder: 'team' })).status).toBe(403)
  }, TIMEOUT_MS)

  test('that pages elsewhere use as well need a role in both places, and a personal space is no reason to refuse', async () => {
    const { wiki, admin, editor, viewer, addPage, addSpace, setRole, allowPersonal, openPersonal } = await setUp()
    await allowPersonal()
    const file = await uploadTo(wiki, admin, 'docs/a')
    await addPage('docs/a', link(file))
    await addSpace('team', { access: 'members' })
    await addPage('team/a', link(file))
    const rename = async (person: Account) => reasonOf(await wiki.request('PATCH', `/api/assets/${file.id}`, person.token, { filename: 'renamed.csv' }))
    const refusal = [403, 'You do not have permission to do that']
    expect(await rename(editor)).toEqual(refusal)
    await setRole('team', editor, 'editor')
    expect((await rename(editor))[0]).toBe(200)
    await setRole('team', viewer, 'editor')
    expect(await rename(viewer)).toEqual(refusal)

    const other = await wiki.editor(admin, 'other')
    const shared = await uploadTo(wiki, admin, 'docs/b')
    await addPage('docs/b', link(shared))
    await addPage(`${await openPersonal(editor)}/a`, link(shared), editor)
    expect((await wiki.request('PATCH', `/api/assets/${shared.id}`, other.token, { filename: 'renamed.csv' })).status).toBe(200)
  }, TIMEOUT_MS)

  test('stay out of sight when the last page that used them is in the trash', async () => {
    const { wiki, admin, editor, addPage, addSpace } = await setUp()
    // One was uploaded before the space was closed, one came with a page from another space.
    const [early, moved] = [await uploadTo(wiki, admin, 'team/a'), await uploadTo(wiki, admin, 'docs/a')]
    await addPage('team/a', link(early))
    await addPage('docs/a', link(moved))
    expect((await namesOf(wiki, editor)).length).toBe(2)
    await wiki.must('PATCH', '/api/spaces/team', admin.token, { access: 'members' })
    await wiki.must('POST', '/api/page/move', admin.token, { oldPath: 'docs/a', newPath: 'team/b' })
    for (const path of ['team/a', 'team/b']) await wiki.must('DELETE', `/api/page?path=${path}`, admin.token)
    expect([await namesOf(wiki, editor), (await namesOf(wiki, admin)).length]).toEqual([[], 2])
    for (const { url } of [early, moved]) expect([await fileStatus(wiki, url, editor.token), await fileStatus(wiki, url), await fileStatus(wiki, url, admin.token)]).toEqual([404, 404, 200])

    // The same after a move from one closed space to another. A page in the trash elsewhere keeps a file where everybody had it.
    await addSpace('hr', { access: 'members' })
    await wiki.must('POST', '/api/page/restore', admin.token, { path: 'team/a' })
    await wiki.must('POST', '/api/page/move', admin.token, { oldPath: 'team/a', newPath: 'hr/a' })
    const folderOf = async ({ id }: Json) => ((await wiki.must('GET', '/api/assets', admin.token)).assets as Json[]).find((asset) => asset.id === id)?.folder
    expect(await folderOf(early)).toBe('hr')
    const open = await uploadTo(wiki, admin, 'docs/c')
    await addPage('docs/c', link(open))
    await wiki.must('DELETE', '/api/page?path=docs/c', admin.token)
    await addPage('hr/c', link(open))
    expect(await folderOf(open)).toBe('')
  }, TIMEOUT_MS)

  test('need permission on the site when they are for no place, and so does the list of redirects', async () => {
    const { wiki, editor, viewer, addPage, addSpace, setRole } = await setUp()
    await addPage('docs/a')
    await addSpace('team')
    await setRole('team', viewer, 'full')
    const places: ReadonlyArray<Readonly<Record<string, string>>> = [{}, { folder: 'docs' }, { path: 'docs/a' }, { path: 'team/a' }]
    const uploads = async (person: Account) =>
      (await Promise.all(places.map((place) => upload(wiki, person, place)))).map(({ status }) => status)
    expect(await uploads(viewer)).toEqual([403, 403, 403, 200])
    expect(await uploads(editor)).toEqual([200, 200, 200, 200])
    expect([await statusOf(wiki, '/api/redirects', viewer.token), await statusOf(wiki, '/api/redirects', editor.token)]).toEqual([403, 200])
  }, TIMEOUT_MS)

  test('cannot be put into the folder of another space along with a page elsewhere', async () => {
    const { wiki, admin, editor, addPage, addSpace, setRole, allowPersonal, openPersonal } = await setUp()
    await allowPersonal()
    const key = await openPersonal(await wiki.editor(admin, 'other'))
    await addPage('docs/a')
    await addSpace('hr', { access: 'members' })
    const into = async (person: Account, folder: string) => {
      const { status, body } = await upload(wiki, person, { path: 'docs/a', folder })
      return status === 200 ? body.folder : reasonOf({ status, body })
    }
    const unknown = [422, 'Unknown folder']
    expect([await into(editor, 'hr/in'), await into(editor, `${key}/in`), await into(admin, `${key}/in`), await into(editor, 'plans')])
      .toEqual([unknown, unknown, unknown, 'plans'])
    await setRole('hr', editor, 'viewer')
    expect(await into(editor, 'hr/in')).toEqual([403, 'You do not have permission to do that'])
    await setRole('hr', editor, 'editor')
    expect(await into(editor, 'hr/in')).toBe('hr/in')
  }, TIMEOUT_MS)
})

describe('a space that is removed for good', () => {
  const remove = async (wiki: Wiki, admin: Account, key: string): Promise<Json> => {
    await wiki.must('DELETE', `/api/spaces/${key}`, admin.token)
    return await wiki.must('DELETE', `/api/spaces/${key}/purge`, admin.token)
  }

  test('takes along what pages had there before they moved out, also for whoever uses the key next', async () => {
    const { wiki, admin, editor, addPage, addSpace } = await setUp({}, (env) => ({ ...env, realtime: { ...env.realtime, eventBus: 'db' } }))
    await addSpace('secret', { access: 'members' })
    await addPage('secret/plan', { title: 'Plan', content: 'SECRET-TEXT' })
    await wiki.must('PUT', '/api/page?path=secret/plan', admin.token, { content: 'public text' })
    await addPage('secret/other')
    await wiki.must('POST', '/api/page/move', admin.token, { oldPath: 'secret/plan', newPath: 'docs/plan' })
    await wiki.must('PUT', '/api/page?path=docs/plan', admin.token, { content: 'public text 2' })
    const seen = async (token?: string): Promise<string> => JSON.stringify([
      await wiki.must('GET', '/api/page/history?path=docs/plan', token),
      await wiki.must('GET', '/api/changes', token),
      ...token ? [await wiki.must('GET', '/api/redirects', token)] : [],
    ])
    expect(await seen(editor.token)).not.toContain('secret/')
    const told = () => wiki.db.select().from(wikiEvents).all().length

    await wiki.must('DELETE', '/api/spaces/secret', admin.token)
    const before = told()
    expect(await wiki.must('DELETE', '/api/spaces/secret/purge', admin.token)).toEqual({ key: 'secret', pages: 1 })
    // Open pages are told that access changed, not which pages are gone.
    expect(wiki.db.select().from(wikiEvents).all().slice(before).map(({ eventType, path }) => [eventType, path])).toEqual([['access:changed', '']])
    for (const token of [undefined, editor.token, admin.token]) {
      expect(await seen(token)).not.toContain('SECRET-TEXT')
      expect(await seen(token)).not.toContain('secret/')
    }
    expect(((await wiki.must('GET', '/api/page/history?path=docs/plan')).revisions as Json[]).map(({ content }) => content)).toEqual(['public text'])

    await addSpace('secret', {}, editor)
    expect(await seen(editor.token)).not.toContain('secret/')
    expect(await statusOf(wiki, '/api/page?path=secret/plan', editor.token)).toBe(404)
  }, TIMEOUT_MS)

  test('leaves the versions alone that came from an open space', async () => {
    const { wiki, admin, addPage, addSpace } = await setUp()
    await addSpace('team')
    await addPage('team/a', { content: 'first' })
    await wiki.must('POST', '/api/page/move', admin.token, { oldPath: 'team/a', newPath: 'docs/a' })
    await remove(wiki, admin, 'team')
    expect(((await wiki.must('GET', '/api/page/history?path=docs/a')).revisions as Json[]).map(({ path }) => path)).toEqual(['team/a', 'team/a'])
  }, TIMEOUT_MS)

  test('takes its files along, except those that something elsewhere still needs', async () => {
    const { wiki, admin, viewer, addPage, addSpace } = await setUp()
    await addSpace('team', { access: 'members' })
    await addPage('docs/home')
    const place = async (name: string): Promise<Json> => {
      const file = await uploadTo(wiki, admin, `team/${name}`)
      await addPage(`team/${name}`, { content: `[file](${String(file.url)})` })
      return file
    }
    const [gone, trashed, archived, older] = [await place('gone'), await place('trashed'), await place('archived'), await place('older')]
    for (const name of ['trashed', 'archived', 'older']) await wiki.must('POST', '/api/page/move', admin.token, { oldPath: `team/${name}`, newPath: `docs/${name}` })
    await wiki.must('DELETE', '/api/page?path=docs/trashed', admin.token)
    await wiki.must('POST', '/api/page/archive', admin.token, { path: 'docs/archived' })
    await wiki.must('PUT', '/api/page?path=docs/older', admin.token, { content: 'without the file' })
    const cover = await uploadTo(wiki, admin, 'team/cover')
    await wiki.must('PUT', '/api/page?path=docs/home', admin.token, { coverUrl: cover.url })

    await remove(wiki, admin, 'team')
    expect(await fileStatus(wiki, gone.url, admin.token)).toBe(404)
    for (const path of ['docs/trashed', 'docs/archived']) await wiki.must('POST', '/api/page/restore', admin.token, { path })
    for (const { url } of [trashed, archived, older, cover]) expect(await fileStatus(wiki, url, viewer.token)).toBe(200)
    // They are no longer in the folder of the space, so they do not fall to the next one with this key.
    await addSpace('team', { access: 'members' })
    for (const { url } of [trashed, archived, older, cover]) expect(await fileStatus(wiki, url, viewer.token)).toBe(200)
  }, TIMEOUT_MS)
})

const commentOn = async (wiki: Wiki, { token }: Account, path: string, body: string, more: Json = {}): Promise<Json> =>
  (await wiki.must('POST', '/api/page/comments', token, { path, body, ...more })).comment as Json
const commentsOn = async (wiki: Wiki, path: string, token?: string): Promise<{ comments: Json[]; policy: Json }> =>
  await wiki.must('GET', `/api/page/comments?path=${path}`, token) as { comments: Json[]; policy: Json }

describe('comments in spaces', () => {
  test('stay as they are while the space is archived, also for administrators and for who wrote them', async () => {
    const { wiki, admin, editor, addPage, addSpace } = await setUp()
    await addSpace('team')
    await addPage('team/a', { content: 'Some words' })
    await addPage('team/open', { labels: ['kawaii-wiki-comments-open'] })
    const { id } = await commentOn(wiki, editor, 'team/a', 'First')
    const attempts = async (person: Account) => await Promise.all(([
      ['PUT', `/${id}`, { body: 'Other' }],
      ['POST', `/${id}/resolve`, undefined],
      ['POST', `/${id}/reopen`, undefined],
      ['PUT', `/${id}/anchor`, { blockId: '', exact: 'words' }],
      ['POST', '', { path: 'team/a', body: 'Reply', threadId: id }],
      ['DELETE', `/${id}`, undefined],
    ] as const).map(async ([method, path, body]) => (await wiki.request(method, `/api/page/comments${path}`, person.token, body)).status))

    await wiki.must('POST', '/api/spaces/team/archive', admin.token)
    for (const person of [editor, admin]) {
      expect(await attempts(person)).toEqual([403, 403, 403, 403, 403, 403])
      const { comments, policy } = await commentsOn(wiki, 'team/a', person.token)
      expect(comments).toEqual([expect.objectContaining({ id, body: 'First', resolvedAt: null, anchor: null })])
      expect(policy).toMatchObject({ visible: true, writable: false, manageable: false, archived: true })
    }
    expect((await wiki.request('POST', '/api/page/comments', undefined, { path: 'team/open', body: 'x' })).status).toBe(403)

    await wiki.must('POST', '/api/spaces/team/unarchive', admin.token)
    expect((await commentsOn(wiki, 'team/a', editor.token)).policy).toMatchObject({ writable: true, manageable: true, archived: false })
    expect((await wiki.request('PUT', `/api/page/comments/${id}`, editor.token, { body: 'Other' })).status).toBe(200)
  }, TIMEOUT_MS)

  test('name, reach and belong to those who can open the space', async () => {
    const { wiki, admin, editor, viewer, addPage, addSpace, setRole, removeMember } = await setUp()
    await addSpace('team', { access: 'members' })
    await setRole('team', editor, 'editor')
    await addPage('team/a', { content: 'Some words' })
    const told = async ({ token }: Account): Promise<unknown[]> =>
      ((await wiki.must('GET', '/api/notifications', token)).notifications as Json[]).map(({ message }) => message)
    const suggested = async (person: Account): Promise<unknown> =>
      (await wiki.request('GET', '/api/mentions?path=team/a&q=viewer&in=comment', person.token)).body.users

    expect((await commentOn(wiki, editor, 'team/a', 'For @viewer and @admin')).mentionedUsers).toEqual([{ id: admin.id, name: 'admin' }])
    await wiki.must('PUT', '/api/page?path=team/a', editor.token, { content: `[@viewer](/_u/${viewer.id}) knows` })
    expect(await told(viewer)).toEqual([])
    expect([await suggested(editor), await suggested(viewer)]).toEqual([[], undefined])

    await setRole('team', viewer, 'viewer')
    expect(await suggested(editor)).toEqual([{ id: viewer.id, name: 'viewer' }])
    const { id } = await commentOn(wiki, viewer, 'team/a', 'Mine')
    await commentOn(wiki, editor, 'team/a', 'Again for @viewer')
    expect((await told(viewer)).length).toBe(1)
    await removeMember('team', viewer)
    expect(await told(viewer)).toEqual([])
    expect((await wiki.request('DELETE', `/api/page/comments/${id}`, viewer.token)).status).toBe(404)

    // Out of the closed space the page can be read by more people, and tells those whom it mentions.
    await wiki.must('POST', '/api/page/move', admin.token, { oldPath: 'team/a', newPath: 'docs/a' })
    expect(await told(viewer)).toContain('admin mentioned you on team/a')
  }, TIMEOUT_MS)

  test('go along with an export of the space, and disappear with it', async () => {
    const { wiki, admin, editor, addPage, addSpace } = await setUp()
    await addSpace('team', { access: 'members' }, editor)
    for (const path of ['team/a', 'team/quiet']) await addPage(path, { content: 'Some words' }, editor)
    const first = await commentOn(wiki, editor, 'team/a', 'Which words?', { anchor: { blockId: '', exact: 'words' } })
    const reply = await commentOn(wiki, editor, 'team/a', 'These', { threadId: first.id })
    await commentOn(wiki, editor, 'team/quiet', 'QUIET')
    await wiki.deny(admin, 'comment:read', 'team/quiet')
    const { pages } = await wiki.must('GET', '/api/spaces/team/export', editor.token) as { pages: Json[] }
    expect(Object.fromEntries(pages.map(({ path, comments }) => [path, (comments as Json[]).map(({ body, threadId }) => [body, threadId])])))
      .toEqual({ 'team/a': [['Which words?', null], ['These', first.id]], 'team/quiet': [] })

    const target = await setUp()
    await target.addSpace('other', { access: 'members' }, target.editor)
    await target.wiki.must('POST', '/api/spaces/other/import', target.editor.token, { pages })
    const { comments } = await commentsOn(target.wiki, 'other/a', target.editor.token)
    expect(comments).toEqual([
      expect.objectContaining({ id: first.id, body: 'Which words?', authorName: 'editor', importedAt: expect.any(Number), anchor: expect.objectContaining({ state: 'attached', exact: 'words' }) }),
      expect.objectContaining({ id: reply.id, body: 'These', threadId: first.id }),
    ])
    expect(await statusOf(target.wiki, '/api/page/comments?path=other/a', target.viewer.token)).toBe(404)

    // The wiki it came from has the thread already, on a page that need not concern whoever imports.
    await addSpace('mine', { access: 'members' }, editor)
    const forged = pages.map((page) => ({ ...page, comments: (page.comments as Json[]).map((comment) => (comment.id === reply.id ? { ...comment, id: 'another' } : comment)) }))
    await wiki.must('POST', '/api/spaces/mine/import', editor.token, { pages: forged })
    expect((await commentsOn(wiki, 'mine/a', editor.token)).comments).toEqual([])
    expect((await commentsOn(wiki, 'team/a', editor.token)).comments.map(({ id }) => id)).toEqual([first.id, reply.id])

    await target.wiki.must('DELETE', '/api/spaces/other', target.admin.token)
    await target.wiki.must('DELETE', '/api/spaces/other/purge', target.admin.token)
    for (const table of [pageComments, pageCommentReplies, pageCommentSources]) expect(target.wiki.db.select().from(table).all()).toEqual([])
  }, TIMEOUT_MS)
})

describe('personal spaces', () => {
  test('are off until an administrator allows them, and each person has one', async () => {
    const { wiki, editor, viewer, allowPersonal, openPersonal } = await setUp()
    expect(reasonOf(await wiki.request('POST', '/api/spaces/personal', editor.token, {}))).toEqual([403, 'Personal spaces are turned off on this site'])
    await allowPersonal()
    const keys = await Promise.all([openPersonal(editor), openPersonal(editor)])
    expect(new Set(keys).size).toBe(1)
    expect((await wiki.request('POST', '/api/spaces/personal', viewer.token, {})).status).toBe(403)
    expect(await keysOf(wiki, editor.token)).toEqual([keys[0]])
  }, TIMEOUT_MS)

  test('stay out of the log, the audit log, webhooks, statistics, exports and events', async () => {
    const delivered: string[] = []
    const { wiki, admin, editor, addPage, addBase, allowPersonal, openPersonal } = await setUp({
      webhookFetcher: async (_url, init) => {
        delivered.push(String(init.body))
        return new Response('ok')
      },
      webhookResolver: async () => ['93.184.216.34'],
    })
    await allowPersonal()
    await addPage('docs/a')
    await wiki.must('POST', '/api/admin/webhooks', admin.token, { name: 'All', targetUrl: 'https://hooks.example.com/', secret: 'super-secret', eventTypes: ['*'] })
    const auditBefore = (await auditOf(wiki, admin)).length

    const key = await openPersonal(editor, 'SECRET-NAME')
    await addPage(`${key}/a`, { title: 'SECRET-TITLE', content: 'SECRET-BODY [[docs/a]]' }, editor)
    await wiki.must('PUT', `/api/page?path=${key}/a`, editor.token, { content: 'SECRET-BODY 2 [[docs/a]]' })
    await wiki.must('POST', '/api/page/move', editor.token, { oldPath: `${key}/a`, newPath: `${key}/b` })
    const { comment } = await wiki.must('POST', '/api/page/comments', editor.token, { path: `${key}/b`, body: 'SECRET-COMMENT' }) as { comment: Json }
    await wiki.must('DELETE', `/api/page/comments/${comment.id}`, editor.token)
    await wiki.must('PATCH', `/api/spaces/${key}`, editor.token, { name: 'SECRET-NAME 2' })
    await wiki.must('GET', `/api/page?path=${key}/b`, editor.token)
    await wiki.must('DELETE', `/api/page?path=${key}/b`, editor.token)
    await wiki.must('POST', '/api/page/restore', editor.token, { path: `${key}/b` })
    const base = await addBase(`${key}/b`, editor)
    const { row } = await wiki.must('POST', `/api/bases/${base.id}/rows`, editor.token, { title: 'SECRET-ROW', values: { [base.note]: 'SECRET-VALUE' } }) as { row: Json }
    await wiki.must('PATCH', `/api/bases/${base.id}/rows/${row.id}`, editor.token, { values: { [base.note]: 'SECRET-VALUE 2' } })
    await wiki.must('PATCH', `/api/bases/${base.id}`, editor.token, { name: 'SECRET-BASE' })

    await addPage('docs/b') // something to wait for
    const site = await wiki.must('GET', '/api/export/site', admin.token)
    expect(site).toMatchObject({ personalSpaces: 'left-out' })
    expect((site.pages as Json[]).map(({ path }) => path).sort()).toEqual(['docs/a', 'docs/b'])
    expect(await wiki.must('GET', '/api/admin/stats', admin.token)).toMatchObject({ pages: 2 })
    expect(await wiki.must('GET', '/api/admin/analytics', admin.token)).toMatchObject({ totalViews: 0 })
    const audit = await auditOf(wiki, admin)
    expect(audit.slice(0, audit.length - auditBefore).map(({ action }) => action)).toEqual(['page.create'])
    expect(delivered.map((body) => (JSON.parse(body) as Json).type)).toEqual(['page.created'])
    for (const text of [JSON.stringify(wiki.events), JSON.stringify(audit), delivered.join(), JSON.stringify(site)]) {
      expect(text).not.toContain('SECRET')
      expect(text).not.toContain(key)
    }
  }, TIMEOUT_MS)

  test('open to the API keys of their owner only, within their scopes', async () => {
    const { wiki, admin, editor, addPage, allowPersonal, openPersonal } = await setUp()
    await allowPersonal()
    await addPage('docs/a', { content: 'needle' })
    const key = await openPersonal(editor, 'SECRET-NAME')
    await addPage(`${key}/a`, { title: 'SECRET-TITLE', content: 'needle' }, editor)

    const owner = await wiki.key(editor)
    expect((await callTool(wiki, owner, 'list_spaces')).data.spaces).toEqual(expect.arrayContaining([expect.objectContaining({ key, name: 'SECRET-NAME', type: 'personal' })]))
    expect((await callTool(wiki, owner, 'get_page', { path: `${key}/a` })).refusal).toBeNull()
    expect((await callTool(wiki, owner, 'search', { query: 'needle' })).data.total).toBe(2)
    const reading = await wiki.key(editor, ['page:read'])
    const page = { path: `${key}/b`, title: 'B', content: 'x', idempotencyKey: 'personal-1' }
    expect((await callTool(wiki, reading, 'create_page', page)).refusal).not.toBeNull()
    expect((await callTool(wiki, owner, 'create_page', page)).refusal).toBeNull()

    const other = await wiki.key(admin)
    const missing = await callTool(wiki, other, 'get_page', { path: '~0123456789abcdef/a' })
    const hidden = await callTool(wiki, other, 'get_page', { path: `${key}/a` })
    expect(String(hidden.refusal).replaceAll(key, '~0123456789abcdef')).toBe(String(missing.refusal))
    expect(hidden.refusal).not.toBeNull()
    const answers = await Promise.all([callTool(wiki, other, 'list_spaces'), callTool(wiki, other, 'list_pages'), callTool(wiki, other, 'search', { query: 'needle' })])
    expect(answers.map(({ data }) => data.total)).toEqual([1, 1, 1])
    expect(JSON.stringify(answers)).not.toContain(key)
    expect((await callTool(wiki, other, 'create_page', { ...page, path: `${key}/c` })).refusal).not.toBeNull()
  }, TIMEOUT_MS)

  test('leave no trace of where a shared page went, and no way there', async () => {
    const { wiki, admin, editor, addPage, allowPersonal, openPersonal } = await setUp()
    await allowPersonal()
    await addPage('docs/a')
    await addPage('docs/index', { content: 'Read [[docs/a]]' })
    const key = await openPersonal(editor)
    const move = { oldPath: 'docs/a', newPath: `${key}/a` }
    expect((await wiki.must('POST', '/api/page/move/preview', editor.token, move)).preview).toMatchObject({
      links: { rewritten: [], broken: [{ path: 'docs/index' }], redirects: false },
      access: { loseReading: 2, publicBefore: true, publicAfter: false },
    })
    await wiki.must('POST', '/api/page/move', editor.token, move)
    expect(await statusOf(wiki, '/api/page?path=docs/a', admin.token)).toBe(404)
    expect(((await wiki.must('GET', '/api/page?path=docs/index', admin.token)).page as Json).content).toBe('Read [[docs/a]]')
    const entry = (await auditOf(wiki, admin)).find(({ action }) => action === 'page.move')
    expect(JSON.stringify(entry)).toContain('a personal space')
    expect(JSON.stringify(await auditOf(wiki, admin))).not.toContain(key)

    // Nobody else can put a page there, or learn more than that nothing is there.
    for (const space of [key, '~aaaaaaaaaaaaaaaa']) {
      const into = await wiki.request('POST', '/api/page/move', admin.token, { oldPath: 'docs/index', newPath: `${space}/b` })
      expect(reasonOf(into)).toEqual([404, `No page at "${space}/b"`])
      expect(reasonOf(await wiki.request('POST', '/api/pages', admin.token, { path: `${space}/b`, title: 'B', content: '' }))).toEqual([404, `No page at "${space}/b"`])
      expect(reasonOf(await wiki.request('GET', `/api/spaces/${space}`, admin.token))).toEqual([404, `No space "${space}"`])
    }
    expect((await wiki.request('PATCH', `/api/spaces/${key}`, admin.token, { access: 'site' })).status).toBe(404)
    expect((await wiki.request('PATCH', `/api/spaces/${key}`, editor.token, { access: 'site' })).status).toBe(409)
  }, TIMEOUT_MS)

  test('keep a Base and its rows together, so that no other Base tells of them', async () => {
    const { wiki, admin, editor, addPage, addBase, allowPersonal, openPersonal } = await setUp()
    await allowPersonal()
    const key = await openPersonal(editor)
    for (const path of ['docs/plan', 'docs/plan/a', 'docs/plan/b', 'docs/c']) await addPage(path)
    for (const path of [`${key}/plan`, `${key}/plan/a`]) await addPage(path, {}, editor)
    const [shared, personal] = [await addBase('docs/plan'), await addBase(`${key}/plan`, editor)]
    const adopt = (base: { id: string }, path: string) => wiki.request('POST', `/api/bases/${base.id}/rows/adopt`, editor.token, { path })
    const refusal = [422, 'A Base in a personal space and its rows stay together in that space']
    expect(reasonOf(await adopt(shared, `${key}/plan/a`))).toEqual(refusal)
    expect(reasonOf(await adopt(personal, 'docs/c'))).toEqual(refusal)
    for (const [base, path] of [[shared, 'docs/plan/a'], [shared, 'docs/plan/b'], [personal, `${key}/plan/a`]] as const) expect((await adopt(base, path)).status).toBe(200)
    const rowsOf = async (base: { id: string }, person: Account) =>
      ((await wiki.must('POST', `/api/bases/${base.id}/query`, person.token, {})).rows as Json[]).map(({ path }) => path)

    // The page leaves the Base with the move, and the preview says so.
    const move = { oldPath: 'docs/plan/a', newPath: `${key}/a` }
    expect(((await wiki.must('POST', '/api/page/move/preview', editor.token, move)).preview as Json).endedRows).toEqual([{ path: 'docs/plan/a', title: 'docs/plan/a' }])
    await wiki.must('POST', '/api/page/move', editor.token, move)
    expect(await rowsOf(shared, editor)).toEqual(['docs/plan/b'])
    expect((await wiki.must('GET', `/api/page/bases?path=${key}/a`, editor.token)).row).toBeNull()

    // The rows of a Base count as pages below, also when they are not asked for.
    const alone = await wiki.must('POST', '/api/page/move/preview', editor.token, { oldPath: `${key}/plan`, newPath: 'docs/mine' })
    expect(alone.preview).toMatchObject({ subpages: 1, pages: [{ from: `${key}/plan` }], endedRows: [{ path: `${key}/plan/a` }] })

    // A Base that moves with its rows keeps them, also on the way out of the personal space.
    const out = { oldPath: `${key}/plan`, newPath: 'docs/mine', subtree: true }
    expect(((await wiki.must('POST', '/api/page/move/preview', editor.token, out)).preview as Json).endedRows).toEqual([])
    await wiki.must('POST', '/api/page/move', editor.token, out)
    expect(await rowsOf(personal, admin)).toEqual(['docs/mine/a'])
    expect(JSON.stringify(await auditOf(wiki, admin))).not.toContain(key)
  }, TIMEOUT_MS)

  test('let a relation of a Base leave them one way only, so that no other Base tells of them', async () => {
    const { wiki, admin, editor, addPage, addBase, allowPersonal, openPersonal } = await setUp()
    await allowPersonal()
    const key = await openPersonal(editor)
    await addPage('docs/plan')
    await addPage(`${key}/plan`, {}, editor)
    const [shared, personal] = [await addBase('docs/plan'), await addBase(`${key}/plan`, editor)]
    const relate = async (from: { id: string }, to: { id: string }, twoWay: boolean) => {
      const { schemaVersion } = (await wiki.must('GET', `/api/bases/${from.id}`, editor.token)).base as Json
      return wiki.request('POST', `/api/bases/${from.id}/properties`, editor.token, {
        name: `Link ${String(twoWay)}`, type: 'relation', config: { relation: { base: to.id, twoWay } }, expectedVersion: schemaVersion,
      })
    }
    const refusal = [422, 'Only a one-way relation can leave a personal space, and none can enter one']
    expect(reasonOf(await relate(shared, personal, false))).toEqual(refusal)
    expect(reasonOf(await relate(shared, personal, true))).toEqual(refusal)
    expect(reasonOf(await relate(personal, shared, true))).toEqual(refusal)
    expect((await relate(personal, shared, false)).status).toBe(200)
    expect(JSON.stringify(await wiki.must('GET', `/api/bases/${shared.id}`, admin.token))).not.toContain(personal.id)
  }, TIMEOUT_MS)

  test('show their deleted files to the owner only', async () => {
    const { wiki, admin, editor, addPage, allowPersonal, openPersonal } = await setUp()
    await allowPersonal()
    const key = await openPersonal(editor)
    await addPage(`${key}/a`, {}, editor)
    const file = await uploadTo(wiki, editor, `${key}/a`)
    expect(await fileStatus(wiki, file.url, editor.token)).toBe(200)
    expect(await fileStatus(wiki, file.url, admin.token)).toBe(404)
    await wiki.must('DELETE', `/api/assets/${file.id}`, editor.token)
    expect(await fileStatus(wiki, file.url, editor.token)).toBe(200)
    for (const token of [admin.token, undefined]) expect(await fileStatus(wiki, file.url, token)).toBe(404)
  }, TIMEOUT_MS)

  test('of a deactivated account can be handed over or deleted, and the audit log says so', async () => {
    const { wiki, admin, editor, addPage, allowPersonal, openPersonal } = await setUp()
    const other = await wiki.editor(admin, 'other')
    await allowPersonal()
    const [key, otherKey] = [await openPersonal(editor), await openPersonal(other)]
    for (const path of ['plan', 'plan/details']) await addPage(`${key}/${path}`, {}, editor)
    await addPage(`${otherKey}/a`, {}, other)
    const abandoned = async () => (await wiki.must('GET', '/api/admin/personal-spaces', admin.token)).spaces
    expect(await abandoned()).toEqual([])
    expect((await wiki.request('POST', `/api/admin/personal-spaces/${key}/hand-over`, admin.token, { toPath: 'team/plan' })).status).toBe(404)
    expect((await wiki.request('GET', '/api/admin/personal-spaces', other.token)).status).toBe(403)

    for (const { id } of [editor, other]) await wiki.must('POST', '/api/admin/users/deactivate', admin.token, { userId: id })
    expect(await abandoned()).toEqual(expect.arrayContaining([
      expect.objectContaining({ key, owner: { id: editor.id, name: 'editor' }, pages: 2 }),
      expect.objectContaining({ key: otherKey, pages: 1 }),
    ]))
    expect(await statusOf(wiki, `/api/page?path=${key}/plan`, admin.token)).toBe(404)
    await wiki.must('POST', `/api/admin/personal-spaces/${key}/hand-over`, admin.token, { toPath: 'team/editor' })
    expect(await statusOf(wiki, '/api/page?path=team/editor/plan/details', admin.token)).toBe(200)
    expect(await wiki.must('DELETE', `/api/admin/personal-spaces/${otherKey}`, admin.token)).toEqual({ pages: 1 })
    expect(((await abandoned()) as Json[]).map((space) => [space.key, space.pages])).toEqual([[key, 0]])

    const audit = await auditOf(wiki, admin)
    for (const action of ['space.personal.list', 'space.personal.hand_over', 'space.personal.delete']) {
      expect(audit.map((entry) => entry.action)).toContain(action)
    }
    expect(JSON.stringify(audit.filter(({ action }) => String(action).startsWith('space.personal')))).toContain(editor.id)
  }, TIMEOUT_MS)
})

describe('export and import', () => {
  test('a site backup brings back spaces, members, settings and states on another wiki', async () => {
    const { wiki, admin, editor, addPage, addSpace, addBase, setRole, allowPersonal, openPersonal } = await setUp()
    await allowPersonal()
    await addSpace('team', { name: 'Team', access: 'members', aiPolicy: 'local' })
    await setRole('team', editor, 'editor')
    await addPage('team/a')
    await addSpace('empty', { icon: '🌱' })
    await addSpace('old', { name: 'Old' })
    await addPage('old/a')
    await wiki.must('POST', '/api/spaces/old/archive', admin.token)
    const key = await openPersonal(editor)
    await addPage(`${key}/a`, { title: 'Mine' }, editor)
    const [shared, personal] = [await addBase('team/a'), await addBase(`${key}/a`, editor)]
    expect(((await wiki.must('GET', '/api/export/site', admin.token)).bases as Json[]).map(({ page }) => page)).toEqual(['team/a'])
    const backup = await wiki.must('GET', '/api/export/site?personalSpaces=include', admin.token)
    expect((await auditOf(wiki, admin)).map(({ action }) => action)).toContain('export.personal_spaces')

    // The accounts of the other wiki have other ids, except the one that is put into the backup here.
    const target = await setUp()
    const replaced = JSON.parse(JSON.stringify({ pages: backup.pages, spaces: backup.spaces, bases: backup.bases }).replaceAll(editor.id, target.editor.id)) as Json
    const answer = await target.wiki.must('POST', '/api/import/site', target.admin.token, replaced)
    expect((answer.results as Json[]).filter(({ ok }) => !ok)).toEqual([])
    expect((answer.spaces as Json[]).find((space) => space.key === 'team')).toEqual({ key: 'team', restored: true, skippedMembers: [admin.id] })

    const spaces = await spacesOf(target.wiki, target.admin.token)
    expect(spaces.find((space) => space.key === 'team')).toMatchObject({ name: 'Team', access: 'members', aiPolicy: 'local', publicSharing: false, pages: 1 })
    expect(spaces.find((space) => space.key === 'empty')).toMatchObject({ icon: '🌱', pages: 0 })
    expect(spaces.find((space) => space.key === 'old')).toMatchObject({ state: 'archived', pages: 1 })
    expect(spaces.map((space) => space.key)).not.toContain(key)
    expect(await statusOf(target.wiki, '/api/page?path=team/a', target.viewer.token)).toBe(404)
    expect((await target.wiki.request('PUT', '/api/page?path=team/a', target.editor.token, { content: 'x' })).status).toBe(200)
    expect(((await target.wiki.must('GET', `/api/page?path=${key}/a`, target.editor.token)).page as Json).title).toBe('Mine')
    expect(await statusOf(target.wiki, `/api/page?path=${key}/a`, target.admin.token)).toBe(404)
    expect((answer.bases as Json[]).map(({ ok }) => ok)).toEqual([true, true])
    const seen = async ({ id }: { id: string }) => await Promise.all([target.editor, target.admin, target.viewer].map(({ token }) => statusOf(target.wiki, `/api/bases/${id}`, token)))
    expect([await seen(shared), await seen(personal)]).toEqual([[200, 200, 404], [200, 404, 404]])
    // Nobody of the old wiki was left to manage the space, so the administrators do.
    expect((await target.wiki.must('GET', '/api/spaces/team/members', target.admin.token)).members)
      .toContainEqual(expect.objectContaining({ subjectType: 'group', subjectId: 'admins', role: 'full' }))

    // A second import cannot write into a personal space that is in use.
    const again = await target.wiki.must('POST', '/api/import/site', target.admin.token, { ...replaced, conflictPolicy: 'upsert' })
    expect((again.spaces as Json[]).find((space) => space.key === key)).toMatchObject({ restored: false })
    expect((again.results as Json[]).filter(({ ok }) => !ok).map(({ path }) => path)).toEqual([`${key}/a`])
  }, TIMEOUT_MS)

  test('the pages of one space go into another one, with the links between them', async () => {
    const { wiki, admin, editor, addPage, addSpace } = await setUp()
    await addPage('docs/a', { content: 'See [[docs/b]] and [[other/c]]' })
    await addPage('docs/b')
    await addPage('other/c')
    await addSpace('team', { access: 'members' }, editor)
    expect((await wiki.request('GET', '/api/spaces/docs/export', editor.token)).status).toBe(403)
    const manifest = await wiki.must('GET', '/api/spaces/docs/export', admin.token)
    expect((manifest.pages as Json[]).map(({ path }) => path).sort()).toEqual(['docs/a', 'docs/b'])

    await wiki.must('POST', '/api/spaces/team/import', editor.token, { pages: manifest.pages })
    expect(((await wiki.must('GET', '/api/page?path=team/a', editor.token)).page as Json).content).toBe('See [[team/b]] and [[other/c]]')
    expect(((await wiki.must('GET', '/api/page?path=docs/a')).page as Json).content).toBe('See [[docs/b]] and [[other/c]]')
    expect((await wiki.request('POST', '/api/spaces/docs/import', editor.token, { pages: [] })).status).toBe(403)
  }, TIMEOUT_MS)

  test('the Bases of a space go along, and replace none outside of the space', async () => {
    const { wiki, admin, editor, addPage, addSpace, addBase } = await setUp()
    await addPage('docs/plan')
    const base = await addBase('docs/plan')
    await wiki.must('POST', `/api/bases/${base.id}/rows`, admin.token, { title: 'First', values: { [base.note]: 'one' } })
    const { pages, bases } = await wiki.must('GET', '/api/spaces/docs/export', admin.token)
    expect(bases).toEqual([expect.objectContaining({ id: base.id, page: 'docs/plan', rows: [{ page: 'docs/plan/first', values: { [base.note]: 'one' } }] })])

    // On the same wiki the Base is there already, in another space.
    await addSpace('team', { access: 'members' }, editor)
    const again = await wiki.must('POST', '/api/spaces/team/import', editor.token, { pages, bases })
    expect(again.bases).toEqual([{ id: base.id, name: 'Base of docs/plan', ok: false, error: 'This Base belongs to a page that you cannot change here' }])
    expect(((await wiki.must('GET', `/api/bases/${base.id}`, admin.token)).base as Json).page).toMatchObject({ path: 'docs/plan' })

    const target = await setUp()
    await target.addSpace('team', { access: 'members' }, target.editor)
    const answer = await target.wiki.must('POST', '/api/spaces/team/import', target.editor.token, { pages, bases })
    expect(answer.bases).toEqual([expect.objectContaining({ id: base.id, ok: true, rows: 1, skippedRows: 0 })])
    const { rows } = await target.wiki.must('POST', `/api/bases/${base.id}/query`, target.editor.token, {})
    expect(rows).toEqual([expect.objectContaining({ path: 'team/plan/first', values: { [base.note]: 'one' } })])
    expect(await statusOf(target.wiki, `/api/bases/${base.id}`, target.viewer.token)).toBe(404)
  }, TIMEOUT_MS)

  /** A Base with a relation to itself, in which the row "second" links to the row "first". */
  const linkedRows = async (wiki: Wiki, { token }: Account, page: string) => {
    const base = (await wiki.must('POST', '/api/bases', token, { page })).base as Json
    const { property } = await wiki.must('POST', `/api/bases/${String(base.id)}/properties`, token, {
      name: 'After', type: 'relation', config: { relation: { base: base.id, twoWay: true, inverseName: 'Before' } }, expectedVersion: base.schemaVersion,
    }) as { property: Json }
    const add = async (title: string, values: Json = {}) => (await wiki.must('POST', `/api/bases/${String(base.id)}/rows`, token, { title, values })).row as Json
    const first = await add('first')
    const second = await add('second', { [String(property.id)]: [first.id] })
    return { id: base.id as string, property: property.id as string, link: { [String(property.id)]: [first.id] }, second: second.path as string }
  }

  test('a full backup keeps the links of Bases where the exporter cannot go: personal and deleted spaces', async () => {
    const { wiki, admin, editor, addPage, addSpace, allowPersonal, openPersonal } = await setUp()
    await allowPersonal()
    const key = await openPersonal(editor)
    await addSpace('closed', { access: 'members' }, editor)
    await addPage(`${key}/tasks`, {}, editor)
    await addPage('closed/tasks', {}, editor)
    const mine = await linkedRows(wiki, editor, `${key}/tasks`)
    const gone = await linkedRows(wiki, editor, 'closed/tasks')
    await wiki.must('DELETE', '/api/spaces/closed', editor.token)

    const backup = await wiki.must('GET', '/api/export/site?personalSpaces=include', admin.token)
    for (const { id, second, link } of [mine, gone]) {
      const rows = (backup.bases as { id: string; rows: { page: string; values: Json }[] }[]).find((base) => base.id === id)!.rows
      expect(rows.find(({ page }) => page === second)!.values).toEqual(link)
    }

    const target = await setUp()
    const replaced = JSON.parse(JSON.stringify({ pages: backup.pages, spaces: backup.spaces, bases: backup.bases }).replaceAll(editor.id, target.editor.id)) as Json
    await target.wiki.must('POST', '/api/import/site', target.admin.token, replaced)
    const { rows } = await target.wiki.must('POST', `/api/bases/${mine.id}/query`, target.editor.token, {}) as { rows: { id: string; title: string; values: Json }[] }
    const [first, second] = ['first', 'second'].map((title) => rows.find((row) => row.title === title)!)
    expect(second!.values[mine.property]).toEqual([first!.id])
  }, TIMEOUT_MS)

  test('a site import over the same wiki brings back the links in a personal space that it cannot see into', async () => {
    const { wiki, admin, editor, addPage, allowPersonal, openPersonal } = await setUp()
    await allowPersonal()
    const key = await openPersonal(editor)
    await addPage(`${key}/cleared`, {}, editor)
    await addPage(`${key}/removed`, {}, editor)
    const cleared = await linkedRows(wiki, editor, `${key}/cleared`)
    const removed = await linkedRows(wiki, editor, `${key}/removed`)
    const backup = await wiki.must('GET', '/api/export/site?personalSpaces=include', admin.token)
    const rowsOf = async (id: string) =>
      (await wiki.must('POST', `/api/bases/${id}/query`, editor.token, {}) as { rows: { id: string; title: string; values: Json }[] }).rows
    const second = (await rowsOf(cleared.id)).find(({ title }) => title === 'second')!
    await wiki.must('PATCH', `/api/bases/${cleared.id}/rows/${second.id}`, editor.token, { values: { [cleared.property]: [] } })
    await wiki.must('DELETE', `/api/bases/${removed.id}`, editor.token)

    const answer = await wiki.must('POST', '/api/import/site', admin.token, { pages: backup.pages, spaces: backup.spaces, bases: backup.bases, conflictPolicy: 'upsert' })
    expect(answer.bases).toEqual([expect.objectContaining({ ok: true, skippedValues: 0 }), expect.objectContaining({ ok: true, skippedValues: 0 })])
    for (const { id, property } of [cleared, removed]) {
      const rows = await rowsOf(id)
      const [from, to] = ['second', 'first'].map((title) => rows.find((row) => row.title === title)!)
      expect(from!.values[property]).toEqual([to!.id])
    }
  }, TIMEOUT_MS)

  test('a space import takes no link from a row that the importer cannot edit, though the other side holds only one', async () => {
    const { wiki, admin, editor, addPage, addSpace } = await setUp()
    await addSpace('mine', {}, editor)
    await addSpace('theirs')
    await addPage('mine/a', {}, editor)
    await addPage('mine/b', {}, editor)
    await addPage('theirs/row')
    const baseOf = async (page: string) => (await wiki.must('POST', '/api/bases', admin.token, { page })).base as Json
    const [from, to] = [await baseOf('mine/a'), await baseOf('mine/b')]
    const { property } = await wiki.must('POST', `/api/bases/${String(from.id)}/properties`, admin.token, {
      name: 'Holds', type: 'relation', config: { relation: { base: to.id, twoWay: true, inverseName: 'Holder' } }, expectedVersion: from.schemaVersion,
    }) as { property: Json }
    const other = (await wiki.must('GET', `/api/bases/${String(to.id)}`, admin.token)).base as { schemaVersion: number; properties: Json[] }
    const holder = other.properties.find(({ name }) => name === 'Holder')!
    await wiki.must('PATCH', `/api/bases/${String(to.id)}/properties/${String(holder.id)}`, admin.token, { config: { multiple: false }, expectedVersion: other.schemaVersion })
    const rowOf = async (base: Json, title: string) => (await wiki.must('POST', `/api/bases/${String(base.id)}/rows`, admin.token, { title })).row as Json
    const [own, target] = [await rowOf(from, 'own'), await rowOf(to, 'target')]
    const theirs = (await wiki.must('POST', `/api/bases/${String(from.id)}/rows/adopt`, admin.token, { path: 'theirs/row' })).row as Json
    await wiki.must('PATCH', `/api/bases/${String(from.id)}/rows/${String(theirs.id)}`, admin.token, { values: { [String(property.id)]: [target.id] } })
    await wiki.deny(admin, 'page:update', 'theirs/')

    const manifest = await wiki.must('GET', '/api/spaces/mine/export', editor.token) as { pages: Json[]; bases: { id: string; rows: { page: string; values: Json }[] }[] }
    manifest.bases.find(({ id }) => id === from.id)!.rows.find(({ page }) => page === own.path)!.values[String(property.id)] = [target.id]
    const answer = await wiki.must('POST', '/api/spaces/mine/import', editor.token, { pages: manifest.pages, bases: manifest.bases, conflictPolicy: 'upsert' })
    expect((answer.bases as Json[]).map(({ skippedValues }) => skippedValues).sort()).toEqual([0, 1])
    const holds = async (row: Json) =>
      ((await wiki.must('GET', `/api/bases/${String(from.id)}/rows/${String(row.id)}`, admin.token)).row as { values: Json }).values[String(property.id)]
    expect([await holds(theirs), await holds(own)]).toEqual([[target.id], undefined])
  }, TIMEOUT_MS)

  test('a space import changes no two-way links on rows that the importer cannot edit', async () => {
    const { wiki, admin, editor, addPage, addSpace } = await setUp()
    await addSpace('mine', {}, editor)
    await addSpace('theirs')
    await addPage('mine/a', {}, editor)
    await addPage('theirs/b')
    const baseOf = async (page: string) => (await wiki.must('POST', '/api/bases', admin.token, { page })).base as Json
    const [from, to] = [await baseOf('mine/a'), await baseOf('theirs/b')]
    const rowOf = async (base: Json, title: string) => (await wiki.must('POST', `/api/bases/${String(base.id)}/rows`, admin.token, { title })).row as Json
    const { property } = await wiki.must('POST', `/api/bases/${String(from.id)}/properties`, admin.token, {
      name: 'Needs', type: 'relation', config: { relation: { base: to.id, twoWay: true, inverseName: 'Needed by' } }, expectedVersion: from.schemaVersion,
    }) as { property: Json }
    const [own, linked, free] = [await rowOf(from, 'own'), await rowOf(to, 'linked'), await rowOf(to, 'free')]
    await wiki.must('PATCH', `/api/bases/${String(from.id)}/rows/${String(own.id)}`, admin.token, { values: { [String(property.id)]: [linked.id] } })
    await wiki.deny(admin, 'page:update', 'theirs/')

    const manifest = await wiki.must('GET', '/api/spaces/mine/export', editor.token) as { pages: Json[]; bases: { rows: { page: string; values: Json }[] }[] }
    // The file takes away the link to the one row, and makes one to the other.
    manifest.bases[0]!.rows.find(({ page }) => page === own.path)!.values[String(property.id)] = [free.id]
    const answer = await wiki.must('POST', '/api/spaces/mine/import', editor.token, { pages: manifest.pages, bases: manifest.bases, conflictPolicy: 'upsert' })
    expect(answer.bases).toEqual([expect.objectContaining({ ok: true, skippedValues: 1 })])
    const backLinks = async (row: Json) =>
      Object.values(((await wiki.must('GET', `/api/bases/${String(to.id)}/rows/${String(row.id)}`, admin.token)).row as { values: Json }).values)
    expect([await backLinks(linked), await backLinks(free)]).toEqual([[[own.id]], []])
  }, TIMEOUT_MS)

  test('a two-way relation out of a closed space names its Base to nobody outside', async () => {
    const { wiki, admin, editor, addPage, addSpace, addBase } = await setUp()
    const outsider = await wiki.editor(admin, 'outsider')
    await addSpace('hr', { access: 'members' }, editor)
    await addPage('hr/plan', {}, editor)
    await addPage('staff')
    const secret = (await wiki.must('POST', '/api/bases', editor.token, { page: 'hr/plan', name: 'Layoffs 2027' })).base as Json
    const staff = await addBase('staff')
    const { property } = await wiki.must('POST', `/api/bases/${String(secret.id)}/properties`, editor.token, {
      name: 'People', type: 'relation', config: { relation: { base: staff.id, twoWay: true } }, expectedVersion: secret.schemaVersion,
    }) as { property: Json }
    const told = async ({ token }: Account) => JSON.stringify([
      await wiki.must('GET', `/api/bases/${staff.id}`, token),
      await wiki.must('POST', `/api/bases/${staff.id}/query`, token, {}),
    ])
    expect(await told(editor)).toContain('Layoffs 2027')
    expect(await told(outsider)).not.toContain('Layoffs')
    expect(await told(outsider)).not.toContain(String(secret.id))

    // The side that stays keeps the name, and stays hidden with it.
    const { schemaVersion } = (await wiki.must('GET', `/api/bases/${String(secret.id)}`, editor.token)).base as Json
    await wiki.must('DELETE', `/api/bases/${String(secret.id)}/properties/${String(property.id)}?expectedVersion=${String(schemaVersion)}`, editor.token)
    expect(await told(editor)).toContain('Layoffs 2027')
    expect(await told(outsider)).not.toContain('Layoffs')
  }, TIMEOUT_MS)
})
