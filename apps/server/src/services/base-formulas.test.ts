/**
 * Relations, formulas and rollups. One rule holds everywhere: a reader learns
 * nothing about rows that they cannot see.
 */
import { afterEach, expect, setSystemTime, test } from 'bun:test'
import { type AppError, type BaseProperty, type Principal, type Result, bindFormula } from '@kawaii-wiki/core'
import { value } from '../db/base-service-contract.ts'
import { createDb, type DB } from '../db/client.ts'
import { createDatabaseRepositories } from '../db/repositories/index.ts'
import { createServices } from '../db/services.ts'
import { type ComputeLimits, createWorkGate } from './base-compute.ts'
import type { BackedUpBase } from './base-backup.ts'
import { type BaseChange, type BaseDetail, type BaseQueryInput, type BaseRowView, createBaseService } from './bases.ts'

const editor: Principal = { id: 'editor', role: 'editor' }
const admin: Principal = { id: 'admin', role: 'admin' }
const denied = (id: string, action: 'page:read' | 'page:update', pattern: string): Principal =>
  ({ id, role: 'editor', policy: { pageRules: [{ subjectType: 'user', subjectId: id, action, effect: 'deny', matcher: 'regex', pattern }] } })
/** Edits what they see, but no page with "secret" in its path exists for them. */
const outsider = denied('outsider', 'page:read', '/secret')
/** Reads everything, but cannot edit the tasks that are locked. */
const limited = denied('limited', 'page:update', '/locked')

const opened: DB[] = []
afterEach(() => { for (const db of opened.splice(0)) db.$client.close() })

const failure = async (result: Promise<Result<unknown, AppError>>): Promise<string> => {
  const settled = await result
  return settled.ok ? 'ok' : `${settled.error.kind}: ${settled.error.message}`
}

/**
 * "Projects" link to "tasks", both ways. Alpha has two tasks that everyone sees
 * and one secret one; Hidden has only a secret task; Empty has none.
 */
const setup = async () => {
  const db = createDb(':memory:')
  opened.push(db)
  const changes: BaseChange[] = []
  const services = createServices(db, { onBaseChange: (change) => { changes.push(change) } })
  const { bases, pages } = services
  for (const path of ['projects', 'tasks']) value(await pages.create({ path, title: path, content: '', status: 'verified' }, editor))
  const tasks = value(await bases.create(editor, { page: 'tasks', properties: [{ name: 'Hours', type: 'number' }, { name: 'Done', type: 'checkbox' }] }))
  const projects = value(await bases.create(editor, { page: 'projects', properties: [{ name: 'Budget', type: 'number' }] }))

  const detail = async (baseId: string): Promise<BaseDetail> => value(await bases.get(editor, baseId))
  const property = async (baseId: string, name: string): Promise<BaseProperty> => (await detail(baseId)).properties.find((item) => item.name === name)!
  const id = async (baseId: string, name: string): Promise<string> => (await property(baseId, name)).id
  const create = async (baseId: string, name: string, type: string, config: unknown) =>
    bases.addProperty(editor, baseId, { name, type, config, expectedVersion: (await detail(baseId)).schemaVersion })
  const change = async (baseId: string, name: string, patch: { name?: string; type?: string; config?: unknown; dryRun?: boolean }) =>
    bases.updateProperty(editor, baseId, await id(baseId, name), { ...patch, expectedVersion: (await detail(baseId)).schemaVersion })
  const removeProperty = async (baseId: string, name: string) =>
    value(await bases.removeProperty(editor, baseId, await id(baseId, name), (await detail(baseId)).schemaVersion))

  const link = value(await create(projects.id, 'Tasks', 'relation', { relation: { base: tasks.id, twoWay: true, inverseName: 'Project' } })).property
  value(await create(projects.id, 'Hours', 'rollup', { rollup: { relation: link.id, target: await id(tasks.id, 'Hours'), function: 'sum' } }))
  value(await create(projects.id, 'Count', 'rollup', { rollup: { relation: link.id, target: 'title', function: 'count' } }))
  value(await create(projects.id, 'Names', 'formula', { formula: { expression: 'join(prop("Tasks"), ", ")' } }))
  value(await create(projects.id, 'Average', 'formula', { formula: { expression: 'prop("Hours") / prop("Count")' } }))
  value(await create(projects.id, 'Over', 'formula', { formula: { expression: 'prop("Hours") > prop("Budget")' } }))

  /** A row of a Base, with values by the names of the properties. */
  const add = async (baseId: string, title: string, values: Record<string, unknown> = {}, principal: Principal = editor): Promise<BaseRowView> => {
    const byId = Object.fromEntries(await Promise.all(Object.entries(values).map(async ([name, cell]) => [await id(baseId, name), cell] as const)))
    return value(await bases.addRow(principal, baseId, { title, values: byId })).row
  }
  const taskOf = {
    build: await add(tasks.id, 'Build', { Hours: 10 }),
    test: await add(tasks.id, 'Test', { Hours: 20, Done: true }),
    secret: await add(tasks.id, 'Secret', { Hours: 100 }),
    second: await add(tasks.id, 'Secret two', { Hours: 1000 }),
  }
  const projectOf = {
    alpha: await add(projects.id, 'Alpha', { Budget: 50, Tasks: [taskOf.build.id, taskOf.test.id, taskOf.secret.id] }),
    hidden: await add(projects.id, 'Hidden', { Budget: 50, Tasks: [taskOf.second.id] }),
    empty: await add(projects.id, 'Empty', { Budget: 50 }),
  }

  /** A row as a principal reads it: values and errors by the names of the properties. */
  const read = async (baseId: string, rowId: string, principal: Principal = editor) => {
    const { row } = value(await bases.row(principal, baseId, rowId))
    const names = new Map((await detail(baseId)).properties.map((item) => [item.id, item.name]))
    const named = (record: Readonly<Record<string, unknown>>) => Object.fromEntries(Object.entries(record).map(([key, cell]) => [names.get(key) ?? key, cell]))
    return { values: named(row.values), errors: named(row.errors ?? {}) }
  }
  const titles = async (principal: Principal, query: BaseQueryInput): Promise<string[]> =>
    value(await bases.query(principal, projects.id, query)).rows.map(({ title }) => title)

  return { db, services, bases, pages, changes, tasks, projects, taskOf, projectOf, detail, property, id, create, change, removeProperty, add, read, titles }
}

test('relations, rollups and formulas are worked out from the rows the reader may see', async () => {
  const { bases, projects, tasks, taskOf, projectOf, read } = await setup()

  expect(await read(projects.id, projectOf.alpha.id)).toEqual({
    values: { Budget: 50, Tasks: [taskOf.build.id, taskOf.test.id, taskOf.secret.id], Hours: 130, Count: 3, Names: 'Build, Test, Secret', Average: 43.3333333333333, Over: true },
    errors: {},
  })
  expect(await read(projects.id, projectOf.alpha.id, outsider)).toEqual({
    values: { Budget: 50, Tasks: [taskOf.build.id, taskOf.test.id], Hours: 30, Count: 2, Names: 'Build, Test', Average: 15 },
    errors: {},
  })
  // The other side of the relation shows the same links.
  expect((await read(tasks.id, taskOf.build.id)).values).toMatchObject({ Project: [projectOf.alpha.id] })

  // Nothing in an answer names a hidden row, not even as something to look up.
  const answer = value(await bases.query(outsider, projects.id, { count: true }))
  expect(Object.keys(answer.references.pages).sort()).toEqual([taskOf.build.id, taskOf.test.id].sort())
  expect(JSON.stringify(answer)).not.toContain(taskOf.secret.id)
  expect(JSON.stringify(answer)).not.toContain('Secret')

  // Whoever cannot see the other Base sees no links into it at all.
  const without = denied('without', 'page:read', '^tasks')
  expect((await read(projects.id, projectOf.alpha.id, without)).values).toEqual({ Budget: 50, Count: 0 })
})

test('a row that links only to hidden rows looks like one that links to nothing', async () => {
  const { projects, projectOf, read, create } = await setup()
  value(await create(projects.id, 'Each', 'formula', { formula: { expression: 'prop("Budget") / prop("Count")' } }))
  const hidden = await read(projects.id, projectOf.hidden.id, outsider)
  const empty = await read(projects.id, projectOf.empty.id, outsider)
  expect(hidden).toEqual(empty)
  // A total of nothing is empty, and dividing by a count of nothing is the same mistake for both.
  expect(hidden).toEqual({ values: { Budget: 50, Count: 0 }, errors: { Each: 'divide_by_zero' } })
  expect((await read(projects.id, projectOf.hidden.id)).values).toMatchObject({ Hours: 1000, Count: 1, Names: 'Secret two', Over: true, Each: 50 })
})

test('filter, sort, groups, totals and CSV cover only what the reader can see', async () => {
  const { bases, projects, id, titles, taskOf, create } = await setup()
  const hours = await id(projects.id, 'Hours')
  const names = await id(projects.id, 'Names')
  const link = await id(projects.id, 'Tasks')
  const over = await id(projects.id, 'Over')

  const filter = { property: hours, operator: 'gt', value: 100 }
  expect(await titles(editor, { filter })).toEqual(['Alpha', 'Hidden'])
  expect(await titles(outsider, { filter })).toEqual([])
  for (const hidden of [
    { property: names, operator: 'contains', value: 'Secret' },
    { property: link, operator: 'contains', value: taskOf.secret.id },
  ]) {
    expect(await titles(outsider, { filter: hidden })).toEqual([])
    expect((await titles(editor, { filter: hidden })).length).toBeGreaterThan(0)
  }
  expect(await titles(outsider, { filter: { property: link, operator: 'empty' } })).toEqual(['Hidden', 'Empty'])

  expect(await titles(editor, { sorts: [{ property: hours, direction: 'desc' }] })).toEqual(['Hidden', 'Alpha', 'Empty'])
  expect(await titles(outsider, { sorts: [{ property: hours, direction: 'desc' }] })).toEqual(['Alpha', 'Hidden', 'Empty'])
  expect(await titles(outsider, { sorts: [{ property: link, direction: 'asc' }] })).toEqual(['Alpha', 'Hidden', 'Empty'])

  const total = async (principal: Principal) => value(await bases.query(principal, projects.id, { aggregates: [{ property: hours, function: 'sum' }] })).aggregates[0]!.value
  expect(await total(editor)).toBe(1130)
  expect(await total(outsider)).toBe(30)

  const groups = async (principal: Principal) => value(await bases.query(principal, projects.id, { groupBy: [over] })).groups!.map((group) => [group.key, group.total])
  expect(await groups(editor)).toEqual([['false', 1], ['true', 2]])
  expect(await groups(outsider)).toEqual([['false', 3], ['true', 0]])

  value(await create(projects.id, 'Each', 'formula', { formula: { expression: 'prop("Budget") / prop("Count")' } }))
  const csv = async (principal: Principal) => value(await bases.exportCsv(principal, projects.id, {})).csv
  expect(await csv(editor)).toContain('Secret')
  const seen = await csv(outsider)
  expect(seen).not.toContain('ecret')
  expect(seen.split('\r\n')[1]).toBe('Alpha,50,"tasks/build, tasks/test",30,2,"Build, Test",15,,25')
  // A cell without a value because of a mistake names the mistake.
  expect(seen.split('\r\n')[2]).toBe('Hidden,50,,,0,,,,#divide_by_zero')
})

test('a hidden row is named like one that does not exist, and links the editor cannot see are kept', async () => {
  const { bases, projects, tasks, taskOf, projectOf, id, read } = await setup()
  const link = await id(projects.id, 'Tasks')
  const set = (rowId: string, ids: readonly string[], principal: Principal = outsider, expected?: readonly string[]) =>
    bases.updateRow(principal, projects.id, rowId, { values: { [link]: ids }, ...(expected ? { expected: { [link]: expected } } : {}) })

  const unknown = await failure(set(projectOf.empty.id, [crypto.randomUUID()]))
  expect(unknown).toBe('validation: "Tasks" refers to something that does not exist')
  expect(await failure(set(projectOf.empty.id, [taskOf.secret.id]))).toBe(unknown)
  // A row of another Base is no task either.
  expect(await failure(set(projectOf.empty.id, [projectOf.alpha.id]))).toBe(unknown)

  // What the editor saw is compared with what the editor can see.
  value(await set(projectOf.alpha.id, [taskOf.test.id], outsider, [taskOf.test.id, taskOf.build.id]))
  expect((await read(projects.id, projectOf.alpha.id)).values.Tasks).toEqual([taskOf.test.id, taskOf.secret.id])
  expect((await read(tasks.id, taskOf.build.id)).values.Project).toBeUndefined()
  value(await set(projectOf.alpha.id, []))
  expect((await read(projects.id, projectOf.alpha.id)).values.Tasks).toEqual([taskOf.secret.id])
  // Leaving out what was hidden is not an edit, and does not remove it.
  value(await set(projectOf.hidden.id, []))
  expect((await read(projects.id, projectOf.hidden.id)).values.Tasks).toEqual([taskOf.second.id])
})

test('two-way relations are edited from either side, and need the right to edit the other rows', async () => {
  const { bases, projects, tasks, taskOf, projectOf, add, create, detail, id, read } = await setup()
  const side = await id(tasks.id, 'Project')
  value(await bases.updateRow(editor, tasks.id, taskOf.build.id, { values: { [side]: [projectOf.empty.id] } }))
  expect((await read(projects.id, projectOf.empty.id)).values).toMatchObject({ Tasks: [taskOf.build.id], Hours: 10 })
  expect((await read(projects.id, projectOf.alpha.id)).values.Tasks).toEqual([taskOf.test.id, taskOf.secret.id])

  const locked = await add(tasks.id, 'Locked', { Hours: 1 })
  const link = await id(projects.id, 'Tasks')
  expect(await failure(bases.updateRow(limited, projects.id, projectOf.empty.id, { values: { [link]: [locked.id] } }))).toStartWith('forbidden')
  // A one-way relation changes nothing about the other row, so reading it is enough.
  value(await create(projects.id, 'After', 'relation', { relation: { base: tasks.id }, multiple: false }))
  const after = await id(projects.id, 'After')
  value(await bases.updateRow(limited, projects.id, projectOf.empty.id, { values: { [after]: [locked.id] } }))
  expect((await detail(tasks.id)).properties.map(({ name }) => name)).toEqual(['Hours', 'Done', 'Project'])
  expect(await failure(bases.updateRow(editor, projects.id, projectOf.empty.id, { values: { [after]: [locked.id, taskOf.build.id] } }))).toStartWith('validation')

  // A Base that the editor cannot see is not one to link to.
  expect(await failure(bases.addProperty(denied('other', 'page:read', '^tasks'), projects.id, {
    name: 'Other', type: 'relation', config: { relation: { base: tasks.id } }, expectedVersion: (await detail(projects.id)).schemaVersion,
  }))).toBe('not_found: Base not found')
})

test('dependent values follow rows, properties, the trash and restoring', async () => {
  const { bases, pages, tasks, projects, taskOf, projectOf, id, read, removeProperty, detail } = await setup()
  const alpha = async () => (await read(projects.id, projectOf.alpha.id)).values
  const hours = await id(tasks.id, 'Hours')

  value(await bases.updateRow(editor, tasks.id, taskOf.build.id, { values: { [hours]: 15 } }))
  expect(await alpha()).toMatchObject({ Hours: 135, Average: 45 })

  value(await pages.remove('tasks/test', editor))
  expect(await alpha()).toMatchObject({ Hours: 115, Count: 2, Names: 'Build, Secret' })
  value(await pages.restore('tasks/test', editor))
  expect(await alpha()).toMatchObject({ Hours: 135, Count: 3 })

  // A row that is taken out of its Base takes its links along.
  value(await bases.releaseRow(editor, tasks.id, taskOf.secret.id))
  value(await bases.adoptPage(editor, tasks.id, 'tasks/secret'))
  expect(await alpha()).toMatchObject({ Hours: 35, Count: 2 })

  value(await pages.remove('tasks/test', editor))
  value(await pages.purge('tasks/test', admin))
  expect(await alpha()).toMatchObject({ Hours: 15, Count: 1 })

  // Renaming a property keeps the formulas that use it.
  value(await bases.updateProperty(editor, projects.id, await id(projects.id, 'Count'), { name: 'Number of tasks', expectedVersion: (await detail(projects.id)).schemaVersion }))
  expect(await alpha()).toMatchObject({ 'Number of tasks': 1, Average: 15 })

  await removeProperty(tasks.id, 'Hours')
  const missing = await read(projects.id, projectOf.alpha.id)
  expect(missing.errors).toEqual({ Hours: 'missing_reference', Average: 'missing_reference', Over: 'missing_reference' })

  // Without the side that stores the links, the other side takes over.
  await removeProperty(projects.id, 'Tasks')
  expect((await read(tasks.id, taskOf.build.id)).values.Project).toEqual([projectOf.alpha.id])
  expect((await detail(tasks.id)).properties.find(({ name }) => name === 'Project')!.config.relation).toEqual({ base: projects.id })
  expect((await read(projects.id, projectOf.alpha.id)).errors).toMatchObject({ 'Number of tasks': 'missing_reference' })
  await removeProperty(tasks.id, 'Project')
  expect((await read(tasks.id, taskOf.build.id)).values).toEqual({})
})

test('a mistake is an error of one cell, and a removed Base is a missing reference', async () => {
  const { bases, projects, tasks, projectOf, read, create } = await setup()
  value(await create(projects.id, 'Ratio', 'formula', { formula: { expression: 'if(prop("Count") > 0, prop("Budget") / (prop("Count") - 1), 0)' } }))
  const rows = value(await bases.query(editor, projects.id, {})).rows
  // Only the project with one task divides by zero, and only the branch that is taken is worked out.
  expect(rows.map((row) => Object.values(row.errors ?? {}))).toEqual([[], ['divide_by_zero'], []])

  value(await bases.remove(admin, tasks.id))
  expect(await read(projects.id, projectOf.alpha.id)).toMatchObject({
    errors: { Hours: 'missing_reference', Count: 'missing_reference', Average: 'missing_reference' },
  })
})

test('a formula or rollup that builds on itself or on too much is refused when it is saved', async () => {
  const { projects, tasks, id, create, change } = await setup()
  const formula = (expression: string) => ({ formula: { expression } })
  expect(await failure(create(projects.id, 'Self', 'formula', formula('prop("Self") + 1')))).toBe('validation: A formula or rollup cannot build on itself')
  expect(await failure(change(projects.id, 'Count', { config: { rollup: { relation: await id(projects.id, 'Tasks'), target: await id(tasks.id, 'Project'), function: 'count' } } })))
    .toBe('ok')

  // Across Bases too: the tasks read the projects, which read the tasks.
  value(await create(tasks.id, 'Of project', 'rollup', { rollup: { relation: await id(tasks.id, 'Project'), target: await id(projects.id, 'Hours'), function: 'sum' } }))
  value(await create(tasks.id, 'Twice', 'formula', formula('prop("Of project") * 2')))
  expect(await failure(change(projects.id, 'Hours', {
    config: { rollup: { relation: await id(projects.id, 'Tasks'), target: await id(tasks.id, 'Twice'), function: 'sum' } },
  }))).toBe('validation: A formula or rollup cannot build on itself')

  let previous = 'Budget'
  for (let level = 1; level <= 8; level += 1) {
    value(await create(projects.id, `Level ${level}`, 'formula', formula(`prop("${previous}") + 1`)))
    previous = `Level ${level}`
  }
  expect(await failure(create(projects.id, 'Level 9', 'formula', formula(`prop("${previous}") + 1`))))
    .toBe('validation: Formulas and rollups are built on one another too deeply')

  expect(await failure(create(projects.id, 'Broken', 'formula', formula('prop("Budget" +')))).toBe('validation: The formula cannot be read')
  expect(await failure(create(projects.id, 'Code', 'formula', formula('constructor("return 1")')))).toBe('validation: The formula uses a function that does not exist')
  expect(await failure(create(projects.id, 'Mixed', 'formula', formula('prop("Budget") - "a"')))).toBe('validation: The formula mixes values that do not go together')
  expect(await failure(create(projects.id, 'Gone', 'formula', formula('prop("Nothing")')))).toBe('validation: The formula refers to a property that does not exist')
})

test('computed types are not converted, and a preview of a change says nothing about rows', async () => {
  const { bases, projects, tasks, id, change, detail } = await setup()
  const version = (await detail(projects.id)).schemaVersion
  expect(await failure(change(projects.id, 'Hours', { type: 'number', dryRun: true }))).toBe('validation: "Hours" cannot be changed to this type')
  expect(await failure(change(projects.id, 'Budget', { type: 'relation', dryRun: true }))).toBe('validation: "Budget" cannot be changed to this type')
  expect(await failure(change(projects.id, 'Tasks', { type: 'text', dryRun: true }))).toBe('validation: "Tasks" cannot be changed to this type')

  const preview = value(await bases.updateProperty(outsider, projects.id, await id(projects.id, 'Over'), {
    config: { formula: { expression: 'prop("Hours") * 2' } }, expectedVersion: version, dryRun: true,
  }))
  expect(preview).toMatchObject({ lost: 0, failures: [], property: { config: { formula: { result: 'number' } } } })
  expect(JSON.stringify(preview.property)).not.toContain('ecret')
  expect((await detail(projects.id)).schemaVersion).toBe(version)
  expect((await detail(tasks.id)).schemaVersion).toBeGreaterThan(1)
})

test('the work of formulas is bounded, and a few queries compute at a time', async () => {
  const { db, services, projects, projectOf, id } = await setup()
  const repository = createDatabaseRepositories(db).bases
  const small = (computeLimits: ComputeLimits, queryLimits: { milliseconds?: number } = {}) => createBaseService({
    repository, pages: services.pages, access: services.pageAccess, assets: services.assets, users: async () => [], timeZone: () => 'UTC', computeLimits, queryLimits,
  })
  const hours = await id(projects.id, 'Hours')
  const sorted = { sorts: [{ property: hours, direction: 'asc' }] }

  for (const limits of [{ steps: 2 }, { links: 2 }]) {
    const bases = small(limits)
    // What a query orders or filters by has to be worked out for every row, or not at all.
    expect(await failure(bases.query(editor, projects.id, sorted))).toStartWith('validation: This Base is too large')
    expect(await failure(bases.exportCsv(editor, projects.id, {}))).toStartWith('validation: This Base is too large')
    // What is only shown says so in its cell, and the rest is there.
    const { rows } = value(await bases.query(editor, projects.id, {}))
    expect(rows.map(({ title }) => title)).toEqual(['Alpha', 'Hidden', 'Empty'])
    expect(Object.values(rows[0]!.errors!)).toContain('limit')
    expect(value(await bases.row(editor, projects.id, projectOf.alpha.id)).row.values).toMatchObject({ [await id(projects.id, 'Budget')]: 50 })
  }

  // A request that has run too long stops too.
  const slow = small({}, { milliseconds: -1 })
  expect(await failure(slow.query(editor, projects.id, sorted))).toStartWith('validation: This Base is too large')
  expect(await failure(slow.exportCsv(editor, projects.id, {}))).toStartWith('validation: This Base is too large')

  // The values of an export are worked out a second time, which has to end in time as well. The first links
  // that are read for them take an hour here.
  const late = createBaseService({
    repository: { ...repository, listLinks: async (...read) => { setSystemTime(new Date(Date.now() + 3_600_000)); return await repository.listLinks(...read) } },
    pages: services.pages, access: services.pageAccess, assets: services.assets, users: async () => [], timeZone: () => 'UTC', queryLimits: { milliseconds: 60_000 },
  })
  try {
    expect(await failure(late.exportCsv(editor, projects.id, {}))).toStartWith('validation: This Base is too large')
  } finally {
    setSystemTime()
  }

  const busy = small({ running: 1, waiting: 0 })
  const answers = await Promise.all([busy.query(editor, projects.id, sorted), busy.query(editor, projects.id, sorted)])
  expect(answers.map((answer) => answer.ok ? 'ok' : answer.error.kind).sort()).toEqual(['ok', 'rate_limited'])
  expect(value(await busy.query(editor, projects.id, sorted)).rows).toHaveLength(3)
})

test('the gate lets work wait its turn, and turns away what waits too long', async () => {
  const gate = createWorkGate({ running: 1, waiting: 1, milliseconds: 20 })
  let finish = (): void => undefined
  const first = gate(() => new Promise<string>((resolve) => { finish = () => resolve('first') }), () => 'busy')
  const second = gate(async () => 'second', () => 'busy')
  const third = gate(async () => 'third', () => 'busy')
  expect(await third).toBe('busy')
  expect(await second).toBe('busy')
  finish()
  expect(await first).toBe('first')
  expect(await gate(async () => 'next', () => 'busy')).toBe('next')
  await expect(gate(() => Promise.reject(new Error('broken')), () => 'busy')).rejects.toThrow('broken')
  expect(await gate(async () => 'after', () => 'busy')).toBe('after')
})

test('events name a row only to those who may see its page, and name the Bases that may have changed', async () => {
  const { bases, pages, changes, projects, tasks, taskOf, id } = await setup()
  expect(await bases.canSee(editor, tasks.id, taskOf.secret.id)).toBe(true)
  expect(await bases.canSee(outsider, tasks.id, taskOf.secret.id)).toBe(false)
  expect(await bases.canSee(outsider, tasks.id, taskOf.build.id)).toBe(true)
  // The same for a row of a related Base, which is how such an event arrives.
  expect(await bases.canSee(outsider, projects.id, taskOf.secret.id)).toBe(false)

  changes.length = 0
  value(await bases.updateRow(editor, tasks.id, taskOf.secret.id, { values: { [await id(tasks.id, 'Hours')]: 5 } }))
  expect(changes).toMatchObject([{ action: 'base.row.update', baseId: tasks.id, related: [projects.id], row: { id: taskOf.secret.id } }])
  changes.length = 0
  value(await bases.releaseRow(editor, tasks.id, taskOf.secret.id))
  expect(changes).toMatchObject([{ action: 'base.row.release', row: { id: taskOf.secret.id } }])
  expect(await bases.canSee(outsider, tasks.id, taskOf.secret.id)).toBe(false)
  value(await pages.remove('tasks/secret', editor))
  expect(await bases.canSee(outsider, tasks.id, taskOf.secret.id)).toBe(false)
})

test('a backup keeps links, formulas and rollups, and a restore brings them back', async () => {
  const { bases, pages, services, projects, tasks, taskOf, projectOf, read, id } = await setup()
  const before = await read(projects.id, projectOf.alpha.id)
  const all = await Promise.all(['projects', 'tasks', 'tasks/build', 'tasks/test', 'tasks/secret', 'tasks/secret-two', 'projects/alpha', 'projects/hidden', 'projects/empty']
    .map(async (path) => value(await pages.getByPath(path))))
  const backups = await services.baseBackup.export(admin, all)
  const projectsBackup = backups.find((backup) => backup.id === projects.id)!
  const link = await id(projects.id, 'Tasks')
  expect(projectsBackup.rows.find(({ page }) => page === 'projects/alpha')!.values[link]).toHaveLength(3)
  // Formulas and rollups are worked out again, so a backup has no value of theirs.
  expect(Object.keys(projectsBackup.rows.find(({ page }) => page === 'projects/alpha')!.values).sort())
    .toEqual([await id(projects.id, 'Budget'), link].sort())

  // Whoever exports, such as the manager of a space, takes along only the links to rows that they may see.
  const theirs = await services.baseBackup.export(outsider, all.filter(({ path }) => !path.includes('/secret')))
  expect(theirs.find((backup) => backup.id === projects.id)!.rows.find(({ page }) => page === 'projects/alpha')!.values[link]).toHaveLength(2)
  expect(JSON.stringify(theirs)).not.toContain(taskOf.secret.id)
  expect(JSON.stringify(theirs)).not.toContain(taskOf.second.id)

  value(await bases.updateRow(editor, projects.id, projectOf.alpha.id, { values: { [link]: [] } }))
  const restore = async () => {
    const paths = new Map(all.map((page) => [page.id, page.path]))
    for (const backup of backups) expect(value(await services.baseBackup.restore(admin, backup, (oldId) => paths.get(oldId)))).toMatchObject({ skippedValues: 0 })
  }
  await restore()
  expect(await read(projects.id, projectOf.alpha.id)).toEqual(before)

  // Restoring what such a manager took along leaves the links that it could not have.
  const paths = new Map(all.map((page) => [page.id, page.path]))
  value(await services.baseBackup.restore(outsider, theirs.find((backup) => backup.id === projects.id)!, (oldId) => paths.get(oldId)))
  expect(await read(projects.id, projectOf.alpha.id)).toEqual(before)
  expect((await read(projects.id, projectOf.hidden.id)).values.Tasks).toEqual([taskOf.second.id])
  expect((await read(tasks.id, taskOf.build.id)).values.Project).toEqual([projectOf.alpha.id])

  // A row that was added after the backup stays, with its links.
  const later = value(await bases.addRow(editor, projects.id, { title: 'Later', values: { [link]: [taskOf.build.id] } })).row
  await restore()
  expect((await read(projects.id, later.id)).values).toMatchObject({ Tasks: [taskOf.build.id], Hours: 10 })

  // A formula that builds on itself, as only a changed backup can bring, is an error and no loop.
  const names = await id(projects.id, 'Names')
  const damaged = {
    ...projectsBackup,
    properties: projectsBackup.properties.map((item) => item.id === names
      ? { ...item, config: { formula: { version: 1, expression: `prop("${names}")`, names: {}, result: 'text' } } }
      : item),
  }
  value(await services.baseBackup.restore(admin, damaged, () => undefined))
  expect((await read(projects.id, projectOf.alpha.id)).errors).toEqual({ Names: 'cycle' })
})

/** Every page of `setup`, as an export of the whole wiki carries them. */
const everyPage = async ({ pages }: Awaited<ReturnType<typeof setup>>) => await pages.allActive()

/** What `restore` is told about the pages of a file, and about the Bases that are restored together. */
const fileOf = (carried: readonly { readonly id: string; readonly path: string }[], restored: readonly BackedUpBase[] = []) => {
  const paths = new Map(carried.map(({ id, path }) => [id, path]))
  const known = new Set(paths.values())
  return [(oldId: string) => paths.get(oldId), { bases: restored, carries: (path: string) => known.has(path) }] as const
}

test('a backup names every link whose page it carries, and a restore takes away none that the file cannot tell of', async () => {
  const wiki = await setup()
  const { bases, services, projects, taskOf, projectOf, read, id } = wiki
  const all = await everyPage(wiki)
  const link = await id(projects.id, 'Tasks')
  const every = [taskOf.build.id, taskOf.test.id, taskOf.secret.id]
  const exported = async (carried: typeof all) => (await services.baseBackup.export(outsider, carried)).find((backup) => backup.id === projects.id)!
  const inFile = (backup: BackedUpBase) => backup.rows.find(({ page }) => page === 'projects/alpha')!.values[link]

  // The file has the page of the secret task, so it says of it what the wiki says.
  expect(inFile(await exported(all))).toEqual(expect.arrayContaining(every))

  // Without the page, the exporter does not name it. Whoever restores may see it, and keeps its link.
  const carried = all.filter(({ path }) => !path.includes('/secret'))
  const partial = await exported(carried)
  expect(inFile(partial)).toHaveLength(2)
  value(await services.baseBackup.restore(editor, partial, ...fileOf(carried, [partial])))
  expect((await read(projects.id, projectOf.alpha.id)).values.Tasks).toEqual(every)

  // About the pages that it does carry, the file has the say.
  value(await bases.updateRow(editor, projects.id, projectOf.alpha.id, { values: { [link]: [] } }))
  value(await services.baseBackup.restore(editor, partial, ...fileOf(carried, [partial])))
  expect((await read(projects.id, projectOf.alpha.id)).values.Tasks).toEqual([taskOf.build.id, taskOf.test.id])
})

test('restoring one side of a relation keeps the links that went over to it', async () => {
  const wiki = await setup()
  const { bases, services, projects, tasks, taskOf, projectOf, read, id, add, create, detail, removeProperty } = wiki
  const all = await everyPage(wiki)
  const backups = await services.baseBackup.export(admin, all)
  const [ofProjects, ofTasks] = [projects, tasks].map((base) => backups.find((backup) => backup.id === base.id)!)
  const config = async (baseId: string, name: string) => (await detail(baseId)).properties.find((item) => item.name === name)?.config.relation

  await removeProperty(projects.id, 'Tasks')
  value(await services.baseBackup.restore(admin, ofTasks!, ...fileOf(all, [ofTasks!])))
  expect(await config(tasks.id, 'Project')).toEqual({ base: projects.id })
  expect((await read(tasks.id, taskOf.build.id)).values.Project).toEqual([projectOf.alpha.id])

  // With both sides in the file, the relation is two-way again. A row that came later keeps its link.
  const fresh = value(await bases.addRow(editor, projects.id, { title: 'Fresh' })).row
  value(await bases.updateRow(editor, tasks.id, taskOf.build.id, { values: { [await id(tasks.id, 'Project')]: [projectOf.alpha.id, fresh.id] } }))
  for (const backup of [ofTasks!, ofProjects!]) value(await services.baseBackup.restore(admin, backup, ...fileOf(all, [ofProjects!, ofTasks!])))
  expect(await config(projects.id, 'Tasks')).toMatchObject({ base: tasks.id, inverse: expect.any(String) })
  expect(await config(tasks.id, 'Project')).toMatchObject({ base: projects.id, inverseOf: expect.any(String) })
  expect((await read(projects.id, projectOf.alpha.id)).values.Tasks).toEqual([taskOf.build.id, taskOf.test.id, taskOf.secret.id])
  expect((await read(tasks.id, taskOf.build.id)).values.Project).toEqual([projectOf.alpha.id, fresh.id])

  // A relation that the other Base holds a side of is not lost when the file does not know it.
  value(await create(projects.id, 'Blocks', 'relation', { relation: { base: tasks.id, twoWay: true, inverseName: 'Blocked by' } }))
  value(await bases.updateRow(editor, projects.id, projectOf.alpha.id, { values: { [await id(projects.id, 'Blocks')]: [taskOf.test.id] } }))
  value(await services.baseBackup.restore(admin, ofProjects!, ...fileOf(all, [ofProjects!])))
  expect((await read(tasks.id, taskOf.test.id)).values['Blocked by']).toEqual([projectOf.alpha.id])
  expect((await read(projects.id, projectOf.alpha.id)).values.Blocks).toEqual([taskOf.test.id])
  expect((await add(projects.id, 'After')).id).toBeString()
})

test('a restored setting does not reach into another Base through a relation that does not lead back', async () => {
  const wiki = await setup()
  const { bases, pages, services, tasks, id, detail } = wiki
  value(await pages.create({ path: 'mine', title: 'mine', content: '', status: 'verified' }, editor))
  const mine = value(await bases.create(editor, { page: 'mine' }))
  const all = await everyPage(wiki)
  const backup = (await services.baseBackup.export(editor, all)).find((found) => found.id === mine.id)!
  const theirs = await id(tasks.id, 'Project')
  const before = (await detail(tasks.id)).properties.find((item) => item.id === theirs)!.config

  for (const relation of [{ base: tasks.id, inverse: theirs }, { base: tasks.id, inverseOf: theirs }]) {
    const property = { id: crypto.randomUUID(), name: 'Crafted', type: 'relation', config: { relation } }
    value(await services.baseBackup.restore(editor, { ...backup, properties: [property] }, ...fileOf(all)))
    value(await bases.removeProperty(editor, mine.id, property.id, (await detail(mine.id)).schemaVersion))
    expect((await detail(tasks.id)).properties.find((item) => item.id === theirs)!.config).toEqual(before)
  }
})

test('a relation is named only to whoever can see the Base that it leads to', async () => {
  const wiki = await setup()
  const { bases, services, projects, tasks, removeProperty } = wiki
  /** Neither of them may see one of the two pages, or the rows below it. */
  const without = denied('without', 'page:read', '^tasks')
  const other = denied('other', 'page:read', '^projects')
  const names = async (principal: Principal, baseId: string) => value(await bases.get(principal, baseId)).properties.map(({ name }) => name)

  expect(await names(without, projects.id)).toEqual(['Budget', 'Hours', 'Count', 'Names', 'Average', 'Over'])
  expect(await names(other, tasks.id)).toEqual(['Hours', 'Done'])
  const told = JSON.stringify([
    value(await bases.get(without, projects.id)),
    value(await bases.query(without, projects.id, { count: true })),
    value(await bases.exportCsv(without, projects.id, {})),
    await services.baseBackup.export(without, (await everyPage(wiki)).filter(({ path }) => !path.startsWith('tasks'))),
  ])
  expect(told).not.toContain(tasks.id)
  expect(told).not.toContain('"Tasks"')
  expect(told).not.toContain('Tasks,')

  // The other side stays named after its Base when it takes the links over.
  await removeProperty(projects.id, 'Tasks')
  expect(await names(other, tasks.id)).toEqual(['Hours', 'Done'])
  expect(await names(editor, tasks.id)).toEqual(['Hours', 'Done', 'Project'])

  // A Base that is gone can be seen by nobody, and an administrator can take out what led there.
  value(await bases.remove(admin, projects.id))
  expect(await names(editor, tasks.id)).toEqual(['Hours', 'Done'])
  expect(await names(admin, tasks.id)).toEqual(['Hours', 'Done', 'Project'])
})

test('saving or copying a view keeps what it says about a relation that the saver is not shown', async () => {
  const wiki = await setup()
  const { bases, pages, projects, id, detail } = wiki
  const without = denied('without', 'page:read', '^tasks')
  const [tasks, budget] = [await id(projects.id, 'Tasks'), await id(projects.id, 'Budget')]
  const linked = { property: tasks, operator: 'not_empty' }
  const cheap = { property: budget, operator: 'lt', value: 80 }
  const rich = { property: budget, operator: 'gt', value: 80 }
  const stored = {
    filter: { and: [linked, cheap, { or: [{ property: tasks, operator: 'empty' }, rich] }] },
    sorts: [{ property: tasks, direction: 'asc' as const }, { property: budget, direction: 'desc' as const }],
    columns: [{ property: 'title' }, { property: tasks, width: 300 }, { property: budget, width: 120 }],
  }
  let view = (await detail(projects.id)).views[0]!
  const save = async (principal: Principal, config: unknown) => value(await bases.updateView(principal, view.id, { config, expectedVersion: view.version }))
  const shownTo = async (principal: Principal) => value(await bases.get(principal, projects.id)).views[0]!.config
  view = await save(editor, stored)

  const seen = await shownTo(without)
  expect(JSON.stringify(seen)).not.toContain(tasks)
  view = await save(without, seen)
  expect(await shownTo(editor)).toEqual(stored)

  const copy = value(await bases.addView(without, projects.id, { name: 'Copy', copyOf: view.id }))
  expect(JSON.stringify(copy)).not.toContain(tasks)
  expect(value(await bases.get(editor, projects.id)).views.find((item) => item.id === copy.id)!.config).toEqual(stored)

  // What the saver changes is changed, and the hidden conditions stay where they were.
  view = await save(without, { ...seen, filter: { and: [rich, { or: [rich] }] }, sorts: [{ property: 'title', direction: 'asc' }], columns: [{ property: budget, width: 90 }] })
  expect(await shownTo(editor)).toEqual({
    filter: { and: [rich, { or: [{ property: tasks, operator: 'empty' }, rich] }, linked] },
    sorts: [{ property: tasks, direction: 'asc' }, { property: 'title', direction: 'asc' }],
    columns: [{ property: tasks, width: 300 }, { property: budget, width: 90 }],
  })
  // Without any condition of their own, those on the hidden relation are all that is left.
  view = await save(without, {})
  expect((await shownTo(editor)).filter).toEqual({ and: [{ or: [{ property: tasks, operator: 'empty' }] }, linked] })

  // While the other Base is in the trash, nobody is shown the relation, and it stays as well.
  view = await save(admin, stored)
  value(await pages.remove('tasks', editor))
  view = await save(editor, await shownTo(editor))
  expect(JSON.parse(wiki.db.$client.query<{ config: string }, [string]>('select config from base_views where id = ?').get(view.id)!.config)).toEqual(stored)
})

test('a property gets its own place and name also next to a relation that the editor is not shown', async () => {
  const wiki = await setup()
  const { bases, tasks, id, detail } = wiki
  /** Sees the tasks, but not the projects that they belong to: "Project" of the tasks is kept from them. */
  const other = denied('other', 'page:read', '^projects')
  const hidden = await id(tasks.id, 'Project')
  const add = async (principal: Principal, name: string, more: { type?: string; after?: string; config?: unknown } = {}) =>
    bases.addProperty(principal, tasks.id, {
      name, type: more.type ?? 'text', config: more.config, ...(more.after ? { after: more.after } : {}),
      expectedVersion: value(await bases.get(principal, tasks.id)).schemaVersion,
    })

  value(await add(other, 'Note'))
  expect(await failure(add(other, 'Peek', { after: hidden }))).toBe('validation: The place to move to does not exist')
  for (const [name, after] of [['After the relation', 'Project'], ['After the note', 'Note']] as const) value(await add(editor, name, { after: await id(tasks.id, after) }))

  value(await add(other, 'Waits for', { type: 'relation', config: { relation: { base: tasks.id, twoWay: true, inverseName: 'Project' } } }))
  expect((await detail(tasks.id)).properties.map(({ name }) => name))
    .toEqual(['Hours', 'Done', 'Project', 'After the relation', 'Note', 'After the note', 'Waits for', 'Project 2'])
  const positions = wiki.db.$client.query<{ position: string }, [string]>('select position from base_properties where base_id = ?').all(tasks.id).map(({ position }) => position)
  expect(new Set(positions).size).toBe(positions.length)
})

test('many formulas that build on one another are read in little time', async () => {
  const { db, bases, projects, detail } = await setup()
  const known: { id: string; name: string; type: 'number' }[] = []
  const records = []
  for (let layer = 0; layer < 8; layer += 1) {
    const below = [...known]
    for (let index = 0; index < 25; index += 1) {
      const refs = below.map(({ name }) => `prop("${name}")`)
      const sums = Array.from({ length: Math.ceil(refs.length / 50) }, (_, at) => `sum(${refs.slice(at * 50, at * 50 + 50).join(',')})`)
      const bound = bindFormula(sums.length ? `sum(${sums.join(',')})` : '1', below)
      if (!bound.ok) throw new Error('the formula of the test is wrong')
      const property = { id: crypto.randomUUID(), name: `p${layer}_${index}`, type: 'number' as const }
      known.push(property)
      records.push({
        id: property.id, baseId: projects.id, name: property.name, type: 'formula', config: JSON.stringify({ formula: bound.formula }),
        position: `z${String(records.length).padStart(4, '0')}`, createdAt: 1, updatedAt: 1,
      })
    }
  }
  await createDatabaseRepositories(db).bases.changeSchema({ baseId: projects.id, expectedVersion: (await detail(projects.id)).schemaVersion, now: 1, put: records })
  const started = performance.now()
  value(await bases.get(editor, projects.id))
  // Once it took seconds, in which the server did nothing else.
  expect(performance.now() - started).toBeLessThan(1_500)
}, 30_000)

test('a change that deepens what is built on a property past the limit is refused', async () => {
  const { tasks, projects, id, create, change } = await setup()
  const formula = (expression: string) => ({ formula: { expression } })
  for (const [chain, length] of [['f', 7], ['g', 7]] as const) {
    value(await create(projects.id, `${chain}1`, 'formula', formula('1')))
    for (let level = 2; level <= length; level += 1) value(await create(projects.id, `${chain}${level}`, 'formula', formula(`prop("${chain}${level - 1}") + 1`)))
  }
  const tooDeep = 'validation: Formulas and rollups are built on one another too deeply'
  // Also what another Base rolls up counts.
  value(await create(tasks.id, 'Sum', 'rollup', { rollup: { relation: await id(tasks.id, 'Project'), target: await id(projects.id, 'f7'), function: 'sum' } }))
  expect(await failure(change(projects.id, 'f1', { config: formula('prop("g1")') }))).toBe(tooDeep)
  expect(await failure(change(projects.id, 'f1', { config: formula('prop("g7")'), dryRun: true }))).toBe(tooDeep)
  expect(await failure(change(projects.id, 'f1', { config: formula('prop("Budget")') }))).toBe('ok')
})

test('a relation that holds one row holds one, whoever changes it and from whichever side', async () => {
  const { bases, projects, tasks, taskOf, projectOf, create, add, id, read, change } = await setup()
  value(await create(projects.id, 'Lead', 'relation', { multiple: false, relation: { base: tasks.id, twoWay: true, inverseName: 'Leads' } }))
  const [lead, leads] = [await id(projects.id, 'Lead'), await id(tasks.id, 'Leads')]
  const set = (baseId: string, rowId: string, property: string, ids: readonly string[], principal: Principal = editor) =>
    bases.updateRow(principal, baseId, rowId, { values: { [property]: ids } })
  const leadOf = async (rowId: string) => (await read(projects.id, rowId)).values.Lead

  value(await set(projects.id, projectOf.alpha.id, lead, [taskOf.secret.id]))
  // Whoever does not see the row that is linked replaces it all the same.
  value(await set(projects.id, projectOf.alpha.id, lead, [taskOf.build.id], outsider))
  expect(await leadOf(projectOf.alpha.id)).toEqual([taskOf.build.id])

  // From the other side.
  value(await set(tasks.id, taskOf.test.id, leads, [projectOf.alpha.id]))
  expect(await leadOf(projectOf.alpha.id)).toEqual([taskOf.test.id])
  expect((await read(tasks.id, taskOf.build.id)).values.Leads).toBeUndefined()
  const fresh = await add(tasks.id, 'Fresh', { Leads: [projectOf.alpha.id] })
  expect(await leadOf(projectOf.alpha.id)).toEqual([fresh.id])

  // A row that the editor sees loses its link only if they may edit it.
  const locked = await add(tasks.id, 'Locked')
  value(await set(projects.id, projectOf.alpha.id, lead, [locked.id]))
  expect(await failure(set(tasks.id, taskOf.build.id, leads, [projectOf.alpha.id], limited))).toStartWith('forbidden')

  // And where the other side holds one row, linking a row takes it away from where it was.
  value(await change(tasks.id, 'Leads', { config: { multiple: false } }))
  value(await set(projects.id, projectOf.empty.id, lead, [locked.id]))
  expect([await leadOf(projectOf.alpha.id), await leadOf(projectOf.empty.id)]).toEqual([undefined, [locked.id]])
})

test('a cell that holds more than a hundred rows through its other side can still be emptied', async () => {
  const { bases, projects, tasks, projectOf, add, id, read } = await setup()
  for (let number = 0; number < 101; number += 1) await add(tasks.id, `Task ${number}`, { Project: [projectOf.empty.id] })
  const link = await id(projects.id, 'Tasks')
  const linked = (await read(projects.id, projectOf.empty.id)).values.Tasks as string[]
  expect(linked).toHaveLength(101)
  const set = (ids: readonly string[]) => bases.updateRow(editor, projects.id, projectOf.empty.id, { values: { [link]: ids } })
  value(await set(linked.slice(1)))
  const extra = await add(tasks.id, 'Extra')
  expect(await failure(set([...linked.slice(1), extra.id]))).toBe('validation: "Tasks" needs at most 100 entries')
  value(await set([]))
  expect((await read(projects.id, projectOf.empty.id)).values.Tasks).toBeUndefined()
}, 30_000)
