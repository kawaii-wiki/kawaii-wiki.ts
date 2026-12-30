/**
 * Page restrictions on what Bases do beyond rows and properties: views by days and charts, templates,
 * buttons, the lock, sub-items and dependencies. Rows are pages, so a restriction on one holds here too.
 */
import { afterEach, describe, expect, test } from 'bun:test'
import { closeWikis, createWiki, type Account, type Json } from './mcp-test-support.ts'

const TIMEOUT_MS = 30_000
afterEach(closeWikis)

/** Four people: the administrator, one named with "Can edit", one named with "Can view" and one left out. All are editors of the site. */
const setUp = async () => {
  const wiki = createWiki()
  const admin = await wiki.account('admin')
  const editor = await wiki.editor(admin, 'editor')
  const watcher = await wiki.editor(admin, 'watcher')
  const other = await wiki.editor(admin, 'other')

  const restrict = async (path: string, scope = 'page'): Promise<void> => {
    await wiki.must('PUT', '/api/page/access', admin.token, {
      path,
      scope,
      members: [{ subjectType: 'user', subjectId: editor.id, role: 'editor' }, { subjectType: 'user', subjectId: watcher.id, role: 'viewer' }],
    })
  }
  const base = async (page: string): Promise<string> => {
    await wiki.must('POST', '/api/pages', admin.token, { path: page, title: page, content: '', status: 'verified' })
    return ((await wiki.must('POST', '/api/bases', admin.token, { page })).base as Json).id as string
  }
  const detail = async (baseId: string, account: Account = admin): Promise<Json> =>
    (await wiki.must('GET', `/api/bases/${baseId}`, account.token)).base as Json
  const idOf = async (baseId: string, name: string): Promise<string> =>
    ((await detail(baseId)).properties as Json[]).find((property) => property.name === name)!.id as string
  const addProperty = async (baseId: string, name: string, type: string, config?: Json): Promise<string> => {
    await wiki.must('POST', `/api/bases/${baseId}/properties`, admin.token, { name, type, config, expectedVersion: (await detail(baseId)).schemaVersion })
    return await idOf(baseId, name)
  }
  const addRow = async (baseId: string, title: string, values: Json = {}): Promise<Json> =>
    (await wiki.must('POST', `/api/bases/${baseId}/rows`, admin.token, { title, values })).row as Json
  const valuesOf = async (baseId: string, row: Json): Promise<Json> =>
    ((await wiki.must('GET', `/api/bases/${baseId}/rows/${row.id as string}`, admin.token)).row as Json).values as Json
  const titles = async (baseId: string, account: Account = admin): Promise<unknown[]> =>
    ((await wiki.must('POST', `/api/bases/${baseId}/query`, account.token, {})).rows as Json[]).map(({ title }) => title)

  return { wiki, admin, editor, watcher, other, restrict, base, detail, idOf, addProperty, addRow, valuesOf, titles }
}

describe('a restriction on what a Base does', () => {
  test('keeps a restricted row out of calendars, timelines and charts for those left out', async () => {
    const { wiki, admin, watcher, other, restrict, base, addProperty, addRow } = await setUp()
    const tasks = await base('docs/tasks')
    const due = await addProperty(tasks, 'Due', 'date')
    const hours = await addProperty(tasks, 'Hours', 'number')
    await addRow(tasks, 'Open', { [due]: { start: '2026-12-05' }, [hours]: 1 })
    const secret = await addRow(tasks, 'Takeover', { [due]: { start: '2026-11-06' }, [hours]: 40 })
    const totals = { groupBy: [due], groupDates: 'month', aggregates: [{ property: hours, function: 'sum' }] }
    const chart = (await wiki.must('POST', `/api/bases/${tasks}/views`, admin.token, { name: 'Chart', type: 'chart', config: totals })).view as Json
    await restrict(secret.path as string)

    const range = { property: due, from: '2026-11-01', to: '2026-12-31' }
    const asked = async (account: Account, body: Json): Promise<Json> => await wiki.must('POST', `/api/bases/${tasks}/query`, account.token, { ...body, count: true })
    for (const body of [{ range }, { range, ...totals }, { view: chart.id }, { view: chart.id, group: ['2026-11-01'] }]) {
      const answer = await asked(other, body)
      expect([body, JSON.stringify(answer).includes('Takeover'), JSON.stringify(answer).includes(secret.id as string)]).toEqual([body, false, false])
    }
    expect((await asked(other, totals)).groups).toEqual([expect.objectContaining({ key: '2026-12-01', total: 1, aggregates: [expect.objectContaining({ value: 1 })] })])

    const seen = (await asked(watcher, { range })).rows as Json[]
    expect(seen.map(({ title, canEdit }) => [title, canEdit]).sort()).toEqual([['Open', true], ['Takeover', false]])
    expect((await asked(watcher, totals)).groups).toHaveLength(2)
  }, TIMEOUT_MS)

  test('lets a template show and link only what the person may, and hides the templates of a restricted Base page', async () => {
    const { wiki, admin, watcher, other, restrict, base, addProperty, addRow, valuesOf } = await setUp()
    const tasks = await base('docs/tasks')
    const log = await base('docs/log')
    const see = await addProperty(tasks, 'See also', 'relation', { relation: { base: log } })
    const entries = await addProperty(tasks, 'Entries', 'relation', { relation: { base: log, twoWay: true, inverseName: 'Task' } })
    const secret = await addRow(log, 'Takeover')
    const bases = `/api/bases/${tasks}`
    const { template } = await wiki.must('POST', `${bases}/templates`, admin.token, { name: 'Weekly', values: { [see]: [secret.id], [entries]: [secret.id] } }) as { template: Json }
    await restrict(secret.path as string)

    const listed = await wiki.must('GET', `${bases}/templates`, other.token)
    expect((listed.templates as Json[])[0]!.values).toEqual({})
    expect(JSON.stringify(listed)).not.toContain('Takeover')
    const mine = (await wiki.must('POST', `${bases}/rows`, other.token, { title: 'Mine', template: template.id })).row as Json
    expect(await valuesOf(tasks, mine)).toEqual({})

    // "Can view" may link to the row from a one-way relation, but a two-way one would write into it.
    const theirs = (await wiki.must('POST', `${bases}/rows`, watcher.token, { title: 'Theirs', template: template.id })).row as Json
    expect(await valuesOf(tasks, theirs)).toEqual({ [see]: [secret.id] })

    await restrict('docs/tasks')
    for (const [method, path, body] of [
      ['GET', `${bases}/templates`, undefined],
      ['POST', `${bases}/templates`, { name: 'Another' }],
      ['PATCH', `${bases}/templates/${template.id as string}`, { name: 'Renamed' }],
      ['DELETE', `${bases}/templates/${template.id as string}`, undefined],
      ['POST', `${bases}/rows`, { title: 'No', template: template.id }],
    ] as const) {
      expect([method, path, (await wiki.request(method, path, other.token, body)).status]).toEqual([method, path, 404])
      expect([method, path, (await wiki.request(method, path, watcher.token, body)).status]).toEqual([method, path, 403])
    }
  }, TIMEOUT_MS)

  test('lets a button do nothing that the person may not, also when a press is sent again', async () => {
    const { wiki, admin, editor, watcher, other, restrict, base, detail, addProperty, addRow, valuesOf, titles } = await setUp()
    const tasks = await base('docs/tasks')
    const log = await base('docs/log')
    const done = await addProperty(tasks, 'Done', 'checkbox')
    await addProperty(tasks, 'Entries', 'relation', { relation: { base: log, twoWay: true, inverseName: 'Task' } })
    const task = ((await detail(log)).properties as Json[]).find((property) => property.name === 'Task')!.id as string
    const button = async (name: string, actions: Json[]): Promise<string> => await addProperty(tasks, name, 'button', { button: { actions } })
    const finish = await button('Finish', [{ type: 'set', property: done, value: true }])
    const note = await button('Note', [{ type: 'add_row', base: log, title: 'Noted' }])
    const report = await button('Report', [{ type: 'add_row', base: log, title: 'Reported', link: task }])
    const work = await addRow(tasks, 'Work')
    const press = (property: string, account: Account, requestId?: string) =>
      wiki.request('POST', `/api/bases/${tasks}/rows/${work.id as string}/buttons/${property}`, account.token, requestId ? { requestId } : {})

    // Sent again, a press answers with what the person may see by then.
    const first = await press(note, other, 'first')
    const made = (first.body.created as Json[])[0]!
    expect((await press(note, other, 'first')).body.created).toEqual([made])
    await restrict(made.path as string)
    expect((await press(note, other, 'first')).body.created).toEqual([])

    // A row that the person may only view: nothing is written into it, also not the link of a new row.
    await restrict(work.path as string)
    expect([(await press(finish, watcher)).status, (await press(report, watcher)).status]).toEqual([403, 403])
    // A refused press leaves its requestId free: sent again it is refused for the same reason.
    expect([(await press(finish, watcher, 'refused')).status, (await press(finish, watcher, 'refused')).status]).toEqual([403, 403])
    expect([(await press(finish, other)).status, (await press(note, other)).status, (await press(note, other, 'first')).status]).toEqual([404, 404, 404])
    expect(await valuesOf(tasks, work)).toEqual({})
    expect((await titles(log)).sort()).toEqual(['Noted'])
    // A button that leaves its row alone needs no more than the right to add rows where it adds them,
    // and a restriction on a row with an ordinary name is about that row only.
    await restrict((await addRow(log, 'row')).path as string)
    expect((await press(note, watcher)).status).toBe(200)
    expect([(await press(finish, editor)).status, (await press(report, editor)).status]).toEqual([200, 200])
    expect((await valuesOf(tasks, work))[done]).toBe(true)

    // A button that adds rows to a Base of a restricted page is not there for those left out.
    await restrict('docs/log', 'subtree')
    const before = await titles(log)
    const names = async (account: Account): Promise<unknown[]> => ((await detail(tasks, account)).properties as Json[]).map(({ name }) => name)
    expect(await names(other)).not.toContain('Note')
    expect(await names(watcher)).toContain('Note')
    const another = await addRow(tasks, 'More')
    const pressThere = (account: Account) => wiki.request('POST', `/api/bases/${tasks}/rows/${another.id as string}/buttons/${note}`, account.token, {})
    expect([(await pressThere(other)).status, (await pressThere(watcher)).status, (await pressThere(admin)).status]).toEqual([404, 403, 200])
    expect(await titles(log)).toHaveLength(before.length + 1)
  }, TIMEOUT_MS)

  test('holds the lock, sub-items and dependencies to what the person may do', async () => {
    const { wiki, admin, editor, watcher, other, restrict, base, addProperty, addRow, valuesOf, titles } = await setUp()
    const tasks = await base('docs/tasks')
    const parent = await addProperty(tasks, 'Parent', 'relation', { relation: { base: tasks, twoWay: true, inverseName: 'Sub-items', role: 'subitems' } })
    const waits = await addProperty(tasks, 'Waits for', 'relation', { relation: { base: tasks, twoWay: true, inverseName: 'Blocks', role: 'dependencies' } })
    const top = await addRow(tasks, 'Top')
    const secret = await addRow(tasks, 'Takeover', { [parent]: [top.id] })
    const below = await addRow(tasks, 'Below', { [parent]: [secret.id] })
    await restrict(secret.path as string)

    expect((await titles(tasks, other)).sort()).toEqual(['Below', 'Top'])
    const read = await wiki.must('GET', `/api/bases/${tasks}/rows/${below.id as string}`, other.token)
    expect(JSON.stringify(read)).not.toContain('Takeover')
    expect(JSON.stringify(read)).not.toContain(secret.id as string)

    const patch = async (row: Json, values: Json, account: Account) =>
      await wiki.request('PATCH', `/api/bases/${tasks}/rows/${row.id as string}`, account.token, { values })
    const said = ({ status, body }: { status: number; body: Json }): unknown[] => [status, (body.error as Json | undefined)?.message]
    // To somebody left out, a hidden row answers like one that is not there.
    for (const property of [parent, waits]) {
      expect(said(await patch(top, { [property]: [secret.id] }, other))).toEqual(said(await patch(top, { [property]: ['gone'] }, other)))
      expect((await patch(top, { [property]: [secret.id] }, watcher)).status).toBe(403)
    }
    expect((await wiki.request('POST', `/api/bases/${tasks}/rows`, watcher.token, { title: 'Sub', values: { [parent]: [secret.id] } })).status).toBe(403)
    expect(await valuesOf(tasks, top)).not.toHaveProperty(parent)
    // A ring that runs through the hidden row is not refused to them: the refusal would tell of it.
    expect((await patch(top, { [parent]: [below.id] }, other)).status).toBe(200)

    await restrict('docs/tasks')
    const lock = async (account: Account) => (await wiki.request('PATCH', `/api/bases/${tasks}`, account.token, { locked: true })).status
    expect([await lock(other), await lock(watcher), await lock(editor)]).toEqual([404, 403, 200])
    expect((await wiki.request('POST', `/api/bases/${tasks}/views`, admin.token, { name: 'No', type: 'calendar' })).status).toBe(409)
  }, TIMEOUT_MS)
})
