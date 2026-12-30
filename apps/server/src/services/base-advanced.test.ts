/**
 * The schema lock, templates, buttons, sub-items and dependencies, and the queries behind the calendar,
 * timeline and chart views.
 */
import { afterEach, expect, test } from 'bun:test'
import { type AppError, type BaseProperty, type Principal, type Result, type ViewConfig, dayOf } from '@kawaii-wiki/core'
import { value } from '../db/base-service-contract.ts'
import { createDb, type DB } from '../db/client.ts'
import { createServices } from '../db/services.ts'
import { closesLoop } from './base-loops.ts'
import type { BaseChange, BaseDetail, BaseRowView } from './bases.ts'

const editor: Principal = { id: 'editor', role: 'editor' }
const viewer: Principal = { id: 'viewer', role: 'viewer' }
const denied = (id: string, action: 'page:read' | 'page:update', pattern: string): Principal =>
  ({ id, role: 'editor', policy: { pageRules: [{ subjectType: 'user', subjectId: id, action, effect: 'deny', matcher: 'regex', pattern }] } })
/** Edits what they see, but no page with "secret" in its path exists for them. */
const outsider = denied('outsider', 'page:read', '/secret')
/** Reads everything, but cannot edit what has "locked" in its path. */
const limited = denied('limited', 'page:update', '/locked')

const opened: DB[] = []
afterEach(() => { for (const db of opened.splice(0)) db.$client.close() })

const failure = async (result: Promise<Result<unknown, AppError>>): Promise<string> => {
  const settled = await result
  return settled.ok ? 'ok' : `${settled.error.kind}: ${settled.error.message}`
}

const LOCKED = 'conflict: This Base is locked; unlock it before you change its properties or views'

const setup = async () => {
  const db = createDb(':memory:')
  opened.push(db)
  const changes: BaseChange[] = []
  const services = createServices(db, { onBaseChange: (change) => { changes.push(change) } })
  const { bases, pages } = services
  const page = async (path: string): Promise<void> => {
    value(await pages.create({ path, title: path, content: '', status: 'verified' }, editor))
  }
  const base = async (path: string, properties: { name: string; type: string; config?: unknown }[] = []): Promise<BaseDetail> => {
    await page(path)
    return value(await bases.create(editor, { page: path, properties }))
  }
  const tasks = await base('tasks', [
    { name: 'Notes', type: 'text' }, { name: 'Done', type: 'checkbox' }, { name: 'Who', type: 'person' },
    { name: 'Due', type: 'date' }, { name: 'End', type: 'date' }, { name: 'Attachment', type: 'file' },
  ])

  const detail = async (baseId: string, principal: Principal = editor): Promise<BaseDetail> => value(await bases.get(principal, baseId))
  const id = async (baseId: string, name: string): Promise<string> => (await detail(baseId)).properties.find((item) => item.name === name)!.id
  const create = async (baseId: string, name: string, type: string, config?: unknown, principal: Principal = editor) =>
    bases.addProperty(principal, baseId, { name, type, config, expectedVersion: (await detail(baseId)).schemaVersion })
  const property = async (baseId: string, name: string, type: string, config?: unknown): Promise<BaseProperty> =>
    value(await create(baseId, name, type, config)).property
  const byName = async (baseId: string, values: Record<string, unknown>): Promise<Record<string, unknown>> =>
    Object.fromEntries(await Promise.all(Object.entries(values).map(async ([name, cell]) => [await id(baseId, name), cell] as const)))
  const add = async (baseId: string, title: string, values: Record<string, unknown> = {}, template?: string | null): Promise<BaseRowView> =>
    value(await bases.addRow(editor, baseId, { title, values: await byName(baseId, values), ...(template === undefined ? {} : { template }) })).row
  /** The values of a row by the names of the properties, as a principal reads them. */
  const read = async (baseId: string, rowId: string, principal: Principal = editor): Promise<Record<string, unknown>> => {
    const { row } = value(await bases.row(principal, baseId, rowId))
    const names = new Map((await detail(baseId)).properties.map((item) => [item.id, item.name]))
    return Object.fromEntries(Object.entries(row.values).map(([key, cell]) => [names.get(key) ?? key, cell]))
  }
  const set = async (baseId: string, rowId: string, values: Record<string, unknown>, principal: Principal = editor) =>
    bases.updateRow(principal, baseId, rowId, { values: await byName(baseId, values) })
  const titles = async (baseId: string, principal: Principal = editor): Promise<string[]> =>
    value(await bases.query(principal, baseId, {})).rows.map(({ title }) => title)

  return { db, services, bases, pages, changes, page, base, tasks, detail, id, create, property, byName, add, read, set, titles }
}

test('a locked Base keeps its properties and shared views, also through the API', async () => {
  const { bases, pages, base, tasks, detail, id, create, add, set, page } = await setup()
  const row = await add(tasks.id, 'Build')
  const view = tasks.views[0]!
  const other = await base('projects')

  expect(await failure(bases.update(viewer, tasks.id, { locked: true }))).toStartWith('forbidden')
  expect(value(await bases.update(editor, tasks.id, { locked: true })).locked).toBe(true)

  const version = (await detail(tasks.id)).schemaVersion
  const notes = await id(tasks.id, 'Notes')
  expect(await failure(create(tasks.id, 'Extra', 'text'))).toBe(LOCKED)
  expect(await failure(bases.updateProperty(editor, tasks.id, notes, { name: 'Memo', expectedVersion: version }))).toBe(LOCKED)
  expect(await failure(bases.removeProperty(editor, tasks.id, notes, version))).toBe(LOCKED)
  expect(await failure(bases.addView(editor, tasks.id, { name: 'More' }))).toBe(LOCKED)
  expect(await failure(bases.updateView(editor, view.id, { name: 'Renamed', expectedVersion: view.version }))).toBe(LOCKED)
  expect(await failure(bases.removeView(editor, view.id))).toBe(LOCKED)
  expect(await failure(bases.update(editor, tasks.id, { name: 'Renamed' }))).toBe(LOCKED)
  expect(await failure(bases.remove({ id: 'admin', role: 'admin' }, tasks.id))).toBe(LOCKED)
  // A two-way relation would put a property into it.
  expect(await failure(create(other.id, 'Tasks', 'relation', { relation: { base: tasks.id, twoWay: true } })))
    .toBe('conflict: The other Base is locked; unlock it to make a two-way relation with it')
  expect(await failure(create(other.id, 'Tasks', 'relation', { relation: { base: tasks.id } }))).toBe('ok')
  // Nor is one that is there taken apart from the other side, which would change a property of it.
  value(await bases.update(editor, tasks.id, { locked: false }))
  const both = value(await create(other.id, 'Both', 'relation', { relation: { base: tasks.id, twoWay: true } })).property
  value(await bases.update(editor, tasks.id, { locked: true }))
  expect(await failure(bases.removeProperty(editor, other.id, both.id, (await detail(other.id)).schemaVersion)))
    .toBe('conflict: The other Base is locked; unlock it to remove this relation')

  // Rows stay as open as before, and a view in the text of a page is that page's own.
  expect(await failure(set(tasks.id, row.id, { Notes: 'soon' }))).toBe('ok')
  await page('notes')
  const embedded = value(await bases.addView(editor, tasks.id, { name: 'Here', page: 'notes' }))
  expect(await failure(bases.updateView(editor, embedded.id, { name: 'Here too', expectedVersion: embedded.version }))).toBe('ok')
  expect(await pages.findAny('notes')).toBeTruthy()

  expect(await failure(bases.update(editor, tasks.id, { lifecycle: 'archived' }))).toBe('ok')
  expect(await failure(bases.update(editor, tasks.id, { lifecycle: 'active' }))).toBe('ok')
  expect(await failure(bases.update(editor, tasks.id, { locked: false, name: 'Jobs' }))).toBe('ok')
  expect(await failure(create(tasks.id, 'Extra', 'text'))).toBe('ok')
})

test('a change that is refused does not unlock a Base or change its default', async () => {
  const { bases, tasks, detail, changes } = await setup()
  const { template } = value(await bases.saveTemplate(editor, tasks.id, null, { name: 'Weekly' }))
  value(await bases.update(editor, tasks.id, { locked: true }))
  const said = changes.length
  expect(await failure(bases.update(editor, tasks.id, { locked: false, name: ' ', defaultTemplate: template.id }))).toStartWith('validation')
  expect(await detail(tasks.id)).toMatchObject({ locked: true, defaultTemplate: null })
  expect(changes).toHaveLength(said)
})

test('a check of an import into a locked Base says which options it cannot add', async () => {
  const { bases, tasks, property, id, read } = await setup()
  const kind = await property(tasks.id, 'Kind', 'select', { options: [{ id: 'task', name: 'Task', color: 'blue' }] })
  value(await bases.update(editor, tasks.id, { locked: true }))
  const file = { columns: ['title', kind.id], rows: [['Fix', 'Bug'], ['Do', 'Task']] }
  const check = value(await bases.importCsv(editor, tasks.id, { ...file, dryRun: true }))
  expect(check).toMatchObject({ created: 2, newOptions: [[], []], problems: [{ row: 1, column: 1, text: 'Bug', message: '"Kind" needs one of its options' }] })
  // Nothing that the check promised is missing afterwards: the rows are made, without the value that cannot be.
  const imported = value(await bases.importCsv(editor, tasks.id, file))
  expect(imported).toMatchObject({ created: 2, problemCount: 1 })
  expect(await Promise.all(imported.pages.map(async (page) => Object.keys(await read(tasks.id, page.id))))).toEqual([[], ['Kind']])
  expect(await id(tasks.id, 'Kind')).toBe(kind.id)
})

test('new rows start from a template, and what is given to them comes first', async () => {
  const { bases, tasks, detail, id, byName, add, read, changes } = await setup()
  const values = await byName(tasks.id, { Notes: 'From the template', Done: true })
  const { template } = value(await bases.saveTemplate(editor, tasks.id, null, { name: 'Weekly', title: 'Weekly review', content: '## Agenda', values }))
  expect(changes.at(-1)).toMatchObject({ action: 'base.template.create', data: { name: 'Weekly' } })

  // Not yet the default: a row names it to start from it.
  expect(await read(tasks.id, (await add(tasks.id, 'Plain')).id)).toEqual({})
  const named = await add(tasks.id, '', { Notes: 'Mine' }, template.id)
  expect(named.title).toBe('Weekly review')
  expect(await read(tasks.id, named.id)).toEqual({ Notes: 'Mine', Done: true })

  expect(value(await bases.update(editor, tasks.id, { defaultTemplate: template.id })).defaultTemplate).toBe(template.id)
  expect((await detail(tasks.id, viewer)).defaultTemplate).toBeNull()
  const usual = value(await bases.addRow(editor, tasks.id, { title: 'Next' }))
  expect(usual.page.content).toBe('## Agenda')
  expect(await read(tasks.id, usual.row.id)).toEqual({ Notes: 'From the template', Done: true })
  expect(await read(tasks.id, (await add(tasks.id, 'Blank', {}, null)).id)).toEqual({})

  expect(await failure(bases.addRow(editor, tasks.id, { title: 'x', template: 'gone' }))).toStartWith('not_found')
  expect(await failure(bases.saveTemplate(editor, tasks.id, null, { name: 'Files', values: { [await id(tasks.id, 'Attachment')]: [] } })))
    .toBe('validation: A template cannot hold a value of "Attachment"')
  expect(await failure(bases.templates(viewer, tasks.id))).toStartWith('forbidden')

  value(await bases.removeTemplate(editor, tasks.id, template.id))
  expect((await detail(tasks.id)).defaultTemplate).toBeNull()
  expect(value(await bases.templates(editor, tasks.id)).templates).toEqual([])
})

test('a template shows and gives only what the one who uses it may see, and keeps the rest', async () => {
  const { bases, base, tasks, id, property, byName, add, read } = await setup()
  const parts = await base('parts')
  const link = await property(tasks.id, 'Parts', 'relation', { relation: { base: parts.id } })
  const open = await add(parts.id, 'Open part')
  const hidden = await add(parts.id, 'Secret part')
  const { template } = value(await bases.saveTemplate(editor, tasks.id, null, { name: 'With parts', values: { [link.id]: [open.id, hidden.id] } }))

  const seen = value(await bases.templates(outsider, tasks.id))
  expect(seen.templates[0]!.values).toEqual({ [link.id]: [open.id] })
  expect(JSON.stringify(seen)).not.toContain(hidden.id)

  const row = value(await bases.addRow(outsider, tasks.id, { title: 'Made by outsider', template: template.id })).row
  expect(await read(tasks.id, row.id)).toEqual({ Parts: [open.id] })

  // Saving what was shown does not take away what was not.
  value(await bases.saveTemplate(outsider, tasks.id, template.id, { values: await byName(tasks.id, { Notes: 'changed' }) }))
  expect(value(await bases.templates(editor, tasks.id)).templates[0]!.values).toEqual({ [await id(tasks.id, 'Notes')]: 'changed', [link.id]: [hidden.id] })
})

test('a button writes into its row and adds rows that link back to it', async () => {
  const { bases, base, tasks, id, property, add, read, changes } = await setup()
  const log = await base('log', [{ name: 'Note', type: 'text' }])
  const back = await property(log.id, 'Task', 'relation', { relation: { base: tasks.id } })
  const note = await id(log.id, 'Note')
  const { template } = value(await bases.saveTemplate(editor, log.id, null, { name: 'Entry', values: { [note]: 'Closed' } }))
  const button = await property(tasks.id, 'Close', 'button', {
    button: {
      actions: [
        { type: 'set', property: await id(tasks.id, 'Done'), value: true },
        { type: 'set', property: await id(tasks.id, 'Due'), token: 'today' },
        { type: 'add_row', base: log.id, template: template.id, title: 'Closing', link: back.id },
      ],
    },
  })
  const row = await add(tasks.id, 'Build')

  const pressed = value(await bases.pressButton(editor, tasks.id, row.id, button.id))
  expect(pressed.created).toHaveLength(1)
  expect(await read(tasks.id, row.id)).toEqual({ Done: true, Due: { start: dayOf(Date.now(), 'UTC') } })
  expect(await read(log.id, pressed.created[0]!.id)).toEqual({ Note: 'Closed', Task: [row.id] })
  expect(changes.map(({ action }) => action)).toContain('base.button.run')

  // A button holds nothing, so it is neither filtered by nor exported.
  expect(await failure(bases.query(editor, tasks.id, { filter: { property: button.id, operator: 'empty' } }))).toStartWith('validation')
  expect(value(await bases.exportCsv(editor, tasks.id, {})).csv).not.toContain('Close')
  expect(await failure(bases.updateRow(editor, tasks.id, row.id, { values: { [button.id]: 'x' } }))).toBe('validation: "Close" cannot be edited')
})

test('a button does nothing that the one who presses it may not do', async () => {
  const { bases, base, tasks, id, property, add, read, titles } = await setup()
  const log = await base('logs/locked')
  const hidden = await base('logs/secret')
  const done = { type: 'set', property: await id(tasks.id, 'Done'), value: true }
  const logged = await property(tasks.id, 'Log', 'button', { button: { actions: [done, { type: 'add_row', base: log.id }] } })
  const whispered = await property(tasks.id, 'Whisper', 'button', { button: { actions: [{ type: 'add_row', base: hidden.id }] } })
  const row = await add(tasks.id, 'Build')

  // Without the right to add rows there, nothing happens at all, not even the part that would be allowed.
  expect(await failure(bases.pressButton(limited, tasks.id, row.id, logged.id))).toStartWith('forbidden')
  expect(await read(tasks.id, row.id)).toEqual({})
  expect(await titles(log.id)).toEqual([])
  // A reader may not write into the row.
  expect(await failure(bases.pressButton(viewer, tasks.id, row.id, logged.id))).toStartWith('forbidden')
  // A button that leads where someone cannot look is not there for them.
  const shown = value(await bases.get(outsider, tasks.id)).properties.map(({ id: shownId }) => shownId)
  expect(shown).toContain(logged.id)
  expect(shown).not.toContain(whispered.id)
  expect(await failure(bases.pressButton(outsider, tasks.id, row.id, whispered.id))).toStartWith('not_found')
  expect(await failure(bases.pressButton(editor, tasks.id, row.id, whispered.id))).toBe('ok')

  // Whoever makes a button has to be able to see where it leads.
  const version = value(await bases.get(editor, tasks.id)).schemaVersion
  expect(await failure(bases.addProperty(outsider, tasks.id, {
    name: 'Guess', type: 'button', config: { button: { actions: [{ type: 'add_row', base: hidden.id }] } }, expectedVersion: version,
  }))).toBe('validation: The Base of a button action was not found')
  expect(await failure(bases.addProperty(editor, tasks.id, {
    name: 'Files', type: 'button', config: { button: { actions: [{ type: 'set', property: await id(tasks.id, 'Attachment'), value: [] }] } }, expectedVersion: version,
  }))).toBe('validation: A button can only set values that are typed or chosen')
})

test('sub-items and dependencies cannot lead back to where they start', async () => {
  const { bases, tasks, detail, property, add, read, set, create } = await setup()
  const parent = await property(tasks.id, 'Parent', 'relation', { relation: { base: tasks.id, twoWay: true, inverseName: 'Sub-items', role: 'subitems' } })
  await property(tasks.id, 'Waits for', 'relation', { relation: { base: tasks.id, twoWay: true, inverseName: 'Blocks', role: 'dependencies' } })
  expect(parent.config).toMatchObject({ multiple: false, relation: { role: 'subitems' } })
  expect((await detail(tasks.id)).properties.find(({ name }) => name === 'Sub-items')!.config.relation).toMatchObject({ role: 'subitems', inverseOf: parent.id })
  expect(await failure(create(tasks.id, 'Again', 'relation', { relation: { base: tasks.id, twoWay: true, role: 'subitems' } })))
    .toBe('validation: A Base has one relation for sub-items and one for dependencies')

  const a = await add(tasks.id, 'A')
  const b = await add(tasks.id, 'B', { Parent: [a.id] })
  const c = await add(tasks.id, 'C', { Parent: [b.id] })
  const SUBITEM = 'validation: A row cannot be a sub-item of itself or of its own sub-items'
  expect(await failure(set(tasks.id, a.id, { Parent: [a.id] }))).toBe(SUBITEM)
  expect(await failure(set(tasks.id, a.id, { Parent: [c.id] }))).toBe(SUBITEM)
  // From the other side too.
  expect(await failure(set(tasks.id, c.id, { 'Sub-items': [a.id] }))).toBe(SUBITEM)
  expect(await failure(bases.addRow(editor, tasks.id, {
    title: 'Ring', values: { [parent.id]: [c.id], [(await detail(tasks.id)).properties.find(({ name }) => name === 'Sub-items')!.id]: [a.id] },
  }))).toBe(SUBITEM)
  // A row can move to another parent.
  expect(await failure(set(tasks.id, c.id, { Parent: [a.id] }))).toBe('ok')

  expect(await failure(set(tasks.id, b.id, { 'Waits for': [c.id] }))).toBe('ok')
  expect(await failure(set(tasks.id, c.id, { 'Waits for': [a.id] }))).toBe('ok')
  expect(await failure(set(tasks.id, a.id, { 'Waits for': [b.id] }))).toBe('validation: A row cannot wait for itself, also not through others')

  // Releasing a row takes its links along and leaves the others where they are.
  value(await bases.releaseRow(editor, tasks.id, a.id))
  expect((await read(tasks.id, c.id)).Parent).toBeUndefined()
  expect((await read(tasks.id, b.id))['Waits for']).toEqual([c.id])
})

test('a loop through a row that someone cannot see does not tell them of it', async () => {
  const { tasks, property, add, set } = await setup()
  await property(tasks.id, 'Waits for', 'relation', { relation: { base: tasks.id, twoWay: true, role: 'dependencies' } })
  const a = await add(tasks.id, 'A')
  const hidden = await add(tasks.id, 'Secret', { 'Waits for': [a.id] })
  const b = await add(tasks.id, 'B', { 'Waits for': [hidden.id] })
  expect(await failure(set(tasks.id, a.id, { 'Waits for': [b.id] }, editor))).toStartWith('validation')
  expect(await failure(set(tasks.id, a.id, { 'Waits for': [b.id] }, outsider))).toBe('ok')
})

test('the loop check follows each link once and only counts what the write adds', () => {
  const link = (rowId: string, targetId: string) => ({ propertyId: 'p', rowId, targetId })
  const chain = Array.from({ length: 50_000 }, (_, index) => link(`r${index + 1}`, `r${index}`))
  const started = performance.now()
  expect(closesLoop([...chain, link('r0', 'r50000')], 'r0', [link('r0', 'r50000')])).toBe(true)
  expect(closesLoop([...chain, link('new', 'r50000')], 'new', [link('new', 'r50000')])).toBe(false)
  expect(performance.now() - started).toBeLessThan(2_000)
  // A loop that was there before does not stop another change.
  expect(closesLoop([link('a', 'b'), link('b', 'a'), link('a', 'c')], 'a', [link('a', 'c')])).toBe(false)
})

test('a calendar gets the rows that touch its days, and a chart counts them by month', async () => {
  const { bases, tasks, id, add } = await setup()
  const due = await id(tasks.id, 'Due')
  const end = await id(tasks.id, 'End')
  await add(tasks.id, 'Before', { Due: { start: '2026-11-02' } })
  await add(tasks.id, 'Spanning', { Due: { start: '2026-11-20' }, End: { start: '2027-01-05' } })
  await add(tasks.id, 'Inside', { Due: { start: '2026-12-10' } })
  await add(tasks.id, 'No date')

  const touching = async (range: unknown) => value(await bases.query(editor, tasks.id, { range })).rows.map(({ title }) => title)
  expect(await touching({ property: due, from: '2026-12-01', to: '2026-12-31' })).toEqual(['Inside'])
  expect(await touching({ property: due, end, from: '2026-12-01', to: '2026-12-31' })).toEqual(['Spanning', 'Inside'])
  // Also with a filter and a search, neither of which the range replaces.
  expect(value(await bases.query(editor, tasks.id, { range: { property: due, from: '2026-11-01', to: '2026-12-31' }, search: 'side' })).rows.map(({ title }) => title)).toEqual(['Inside'])
  expect(await failure(bases.query(editor, tasks.id, { range: { property: await id(tasks.id, 'Notes'), from: '2026-12-01', to: '2026-12-31' } })))
    .toBe('validation: The range of dates is malformed')

  const answer = value(await bases.query(editor, tasks.id, { groupBy: [due], groupDates: 'month', limit: 1 }))
  expect(answer.groups!.map(({ key, total }) => [key, total])).toEqual([['2026-11-01', 2], ['2026-12-01', 1], [null, 1]])
  const december = value(await bases.query(editor, tasks.id, { groupBy: [due], groupDates: 'month', group: ['2026-12-01'] }))
  expect(december.rows.map(({ title }) => title)).toEqual(['Inside'])
})

test('a view keeps the settings of its layout, also when someone saves it who sees less', async () => {
  const { bases, base, tasks, id, property } = await setup()
  const vault = await base('vault/secret')
  const hidden = await property(tasks.id, 'Vault', 'relation', { relation: { base: vault.id } })
  const due = await id(tasks.id, 'Due')
  const config: ViewConfig = { date: due, endDate: await id(tasks.id, 'End'), cover: await id(tasks.id, 'Attachment'), chart: 'line', groupDates: 'week', columns: [{ property: hidden.id, hidden: true }] }
  const view = value(await bases.addView(editor, tasks.id, { name: 'Plan', type: 'timeline', config }))
  const shown = value(await bases.view(outsider, view.id)).view.config
  expect(shown.columns).toBeUndefined()
  const saved = value(await bases.updateView(outsider, view.id, { config: shown, expectedVersion: view.version }))
  expect(saved.config).toMatchObject({ date: due, chart: 'line', groupDates: 'week' })
  expect(value(await bases.view(editor, view.id)).view.config).toEqual(config)
  expect(await failure(bases.addView(editor, tasks.id, { name: 'Bad', type: 'calendar', config: { date: await id(tasks.id, 'Notes') } })))
    .toBe('validation: The view names a property that it cannot use')
  for (const type of ['list', 'gallery', 'calendar', 'timeline', 'chart']) expect(await failure(bases.addView(editor, tasks.id, { name: type, type }))).toBe('ok')
})

test('a backup carries the lock and the templates, and a restore stays within the rights of whoever makes it', async () => {
  const { services, bases, pages, tasks, id, byName, add } = await setup()
  const values = await byName(tasks.id, { Notes: 'Kept' })
  const { template } = value(await bases.saveTemplate(editor, tasks.id, null, { name: 'Weekly', values }))
  value(await bases.update(editor, tasks.id, { locked: true, defaultTemplate: template.id }))
  await add(tasks.id, 'Build')

  const home = (await pages.findAny('tasks'))!
  const rows = value(await bases.query(editor, tasks.id, {})).rows
  const carried = [home, ...await Promise.all(rows.map(async ({ path }) => (await pages.findAny(path))!))]
  const pathOf = (pageId: string) => carried.find((item) => item.id === pageId)?.path
  const [backup] = await services.baseBackup.export(editor, carried)
  expect(backup).toMatchObject({ locked: true, defaultTemplate: template.id, templates: [{ name: 'Weekly', values }] })
  // Who cannot add rows gets no templates.
  expect((await services.baseBackup.export(viewer, carried))[0]!.templates).toEqual([])

  expect(await failure(services.baseBackup.restore(editor, backup!, pathOf))).toBe('conflict: This Base is locked; unlock it before you restore it')
  value(await bases.update(editor, tasks.id, { locked: false }))
  value(await bases.saveTemplate(editor, tasks.id, null, { name: 'Later' }))
  value(await bases.saveTemplate(editor, tasks.id, template.id, { name: 'Changed', values: {} }))

  value(await services.baseBackup.restore(editor, backup!, pathOf))
  const restored = value(await bases.templates(editor, tasks.id)).templates
  expect(restored.map(({ name }) => name)).toEqual(['Weekly', 'Later'])
  expect(restored[0]!.values).toEqual({ [await id(tasks.id, 'Notes')]: 'Kept' })
  expect(value(await bases.get(editor, tasks.id))).toMatchObject({ locked: true, defaultTemplate: template.id })

  // A backup from before there were templates leaves what is there.
  const { templates: _, locked: __, defaultTemplate: ___, ...old } = backup!
  value(await bases.update(editor, tasks.id, { locked: false }))
  value(await services.baseBackup.restore(editor, old, pathOf))
  expect(value(await bases.templates(editor, tasks.id)).templates).toHaveLength(2)
  expect(value(await bases.get(editor, tasks.id)).defaultTemplate).toBe(template.id)
})
