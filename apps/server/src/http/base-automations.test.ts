/**
 * Automations of Bases: what sets them off, with whose rights they write, that each run happens once,
 * that they stop setting each other off, what is tried again, and what is written down about it.
 */
import { afterEach, describe, expect, setSystemTime, test } from 'bun:test'
import { closeWikis, createWiki, type Account, type Json } from './mcp-test-support.ts'

const TIMEOUT_MS = 60_000
afterEach(() => {
  setSystemTime()
  closeWikis()
})

interface Sent { readonly id: string; readonly type: string; readonly data: any }

const setUp = async () => {
  const sent: Sent[] = []
  const wiki = createWiki((env) => env, {
    webhookFetcher: async (_url, init) => {
      sent.push(JSON.parse(String(init.body)) as Sent)
      return new Response('ok', { status: 202 })
    },
    webhookResolver: async (host) => host === 'intranet.example.com' ? ['10.0.0.8'] : ['93.184.216.34'],
  })
  const admin = await wiki.account('admin')
  const owner = await wiki.editor(admin, 'owner')
  const member = await wiki.editor(admin, 'member')
  const outsider = await wiki.editor(admin, 'outsider')

  const createBase = async (page: string, properties: Json[]): Promise<any> => {
    await wiki.must('POST', '/api/pages', admin.token, { path: page, title: page, content: '', status: 'verified' })
    return (await wiki.must('POST', '/api/bases', admin.token, { page, properties })).base
  }
  const checkbox = (name: string): Json => ({ name, type: 'checkbox' })
  const log = await createBase('docs/log', [{ name: 'Entry', type: 'text' }])
  const tasks = await createBase('docs/tasks', [
    { name: 'Status', type: 'select', config: { options: [{ id: 'todo', name: 'To do', color: 'gray' }, { id: 'done', name: 'Done', color: 'green' }] } },
    { name: 'Notes', type: 'text' },
    { name: 'Who', type: 'person' },
    ...['A', 'B', 'C', 'D', 'E', 'F', 'G'].map(checkbox),
  ])
  const id = (name: string, base: any = tasks): string => base.properties.find((property: any) => property.name === name).id

  const create = async (input: Json, account: Account = owner, base: any = tasks): Promise<{ status: number; body: any }> =>
    await wiki.request('POST', `/api/bases/${base.id}/automations`, account.token, input)
  const made = async (input: Json, account: Account = owner, base: any = tasks): Promise<any> => {
    const answer = await create(input, account, base)
    if (answer.status !== 200) throw new Error(JSON.stringify(answer.body))
    return answer.body.automation
  }
  const change = async (automation: any, input: Json, account: Account = owner): Promise<{ status: number; body: any }> =>
    await wiki.request('PATCH', `/api/bases/${tasks.id}/automations/${automation.id}`, account.token, input)
  const listed = async (account: Account = admin, base: any = tasks): Promise<{ automations: any[]; runs: any[] }> =>
    (await wiki.must('GET', `/api/bases/${base.id}/automations`, account.token)) as any

  const addRow = async (title: string, values: Json = {}, account: Account = member, base: any = tasks): Promise<any> =>
    (await wiki.must('POST', `/api/bases/${base.id}/rows`, account.token, { title, values })).row
  const set = async (row: any, values: Json, account: Account = member): Promise<void> => {
    await wiki.must('PATCH', `/api/bases/${tasks.id}/rows/${row.id}`, account.token, { values })
  }
  const rows = async (base: any = tasks, account: Account = admin): Promise<any[]> =>
    (await wiki.must('POST', `/api/bases/${base.id}/query`, account.token, {})).rows as any[]
  const valuesOf = async (row: any): Promise<any> => ((await wiki.must('GET', `/api/bases/${tasks.id}/rows/${row.id}`, admin.token)).row as any).values

  /** Runs are started after the change that sets them off has been answered. */
  const runs = async (count?: number): Promise<any[]> => {
    for (let waited = 0; ; waited += 1) {
      const all = (await listed()).runs
      if (all.every(({ status }) => status !== 'pending') && (count === undefined || all.length >= count)) return all
      if (waited > 500) throw new Error(`Runs did not settle: ${JSON.stringify(all)}`)
      await Bun.sleep(10)
    }
  }
  const outcomes = async (count?: number): Promise<string[]> =>
    (await runs(count)).map((run) => `${run.automation.name}: ${run.status}${run.problem ? ` (${run.problem})` : ''}`).sort()
  const restrict = async (path: string, members: readonly (readonly [Account, string])[]): Promise<void> => {
    await wiki.must('PUT', '/api/page/access', admin.token, {
      path, scope: 'page', members: members.map(([account, role]) => ({ subjectType: 'user', subjectId: account.id, role })),
    })
  }
  const events = (action: string): any[] => wiki.events.filter((event) => event.action === action)

  return { wiki, sent, admin, owner, member, outsider, tasks, log, id, create, made, change, listed, addRow, set, rows, valuesOf, runs, outcomes, restrict, events }
}

type Setup = Awaited<ReturnType<typeof setUp>>

const whenDone = ({ id }: Setup): Json => ({ type: 'row_changed', property: id('Status'), value: 'done' })
const note = ({ id }: Setup, text: string): Json => ({ type: 'set', property: id('Notes'), value: text })
const logLine = ({ log }: Setup): Json => ({ type: 'add_row', base: log.id, title: 'Closed a task' })

describe('an automation', () => {
  test('runs when what it watches changes, with the rights of whoever saved it, and is written down', async () => {
    const context = await setUp()
    const { wiki, sent, admin, owner, member, tasks, log, id, made, addRow, set, rows, valuesOf, runs, listed, events } = context
    await wiki.must('POST', '/api/admin/webhooks', admin.token, {
      name: 'Done', targetUrl: 'https://hooks.example.com/done', secret: 'quiet-secret', eventTypes: ['base.automation.notify'],
    })
    const automation = await made({ name: 'Close', trigger: whenDone(context), actions: [note(context, 'closed'), logLine(context), { type: 'webhook', url: 'http://127.0.0.1/' }] })
    // The address of a webhook is not an automation's to choose.
    expect(automation.actions.at(-1)).toEqual({ type: 'webhook' })
    expect(automation.owner).toEqual({ id: owner.id, name: 'owner' })

    const row = await addRow('Ship it')
    await set(row, { [id('Notes')]: 'soon' })
    expect(await runs()).toEqual([])
    await set(row, { [id('Status')]: 'done' })
    const [run] = await runs(1)
    expect(run).toMatchObject({ status: 'succeeded', attempts: 0, automation: { id: automation.id, name: 'Close' }, row: { id: row.id, title: 'Ship it' } })

    expect((await valuesOf(row))[id('Notes')]).toBe('closed')
    const [entry] = await rows(log)
    expect(entry.title).toBe('Closed a task')
    const page = (await wiki.must('GET', `/api/page?path=${entry.path}`, admin.token)) as any
    expect(page.page.authorId).toBe(owner.id)

    for (let waited = 0; waited < 200 && !sent.length; waited += 1) await Bun.sleep(10)
    expect(sent.map(({ type, data }) => ({ type, data }))).toEqual([{
      type: 'base.automation.notify',
      data: { automation: { id: automation.id, name: 'Close' }, base: { id: tasks.id, page: 'docs/tasks' }, page: { id: row.id, path: row.path } },
    }])

    expect(events('base.automation.create')).toEqual([expect.objectContaining({ userId: owner.id, automationId: automation.id })])
    expect(events('base.automation.run')).toEqual([
      expect.objectContaining({ userId: owner.id, automationId: automation.id, rowId: row.id, status: 'succeeded', triggeredBy: member.id }),
    ])

    // The same value once more is no change, and another one is not what it waits for.
    await set(row, { [id('Status')]: 'done' })
    await set(row, { [id('Notes')]: 'reopened?' })
    await set(row, { [id('Status')]: 'todo' })
    expect((await listed()).runs).toHaveLength(1)
    expect(await rows(log)).toHaveLength(1)
  }, TIMEOUT_MS)

  test('runs for a row that is added, also by a form, and not for a CSV import', async () => {
    const context = await setUp()
    const { wiki, admin, member, tasks, id, made, addRow, outcomes, rows } = context
    await made({ name: 'New', trigger: { type: 'row_added' }, actions: [{ type: 'set', property: id('Who'), token: 'me' }] })

    const byHand = await addRow('By hand')
    expect(await outcomes(1)).toEqual(['New: succeeded'])
    await wiki.must('POST', `/api/bases/${tasks.id}/import`, admin.token, { columns: ['title'], rows: [['Imported']] })
    expect(await outcomes()).toEqual(['New: succeeded'])

    const view = (await wiki.must('POST', `/api/bases/${tasks.id}/views`, admin.token, { name: 'Form', type: 'form' })).view as any
    const form = (await wiki.must('PUT', `/api/base-views/${view.id}/form`, admin.token, { audience: 'public' })).form as any
    const loaded = (await wiki.must('GET', `/api/forms/${form.token}`)).form as any
    setSystemTime(new Date(Date.now() + 3_000))
    await wiki.must('POST', `/api/forms/${form.token}`, undefined, { ticket: loaded.ticket, values: { title: 'From outside' } })
    expect(await outcomes(2)).toEqual(['New: succeeded', 'New: succeeded'])

    const who = Object.fromEntries((await rows()).map((row) => [row.title, row.values[id('Who')] ?? []]))
    // `me` is whoever set it off: nobody for an answer from outside.
    expect(who).toEqual({ 'By hand': [member.id], Imported: [], 'From outside': [] })
    expect(byHand.id).toBeString()
  }, TIMEOUT_MS)

  test('checks its settings, and takes at most twenty to a Base', async () => {
    const context = await setUp()
    const { create, id, log, tasks } = context
    const trigger = { type: 'row_added' }
    const actions = [note(context, 'new')]
    const refused = async (input: Json): Promise<string> => (await create(input)).body.error?.message ?? 'ok'
    expect(await refused({ trigger, actions })).toBe('A name of 1 to 200 characters is needed')
    expect(await refused({ name: 'x', actions })).toBe('The automation watches something that it cannot watch')
    expect(await refused({ name: 'x', trigger: { type: 'row_changed', property: 'gone' }, actions })).toBe('The automation watches something that it cannot watch')
    expect(await refused({ name: 'x', trigger, actions: [] })).toBe('An automation has 1 to 10 actions')
    expect(await refused({ name: 'x', trigger, actions: Array(11).fill(actions[0]) })).toBe('An automation has 1 to 10 actions')
    expect(await refused({ name: 'x', trigger, actions: [{ type: 'run', command: 'rm' }] })).toBe('The settings of the automation are malformed')
    expect(await refused({ name: 'x', trigger, actions: [{ type: 'set', property: id('Notes'), token: 'me' }] })).toStartWith('An automation can only set values')
    expect(await refused({ name: 'x', trigger, actions: [{ type: 'add_row', base: 'nowhere', title: 't' }] })).toBe('The Base of an automation action was not found')
    expect(await refused({ name: 'x', trigger, actions: [{ type: 'add_row', base: log.id, title: 't', link: id('Notes') }] }))
      .toBe('An automation can only link a new row through a relation with this Base')
    for (let count = 0; count < 20; count += 1) expect(await refused({ name: `n${count}`, trigger, actions, enabled: false })).toBe('ok')
    expect(await refused({ name: 'x', trigger, actions })).toBe('A Base has at most 20 automations')
    expect(tasks.id).toBeString()
  }, TIMEOUT_MS)
})

describe('automations that set each other off', () => {
  test('never run one of them twice for one change, nor add rows without end', async () => {
    const context = await setUp()
    const { id, made, addRow, set, outcomes, rows, tasks } = context
    await made({ name: 'Flag', trigger: { type: 'row_changed', property: id('Notes') }, actions: [{ type: 'set', property: id('A'), value: true }] })
    await made({ name: 'Note', trigger: { type: 'row_changed', property: id('A') }, actions: [note(context, 'flagged')] })
    const row = await addRow('Loop')
    await set(row, { [id('Notes')]: 'x' })
    expect(await outcomes(3)).toEqual(['Flag: skipped (loop)', 'Flag: succeeded', 'Note: succeeded'])

    await made({ name: 'Copy', trigger: { type: 'row_added' }, actions: [{ type: 'add_row', base: tasks.id, title: 'Copy' }] })
    await addRow('First')
    expect((await outcomes(5)).filter((line) => line.startsWith('Copy'))).toEqual(['Copy: skipped (loop)', 'Copy: succeeded'])
    expect((await rows()).map(({ title }) => title).sort()).toEqual(['Copy', 'First', 'Loop'])
  }, TIMEOUT_MS)

  test('stop after five steps', async () => {
    const context = await setUp()
    const { id, made, addRow, set, outcomes, valuesOf } = context
    const names = ['A', 'B', 'C', 'D', 'E', 'F', 'G']
    for (let step = 0; step + 1 < names.length; step += 1) {
      await made({ name: `to ${names[step + 1]}`, trigger: { type: 'row_changed', property: id(names[step]!) }, actions: [{ type: 'set', property: id(names[step + 1]!), value: true }] })
    }
    const row = await addRow('Chain')
    await set(row, { [id('A')]: true })
    expect(await outcomes(6)).toEqual(['to B: succeeded', 'to C: succeeded', 'to D: succeeded', 'to E: succeeded', 'to F: succeeded', 'to G: skipped (loop)'])
    const values = await valuesOf(row)
    expect([values[id('F')], values[id('G')] ?? false]).toEqual([true, false])
  }, TIMEOUT_MS)

  test('take no more than fifty runs for one change', async () => {
    const context = await setUp()
    const { wiki, made, addRow, runs, rows, tasks } = context
    for (let count = 0; count < 8; count += 1) {
      await made({ name: `n${count}`, trigger: { type: 'row_added' }, actions: [{ type: 'add_row', base: tasks.id, title: `${count}` }] })
    }
    await addRow('Root')
    for (let waited = 0; ; waited += 1) {
      const before = (await rows()).length
      await runs()
      await Bun.sleep(200)
      if ((await rows()).length === before) break
      if (waited > 100) throw new Error('Rows are still being added')
    }
    // Fifty runs were noted, some of them as skipped, and one note says that there is no more.
    const noted = wiki.db.$client.prepare('select status, error_kind as problem, count(*) as count from base_automation_runs group by 1, 2').all() as { status: string; problem: string | null; count: number }[]
    expect(noted.reduce((total, { count }) => total + count, 0)).toBe(51)
    expect(noted.find(({ problem }) => problem === 'limit')?.count).toBe(1)
    const ran = noted.find(({ status }) => status === 'succeeded')!.count
    expect(ran).toBeGreaterThan(8)
    // Each run that ran added one row, and nothing came after them.
    expect(await rows()).toHaveLength(ran + 1)
  }, TIMEOUT_MS)
})

describe('a run that fails', () => {
  test('is tried again for what may pass, goes on behind what was done, and tells only its owner why', async () => {
    const context = await setUp()
    const { wiki, admin, owner, member, log, made, addRow, set, rows, listed, runs, id, events } = context
    await made({ name: 'Close', trigger: whenDone(context), actions: [logLine(context), { type: 'webhook' }] })
    // The step that tells the webhooks breaks.
    wiki.db.$client.exec('ALTER TABLE webhook_subscriptions RENAME TO elsewhere')
    const row = await addRow('Ship it')
    await set(row, { [id('Status')]: 'done' })
    const pending = async (attempts: number): Promise<any> => {
      for (let waited = 0; waited < 500; waited += 1) {
        const run = (await listed(owner)).runs.find((item) => item.row.id === row.id)
        if (run?.attempts === attempts) return run
        await Bun.sleep(10)
      }
      throw new Error(`No attempt ${attempts}`)
    }
    expect(await pending(1)).toMatchObject({ status: 'pending', problem: 'internal', error: 'The run broke off' })
    expect((await listed(member)).runs[0]).toMatchObject({ problem: 'internal' })
    expect((await listed(member)).runs[0].error).toBeUndefined()
    expect(await rows(log)).toHaveLength(1)

    wiki.db.$client.exec('ALTER TABLE elsewhere RENAME TO webhook_subscriptions')
    setSystemTime(new Date(Date.now() + 2 * 60_000))
    // Another change starts the worker, which takes up what is due.
    const other = await addRow('Other')
    await set(other, { [id('Status')]: 'done' })
    expect((await runs(2)).map(({ status }) => status)).toEqual(['succeeded', 'succeeded'])
    // The row that the first attempt added was not added again.
    expect(await rows(log)).toHaveLength(2)
    expect(events('base.automation.run').map(({ status }) => status)).toEqual(['succeeded', 'succeeded'])
    expect(admin.id).toBeString()
  }, TIMEOUT_MS)

  test('gives up after three attempts, and at once for what will not pass', async () => {
    const context = await setUp()
    const { wiki, owner, made, addRow, set, listed, id, events, tasks, admin } = context
    await made({ name: 'Tell', trigger: whenDone(context), actions: [{ type: 'webhook' }] })
    wiki.db.$client.exec('ALTER TABLE webhook_subscriptions RENAME TO elsewhere')
    const row = await addRow('Ship it')
    await set(row, { [id('Status')]: 'done' })
    const after = async (attempts: number): Promise<any> => {
      for (let waited = 0; waited < 500; waited += 1) {
        const run = (await listed(owner)).runs.find((item) => item.row.id === row.id)
        if (run?.attempts === attempts) return run
        await Bun.sleep(10)
      }
      throw new Error(`No attempt ${attempts}`)
    }
    await after(1)
    for (const attempts of [2, 3]) {
      setSystemTime(new Date(Date.now() + 10 * 60_000))
      const other = await addRow(`Poke ${attempts}`)
      await set(other, { [id('Status')]: 'done' })
      await after(attempts)
    }
    expect((await listed(owner)).runs.find((item) => item.row.id === row.id)).toMatchObject({ status: 'failed', attempts: 3, problem: 'internal' })
    wiki.db.$client.exec('ALTER TABLE elsewhere RENAME TO webhook_subscriptions')

    // The option that it writes is taken out of the property: no attempt will mend that.
    const automation = await made({ name: 'Reopen', trigger: { type: 'row_added' }, actions: [{ type: 'set', property: id('Status'), value: 'todo' }] })
    const property = tasks.properties.find((item: any) => item.name === 'Status')
    const version = ((await wiki.must('GET', `/api/bases/${tasks.id}`, admin.token)).base as any).schemaVersion
    await wiki.must('PATCH', `/api/bases/${tasks.id}/properties/${property.id}`, admin.token, {
      config: { options: [{ id: 'done', name: 'Done', color: 'green' }] }, expectedVersion: version,
    })
    const added = await addRow('After')
    let run: any
    for (let waited = 0; waited < 500; waited += 1) {
      run = (await listed(owner)).runs.find((item) => item.row.id === added.id && item.automation.id === automation.id)
      if (run && run.status !== 'pending') break
      await Bun.sleep(10)
    }
    expect(run).toMatchObject({ status: 'failed', attempts: 1, problem: 'validation' })
    expect(events('base.automation.run').filter(({ automationId }) => automationId === automation.id)).toEqual([
      expect.objectContaining({ status: 'failed', problem: 'validation' }),
    ])
  }, TIMEOUT_MS)
})

describe('an automation acts with the rights of whoever saved it', () => {
  test('writes nothing once they may not, and belongs to whoever saves it next', async () => {
    const context = await setUp()
    const { wiki, admin, owner, member, log, made, change, addRow, set, rows, runs, listed, valuesOf, restrict, create, id } = context
    const automation = await made({ name: 'Close', trigger: whenDone(context), actions: [note(context, 'closed'), logLine(context)] })
    const attempt = async (title: string): Promise<{ row: any; run: any }> => {
      const row = await addRow(title, {}, admin)
      await set(row, { [id('Status')]: 'done' }, admin)
      const all = await runs()
      return { row, run: all.find((item) => item.row.id === row.id) }
    }

    // The Base that the row goes into is no longer theirs to change.
    await restrict('docs/log', [[admin, 'full'], [owner, 'viewer']])
    const first = await attempt('One')
    expect(first.run).toMatchObject({ status: 'failed', problem: 'forbidden' })
    expect((await valuesOf(first.row))[id('Notes')]).toBeUndefined()
    expect(await rows(log)).toHaveLength(0)
    await wiki.must('DELETE', '/api/page/access?path=docs/log', admin.token)

    await wiki.must('PUT', '/api/admin/users/role', admin.token, { userId: owner.id, role: 'viewer' })
    const second = await attempt('Two')
    expect(second.run).toMatchObject({ status: 'failed', problem: 'forbidden' })
    expect(await rows(log)).toHaveLength(0)
    // Nor may they change or make one now.
    expect((await change(automation, { enabled: false })).status).toBe(403)
    expect((await create({ name: 'x', trigger: { type: 'row_added' }, actions: [note(context, 'x')] })).status).toBe(403)

    // Switching it off leaves it theirs; saving it makes it the other person's.
    expect((await change(automation, { enabled: false }, member)).body.automation.owner.id).toBe(owner.id)
    expect((await change(automation, { enabled: true }, member)).body.automation.owner.id).toBe(member.id)
    const third = await attempt('Three')
    expect(third.run).toMatchObject({ status: 'succeeded' })
    expect((await valuesOf(third.row))[id('Notes')]).toBe('closed')
    expect((await listed()).automations[0].owner.name).toBe('member')
  }, TIMEOUT_MS)

  test('cannot be made to write where the person who saves it cannot', async () => {
    const context = await setUp()
    const { admin, member, outsider, made, create, change, restrict, listed, wiki, tasks } = context
    const automation = await made({ name: 'Log', trigger: whenDone(context), actions: [logLine(context)] })
    await restrict('docs/log', [[admin, 'full'], [context.owner, 'editor']])
    const refused = await create({ name: 'Mine', trigger: { type: 'row_added' }, actions: [logLine(context)] }, member)
    expect(refused.status).toBeGreaterThanOrEqual(403)
    expect(JSON.stringify(refused.body)).not.toContain('docs/log')
    // One that reaches where they cannot look is not shown to them, so they cannot take it over.
    expect((await listed(member)).automations).toEqual([])
    expect((await change(automation, { enabled: true }, member)).status).toBe(404)
    expect((await wiki.request('DELETE', `/api/bases/${tasks.id}/automations/${automation.id}`, member.token)).status).toBe(404)
    await restrict('docs/tasks', [[admin, 'full'], [context.owner, 'editor'], [member, 'viewer']])
    expect((await wiki.request('GET', `/api/bases/${tasks.id}/automations`, member.token)).status).toBe(403)
    expect((await wiki.request('GET', `/api/bases/${tasks.id}/automations`, outsider.token)).status).toBe(404)
  }, TIMEOUT_MS)

  test('shows no run of a row that the reader cannot see, and writes to no row that its owner cannot', async () => {
    const context = await setUp()
    const { admin, owner, member, made, addRow, set, runs, listed, valuesOf, restrict, id } = context
    await made({ name: 'Close', trigger: whenDone(context), actions: [note(context, 'closed')] })
    const row = await addRow('Takeover', {}, admin)
    await restrict(row.path, [[admin, 'full'], [owner, 'viewer']])
    await set(row, { [id('Status')]: 'done' }, admin)
    await runs(1)
    expect((await listed()).runs[0]).toMatchObject({ status: 'failed', problem: 'forbidden' })
    expect((await valuesOf(row))[id('Notes')]).toBeUndefined()
    const seen = await listed(member)
    expect(seen.runs).toEqual([])
    expect(JSON.stringify(seen)).not.toContain('Takeover')
  }, TIMEOUT_MS)
})

describe('automations of a locked or restored Base', () => {
  test('a locked Base keeps its automations, which can still be switched off', async () => {
    const context = await setUp()
    const { wiki, admin, tasks, made, create, change } = context
    const automation = await made({ name: 'Close', trigger: whenDone(context), actions: [note(context, 'closed')] })
    await wiki.must('PATCH', `/api/bases/${tasks.id}`, admin.token, { locked: true })
    const locked = 'This Base is locked; unlock it before you change its automations'
    expect((await create({ name: 'x', trigger: { type: 'row_added' }, actions: [note(context, 'x')] })).body.error.message).toBe(locked)
    expect((await change(automation, { name: 'Renamed' })).body.error.message).toBe(locked)
    expect((await wiki.request('DELETE', `/api/bases/${tasks.id}/automations/${automation.id}`, context.owner.token)).body.error).toMatchObject({ message: locked })
    expect((await change(automation, { enabled: false })).body.automation.enabled).toBe(false)
    expect((await change(automation, { enabled: true })).status).toBe(409)
  }, TIMEOUT_MS)

  test('go along with an export, and come back switched off unless nothing about them changed', async () => {
    const context = await setUp()
    const { wiki, admin, owner, tasks, made, change, listed } = context
    const kept = await made({ name: 'Kept', trigger: whenDone(context), actions: [note(context, 'closed')] })
    const changed = await made({ name: 'Changed', trigger: whenDone(context), actions: [note(context, 'before')] })
    const removed = await made({ name: 'Removed', trigger: whenDone(context), actions: [logLine(context)] })
    const file = await wiki.must('GET', '/api/export/site', admin.token) as any
    expect(file.bases.find((base: any) => base.id === tasks.id).automations.map((item: any) => item.name)).toEqual(['Kept', 'Changed', 'Removed'])

    await change(changed, { actions: [note(context, 'after')] })
    await wiki.must('DELETE', `/api/bases/${tasks.id}/automations/${removed.id}`, owner.token)
    const later = await made({ name: 'Later', trigger: whenDone(context), actions: [note(context, 'later')] })
    await wiki.must('POST', '/api/import/site', admin.token, file)

    const after = Object.fromEntries((await listed()).automations.map((item) => [item.name, [item.enabled, item.owner.name]]))
    expect(after).toEqual({
      Kept: [true, 'owner'],
      Changed: [false, 'admin'],
      Removed: [false, 'admin'],
      [later.name]: [true, 'owner'],
    })
    expect(kept.id).toBeString()
  }, TIMEOUT_MS)
})
