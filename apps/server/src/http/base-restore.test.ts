/** What backups and buttons do to Bases when only a part of the work can be done. */
import { afterEach, describe, expect, test } from 'bun:test'
import { closeWikis, createWiki, type Account, type Json } from './mcp-test-support.ts'

const TIMEOUT_MS = 30_000
afterEach(closeWikis)

const setUp = async () => {
  const wiki = createWiki()
  const admin = await wiki.account('admin')
  const base = async (page: string, who = admin): Promise<string> => {
    await wiki.must('POST', '/api/pages', who.token, { path: page, title: page, content: '', status: 'verified' })
    return ((await wiki.must('POST', '/api/bases', who.token, { page })).base as Json).id as string
  }
  const detail = async (baseId: string, who = admin): Promise<Json> => (await wiki.must('GET', `/api/bases/${baseId}`, who.token)).base as Json
  const addProperty = async (baseId: string, name: string, type: string, config?: Json): Promise<string> => {
    await wiki.must('POST', `/api/bases/${baseId}/properties`, admin.token, { name, type, config, expectedVersion: (await detail(baseId)).schemaVersion })
    return ((await detail(baseId)).properties as Json[]).find((property) => property.name === name)!.id as string
  }
  const addRow = async (baseId: string, title: string): Promise<Json> =>
    (await wiki.must('POST', `/api/bases/${baseId}/rows`, admin.token, { title })).row as Json
  const valuesOf = async (baseId: string, row: Json): Promise<Json> =>
    ((await wiki.must('GET', `/api/bases/${baseId}/rows/${row.id as string}`, admin.token)).row as Json).values as Json
  /** A template that is the default of its Base. */
  const withDefault = async (baseId: string, who: Account = admin): Promise<string> => {
    const { template } = await wiki.must('POST', `/api/bases/${baseId}/templates`, who.token, { name: 'Weekly', content: '# Plan' }) as { template: Json }
    await wiki.must('PATCH', `/api/bases/${baseId}`, who.token, { defaultTemplate: template.id })
    return template.id as string
  }
  return { wiki, admin, base, detail, addProperty, addRow, valuesOf, withDefault }
}

describe('a restore of one space', () => {
  test('leaves a relation with a locked Base as it is, on both sides', async () => {
    const { wiki, admin, base, detail, addProperty, addRow, valuesOf } = await setUp()
    await wiki.must('POST', '/api/spaces', admin.token, { key: 'team', name: 'Team' })
    const a = await base('team/a')
    const b = await base('team/b')
    const x = await addRow(a, 'x')
    const y = await addRow(b, 'y')
    const old = await wiki.must('GET', '/api/spaces/team/export', admin.token)
    // After the backup, the two are linked, and then the other one is locked.
    const linked = await addProperty(a, 'Linked', 'relation', { relation: { base: b, twoWay: true, inverseName: 'Back' } })
    await wiki.must('PATCH', `/api/bases/${a}/rows/${x.id as string}`, admin.token, { values: { [linked]: [y.id] } })
    const back = ((await detail(b)).properties as Json[]).find((property) => property.name === 'Back')!.id as string
    await wiki.must('PATCH', `/api/bases/${b}`, admin.token, { locked: true })

    const answer = await wiki.must('POST', '/api/spaces/team/import', admin.token, { pages: old.pages, bases: old.bases })
    expect(answer.bases).toMatchObject([{ id: a, ok: true }, { id: b, ok: false, error: 'This Base is locked; unlock it before you restore it' }])
    expect(await valuesOf(a, x)).toEqual({ [linked]: [y.id] })
    expect(await valuesOf(b, y)).toEqual({ [back]: [x.id] })
  }, TIMEOUT_MS)

  test('keeps the default template that the file cannot speak of', async () => {
    const { wiki, admin, base, detail, withDefault } = await setUp()
    await wiki.must('POST', '/api/spaces', admin.token, { key: 'team', name: 'Team' })
    const tasks = await base('team/tasks')
    const template = await withDefault(tasks)
    await wiki.must('POST', '/api/admin/page-rules', admin.token, {
      subjectType: 'user', subjectId: admin.id, action: 'page:update', effect: 'deny', matcher: 'prefix', pattern: 'team/tasks',
    })
    const file = await wiki.must('GET', '/api/spaces/team/export', admin.token)
    const [entry] = file.bases as Json[]
    expect([entry!.templates, 'defaultTemplate' in entry!]).toEqual([[], false])

    const second = await wiki.account('second')
    await wiki.must('PUT', '/api/admin/users/role', admin.token, { userId: second.id, role: 'admin' })
    expect((await wiki.must('POST', '/api/spaces/team/import', second.token, { pages: file.pages, bases: file.bases })).bases).toMatchObject([{ ok: true }])
    expect((await detail(tasks, second)).defaultTemplate).toBe(template)
  }, TIMEOUT_MS)
})

describe('a backup of the whole site', () => {
  test('holds the templates of Bases that its maker may not edit', async () => {
    const { wiki, admin, base, detail, withDefault } = await setUp()
    await wiki.must('PUT', '/api/admin/settings', admin.token, { personalSpaces: true })
    const owner = await wiki.editor(admin, 'owner')
    const key = ((await wiki.must('POST', '/api/spaces/personal', owner.token, {})).space as Json).key as string
    await wiki.must('POST', '/api/spaces', admin.token, { key: 'old', name: 'Old' })
    const mine = await base(`${key}/diary`, owner)
    const past = await base('old/tasks')
    const templates = new Map([[`${key}/diary`, await withDefault(mine, owner)], ['old/tasks', await withDefault(past)]])
    await wiki.must('POST', '/api/spaces/old/archive', admin.token)

    const file = await wiki.must('GET', '/api/export/site?personalSpaces=include', admin.token)
    for (const [page, template] of templates) {
      const entry = (file.bases as Json[]).find((found) => found.page === page)!
      expect([page, entry.defaultTemplate, (entry.templates as Json[]).map(({ id }) => id)]).toEqual([page, template, [template]])
    }
    // Restored over itself, the default stays.
    await wiki.must('POST', '/api/import/site', admin.token, { pages: file.pages, bases: file.bases, spaces: file.spaces })
    expect((await detail(mine, owner)).defaultTemplate).toBe(templates.get(`${key}/diary`)!)
  }, TIMEOUT_MS)
})

describe('a button whose later action fails', () => {
  test('reports the rows that it made, and does not make them again for the same requestId', async () => {
    const { wiki, admin, base, addProperty, addRow } = await setUp()
    const editor = await wiki.editor(admin, 'editor')
    const tasks = await base('docs/tasks')
    const log = await base('docs/log')
    const add = (title: string): Json => ({ type: 'add_row', base: log, title })
    const twice = await addProperty(tasks, 'Twice', 'button', { button: { actions: [add('First'), add('Second')] } })
    const work = await addRow(tasks, 'Work')
    // The check before the first action cannot know of a rule for the path of one row.
    await wiki.must('POST', '/api/admin/page-rules', admin.token, {
      subjectType: 'user', subjectId: editor.id, action: 'page:create', effect: 'deny', matcher: 'prefix', pattern: 'docs/log/second',
    })

    const press = () => wiki.request('POST', `/api/bases/${tasks}/rows/${work.id as string}/buttons/${twice}`, editor.token, { requestId: 'once' })
    const titles = async (): Promise<unknown[]> => ((await wiki.must('POST', `/api/bases/${log}/query`, admin.token, {})).rows as Json[]).map(({ title }) => title)
    const before = wiki.events.length
    expect((await press()).status).toBe(403)
    expect(await titles()).toEqual(['First'])
    const logged = JSON.stringify(wiki.events.slice(before))
    expect([logged.includes('"page.create"'), logged.includes('"base.button.run"')]).toEqual([true, true])

    const again = await press()
    expect([again.status, (again.body.error as Json).message]).toEqual([409, 'The button is still running, or it stopped halfway; look at the rows before you press it again'])
    expect(await titles()).toEqual(['First'])
  }, TIMEOUT_MS)
})
