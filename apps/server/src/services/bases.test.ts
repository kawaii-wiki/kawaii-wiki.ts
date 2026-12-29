import { afterEach, expect, test } from 'bun:test'
import type { AppError, Principal, Result } from '@kawaii-wiki/core'
import { checkBases, value } from '../db/base-service-contract.ts'
import { createDb, createLibsqlDb, type DB } from '../db/client.ts'
import { createServices } from '../db/services.ts'
import { createDatabaseRepositories } from '../db/repositories/index.ts'
import type { Services } from './index.ts'
import { type BaseChange, createBaseService } from './bases.ts'

const admin: Principal = { id: 'admin', role: 'admin' }
const editor: Principal = { id: 'editor', role: 'editor' }
const viewer: Principal = { id: 'viewer', role: 'viewer' }
const restricted = (action: 'page:read' | 'page:update', pattern: string): Principal => ({
  id: 'someone', role: 'editor', policy: { pageRules: [{ subjectType: 'user', subjectId: 'someone', action, effect: 'deny', matcher: 'prefix', pattern }] },
})

const opened: DB[] = []
afterEach(() => { for (const db of opened.splice(0)) db.$client.close() })
const start = (db: DB = createDb(':memory:')): { db: DB; services: Services; changes: BaseChange[] } => {
  opened.push(db)
  const changes: BaseChange[] = []
  return { db, changes, services: createServices(db, { onBaseChange: (change) => { changes.push(change) } }) }
}
const kindOf = async (result: Promise<Result<unknown, AppError>>): Promise<string> => {
  const settled = await result
  return settled.ok ? 'ok' : settled.error.kind
}

/** A page "tasks" with a Base that has one property of each given type, called like the type. */
const withBase = async (types: readonly string[] = ['text', 'number']) => {
  const context = start()
  const { bases, pages } = context.services
  value(await pages.create({ path: 'tasks', title: 'Tasks', content: '', status: 'verified' }, editor))
  const base = value(await bases.create(editor, { page: 'tasks', properties: types.map((type) => ({ name: type, type })) }))
  const id = (name: string): string => base.properties.find((property) => property.name === name)!.id
  const add = async (title: string, values: Record<string, unknown> = {}) => value(await bases.addRow(editor, base.id, { title, values })).row
  return { ...context, bases, pages, base, id, add }
}

test('a Base answers the same on SQLite', () => checkBases(start().services))
test('a Base answers the same on libSQL', () => checkBases(start(createLibsqlDb({ driver: 'libsql', url: ':memory:', authToken: null, replicaPath: null })).services))

test('two people edit different cells of a row, and only the same cell is a conflict', async () => {
  const { bases, base, id, add } = await withBase()
  const row = await add('One', { [id('text')]: 'old' })
  const change = (name: string, cell: unknown, seen: string | null) =>
    bases.updateRow(editor, base.id, row.id, { values: { [id(name)]: cell }, expected: { [id(name)]: seen } })
  const results = await Promise.all([change('text', 'mine', 'old'), change('number', 5, null)])
  expect(results.map(({ ok }) => ok)).toEqual([true, true])
  expect(value(await bases.row(viewer, base.id, row.id)).row).toMatchObject({ version: 3, values: { [id('text')]: 'mine', [id('number')]: 5 } })
  expect(await kindOf(change('text', 'late', 'old'))).toBe('conflict')
  expect(await kindOf(bases.updateRow(editor, base.id, row.id, { values: {}, expectedVersion: 1 }))).toBe('conflict')
  // Writing what is there already changes nothing.
  expect(value(await change('text', ' mine ', 'mine')).row.version).toBe(3)
})

test('the Base follows its page, and a row follows its own', async () => {
  const { bases, pages, base, id, add, changes } = await withBase()
  const row = await add('One', { [id('number')]: 1 })
  const all = (principal: Principal | null) => bases.query(principal, base.id, { count: true })

  expect(await kindOf(all(null))).toBe('ok')
  expect(await kindOf(all(restricted('page:read', 'tasks')))).toBe('not_found')
  expect(await kindOf(bases.view(restricted('page:read', 'tasks'), base.views[0]!.id))).toBe('not_found')
  expect(value(await bases.list(restricted('page:read', 'tasks')))).toEqual([])
  expect(value(await all(restricted('page:read', 'tasks/one')))).toMatchObject({ total: 0, rows: [] })
  expect(await kindOf(bases.row(restricted('page:read', 'tasks/one'), base.id, row.id))).toBe('not_found')
  expect(await bases.canSee(restricted('page:read', 'tasks/one'), base.id)).toBe(true)
  expect(await bases.canSee(restricted('page:read', 'tasks/one'), base.id, row.id)).toBe(false)

  // Whoever cannot edit is told so by the server, whatever the interface offers.
  const { schemaVersion: expectedVersion } = base
  const refused = [
    bases.update(viewer, base.id, { name: 'x' }), bases.remove(viewer, base.id), bases.people(viewer, base.id, ''),
    bases.addProperty(viewer, base.id, { name: 'x', type: 'text', expectedVersion }),
    bases.updateProperty(viewer, base.id, id('text'), { name: 'x', expectedVersion }),
    bases.removeProperty(viewer, base.id, id('text'), expectedVersion),
    bases.addView(viewer, base.id, { name: 'x' }), bases.updateView(viewer, base.views[0]!.id, { name: 'x', expectedVersion: 1 }), bases.removeView(viewer, base.views[0]!.id),
    bases.addRow(viewer, base.id, { title: 'x' }), bases.updateRow(viewer, base.id, row.id, { values: { [id('number')]: 2 } }),
    bases.releaseRow(viewer, base.id, row.id), bases.adoptPage(viewer, base.id, 'tasks/one'), bases.create(viewer, { page: 'tasks' }),
    bases.updateRow(restricted('page:update', 'tasks/one'), base.id, row.id, { values: { [id('number')]: 2 } }),
  ]
  expect(new Set(await Promise.all(refused.map(kindOf)))).toEqual(new Set(['forbidden']))
  expect(changes.map(({ action }) => action)).toEqual(['base.create', 'base.row.create'])

  // Someone may edit a row without being allowed to change the Base.
  const rowEditor: Principal = { id: 'someone', role: 'editor', policy: { pageRules: [{ subjectType: 'user', subjectId: 'someone', action: 'page:update', effect: 'deny', matcher: 'exact', pattern: 'tasks' }] } }
  expect(value(await bases.updateRow(rowEditor, base.id, row.id, { values: { [id('number')]: 2 } })).row.values[id('number')]).toBe(2)
  expect(await kindOf(bases.addRow(rowEditor, base.id, { title: 'x' }))).toBe('forbidden')

  // A page in the trash takes its Base out of sight.
  value(await pages.remove('tasks', editor))
  expect(await kindOf(all(admin))).toBe('not_found')
  value(await pages.restore('tasks', editor))
  expect(value(await all(viewer)).total).toBe(1)
})

test('references keep their id, and lose their name when what they lead to is gone or hidden', async () => {
  const { services, bases, pages, base, id, add } = await withBase(['person', 'page', 'file'])
  const ana = value(await services.users.create({ email: 'ana@example.com', name: 'Ana', password: 'password', role: 'editor' }))
  const guide = value(await pages.create({ path: 'guide', title: 'Guide', content: '', status: 'verified' }, editor))
  const map = value(await services.assets.record({ filename: 'map.png', storageName: 'map.png', mime: 'image/png', size: 1, authorId: editor.id }, editor))
  const row = await add('One', { [id('person')]: [ana.id], [id('page')]: [guide.id], [id('file')]: [map.id] })
  const look = async (principal: Principal = viewer) => value(await bases.query(principal, base.id, {}))

  const before = await look()
  expect(before.references).toMatchObject({
    users: { [ana.id]: { name: 'Ana' } }, pages: { [guide.id]: { path: 'guide', title: 'Guide' } }, files: { [map.id]: { name: 'map.png' } },
  })
  expect(JSON.stringify(before.references)).not.toContain('ana@example.com')
  expect((await look(restricted('page:read', 'guide'))).references.pages).toEqual({})

  value(await pages.remove('guide', editor))
  value(await services.assets.remove(map.id, editor))
  const after = await look()
  expect(after.rows[0]!.values).toEqual(before.rows[0]!.values)
  expect(after.references).toMatchObject({ pages: {}, files: {} })
  // What is there already may stay. Something new has to exist.
  const set = (name: string, cell: unknown) => bases.updateRow(editor, base.id, row.id, { values: { [id(name)]: cell } })
  const other = value(await pages.create({ path: 'other', title: 'Other', content: '' }, editor))
  expect(value(await set('page', [guide.id, other.id])).row.values[id('page')]).toEqual([guide.id, other.id])
  for (const name of ['person', 'page', 'file']) expect(await kindOf(set(name, ['nothing']))).toBe('validation')
  value(await pages.restore('guide', editor))
  expect((await look()).references.pages).toHaveProperty(guide.id)
})

test('options are told apart by id: a new name keeps the cells, a removed option empties them', async () => {
  const { bases, base, id, add } = await withBase(['multi_select'])
  const property = id('multi_select')
  const change = async (names: readonly string[], more: { acceptLoss?: boolean; dryRun?: boolean } = {}) => {
    const { schemaVersion } = value(await bases.get(editor, base.id))
    return await bases.updateProperty(editor, base.id, property, { config: { options: names.map((name, index) => ({ id: `o${index}`, name })) }, expectedVersion: schemaVersion, ...more })
  }
  value(await change(['Red', 'Blue']))
  const row = await add('One', { [property]: ['o0', 'o1'] })
  await add('Two', { [property]: ['o1'] })
  value(await change(['Crimson', 'Blue']))
  expect(value(await change(['Crimson'], { dryRun: true }))).toMatchObject({
    lost: 2, failures: [{ title: 'One', text: 'Crimson, Blue' }, { title: 'Two', text: 'Blue' }],
  })
  expect(await kindOf(change(['Crimson']))).toBe('conflict')
  value(await change(['Crimson'], { acceptLoss: true }))
  expect(value(await bases.row(viewer, base.id, row.id)).row.values).toEqual({ [property]: ['o0'] })
  expect(value(await bases.query(viewer, base.id, { filter: { property, operator: 'empty' } })).rows.map(({ title }) => title)).toEqual(['Two'])
})

test('a preview shows nothing of hidden rows, and a change that would lose or show their values is refused', async () => {
  const { bases, base, id, add } = await withBase(['text', 'number'])
  await add('One', { [id('text')]: 'abc', [id('number')]: 1 })
  await add('Hidden', { [id('text')]: 'secret text', [id('number')]: 2 })
  const someone = restricted('page:read', 'tasks/hidden')
  const change = (property: string, type: string, dryRun: boolean) =>
    bases.updateProperty(someone, base.id, id(property), { type, expectedVersion: 1, dryRun, acceptLoss: true })
  // To a number, "secret text" would be lost; to options, it would become the name of one.
  for (const type of ['number', 'select']) {
    expect(await kindOf(change('text', type, true))).toBe('conflict')
    expect(await kindOf(change('text', type, false))).toBe('conflict')
  }
  // What keeps every value of the hidden row is converted with the rest.
  expect(value(await change('number', 'text', true))).toMatchObject({ lost: 0, failures: [] })
  value(await change('number', 'text', false))
  expect(value(await bases.query(admin, base.id, {})).rows.map(({ values }) => values[id('number')])).toEqual(['1', '2'])
  // Someone who sees every row is shown what would be lost.
  const preview = value(await bases.updateProperty(admin, base.id, id('text'), { type: 'number', expectedVersion: 2, dryRun: true }))
  expect(preview.failures.map(({ title }) => title)).toEqual(['One', 'Hidden'])
})

test('text becomes people and pages by their names, and what names nothing is listed', async () => {
  const { bases, pages, base, id, add } = await withBase(['text'])
  value(await pages.create({ path: 'guide', title: 'The guide', content: '', status: 'verified' }, editor))
  await add('One', { [id('text')]: 'The guide' })
  await add('Two', { [id('text')]: 'guide, nothing' })
  const change = value(await bases.updateProperty(editor, base.id, id('text'), { type: 'page', expectedVersion: 1, acceptLoss: true }))
  expect(change.lost).toBe(1)
  expect(value(await bases.query(editor, base.id, {})).rows.map(({ values }) => values[id('text')]))
    .toEqual([[value(await pages.getByPath('guide')).id], undefined])
})

test('a cell edited while its property is converted is converted as it says then', async () => {
  const { bases, base, id, add } = await withBase(['text'])
  const row = await add('One', { [id('text')]: '1' })
  const [changed, edited] = await Promise.all([
    bases.updateProperty(editor, base.id, id('text'), { type: 'number', expectedVersion: 1, acceptLoss: true }),
    bases.updateRow(editor, base.id, row.id, { values: { [id('text')]: '2' } }),
  ])
  value(changed)
  // The edit is there, as a number, or it was refused; it is not silently gone.
  const now = value(await bases.row(editor, base.id, row.id)).row.values[id('text')]
  expect(now).toBe(edited.ok ? 2 : 1)
})

test('a row is put in front of another one', async () => {
  const { db, bases, base, add } = await withBase()
  const rows = [await add('A'), await add('B'), await add('C'), await add('D')]
  const titles = async () => value(await bases.query(viewer, base.id, {})).rows.map(({ title }) => title)
  const move = (row: number, before: number) => bases.updateRow(editor, base.id, rows[row]!.id, { before: rows[before]!.id })
  value(await move(3, 1))
  expect(await titles()).toEqual(['A', 'D', 'B', 'C'])
  value(await move(2, 0))
  expect(await titles()).toEqual(['C', 'A', 'D', 'B'])
  value(await move(2, 2))
  expect(await titles()).toEqual(['C', 'A', 'D', 'B'])
  // Rows that share a position are spread out to make room between them.
  db.$client.prepare('UPDATE base_rows SET position = ?').run('m')
  const [first, second, third] = value(await bases.query(viewer, base.id, {})).rows
  value(await bases.updateRow(editor, base.id, third!.id, { before: second!.id }))
  expect(await titles()).toEqual([first!.title, third!.title, second!.title, expect.any(String)])
  expect(await kindOf(bases.updateRow(editor, base.id, rows[0]!.id, { before: rows[1]!.id, after: null }))).toBe('validation')
})

test('new rows go behind all rows, also when positions have grown long', async () => {
  const { db, bases, pages, base, add } = await withBase()
  const rows = [await add('A'), await add('B')]
  const long = `z${'0'.repeat(110)}`
  rows.forEach((row, index) => db.$client.prepare('UPDATE base_rows SET position = ? WHERE page_id = ?').run(`${long}${index + 1}`, row.id))
  await add('C')
  value(await pages.create({ path: 'd', title: 'D', content: '', status: 'verified' }, editor))
  value(await bases.adoptPage(editor, base.id, 'd'))
  const after = value(await bases.query(viewer, base.id, {})).rows
  expect(after.map(({ title }) => title)).toEqual(['A', 'B', 'C', 'D'])
  expect(after.every(({ position }) => position.length < 10)).toBe(true)
})

test('a default that leads nowhere is left out, and rows of a planned page are planned with it', async () => {
  const { bases, pages, base } = await withBase(['text'])
  value(await pages.create({ path: 'target', title: 'Target', content: '', status: 'verified' }, editor))
  const target = value(await pages.getByPath('target')).id
  const changed = value(await bases.addProperty(editor, base.id, { name: 'about', type: 'page', config: { default: [target] }, expectedVersion: 1 }))
  value(await pages.remove('target', admin))
  const row = value(await bases.addRow(editor, base.id, { title: 'One' })).row
  expect(row.values[changed.property.id]).toBeUndefined()

  const publishAt = Date.now() + 86_400_000
  value(await pages.create({ path: 'soon', title: 'Soon', content: '', status: 'verified', publishAt }, editor))
  const planned = value(await bases.create(editor, { page: 'soon' }))
  value(await bases.addRow(editor, planned.id, { title: 'Early' }))
  expect(value(await pages.getByPath('soon/early')).publishAt).toBe(publishAt)
  expect(await kindOf(bases.query(null, planned.id, {}))).toBe('not_found')
})

test('a file in a cell is in use, and is named only to those who see a row with it', async () => {
  const { services, bases, base, id, add } = await withBase(['file'])
  const map = value(await services.assets.record({ filename: 'map.png', storageName: 'map.png', mime: 'image/png', size: 1, authorId: editor.id }, editor))
  await add('Hidden', { [id('file')]: [map.id] })
  expect(value(await services.assets.orphans(admin))).toEqual([])
  expect(await services.assets.accessPaths('map.png')).toEqual(['tasks/hidden'])
  const someone = restricted('page:read', 'tasks/hidden')
  expect(await services.assets.findVisible([map.id], someone)).toEqual([])
  expect(value(await services.assets.list(someone))).toEqual([])
  expect((await services.assets.findVisible([map.id], viewer)).map(({ filename }) => filename)).toEqual(['map.png'])
  expect(value(await bases.query(viewer, base.id, {})).references.files[map.id]).toMatchObject({ name: 'map.png' })
})

test('navigation leaves out only the rows of Bases that the reader can see', async () => {
  const { services, bases, pages, base, add } = await withBase()
  await add('One')
  value(await pages.create({ path: 'kept', title: 'Kept', content: '', status: 'verified' }, editor))
  value(await bases.adoptPage(editor, base.id, 'kept'))
  expect([...await services.bases.rowPages(viewer)].sort()).toEqual(['kept', 'tasks/one'])
  expect([...await services.bases.rowPages(restricted('page:read', 'tasks'))]).toEqual([])
  value(await pages.remove('tasks', admin))
  expect([...await services.bases.rowPages(viewer)]).toEqual([])
})

test('someone who edits only rows can choose people, and an archived Base keeps the views in texts as they are', async () => {
  const { bases, pages, base, add } = await withBase()
  await add('One')
  const rowEditor: Principal = { id: 'someone', role: 'editor', policy: { pageRules: [{ subjectType: 'user', subjectId: 'someone', action: 'page:update', effect: 'deny', matcher: 'exact', pattern: 'tasks' }] } }
  expect(await kindOf(bases.people(rowEditor, base.id, ''))).toBe('ok')
  expect(await kindOf(bases.people(viewer, base.id, ''))).toBe('forbidden')
  value(await pages.create({ path: 'notes', title: 'Notes', content: '', status: 'verified' }, editor))
  const embedded = value(await bases.addView(editor, base.id, { name: 'Here', page: 'notes' }))
  value(await bases.update(editor, base.id, { lifecycle: 'archived' }))
  expect(await kindOf(bases.updateView(editor, embedded.id, { name: 'x', expectedVersion: 1 }))).toBe('conflict')
  expect(await kindOf(bases.removeView(editor, embedded.id))).toBe('conflict')
  expect(await kindOf(bases.addView(editor, base.id, { name: 'x', page: 'notes' }))).toBe('conflict')
})

test('a grouped answer holds a bounded number of rows, and each group continues from what it shows', async () => {
  const { db, services, base, id, add } = await withBase(['checkbox'])
  for (let index = 0; index < 6; index += 1) await add(`Row ${index}`, { [id('checkbox')]: index < 3 })
  const small = createBaseService({
    repository: createDatabaseRepositories(db).bases, pages: services.pages, access: services.pageAccess, assets: services.assets,
    users: async () => [], timeZone: () => 'UTC', queryLimits: { groupedRows: 4 },
  })
  const groupBy = [id('checkbox')]
  const { groups } = value(await small.query(viewer, base.id, { groupBy }))
  expect(groups!.map(({ total, rows }) => [total, rows.length])).toEqual([[3, 2], [3, 2]])
  const rest = value(await small.query(viewer, base.id, { groupBy, group: [groups![0]!.key], cursor: groups![0]!.cursor }))
  expect(rest.rows).toHaveLength(1)
  // A cursor belongs to the filter it was made with.
  expect(await kindOf(small.query(viewer, base.id, { groupBy, group: [groups![0]!.key], cursor: groups![0]!.cursor, search: 'Row' }))).toBe('validation')
})

test('a date is the same value however its keys are ordered', async () => {
  const { bases, base, id, add } = await withBase(['date'])
  const row = await add('One', { [id('date')]: { start: '2026-03-01', end: '2026-03-02' } })
  const patch = bases.updateRow(editor, base.id, row.id, { values: { [id('date')]: '2026-04-01' }, expected: { [id('date')]: { end: '2026-03-02', start: '2026-03-01' } } })
  expect(await kindOf(patch)).toBe('ok')
})

test('views have settings of their own, also those in the text of another page', async () => {
  const { bases, pages, base, id, add } = await withBase()
  await add('Small', { [id('number')]: 1 })
  await add('Large', { [id('number')]: 9 })
  value(await pages.create({ path: 'report', title: 'Report', content: '' }, editor))
  const filter = { property: id('number'), operator: 'gt', value: 5 }
  const board = value(await bases.addView(editor, base.id, { name: 'Large ones', config: { filter, columns: [{ property: id('number'), width: 20 }] } }))
  const linked = value(await bases.addView(editor, base.id, { name: 'In the report', page: 'report', copyOf: board.id }))
  expect(linked).toMatchObject({ embedded: true, config: { filter, columns: [{ property: id('number'), width: 60 }] } })
  expect(value(await bases.get(viewer, base.id)).views.map(({ name }) => name)).toEqual(['Table', 'Large ones'])

  const titles = async (view: string) => value(await bases.query(viewer, base.id, { view })).rows.map(({ title }) => title)
  value(await bases.updateView(editor, linked.id, { config: {}, expectedVersion: 1 }))
  expect(await titles(linked.id)).toEqual(['Small', 'Large'])
  expect(await titles(board.id)).toEqual(['Large'])
  expect(await kindOf(bases.updateView(editor, linked.id, { name: 'Late', expectedVersion: 1 }))).toBe('conflict')

  // The view in the report belongs to the report's editors, even if they may only read the Base.
  const reporter = restricted('page:update', 'tasks')
  expect(await kindOf(bases.updateView(reporter, linked.id, { name: 'Report', expectedVersion: 2 }))).toBe('ok')
  expect(await kindOf(bases.updateView(reporter, board.id, { name: 'Report', expectedVersion: 1 }))).toBe('forbidden')

  // A view outlives the properties it names.
  const removed = value(await bases.removeProperty(editor, base.id, id('number'), 1))
  expect(removed.views[1]!.config).toEqual({})
  expect(await titles(board.id)).toEqual(['Small', 'Large'])
  expect(await kindOf(bases.query(viewer, base.id, { filter }))).toBe('validation')
  value(await bases.removeView(editor, board.id))
  expect(await kindOf(bases.removeView(editor, base.views[0]!.id))).toBe('conflict')
})

test('rows are created from titles in any language, without two pages at one path', async () => {
  const { bases, base, id, add } = await withBase(['status', 'text'])
  const created = await Promise.all(['攻略 メモ', '攻略 メモ', '!!!', '!!!', 'a/b'].map((title) => add(title)))
  expect(created.map(({ path }) => path).sort()).toEqual(['tasks/a-b', 'tasks/row', 'tasks/row-2', 'tasks/攻略-メモ', 'tasks/攻略-メモ-2'].sort())
  const status = base.properties.find(({ name }) => name === 'status')!
  expect(created[0]!.values).toEqual({ [id('status')]: status.config.options![0]!.id })
  expect(await kindOf(bases.addRow(editor, base.id, { title: '', values: {} }))).toBe('validation')
  expect(await kindOf(bases.addRow(editor, base.id, { title: 'x', values: { gone: 1 } }))).toBe('validation')
  // Behind a certain row, many times over.
  for (let index = 0; index < 12; index += 1) value(await bases.addRow(editor, base.id, { title: `n${index}`, after: created[0]!.id }))
  const order = value(await bases.query(viewer, base.id, { limit: 50 })).rows.map(({ title }) => title)
  const start = order.indexOf('n11')
  expect(order.slice(start, start + 12)).toEqual(Array.from({ length: 12 }, (_, index) => `n${11 - index}`))
})

test('rows are spread out again when there is no room left between two of them', async () => {
  const { db, bases, base, add } = await withBase()
  const rows = [await add('A'), await add('B'), await add('C')]
  const crowded = [`a${'0'.repeat(120)}1`, `a${'0'.repeat(120)}2`, `a${'0'.repeat(120)}2`]
  rows.forEach((row, index) => db.$client.prepare('UPDATE base_rows SET position = ? WHERE page_id = ?').run(crowded[index]!, row.id))
  const before = value(await bases.query(viewer, base.id, {})).rows.map(({ title }) => title)
  value(await bases.addRow(editor, base.id, { title: 'New', after: rows[0]!.id }))
  const after = value(await bases.query(viewer, base.id, {})).rows
  expect(after.map(({ title }) => title)).toEqual([before[0]!, 'New', before[1]!, before[2]!])
  expect(after.every(({ position }) => position.length < 10)).toBe(true)
})

test('a page becomes a row, stops being one, and says what it has to do with Bases', async () => {
  const { bases, pages, base, id } = await withBase()
  value(await pages.create({ path: 'notes', title: 'Notes', content: 'kept', status: 'verified' }, editor))
  const { row } = value(await bases.adoptPage(editor, base.id, 'notes'))
  value(await bases.updateRow(editor, base.id, row.id, { values: { [id('text')]: 'x' } }))
  expect(await kindOf(bases.adoptPage(editor, base.id, 'notes'))).toBe('conflict')
  expect(await kindOf(bases.adoptPage(editor, base.id, 'tasks'))).toBe('validation')
  expect(value(await bases.ofPage(viewer, 'notes'))).toMatchObject({ bases: [], row: { base: { id: base.id }, row: { values: { [id('text')]: 'x' } } } })
  expect(value(await bases.ofPage(viewer, 'tasks'))).toMatchObject({ bases: [{ id: base.id, name: 'Tasks' }], row: null })
  expect(value(await bases.ofPage(restricted('page:read', 'tasks'), 'notes')).row).toBeNull()
  value(await bases.releaseRow(editor, base.id, row.id))
  expect(value(await bases.ofPage(viewer, 'notes')).row).toBeNull()
  expect(value(await pages.getByPath('notes')).content).toBe('kept')
})

test('an archived Base can be read and restored, and nothing else', async () => {
  const { bases, base, id, add } = await withBase()
  const row = await add('One')
  value(await bases.update(editor, base.id, { lifecycle: 'archived' }))
  expect(value(await bases.query(viewer, base.id, {})).rows).toMatchObject([{ canEdit: false }])
  expect(await kindOf(bases.updateRow(editor, base.id, row.id, { values: { [id('text')]: 'x' } }))).toBe('conflict')
  expect(await kindOf(bases.addRow(editor, base.id, { title: 'x' }))).toBe('conflict')
  expect(await kindOf(bases.update(editor, base.id, { name: 'x' }))).toBe('conflict')
  expect(value(await bases.update(editor, base.id, { lifecycle: 'active', name: 'Again' }))).toMatchObject({ name: 'Again', canEdit: true })
})

test('a type from a later version keeps its values and refuses edits', async () => {
  const { db, bases, base, id, add } = await withBase()
  const row = await add('One', { [id('text')]: 'x' })
  db.$client.prepare('UPDATE base_properties SET type = ?, config = ? WHERE id = ?').run('hologram', '{"depth":3}', id('text'))
  db.$client.prepare('UPDATE base_cells SET value = ?').run('{"angle":[1,2]}')
  const set = (name: string, cell: unknown) => bases.updateRow(editor, base.id, row.id, { values: { [id(name)]: cell } })
  expect(await kindOf(set('text', 'y'))).toBe('validation')
  expect(value(await set('number', 2)).row.values).toEqual({ [id('text')]: { angle: [1, 2] }, [id('number')]: 2 })
  expect(value(await bases.updateProperty(editor, base.id, id('text'), { name: 'Later', expectedVersion: 1 })).property)
    .toEqual({ id: id('text'), name: 'Later', type: 'hologram', config: { depth: 3 } } as never)
  expect(value(await bases.row(viewer, base.id, row.id)).row.values[id('text')]).toEqual({ angle: [1, 2] })
})

test('every change is reported with what was there before', async () => {
  const { bases, base, id, add, changes } = await withBase(['text'])
  const row = await add('One', { [id('text')]: 'old' })
  value(await bases.updateRow(editor, base.id, row.id, { values: { [id('text')]: 'new' } }))
  value(await bases.updateProperty(editor, base.id, id('text'), { name: 'Memo', expectedVersion: 1 }))
  value(await bases.addProperty(editor, base.id, { name: 'More', type: 'url', expectedVersion: 2, after: null }))
  value(await bases.removeProperty(editor, base.id, id('text'), 3))
  expect(await kindOf(bases.addProperty(editor, base.id, { name: 'Late', type: 'url', expectedVersion: 3 }))).toBe('conflict')
  value(await bases.remove(editor, base.id))
  expect(changes.map(({ action, data }) => [action, data?.before ?? null])).toEqual([
    ['base.create', null], ['base.row.create', null], ['base.row.update', { text: 'old' }],
    ['base.property.update', { name: 'text', type: 'text', config: {} }], ['base.property.create', null],
    ['base.property.delete', { name: 'Memo', type: 'text', config: {} }], ['base.delete', null],
  ])
  expect(changes[2]).toMatchObject({ actorId: 'editor', baseId: base.id, home: 'tasks', row: { id: row.id, path: 'tasks/one' }, data: { after: { text: 'new' } } })
})

test('malformed, foreign and expensive queries are refused', async () => {
  const { db, services, bases, base, id, add } = await withBase(['text', 'number', 'checkbox'])
  for (let index = 0; index < 6; index += 1) await add(`Row ${index}`)
  const sorts = [{ property: id('number'), direction: 'asc' }]
  const { cursor } = value(await bases.query(viewer, base.id, { sorts, limit: 2 }))
  const queries = [
    { filter: { property: 'gone', operator: 'is', value: 1 } }, { filter: 'x' }, { sorts: [{ property: 'gone' }] }, { groupBy: [id('text')] },
    { aggregates: [{ property: id('text'), function: 'sum' }] }, { cursor }, { cursor: 'x', sorts }, { timeZone: 'Mars/Base' }, { group: ['x'] },
  ]
  expect(new Set(await Promise.all(queries.map((query) => kindOf(bases.query(viewer, base.id, query)))))).toEqual(new Set(['validation']))
  const small = (queryLimits: { page: number; rows: number; groups: number; milliseconds: number }) => createBaseService({
    repository: createDatabaseRepositories(db).bases, pages: services.pages, access: services.pageAccess, assets: services.assets,
    users: async () => [], timeZone: () => 'UTC', queryLimits: queryLimits as never,
  })
  const limits = { page: 200, rows: 50, groups: 200, milliseconds: 5_000 }
  expect(await kindOf(small({ ...limits, milliseconds: -1 }).query(viewer, base.id, { sorts }))).toBe('validation')
  expect(value(await small({ ...limits, page: 3 }).query(viewer, base.id, { limit: 500 })).rows).toHaveLength(3)
  expect(value(await small({ ...limits, groups: 1 }).query(viewer, base.id, { groupBy: [id('checkbox')] }))).toMatchObject({ groups: [{ key: 'false', total: 6 }], moreGroups: 1 })
})
