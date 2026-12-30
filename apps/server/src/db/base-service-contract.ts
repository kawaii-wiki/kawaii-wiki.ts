/**
 * What a Base answers must not depend on the database. Every driver's service test runs this,
 * with the same rows and the same expected results.
 */
import { expect } from 'bun:test'
import type { AppError, Principal, Result } from '@kawaii-wiki/core'
import type { BaseQueryInput, BaseRowView } from '../services/bases.ts'
import type { Services } from '../services/index.ts'

export const value = <T>(result: Result<T, AppError>): T => {
  if (!result.ok) throw new Error(`${result.error.kind}: ${result.error.message}`)
  return result.value
}

const editor: Principal = { id: 'fish-editor', role: 'editor' }
/** Reads everything except the rows whose path has "secret" in it. */
const reader: Principal = {
  id: 'fish-reader', role: 'viewer',
  policy: { pageRules: [{ subjectType: 'user', subjectId: 'fish-reader', action: 'page:read', effect: 'deny', matcher: 'regex', pattern: '/secret' }] },
}

export const checkBases = async (services: Services): Promise<void> => {
  const { bases, pages } = services
  value(await pages.create({ path: 'fish', title: 'Fish', content: 'All of them', status: 'verified' }, editor))
  let base = value(await bases.create(editor, {
    page: 'fish', viewName: 'All',
    properties: [
      { name: 'Size', type: 'number' },
      { name: 'Water', type: 'select', config: { options: [{ id: 'sea', name: 'Sea', color: 'blue' }, { id: 'river', name: 'River', color: 'green' }, { id: 'lake', name: 'Lake' }] } },
      { name: 'Seen', type: 'date' },
      { name: 'Caught', type: 'checkbox' },
      { name: 'Note', type: 'text' },
    ],
  }))
  const id = (name: string): string => base.properties.find((property) => property.name === name)!.id
  const add = async (title: string, values: Record<string, unknown>): Promise<BaseRowView> =>
    value(await bases.addRow(editor, base.id, { title, values: Object.fromEntries(Object.entries(values).map(([name, cell]) => [id(name), cell])) })).row

  const carp = await add('Carp', { Size: 40, Water: 'river', Seen: '2026-03-01', Note: 'ｶﾞラス' })
  await add('鯛', { Size: 70.1, Water: 'sea', Caught: true, Note: 'apple' })
  await add('Eel', { Size: 0.2, Water: 'river', Seen: { start: '2026-02-28T23:30', timeZone: 'America/New_York' }, Note: 'Äpfel' })
  await add('Secret koi', { Size: 1000, Water: 'lake', Caught: true })
  await add('Trout', { Note: 'Zebra' })
  await add('Carp', { Size: 40 })
  expect(carp).toMatchObject({ path: 'fish/carp', title: 'Carp', status: 'verified', version: 1, createdBy: editor.id, canEdit: true })

  // A row is a page: it has a text, a history, and the rules of its own path.
  expect(value(await pages.getByPath('fish/carp')).id).toBe(carp.id)
  expect(value(await pages.history('fish/carp-2'))).toHaveLength(1)

  const ask = async (query: BaseQueryInput, principal: Principal = reader) => value(await bases.query(principal, base.id, { timeZone: 'Asia/Tokyo', ...query }))
  const titles = (rows: readonly BaseRowView[]): string[] => rows.map(({ title }) => title)
  const find = async (query: BaseQueryInput, principal?: Principal): Promise<string[]> => titles((await ask(query, principal)).rows)

  // In the order the rows were added, and without those the reader may not see.
  expect(await find({})).toEqual(['Carp', '鯛', 'Eel', 'Trout', 'Carp'])
  expect(await ask({ count: true })).toMatchObject({ total: 5, cursor: null })
  expect(await ask({ count: true }, editor)).toMatchObject({ total: 6 })

  // Case, width and accents, numbers, empty cells and time zones mean the same everywhere.
  expect(await find({ filter: { property: id('Note'), operator: 'contains', value: 'ガラス' } })).toEqual(['Carp'])
  expect(await find({ filter: { property: id('Note'), operator: 'starts_with', value: 'ZE' } })).toEqual(['Trout'])
  expect(await find({ sorts: [{ property: id('Note'), direction: 'asc' }] })).toEqual(['Eel', '鯛', 'Trout', 'Carp', 'Carp'])
  expect(await find({ sorts: [{ property: id('Size'), direction: 'desc' }] })).toEqual(['鯛', 'Carp', 'Carp', 'Eel', 'Trout'])
  expect(await find({ sorts: [{ property: id('Water'), direction: 'asc' }, { property: id('Size'), direction: 'asc' }] })).toEqual(['鯛', 'Eel', 'Carp', 'Carp', 'Trout'])
  expect(await find({ filter: { property: id('Seen'), operator: 'is', value: '2026-03-01' } })).toEqual(['Carp', 'Eel'])
  expect(await find({ filter: { property: id('Seen'), operator: 'is', value: '2026-03-01' }, timeZone: 'America/New_York' })).toEqual(['Carp'])
  expect(await find({ filter: { or: [{ property: id('Caught'), operator: 'is', value: true }, { and: [{ property: id('Size'), operator: 'lt', value: 1 }, { property: 'title', operator: 'is_not', value: 'carp' }] }] } })).toEqual(['鯛', 'Eel'])
  expect(await find({ search: 'secret' })).toEqual([])

  // Totals and groups cover what the reader sees, and nothing else.
  const totals = async (principal: Principal) => (await ask({ aggregates: [
    { property: id('Size'), function: 'sum' }, { property: id('Size'), function: 'max' }, { property: id('Caught'), function: 'checked' }, { property: id('Water'), function: 'count_empty' },
  ] }, principal)).aggregates.map((item) => item.value)
  expect(await totals(reader)).toEqual([150.3, 70.1, 1, 2])
  expect(await totals(editor)).toEqual([1150.3, 1000, 2, 2])
  const groups = async (principal: Principal) => (await ask({ groupBy: [id('Water'), id('Caught')], limit: 10 }, principal)).groups!
    .map(({ key, total, groups: inner }) => [key, total, ...inner!.map((group) => titles(group.rows).join('+'))])
  expect(await groups(reader)).toEqual([['sea', 1, '', '鯛'], ['river', 2, 'Carp+Eel', ''], ['lake', 0, '', ''], [null, 2, 'Trout+Carp', '']])
  expect((await groups(editor))[2]).toEqual(['lake', 1, '', 'Secret koi'])

  // Page by page, every row comes exactly once, also where the sort order does not tell rows apart.
  for (const sorts of [undefined, [], [{ property: 'title', direction: 'desc' }], [{ property: id('Caught'), direction: 'asc' }]]) {
    const all = (await ask({ sorts, limit: 50 })).rows.map((row) => row.id)
    const collected: string[] = []
    let cursor: string | null = null
    do {
      const answer = await ask({ sorts, limit: 2, cursor })
      collected.push(...answer.rows.map((row) => row.id))
      cursor = answer.cursor
    } while (cursor)
    expect(collected).toEqual(all)
    expect(new Set(collected).size).toBe(5)
  }
  const first = await ask({ groupBy: [id('Water')], group: ['river'], limit: 1 })
  expect(titles(first.rows)).toEqual(['Carp'])
  expect(await find({ groupBy: [id('Water')], group: ['river'], limit: 1, cursor: first.cursor })).toEqual(['Eel'])

  // Moving a row changes its place for everyone, cells or not.
  value(await bases.updateRow(editor, base.id, carp.id, { after: (await ask({ search: 'trout' })).rows[0]!.id }))
  expect(await find({})).toEqual(['鯛', 'Eel', 'Trout', 'Carp', 'Carp'])
  value(await bases.updateRow(editor, base.id, carp.id, { after: null }))
  expect(await find({})).toEqual(['Carp', '鯛', 'Eel', 'Trout', 'Carp'])

  // Changing a type is tried out first, says what would be lost, and happens as a whole.
  const plan = (dryRun: boolean, acceptLoss = false) =>
    bases.updateProperty(editor, base.id, id('Note'), { type: 'number', expectedVersion: base.schemaVersion, dryRun, acceptLoss })
  expect(value(await plan(true))).toMatchObject({ lost: 4, property: { type: 'number' } })
  expect(value(await bases.get(editor, base.id))).toEqual(base)
  expect(await plan(false)).toMatchObject({ ok: false, error: { kind: 'conflict' } })
  const renamed = value(await bases.updateProperty(editor, base.id, id('Water'), { type: 'text', name: 'Where', expectedVersion: base.schemaVersion }))
  expect(renamed).toMatchObject({ lost: 0, property: { name: 'Where', type: 'text' } })
  base = renamed.base
  expect((await ask({ search: 'eel' })).rows[0]!.values[id('Where')]).toBe('River')
  base = value(await bases.removeProperty(editor, base.id, id('Note'), base.schemaVersion))
  expect(base.schemaVersion).toBe(3)

  // The trash takes a row out of sight, and restoring the page brings it back with its values.
  value(await pages.remove('fish/eel', editor))
  expect(await ask({ count: true })).toMatchObject({ total: 4 })
  value(await pages.restore('fish/eel', editor))
  expect((await ask({ search: 'eel' })).rows[0]!.values).toEqual({ [id('Size')]: 0.2, [id('Where')]: 'River', [id('Seen')]: { start: '2026-02-28T23:30', timeZone: 'America/New_York' } })

  await checkRelations(services, base.id, id('Size'))
}

/** Relations, formulas and rollups follow the same rules over every database. */
const checkRelations = async ({ bases, pages }: Services, fishBase: string, size: string): Promise<void> => {
  value(await pages.create({ path: 'anglers', title: 'Anglers', content: '', status: 'verified' }, editor))
  const anglers = value(await bases.create(editor, { page: 'anglers', properties: [] }))
  const create = async (name: string, type: string, config: unknown): Promise<string> => value(await bases.addProperty(editor, anglers.id, {
    name, type, config, expectedVersion: value(await bases.get(editor, anglers.id)).schemaVersion,
  })).property.id
  const caught = await create('Catch', 'relation', { relation: { base: fishBase, twoWay: true, inverseName: 'Angler' } })
  const total = await create('Total', 'rollup', { rollup: { relation: caught, target: size, function: 'sum' } })
  const twice = await create('Twice', 'formula', { formula: { expression: 'prop("Total") * 2' } })

  const fish = value(await bases.query(editor, fishBase, { limit: 50 })).rows
  const ids = fish.filter(({ title }) => ['鯛', 'Secret koi'].includes(title)).map((row) => row.id)
  const ana = value(await bases.addRow(editor, anglers.id, { title: 'Ana', values: { [caught]: ids } })).row
  const read = async (principal: Principal) => value(await bases.row(principal, anglers.id, ana.id)).row.values
  expect(await read(editor)).toMatchObject({ [total]: 1070.1, [twice]: 2140.2 })
  expect(await read(reader)).toEqual({ [caught]: ids.filter((item) => item !== fish.find(({ title }) => title === 'Secret koi')!.id), [total]: 70.1, [twice]: 140.2 })
  expect(value(await bases.query(reader, anglers.id, { filter: { property: twice, operator: 'gt', value: 1000 } })).rows).toEqual([])

  const side = value(await bases.get(editor, fishBase)).properties.find(({ name }) => name === 'Angler')!.id
  const linked = async () => value(await bases.query(reader, fishBase, { filter: { property: side, operator: 'contains', value: ana.id } })).rows.map(({ title }) => title)
  expect(await linked()).toEqual(['鯛'])
  // Without the property that stores them, the other side keeps the links.
  value(await bases.removeProperty(editor, anglers.id, caught, value(await bases.get(editor, anglers.id)).schemaVersion))
  expect(await linked()).toEqual(['鯛'])
  expect(value(await bases.row(editor, anglers.id, ana.id)).row.errors).toMatchObject({ [total]: 'missing_reference', [twice]: 'missing_reference' })
  value(await bases.remove({ id: 'admin', role: 'admin' }, anglers.id))
}
