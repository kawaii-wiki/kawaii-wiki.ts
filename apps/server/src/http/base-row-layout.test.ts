/** Which properties the pages of rows show, and in what order: saved for everyone, within the lock and what each may see. */
import { afterEach, describe, expect, test } from 'bun:test'
import { closeWikis, createWiki, type Account, type Json } from './mcp-test-support.ts'

const TIMEOUT_MS = 30_000
afterEach(closeWikis)

const setUp = async () => {
  const wiki = createWiki()
  const admin = await wiki.account('admin')
  const editor = await wiki.editor(admin, 'editor')
  const watcher = await wiki.editor(admin, 'watcher')
  const base = async (page: string): Promise<string> => {
    await wiki.must('POST', '/api/pages', admin.token, { path: page, title: page, content: '', status: 'verified' })
    return ((await wiki.must('POST', '/api/bases', admin.token, { page })).base as Json).id as string
  }
  const detail = async (baseId: string, account: Account = admin): Promise<Json> =>
    (await wiki.must('GET', `/api/bases/${baseId}`, account.token)).base as Json
  const addProperty = async (baseId: string, name: string, type: string, config?: Json): Promise<string> => {
    await wiki.must('POST', `/api/bases/${baseId}/properties`, admin.token, { name, type, config, expectedVersion: (await detail(baseId)).schemaVersion })
    return ((await detail(baseId)).properties as Json[]).find((property) => property.name === name)!.id as string
  }
  /** The arrangement as somebody is told it: the names, a hidden one in brackets. */
  const arranged = async (baseId: string, account: Account = admin): Promise<string[]> => {
    const found = await detail(baseId, account)
    const names = new Map((found.properties as Json[]).map((property) => [property.id as string, property.name as string]))
    return (found.rowLayout as Json[]).map(({ property, hidden }) => hidden ? `(${names.get(property as string)})` : names.get(property as string)!)
  }
  const save = (baseId: string, body: Json, account: Account = admin) => wiki.request('PATCH', `/api/bases/${baseId}`, account.token, body)
  return { wiki, admin, editor, watcher, base, detail, addProperty, arranged, save }
}

const entry = (property: string, hidden = false) => ({ property, hidden })

describe('the arrangement of the properties of a row', () => {
  test('is saved for everyone, takes in what is added later, and goes back to following the Base', async () => {
    const { wiki, admin, editor, base, detail, addProperty, arranged, save } = await setUp()
    const tasks = await base('docs/tasks')
    const state = await addProperty(tasks, 'State', 'status')
    const who = await addProperty(tasks, 'Who', 'person')
    const due = await addProperty(tasks, 'Due', 'date')
    expect(await arranged(tasks)).toEqual(['State', 'Who', 'Due'])

    expect((await save(tasks, { rowLayout: [entry(due), entry(state), entry(who, true)] }, editor)).status).toBe(200)
    expect(await arranged(tasks)).toEqual(['Due', 'State', '(Who)'])
    // The page of a row and a view are told the same.
    const row = (await wiki.must('POST', `/api/bases/${tasks}/rows`, admin.token, { title: 'Ship' })).row as Json
    const onPage = await wiki.must('GET', `/api/page/bases?path=${encodeURIComponent(row.path as string)}`, admin.token)
    expect(((onPage.row as Json).base as Json).rowLayout).toEqual([entry(due), entry(state), entry(who, true)])

    const note = await addProperty(tasks, 'Note', 'text')
    expect(await arranged(tasks)).toEqual(['Due', 'State', '(Who)', 'Note'])
    await wiki.must('DELETE', `/api/bases/${tasks}/properties/${state}?expectedVersion=${(await detail(tasks)).schemaVersion as number}`, admin.token)
    expect(await arranged(tasks)).toEqual(['Due', '(Who)', 'Note'])

    // What the Base says by itself is not stored: a later change of the order of its properties shows.
    expect((await save(tasks, { rowLayout: [entry(who), entry(due), entry(note)] })).status).toBe(200)
    await wiki.must('PATCH', `/api/bases/${tasks}/properties/${note}`, admin.token, { after: null, expectedVersion: (await detail(tasks)).schemaVersion })
    expect(await arranged(tasks)).toEqual(['Note', 'Who', 'Due'])
  }, TIMEOUT_MS)

  test('is not changed past a lock, without the right to edit, with a broken list, or over a change made meanwhile', async () => {
    const { wiki, admin, watcher, base, detail, addProperty, arranged, save } = await setUp()
    const tasks = await base('docs/tasks')
    const one = await addProperty(tasks, 'One', 'text')
    const two = await addProperty(tasks, 'Two', 'text')
    const before = (await detail(tasks)).rowLayout

    for (const rowLayout of [null, 'x', [{}], [entry('nothing')], [entry(one), entry(one)], [entry(one), entry(two), entry(one)], [{ property: one, hidden: 'yes' }], [{ property: 'title' }]]) {
      expect([rowLayout, (await save(tasks, { rowLayout })).status]).toEqual([rowLayout, 422])
    }
    await wiki.must('PUT', '/api/page/access', admin.token, { path: 'docs/tasks', scope: 'page', members: [{ subjectType: 'user', subjectId: watcher.id, role: 'viewer' }] })
    expect((await save(tasks, { rowLayout: [entry(two), entry(one)] }, watcher)).status).toBe(403)
    expect(await arranged(tasks, watcher)).toEqual(['One', 'Two'])

    await wiki.must('PATCH', `/api/bases/${tasks}`, admin.token, { locked: true })
    expect((await save(tasks, { rowLayout: [entry(two), entry(one)] })).status).toBe(409)
    expect(await arranged(tasks)).toEqual(['One', 'Two'])
    // Unlocked and arranged in one go.
    expect((await save(tasks, { locked: false, rowLayout: [entry(two), entry(one)], expectedRowLayout: before })).status).toBe(200)

    // Made from the old arrangement: refused, and nothing else of the request is done either.
    expect((await save(tasks, { rowLayout: [entry(one, true), entry(two)], expectedRowLayout: before, locked: true, name: 'Other' })).status).toBe(409)
    expect(await arranged(tasks)).toEqual(['Two', 'One'])
    expect(await detail(tasks)).toMatchObject({ locked: false, name: 'docs/tasks' })

    // Two at once from the same arrangement: one is told.
    const seen = (await detail(tasks)).rowLayout
    const both = await Promise.all([
      save(tasks, { rowLayout: [entry(one, true), entry(two)], expectedRowLayout: seen }),
      save(tasks, { rowLayout: [entry(two, true), entry(one)], expectedRowLayout: seen }),
    ])
    expect(both.map(({ status }) => status).sort()).toEqual([200, 409])

    await wiki.must('PATCH', `/api/bases/${tasks}`, admin.token, { lifecycle: 'archived' })
    expect((await save(tasks, { rowLayout: [] })).status).toBe(409)
  }, TIMEOUT_MS)

  test('neither names a property that is kept from somebody, nor lets them undo where it stands', async () => {
    const { wiki, admin, editor, base, detail, addProperty, arranged, save } = await setUp()
    const tasks = await base('docs/tasks')
    const secret = await base('docs/secret')
    const one = await addProperty(tasks, 'One', 'text')
    const hidden = await addProperty(tasks, 'Deals', 'relation', { relation: { base: secret } })
    const two = await addProperty(tasks, 'Two', 'text')
    await wiki.must('PUT', '/api/page/access', admin.token, { path: 'docs/secret', scope: 'page', members: [{ subjectType: 'user', subjectId: admin.id, role: 'full' }] })
    expect((await save(tasks, { rowLayout: [entry(one), entry(hidden, true), entry(two)] })).status).toBe(200)

    expect(await arranged(tasks, editor)).toEqual(['One', 'Two'])
    expect(JSON.stringify(await detail(tasks, editor))).not.toContain(hidden)
    expect((await save(tasks, { rowLayout: [entry(hidden), entry(one), entry(two)] }, editor)).status).toBe(422)
    const answer = await save(tasks, { rowLayout: [entry(two), entry(one)], expectedRowLayout: (await detail(tasks, editor)).rowLayout }, editor)
    expect(answer.status).toBe(200)
    expect(JSON.stringify(answer.body)).not.toContain(hidden)
    // It follows the one that it followed.
    expect(await arranged(tasks)).toEqual(['Two', 'One', '(Deals)'])
  }, TIMEOUT_MS)

  test('comes back with a backup, and stays where the file has none', async () => {
    const { wiki, admin, base, addProperty, arranged, save } = await setUp()
    const tasks = await base('docs/tasks')
    const one = await addProperty(tasks, 'One', 'text')
    const two = await addProperty(tasks, 'Two', 'text')
    await save(tasks, { rowLayout: [entry(two), entry(one, true)] })
    const backup = await wiki.must('GET', '/api/export/site', admin.token)
    const restore = async ({ pages, bases }: Json): Promise<void> => { await wiki.must('POST', '/api/import/site', admin.token, { pages, bases }) }

    await save(tasks, { rowLayout: [] })
    expect(await arranged(tasks)).toEqual(['One', 'Two'])
    await restore(backup)
    expect(await arranged(tasks)).toEqual(['Two', '(One)'])

    const without = (found: Json): Json => Object.fromEntries(Object.entries(found).filter(([key]) => key !== 'rowLayout'))
    const old = { ...backup, bases: (backup.bases as Json[]).map(without) }
    await save(tasks, { rowLayout: [entry(one), entry(two, true)] })
    await restore(old)
    expect(await arranged(tasks)).toEqual(['One', '(Two)'])
  }, TIMEOUT_MS)
})
