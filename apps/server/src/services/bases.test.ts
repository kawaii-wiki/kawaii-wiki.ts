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

test('a preview counts the cells of hidden rows without telling whose they are', async () => {
  const { bases, base, id, add } = await withBase(['text'])
  await add('One', { [id('text')]: 'abc' })
  await add('Hidden', { [id('text')]: 'secret text' })
  const preview = value(await bases.updateProperty(restricted('page:read', 'tasks/hidden'), base.id, id('text'), { type: 'number', expectedVersion: 1, dryRun: true }))
  expect(preview.lost).toBe(2)
  expect(preview.failures.map(({ title }) => title)).toEqual(['One'])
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
