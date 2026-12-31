/**
 * Limited columns, the same for every database. One table of the ways to read what a Base holds, one of
 * the ways to get at it by writing, and one of what goes on without anybody asking. Each way runs for
 * those who may see the columns and for one who may not: a new way to a Base belongs in one of them.
 *
 * The people: an administrator, who manages the space; Hanna, who is named; Lee, who is in a group that
 * is named; and Sam, who may edit the Base and every row, and is not named.
 */
import { expect, test } from 'bun:test'
import { type Account, type Json, type createWiki, callTool } from './mcp-test-support.ts'

const TIMEOUT_MS = 300_000
type Wiki = ReturnType<typeof createWiki>

/** What the limited columns hold, and what is worked out from them. */
const SALARY = 91234
const DOUBLED = 182468
const NOTE = 'secret-kestrel'
const HELD = new RegExp(`${SALARY}|${DOUBLED}|${NOTE}`)

const setUp = async (start: () => Promise<Wiki> | Wiki) => {
  const wiki = await start()
  const admin = await wiki.account('admin')
  const hr = await wiki.editor(admin, 'Hanna')
  const lead = await wiki.editor(admin, 'Lee')
  const staff = await wiki.editor(admin, 'Sam')
  await wiki.must('POST', '/api/admin/groups', admin.token, { key: 'payroll', name: 'Payroll' })
  await wiki.must('POST', '/api/admin/groups/members', admin.token, { userId: lead.id, groupKey: 'payroll' })
  const limit = { users: [hr.id], groups: ['payroll'] }

  const page = async (path: string): Promise<void> => {
    await wiki.must('POST', '/api/pages', admin.token, { path, title: path, content: '', status: 'verified' })
  }
  const base = async (path: string): Promise<string> => {
    await page(path)
    return ((await wiki.must('POST', '/api/bases', admin.token, { page: path })).base as Json).id as string
  }
  const detail = async (baseId: string, token = admin.token): Promise<Json> => (await wiki.must('GET', `/api/bases/${baseId}`, token)).base as Json
  const properties = async (baseId: string, token = admin.token): Promise<Json[]> => (await detail(baseId, token)).properties as Json[]
  const version = async (baseId: string): Promise<unknown> => (await detail(baseId)).schemaVersion
  const addProperty = async (baseId: string, name: string, type: string, config?: Json, access?: Json): Promise<string> => {
    await wiki.must('POST', `/api/bases/${baseId}/properties`, admin.token, {
      name, type, ...(config ? { config } : {}), ...(access ? { access } : {}), expectedVersion: await version(baseId),
    })
    return (await properties(baseId)).find((property) => property.name === name)!.id as string
  }
  const addRow = async (baseId: string, title: string, values: Json = {}, account: Account = admin): Promise<Json> =>
    (await wiki.must('POST', `/api/bases/${baseId}/rows`, account.token, { title, values })).row as Json
  const addView = async (baseId: string, name: string, type: string, config: Json): Promise<string> =>
    ((await wiki.must('POST', `/api/bases/${baseId}/views`, admin.token, { name, type, config })).view as Json).id as string
  /** The answer of the administrator, who sees everything, about one row. */
  const stored = async (baseId: string, rowId: string): Promise<Json> =>
    ((await wiki.must('GET', `/api/bases/${baseId}/rows/${rowId}`, admin.token)).row as Json).values as Json
  const text = async (method: string, path: string, account: Account, body?: unknown): Promise<string> => {
    const response = await wiki.app.handle(new Request(`http://localhost${path}`, {
      method,
      headers: { authorization: `Bearer ${account.token}`, ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    }))
    return await response.text()
  }

  // A Base of people, with a formula over a limited column, and a Base of teams that rolls it up.
  const people = await base('docs/people')
  const team = await addProperty(people, 'Team', 'text')
  const salary = await addProperty(people, 'Salary', 'number', undefined, limit)
  const note = await addProperty(people, 'Private note', 'long_text', undefined, limit)
  const doubled = await addProperty(people, 'Doubled', 'formula', { formula: { expression: 'prop("Salary") * 2' } })
  const raise = await addProperty(people, 'Raise', 'button', { button: { actions: [{ type: 'set', property: salary, value: 1 }] } })
  const teams = await base('docs/teams')
  const members = await addProperty(teams, 'Members', 'relation', { relation: { base: people, twoWay: true, inverseName: 'Of' } })
  const payroll = await addProperty(teams, 'Payroll total', 'rollup', { rollup: { relation: members, target: salary, function: 'sum' } })

  const ada = await addRow(people, 'Ada', { [team]: 'core', [salary]: SALARY, [note]: NOTE })
  await addRow(people, 'Bob', { [team]: 'core', [salary]: 100 })
  const core = await addRow(teams, 'Core', { [members]: [ada.id] })
  const rich = await addView(people, 'Rich', 'table', {
    filter: { property: salary, operator: 'gt', value: 1_000 },
    sorts: [{ property: salary, direction: 'desc' }],
    aggregates: [{ property: salary, function: 'sum' }],
    columns: [{ property: 'title' }, { property: salary, width: 200 }],
  })
  await wiki.must('POST', `/api/bases/${people}/templates`, admin.token, { name: 'Hire', values: { [team]: 'new', [note]: NOTE } })
  const automation = ((await wiki.must('POST', `/api/bases/${people}/automations`, admin.token, {
    name: 'Flag', trigger: { type: 'row_changed', property: salary, value: SALARY }, actions: [{ type: 'set', property: team, value: 'flagged' }],
  })).automation as Json)

  return {
    wiki, admin, hr, lead, staff, limit, page, base, detail, properties, version, addProperty, addRow, addView, stored, text,
    people, teams, team, salary, note, doubled, raise, members, payroll, ada, core, rich, automation,
  }
}

type Setup = Awaited<ReturnType<typeof setUp>>

/** A way to read: what it answers, and what of the limited columns is in the answer of someone who may see them. */
interface Read {
  readonly tells: (t: Setup) => readonly string[]
  readonly ask: (t: Setup, account: Account) => Promise<string>
}

const query = (t: Setup, account: Account, body: Json = {}): Promise<string> => t.text('POST', `/api/bases/${t.people}/query`, account, body)

const READS: Record<string, Read> = {
  'the properties of a Base': {
    tells: (t) => [t.salary, t.note, t.doubled, t.raise],
    ask: async (t, account) => JSON.stringify(await t.properties(t.people, account.token)),
  },
  'the views of a Base': {
    tells: (t) => [t.salary],
    ask: async (t, account) => JSON.stringify((await t.detail(t.people, account.token)).views),
  },
  'one view': {
    tells: (t) => [t.salary],
    ask: (t, account) => t.text('GET', `/api/base-views/${t.rich}`, account),
  },
  'a row': {
    tells: () => [String(SALARY), NOTE, String(DOUBLED)],
    ask: (t, account) => t.text('GET', `/api/bases/${t.people}/rows/${t.ada.id as string}`, account),
  },
  'the properties on the page of a row': {
    tells: () => [String(SALARY), NOTE],
    ask: (t, account) => t.text('GET', `/api/page/bases?path=${encodeURIComponent(t.ada.path as string)}`, account),
  },
  'a query': {
    tells: () => [String(SALARY), NOTE, String(DOUBLED)],
    ask: (t, account) => query(t, account),
  },
  'a query of a saved view, with its totals': {
    tells: (t) => [String(SALARY), t.salary],
    ask: (t, account) => query(t, account, { view: t.rich }),
  },
  'a rollup in another Base': {
    tells: (t) => [t.payroll, String(SALARY)],
    ask: async (t, account) => `${JSON.stringify(await t.properties(t.teams, account.token))}${await t.text('POST', `/api/bases/${t.teams}/query`, account, {})}`,
  },
  'templates': {
    tells: () => [NOTE],
    ask: (t, account) => t.text('GET', `/api/bases/${t.people}/templates`, account),
  },
  'a CSV export': {
    tells: () => ['Salary', 'Private note', 'Doubled', String(SALARY), NOTE],
    ask: (t, account) => t.text('POST', `/api/bases/${t.people}/export`, account, {}),
  },
  'automations': {
    tells: () => [String(SALARY), 'Flag'],
    ask: (t, account) => t.text('GET', `/api/bases/${t.people}/automations`, account),
  },
  'the search of the wiki, for a number': {
    tells: () => ['"Ada"'],
    ask: async (t, account) => JSON.stringify((await t.wiki.must('GET', `/api/search?q=${SALARY}`, account.token)).hits),
  },
  'the search of the wiki, for a word': {
    tells: () => ['"Ada"', 'kestrel'],
    ask: async (t, account) => JSON.stringify((await t.wiki.must('GET', '/api/search?q=kestrel', account.token)).hits),
  },
  'the search tool of MCP': {
    tells: () => ['Ada'],
    ask: async (t, account) => JSON.stringify((await callTool(t.wiki, await t.wiki.key(account), 'search', { query: 'kestrel' })).data.hits),
  },
}

/** The key of the space that this account has for itself. */
const ownSpace = async (t: Setup, account: Account): Promise<string> => {
  await t.wiki.must('PUT', '/api/admin/settings', t.admin.token, { personalSpaces: true })
  return ((await t.wiki.must('POST', '/api/spaces/personal', account.token, {})).space as Json).key as string
}

/** A way to write that would change, show or destroy what a limited column holds. Someone who may not see it is refused. */
const WRITES: Record<string, (t: Setup) => readonly [method: string, path: string, body?: unknown] | Promise<readonly [string, string, unknown?]>> = {
  'writes a value': (t) => ['PATCH', `/api/bases/${t.people}/rows/${t.ada.id as string}`, { values: { [t.salary]: 1 } }],
  'asks whether a value is what they guess': (t) =>
    ['PATCH', `/api/bases/${t.people}/rows/${t.ada.id as string}`, { values: { [t.team]: 'x' }, expected: { [t.salary]: SALARY } }],
  'creates a row with a value': (t) => ['POST', `/api/bases/${t.people}/rows`, { title: 'Eve', values: { [t.salary]: 1 } }],
  'takes a row out of the Base': (t) => ['DELETE', `/api/bases/${t.people}/rows/${t.ada.id as string}`],
  'removes the Base': (t) => ['DELETE', `/api/bases/${t.people}`],
  'renames the column': async (t) => ['PATCH', `/api/bases/${t.people}/properties/${t.salary}`, { name: 'Pay', expectedVersion: await t.version(t.people) }],
  'takes the limit off': async (t) => ['PATCH', `/api/bases/${t.people}/properties/${t.salary}`, { access: null, expectedVersion: await t.version(t.people) }],
  'removes the column': async (t) => ['DELETE', `/api/bases/${t.people}/properties/${t.salary}?expectedVersion=${await t.version(t.people) as number}`],
  'copies it into a formula': async (t) =>
    ['POST', `/api/bases/${t.people}/properties`, { name: 'Peek', type: 'formula', config: { formula: { expression: 'prop("Salary")' } }, expectedVersion: await t.version(t.people) }],
  'rolls it up from another Base': async (t) =>
    ['POST', `/api/bases/${t.teams}/properties`, { name: 'Peek', type: 'rollup', config: { rollup: { relation: t.members, target: t.salary, function: 'sum' } }, expectedVersion: await t.version(t.teams) }],
  'filters by it': (t) => ['POST', `/api/bases/${t.people}/query`, { filter: { property: t.salary, operator: 'gt', value: 1_000 } }],
  'sorts by it': (t) => ['POST', `/api/bases/${t.people}/query`, { sorts: [{ property: t.salary, direction: 'desc' }] }],
  'groups by it': (t) => ['POST', `/api/bases/${t.people}/query`, { groupBy: [t.salary] }],
  'totals it': (t) => ['POST', `/api/bases/${t.people}/query`, { aggregates: [{ property: t.salary, function: 'sum' }] }],
  'saves a view that filters by it': (t) =>
    ['POST', `/api/bases/${t.people}/views`, { name: 'Probe', type: 'table', config: { filter: { property: t.salary, operator: 'gt', value: 1_000 } } }],
  'exports it': (t) => ['POST', `/api/bases/${t.people}/export`, { columns: [t.salary] }],
  'imports into it': (t) => ['POST', `/api/bases/${t.people}/import`, { csv: 'Name,Salary\nAda,1\n', columns: ['title', t.salary] }],
  'puts it into a template': (t) => ['POST', `/api/bases/${t.people}/templates`, { name: 'Probe', values: { [t.salary]: 1 } }],
  'watches it with an automation': (t) =>
    ['POST', `/api/bases/${t.people}/automations`, { name: 'Probe', trigger: { type: 'row_changed', property: t.salary, value: SALARY }, actions: [{ type: 'set', property: t.team, value: 'hit' }] }],
  'presses a button that writes it': (t) => ['POST', `/api/bases/${t.people}/rows/${t.ada.id as string}/buttons/${t.raise}`, {}],
  'moves the page of the Base to their own space': async (t) =>
    ['POST', '/api/page/move', { oldPath: 'docs/people', newPath: `${await ownSpace(t, t.staff)}/people`, subtree: true }],
  'moves a row to their own space': async (t) =>
    ['POST', '/api/page/move', { oldPath: t.ada.path, newPath: `${await ownSpace(t, t.staff)}/ada` }],
}

export const baseColumnAccessTests = (start: () => Promise<Wiki> | Wiki): void => {
  test('every way to read tells a limited column to those it is limited to and to no one else', async () => {
    const t = await setUp(start)
    const wrong: string[] = []
    for (const [way, { tells, ask }] of Object.entries(READS)) {
      for (const [who, account, sees] of [['admin', t.admin, true], ['named', t.hr, true], ['group', t.lead, true], ['other', t.staff, false]] as const) {
        const answer = await ask(t, account)
        const expected = tells(t)
        if (sees) wrong.push(...expected.filter((mark) => !answer.includes(mark)).map((mark) => `${way}: ${who} is not told ${mark}`))
        else wrong.push(...[...expected.filter((mark) => mark !== 'Flag' && answer.includes(mark)), ...answer.match(HELD) ?? []].map((mark) => `${way}: ${who} is told ${mark}`))
      }
    }
    expect(wrong).toEqual([])
    // What is not limited stays as it was.
    const open = await query(t, t.staff)
    for (const mark of ['Ada', 'Bob', 'core', 'Team']) expect(mark === 'Team' ? JSON.stringify(await t.properties(t.people, t.staff.token)) : open).toContain(mark)
    // A word of a limited value does not rule a row out either, which would tell that the row has it.
    const found = async (account: Account): Promise<string[]> =>
      ((await t.wiki.must('GET', '/api/search?q=core%20-kestrel', account.token)).hits as Json[]).map(({ title }) => title as string).filter((title) => title === 'Ada')
    expect(await found(t.staff)).toEqual(['Ada'])
    expect(await found(t.hr)).toEqual([])
  }, TIMEOUT_MS)

  test('the page of a row holds none of its values, however it is taken away', async () => {
    const t = await setUp(start)
    const path = encodeURIComponent(t.ada.path as string)
    const share = await t.wiki.must('POST', '/api/page/share', t.admin.token, { path: t.ada.path })
    const token = JSON.stringify(share).match(/"token":"([^"]+)"/)![1]!
    await t.wiki.must('POST', '/api/page/copy', t.admin.token, { fromPath: t.ada.path, newPath: 'docs/ada-copy' })
    const answers = [
      await t.text('GET', `/api/page?path=${path}`, t.admin),
      await t.text('GET', `/api/page/history?path=${path}`, t.admin),
      await t.text('GET', `/api/export/page?path=${path}&format=markdown`, t.admin),
      await t.text('GET', `/api/shared/${token}`, t.staff),
      await t.text('GET', '/api/page?path=docs%2Fada-copy', t.admin),
      JSON.stringify((await callTool(t.wiki, await t.wiki.key(t.admin), 'get_page', { path: t.ada.path })).data),
    ]
    // Each did answer with the page, and not with a refusal that would hold nothing either.
    for (const answer of answers) expect(answer).toContain('Ada')
    expect(answers.join('\n')).not.toMatch(HELD)
  }, TIMEOUT_MS)

  test('every way to write that would reach a limited column is refused to the others', async () => {
    const t = await setUp(start)
    const before = await t.stored(t.people, t.ada.id as string)
    const columns = await t.properties(t.people)
    const wrong: string[] = []
    for (const [way, request] of Object.entries(WRITES)) {
      const [method, path, body] = await request(t)
      const answer = await t.wiki.request(method, path, t.staff.token, body)
      if (answer.status < 400 || answer.status >= 500) wrong.push(`${way}: ${answer.status}`)
      if (HELD.test(JSON.stringify(answer.body))) wrong.push(`${way}: the refusal tells a value`)
    }
    expect(wrong).toEqual([])
    expect(await t.stored(t.people, t.ada.id as string)).toEqual(before)
    expect(await t.properties(t.people)).toEqual(columns)
  }, TIMEOUT_MS)

  test('the others go on editing the Base, and nothing that they cannot see is lost', async () => {
    const t = await setUp(start)
    const before = await t.stored(t.people, t.ada.id as string)
    await t.wiki.must('PATCH', `/api/bases/${t.people}/rows/${t.ada.id as string}`, t.staff.token, { values: { [t.team]: 'edge' } })
    expect(await t.stored(t.people, t.ada.id as string)).toEqual({ ...before, [t.team]: 'edge' })

    // Their copy of a view goes back without the column, and the stored view keeps what it says about it.
    const shown = (await t.wiki.must('GET', `/api/base-views/${t.rich}`, t.staff.token)) as Json
    const view = (shown.view ?? shown) as Json
    await t.wiki.must('PATCH', `/api/base-views/${t.rich}`, t.staff.token, {
      name: 'Rich people', config: view.config, expectedVersion: view.version,
    })
    const kept = JSON.stringify((await t.detail(t.people)).views)
    expect(kept).toContain(`"filter":{"property":"${t.salary}"`)
    expect(kept).toContain('"width":200')

    // A row that they create gets what the Base gives every new row, and tells them nothing of it.
    await t.wiki.must('PATCH', `/api/bases/${t.people}/properties/${t.salary}`, t.admin.token, {
      config: { default: SALARY }, expectedVersion: await t.version(t.people),
    })
    const made = await t.wiki.must('POST', `/api/bases/${t.people}/rows`, t.staff.token, { title: 'Cy' })
    expect(JSON.stringify(made)).not.toContain(String(SALARY))
    expect((await t.stored(t.people, (made.row as Json).id as string))[t.salary]).toBe(SALARY)
    // And the limit stayed through that change of settings.
    expect(JSON.stringify(await t.properties(t.people, t.staff.token))).not.toContain(t.salary)
  }, TIMEOUT_MS)

  test('the audit log says that a limited column changed, and not what it holds', async () => {
    const t = await setUp(start)
    await t.wiki.must('PATCH', `/api/bases/${t.people}/rows/${t.ada.id as string}`, t.hr.token, { values: { [t.note]: `${NOTE}-again` } })
    await t.addRow(t.people, 'Dee', { [t.salary]: SALARY, [t.team]: 'core' })
    await t.wiki.must('PATCH', `/api/base-views/${t.rich}`, t.admin.token, {
      config: { filter: { property: t.salary, operator: 'lt', value: DOUBLED } }, expectedVersion: 1,
    })
    const audit = await t.text('GET', '/api/admin/audit?limit=200', t.admin)
    expect(audit).toContain('base.row.update')
    expect(audit).toContain('[restricted]')
    expect(audit).not.toMatch(HELD)
    // The log of the server, which the audit log is written to as well, and which webhooks are told alike.
    expect(JSON.stringify(t.wiki.events)).not.toMatch(HELD)
  }, TIMEOUT_MS)

  test('the audit log is not told where a limited column stands on the page of a row', async () => {
    const t = await setUp(start)
    await t.wiki.must('PATCH', `/api/bases/${t.people}`, t.admin.token, { rowLayout: [{ property: t.salary, hidden: true }, { property: t.team }] })
    // As webhooks and the log of the server are told.
    const told = JSON.stringify(t.wiki.events.filter((event) => JSON.stringify(event).includes('rowLayout')))
    expect(told).toContain(t.team)
    expect(told).not.toContain(t.salary)
  }, TIMEOUT_MS)

  test('a form asks a limited column only while the person behind it can see it', async () => {
    const t = await setUp(start)
    const form = await t.addView(t.people, 'Apply', 'form', { form: { fields: [{ property: 'title' }, { property: t.salary }] } })
    expect((await t.wiki.request('PUT', `/api/base-views/${form}/form`, t.staff.token, { audience: 'members' })).status).toBe(403)
    const opened = await t.wiki.must('PUT', `/api/base-views/${form}/form`, t.hr.token, { audience: 'members' })
    const token = (JSON.stringify(opened).match(/"token":"([^"]+)"/))![1]!
    // Whoever fills it in may write the column, which the person behind the form asked for.
    expect(await t.text('GET', `/api/forms/${token}`, t.staff)).toContain(t.salary)

    await t.wiki.must('PATCH', `/api/bases/${t.people}/properties/${t.salary}`, t.admin.token, {
      access: { users: [], groups: ['payroll'] }, expectedVersion: await t.version(t.people),
    })
    expect((await t.wiki.request('GET', `/api/forms/${token}`, t.staff.token)).status).toBe(404)
  }, TIMEOUT_MS)

  test('an automation stops when the person behind it can no longer see what it watches', async () => {
    const t = await setUp(start)
    const mine = (await t.wiki.must('POST', `/api/bases/${t.people}/automations`, t.hr.token, {
      name: 'Mine', trigger: { type: 'row_changed', property: t.salary, value: 5 }, actions: [{ type: 'set', property: t.team, value: 'hit' }],
    })).automation as Json
    const set = async (value: number): Promise<void> => {
      await t.wiki.must('PATCH', `/api/bases/${t.people}/rows/${t.ada.id as string}`, t.admin.token, { values: { [t.salary]: value } })
    }
    const team = async (): Promise<unknown> => (await t.stored(t.people, t.ada.id as string))[t.team]
    const settled = async (expected: (runs: Json[]) => boolean): Promise<Json[]> => {
      for (let tries = 0; ; tries += 1) {
        const runs = ((await t.wiki.must('GET', `/api/bases/${t.people}/automations`, t.admin.token)).runs as Json[])
          .filter((run) => (run.automation as Json).id === mine.id)
        if (expected(runs) || tries > 200) return runs
        await Bun.sleep(20)
      }
    }
    await set(5)
    await settled((runs) => runs.some(({ status }) => status === 'succeeded'))
    expect(await team()).toBe('hit')

    await t.wiki.must('PATCH', `/api/bases/${t.people}/rows/${t.ada.id as string}`, t.admin.token, { values: { [t.team]: 'core' } })
    await t.wiki.must('PATCH', `/api/bases/${t.people}/properties/${t.salary}`, t.admin.token, {
      access: { users: [], groups: ['payroll'] }, expectedVersion: await t.version(t.people),
    })
    await set(1)
    await set(5)
    const runs = await settled((found) => found.some(({ status }) => status === 'failed'))
    expect(runs.map(({ status }) => status)).toContain('failed')
    expect(await team()).toBe('core')
  }, TIMEOUT_MS)

  test('a backup of the whole site brings limited columns back with their limits, and no restore takes one off', async () => {
    const t = await setUp(start)
    const before = await t.stored(t.people, t.ada.id as string)
    const site = JSON.parse(await t.text('GET', '/api/export/site', t.admin)) as { pages: Json[]; bases: Json[] }
    expect(JSON.stringify(site.bases)).toContain(String(SALARY))
    expect(JSON.stringify(site.bases)).toContain('"access"')
    // A file from before the limits, as the one that somebody took last week.
    const older = JSON.parse(JSON.stringify(site), (key, value: unknown) => key === 'access' ? undefined : value) as typeof site
    const restored = await t.wiki.must('POST', '/api/import/site', t.admin.token, older)
    expect(JSON.stringify(restored)).not.toContain('"ok":false')
    expect(await t.stored(t.people, t.ada.id as string)).toEqual(before)
    expect(JSON.stringify(await t.properties(t.people, t.staff.token))).not.toContain(t.salary)
  }, TIMEOUT_MS)

  test('a space file of someone who manages the space leaves out what is built on columns of another, and restores without losing it', async () => {
    const t = await setUp(start)
    await t.wiki.must('POST', '/api/spaces', t.admin.token, { key: 'team', name: 'Team' })
    await t.wiki.must('PUT', '/api/spaces/team/members', t.admin.token, { subjectType: 'user', subjectId: t.staff.id, role: 'full' })
    const list = await t.base('team/list')
    const who = await t.addProperty(list, 'Who', 'relation', { relation: { base: t.people } })
    const pay = await t.addProperty(list, 'Pay', 'rollup', { rollup: { relation: who, target: t.salary, function: 'sum' } })
    await t.addRow(list, 'Line', { [who]: [t.ada.id] })

    expect(JSON.stringify(await t.properties(list, t.staff.token))).not.toContain(pay)
    const file = await t.text('GET', '/api/spaces/team/export', t.staff)
    expect(file).toContain(who)
    expect(file).not.toContain(pay)
    expect(file).not.toMatch(HELD)
    // They manage this space and not the other, so they cannot see every column here.
    const answer = await t.wiki.must('POST', '/api/spaces/team/import', t.staff.token, JSON.parse(file))
    expect(JSON.stringify(answer)).toContain('cannot see would be replaced')
    expect((await t.properties(list)).map(({ id }) => id)).toContain(pay)
  }, TIMEOUT_MS)

  test('a limit names people and groups that are there', async () => {
    const t = await setUp(start)
    const change = async (id: string, access: unknown): Promise<number> =>
      (await t.wiki.request('PATCH', `/api/bases/${t.people}/properties/${id}`, t.admin.token, { access, expectedVersion: await t.version(t.people) })).status
    expect(await change(t.team, { users: ['nobody'], groups: [] })).toBe(422)
    expect(await change(t.team, { users: [], groups: ['nobody'] })).toBe(422)
    // Nobody who is not signed in is ever let in, so their group is not one to name.
    expect(await change(t.team, { users: [], groups: ['guests'] })).toBe(422)
    expect(await change(t.team, 'everyone')).toBe(422)
    for (const type of ['created_at', 'file']) {
      expect(await change(await t.addProperty(t.people, type, type), { users: [t.hr.id], groups: [] })).toBe(422)
    }
    // Nor does a change of type take a limit off by the way.
    const retype = await t.wiki.request('PATCH', `/api/bases/${t.people}/properties/${t.note}`, t.admin.token, { type: 'file', expectedVersion: await t.version(t.people) })
    expect(retype.status).toBe(422)
    // An empty list leaves it to those who manage the space.
    expect(await change(t.team, { users: [], groups: [] })).toBe(200)
    for (const account of [t.hr, t.lead, t.staff]) expect(JSON.stringify(await t.properties(t.people, account.token))).not.toContain(t.team)
    expect(await change(t.team, null)).toBe(200)
    expect(JSON.stringify(await t.properties(t.people, t.staff.token))).toContain(t.team)
  }, TIMEOUT_MS)

  test('only whoever manages the space decides who sees a column', async () => {
    const t = await setUp(start)
    const patch = async (account: Account, id: string, body: Json): Promise<number> =>
      (await t.wiki.request('PATCH', `/api/bases/${t.people}/properties/${id}`, account.token, { ...body, expectedVersion: await t.version(t.people) })).status
    // Hanna sees the column and may change the Base, which is not enough.
    expect(await patch(t.hr, t.salary, { access: null })).toBe(403)
    expect(await patch(t.hr, t.salary, { access: { users: [t.hr.id, t.staff.id], groups: ['payroll'] } })).toBe(403)
    // Saying what it already is changes nothing.
    expect(await patch(t.hr, t.salary, { name: 'Salary', access: { users: [t.hr.id], groups: ['payroll'] } })).toBe(200)
    // Nor may Sam take a column that everyone sees away from the others, or start one for themselves.
    expect(await patch(t.staff, t.team, { access: { users: [t.staff.id], groups: [] } })).toBe(403)
    expect((await t.wiki.request('POST', `/api/bases/${t.people}/properties`, t.staff.token, {
      name: 'Own', type: 'text', access: { users: [t.staff.id], groups: [] }, expectedVersion: await t.version(t.people),
    })).status).toBe(403)

    await t.wiki.must('PUT', '/api/spaces/docs/members', t.admin.token, { subjectType: 'user', subjectId: t.hr.id, role: 'full' })
    expect((await t.detail(t.people, t.hr.token)).canLimit).toBe(true)
    expect(await patch(t.hr, t.salary, { access: null })).toBe(200)
  }, TIMEOUT_MS)

  test('a name that one does not see stays taken, so that nothing is typed into the wrong column', async () => {
    const t = await setUp(start)
    const add = async (account: Account, name: string) => t.wiki.request('POST', `/api/bases/${t.people}/properties`, account.token, {
      name, type: 'number', expectedVersion: await t.version(t.people),
    })
    const taken = await add(t.staff, 'Salary')
    expect(taken.status).toBe(422)
    expect(JSON.stringify(taken.body)).toContain('cannot see')
    const renamed = await t.wiki.request('PATCH', `/api/bases/${t.people}/properties/${t.team}`, t.staff.token, { name: 'Private note', expectedVersion: await t.version(t.people) })
    expect(renamed.status).toBe(422)
    expect((await add(t.staff, 'Bonus')).status).toBe(200)
  }, TIMEOUT_MS)

  test('a reader is told which columns only some see, and where a view lacks what it goes by', async () => {
    const t = await setUp(start)
    const seen = await t.detail(t.people, t.hr.token)
    const marked = (seen.properties as Json[]).filter(({ limited }) => limited).map(({ id }) => id)
    // Also the formula and the button, which have no limit of their own.
    expect(marked.sort()).toEqual([t.salary, t.note, t.doubled, t.raise].sort())
    expect(seen.canLimit).toBe(false)
    expect((await t.detail(t.people)).canLimit).toBe(true)
    const partial = async (account: Account): Promise<unknown> =>
      ((await t.detail(t.people, account.token)).views as Json[]).find(({ id }) => id === t.rich)!.partial
    expect(await partial(t.hr)).toBeUndefined()
    expect(await partial(t.staff)).toBe(true)
  }, TIMEOUT_MS)

  test('who sees a column is told to those who see it, and who can be chosen to those who decide', async () => {
    const t = await setUp(start)
    const ask = (account: Account, id: string) => t.wiki.request('GET', `/api/bases/${t.people}/properties/${id}/access`, account.token)
    const names = (answer: Json): unknown[] => (answer.choices as Json[]).map(({ name }) => name)

    const decides = (await ask(t.admin, t.salary)).body as Json
    expect(decides.canChange).toBe(true)
    expect(names(decides)).toEqual(expect.arrayContaining(['Hanna', 'Sam', 'Payroll']))
    expect(names(decides)).not.toContain('Guests')
    expect((decides.choices as Json[]).find(({ id }) => id === 'payroll')!.members).toBe(1)
    expect((decides.always as unknown[]).length).toBeGreaterThan(0)
    expect((decides.shownIn as string[]).sort()).toEqual(['Doubled', 'Raise'])
    expect(JSON.stringify(decides)).not.toContain('example.test')
    expect(((await ask(t.admin, t.doubled)).body as Json).shows).toEqual(['Salary'])

    const sees = (await ask(t.hr, t.salary)).body as Json
    expect(sees.canChange).toBe(false)
    expect(names(sees).sort()).toEqual(['Hanna', 'Payroll'])

    expect((await ask(t.staff, t.salary)).status).toBe(404)
    expect((await t.wiki.request('GET', `/api/bases/${t.people}/properties/${t.team}/access`)).status).toBeGreaterThanOrEqual(401)
  }, TIMEOUT_MS)

  test('a key of the site is nobody who is named, and nobody who is not signed in sees anything', async () => {
    const t = await setUp(start)
    for (const [role, sees] of [['admin', true], ['editor', false], ['viewer', false]] as const) {
      const { secret } = await t.wiki.must('POST', '/api/admin/api-keys', t.admin.token, { name: role, role })
      const answer = await t.wiki.request('GET', `/api/bases/${t.people}`, secret as string)
      expect(JSON.stringify(answer.body).includes(t.salary)).toBe(sees)
    }
    const anonymous = await t.wiki.request('GET', `/api/bases/${t.people}`)
    expect(JSON.stringify(anonymous.body)).not.toContain(t.salary)
  }, TIMEOUT_MS)
}
