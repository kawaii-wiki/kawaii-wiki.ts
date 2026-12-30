/** Forms: who may answer, what they learn, what is written with whose rights, and what stops a flood. */
import { afterEach, describe, expect, setSystemTime, test } from 'bun:test'
import { closeWikis, createWiki, type Account, type Json } from './mcp-test-support.ts'

const TIMEOUT_MS = 60_000
afterEach(() => {
  setSystemTime()
  closeWikis()
})

/** Time passes: a ticket has to age, and limits are per minute. */
const later = (seconds: number): void => { setSystemTime(new Date(Date.now() + seconds * 1_000)) }

interface Answer { readonly status: number; readonly body: any }

const setUp = async (change?: Parameters<typeof createWiki>[0]) => {
  const wiki = createWiki(change)
  const admin = await wiki.account('admin')
  const owner = await wiki.editor(admin, 'owner')
  const viewer = await wiki.editor(admin, 'viewer')
  const outsider = await wiki.editor(admin, 'outsider')

  await wiki.must('POST', '/api/pages', admin.token, { path: 'docs/requests', title: 'Requests', content: '', status: 'verified' })
  const base = (await wiki.must('POST', '/api/bases', admin.token, {
    page: 'docs/requests',
    name: 'Internal queue',
    properties: [
      { name: 'Details', type: 'long_text' },
      { name: 'Priority', type: 'select', config: { options: [{ id: 'high', name: 'High', color: 'red' }, { id: 'low', name: 'Low', color: 'gray' }] } },
      { name: 'Budget code', type: 'text' },
      { name: 'Requester', type: 'person' },
      { name: 'Attachment', type: 'file' },
    ],
  })).base as any
  const baseId = base.id as string
  const id = (name: string): string => base.properties.find((property: any) => property.name === name).id

  const addView = async (config: Json, account: Account = admin): Promise<any> =>
    (await wiki.must('POST', `/api/bases/${baseId}/views`, account.token, { name: 'Ask us', type: 'form', config })).view
  const saveView = async (view: any, config: Json, account: Account = admin): Promise<any> => {
    const current = ((await wiki.must('GET', `/api/base-views/${view.id}`, account.token)).view as any)
    return (await wiki.must('PATCH', `/api/base-views/${view.id}`, account.token, { config, expectedVersion: current.version })).view
  }
  const fields = [{ property: id('Details'), label: 'What do you need?', required: true }, { property: id('Priority') }]
  const view = await addView({ form: { title: 'Request something', description: 'We answer within a week.', thanks: 'Thank you.', fields } })

  const publish = async (audience: string, account: Account = owner, target = view.id, extra: Json = {}): Promise<Answer> =>
    await wiki.request('PUT', `/api/base-views/${target}/form`, account.token, { audience, ...extra })
  const publication = async (account: Account = owner, target = view.id): Promise<any> =>
    (await wiki.must('GET', `/api/base-views/${target}/form`, account.token)).form

  const load = async (token: string, account?: Account): Promise<Answer> => await wiki.request('GET', `/api/forms/${token}`, account?.token)
  const send = async (token: string, body: Json, account?: Account, headers: Record<string, string> = {}): Promise<Answer> => {
    const response = await wiki.app.handle(new Request(`http://localhost/api/forms/${token}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...(account ? { authorization: `Bearer ${account.token}` } : {}), ...headers },
      body: JSON.stringify(body),
    }))
    return { status: response.status, body: await response.json() }
  }
  /** Loads the form, waits as long as a person needs, and sends the answer. */
  const answer = async (token: string, values: Json, account?: Account): Promise<Answer> => {
    const loaded = await load(token, account)
    if (loaded.status !== 200) return loaded
    later(3)
    return await send(token, { ticket: loaded.body.form.ticket, values }, account)
  }
  const rows = async (account: Account = admin): Promise<any[]> =>
    (await wiki.must('POST', `/api/bases/${baseId}/query`, account.token, {})).rows as any[]
  const restrict = async (path: string, members: readonly (readonly [Account, string])[]): Promise<void> => {
    await wiki.must('PUT', '/api/page/access', admin.token, {
      path, scope: 'page', members: members.map(([account, role]) => ({ subjectType: 'user', subjectId: account.id, role })),
    })
  }

  return { wiki, admin, owner, viewer, outsider, baseId, id, view, fields, addView, saveView, publish, publication, load, send, answer, rows, restrict }
}

describe('a public form', () => {
  test('tells what it asks and nothing else, and writes a row with the rights of whoever opened it', async () => {
    const { wiki, admin, owner, id, baseId, publish, load, answer, rows } = await setUp()
    await wiki.must('POST', `/api/bases/${baseId}/rows`, admin.token, { title: 'Acquisition of a rival', values: { [id('Budget code')]: 'M-1' } })
    const token = (await publish('public')).body.form.token as string

    const loaded = await load(token)
    expect(loaded.status).toBe(200)
    const { ticket: _ticket, ...form } = loaded.body.form
    expect(form).toEqual({
      audience: 'public', title: 'Request something', description: 'We answer within a week.', thanks: 'Thank you.',
      fields: [
        { id: 'title', type: 'title', label: '', help: '', required: true },
        { id: id('Details'), type: 'long_text', label: 'What do you need?', help: '', required: true },
        { id: id('Priority'), type: 'select', label: 'Priority', help: '', required: false, options: expect.any(Array) },
      ],
    })
    for (const secret of ['Acquisition', 'Budget', 'Requester', 'Internal queue', 'docs/requests', baseId]) {
      expect(JSON.stringify(loaded.body)).not.toContain(secret)
    }

    const sent = await answer(token, { title: 'A new chair', [id('Details')]: 'Mine broke.', [id('Priority')]: 'high' })
    expect(sent).toEqual({ status: 200, body: { received: true } })
    const row = (await rows()).find((item) => item.title === 'A new chair')
    expect(row.values).toEqual({ [id('Details')]: 'Mine broke.', [id('Priority')]: 'high' })
    const page = (await wiki.must('GET', `/api/page?path=${row.path}`, admin.token)) as any
    expect(page.page.authorId).toBe(owner.id)
    expect(wiki.events.filter((event) => event.action === 'base.row.create').at(-1)).toMatchObject({ source: 'form', submittedBy: null })
  }, TIMEOUT_MS)

  test('takes only the fields that it asks for, and only values that fit them', async () => {
    const { id, publish, answer, load, send, rows } = await setUp()
    const token = (await publish('public')).body.form.token as string
    const full = { title: 'A chair', [id('Details')]: 'Mine broke.' }

    const refused = async (values: Json): Promise<[number, string, string | undefined]> => {
      later(30)
      const { status, body } = await answer(token, values)
      return [status, body.error?.message, body.error?.field]
    }
    expect(await refused({ ...full, [id('Budget code')]: 'M-1' })).toEqual([422, 'The answer names a field that the form does not have', 'values'])
    expect(await refused({ [id('Details')]: 'Mine broke.' })).toEqual([422, 'This field needs an answer', 'title'])
    expect(await refused({ title: 'A chair' })).toEqual([422, 'This field needs an answer', id('Details')])
    expect(await refused({ ...full, [id('Details')]: 'x'.repeat(10_001) })).toEqual([422, 'This answer is too long', id('Details')])
    expect(await refused({ ...full, title: 'x'.repeat(201) })).toEqual([422, 'This answer is too long', 'title'])
    // The message calls the field by what the form calls it, not by the name of the property.
    expect(await refused({ ...full, [id('Details')]: 7 })).toEqual([422, '"What do you need?" needs text', id('Details')])
    expect(await refused({ ...full, [id('Priority')]: 'urgent' })).toEqual([422, '"Priority" needs one of its options', id('Priority')])
    expect((await rows()).length).toBe(0)

    later(120)
    const ticket = (await load(token)).body.form.ticket as string
    expect((await send(token, { ticket, values: full })).body.error.message).toBe('That was sent too soon; wait a moment and send it again')
    later(3)
    expect((await send(token, { ticket: `${ticket}x`, values: full })).body.error.message).toBe('This form was open for too long; load it again')
    later(25 * 60 * 60)
    expect((await send(token, { ticket, values: full })).body.error.message).toBe('This form was open for too long; load it again')
    expect((await rows()).length).toBe(0)
  }, TIMEOUT_MS)

  test('makes one row of one ticket, none for a script that fills the field nobody sees, and none for another site', async () => {
    const { id, publish, load, send, rows } = await setUp()
    const token = (await publish('public')).body.form.token as string
    const values = { title: 'A chair', [id('Details')]: 'Mine broke.' }
    const ticket = (await load(token)).body.form.ticket as string
    later(3)

    expect((await send(token, { ticket, values, website: 'https://spam.example' })).body).toEqual({ received: true })
    for (const headers of [
      { origin: 'https://evil.example' },
      { origin: 'https://evil.example', 'sec-fetch-site': 'cross-site' },
      { 'sec-fetch-site': 'same-site' },
      { origin: 'null' },
    ] as Record<string, string>[]) {
      const answer = await send(token, { ticket, values }, undefined, { host: 'localhost', ...headers })
      expect([headers, answer.status]).toEqual([headers, 403])
    }
    // What a browser cannot send from another site without asking first.
    for (const type of ['text/plain', 'application/x-www-form-urlencoded']) {
      const answer = await send(token, { ticket, values }, undefined, { 'content-type': type })
      expect([type, answer.body.error.message]).toEqual([type, 'A form is sent as JSON'])
    }
    later(61)
    // More than any answer takes is not read, let alone kept.
    const flood = await send(token, { ticket, values: { ...values, title: 'x'.repeat(600 * 1024) } })
    expect([flood.status, flood.body.error.message]).toEqual([422, 'The answer is too large'])
    expect(await rows()).toHaveLength(0)

    later(120)
    expect((await send(token, { ticket, values }, undefined, { host: 'localhost', origin: 'http://localhost', 'sec-fetch-site': 'same-origin' })).status).toBe(200)
    expect((await send(token, { ticket, values })).body).toEqual({ received: true })
    expect((await send(token, { ticket, values: { ...values, title: 'Two chairs' } })).status).toBe(409)
    expect((await rows()).map(({ title }) => title)).toEqual(['A chair'])
  }, TIMEOUT_MS)

  test('limits one visitor and all of them together, and closes after the answers it takes', async () => {
    const { id, view, publish, publication, load, send, rows } = await setUp()
    const token = (await publish('public', undefined, view.id, { maxAnswers: 7 })).body.form.token as string
    const values = { title: 'Again', [id('Details')]: 'More.' }
    const tickets: string[] = []
    for (let number = 0; number < 12; number += 1) tickets.push((await load(token)).body.form.ticket)
    later(3)
    const statuses: number[] = []
    for (const ticket of tickets.slice(0, 7)) statuses.push((await send(token, { ticket, values })).status)
    // Five a minute from one address.
    expect(statuses).toEqual([200, 200, 200, 200, 200, 429, 429])
    later(61)
    expect((await send(token, { ticket: tickets[5]!, values })).status).toBe(200)
    expect((await send(token, { ticket: tickets[6]!, values })).status).toBe(200)
    expect(await rows()).toHaveLength(7)
    expect(await publication()).toMatchObject({ answers: 7, maxAnswers: 7, closed: 'full' })
    expect((await send(token, { ticket: tickets[7]!, values })).body.error.message).toBe('This form has had all the answers that it takes')
    expect((await load(token)).status).toBe(409)
    expect(await rows()).toHaveLength(7)
    // More answers take someone who may change the Base.
    expect((await publish('public', undefined, view.id, { maxAnswers: 8 })).body.form).toMatchObject({ answers: 7, maxAnswers: 8 })
    later(61)
    expect((await load(token)).status).toBe(200)

    // Addresses that lead nowhere come out of the same budget, so making them up gains nothing.
    later(61)
    for (let number = 0; number < 60; number += 1) expect((await load(`made-up-address-${number}`)).status).toBe(404)
    expect((await load(token)).status).toBe(429)
  }, TIMEOUT_MS)

  test('counts what a form takes from everyone only for answers that make a row', async () => {
    const { id, publish, load, send, rows } = await setUp((env) => ({ ...env, trustProxyHeaders: true }))
    const token = (await publish('public')).body.form.token as string
    const from = (address: number): Record<string, string> => ({ 'x-real-ip': `203.0.113.${address}` })
    const values = (title: string): Json => ({ title, [id('Details')]: 'More.' })
    // Rubbish from many addresses: without a ticket, and with one but no title.
    for (let address = 1; address <= 7; address += 1) {
      for (let number = 0; number < 4; number += 1) expect((await send(token, { ticket: 'rubbish', values: {} }, undefined, from(address))).status).toBe(422)
    }
    const tickets: string[] = []
    for (let number = 0; number < 31; number += 1) tickets.push((await load(token)).body.form.ticket)
    later(3)
    for (let address = 8; address <= 14; address += 1) expect((await send(token, { ticket: tickets[0]!, values: {} }, undefined, from(address))).status).toBe(422)
    const statuses: number[] = []
    for (const [number, ticket] of tickets.entries()) statuses.push((await send(token, { ticket, values: values(`Real ${number}`) }, undefined, from(20 + number))).status)
    expect(statuses).toEqual([...Array<number>(30).fill(200), 429])
    expect(await rows()).toHaveLength(30)
    // What was held back can be sent again a little later.
    later(61)
    expect((await send(token, { ticket: tickets[30]!, values: values('Real 30') }, undefined, from(60))).status).toBe(200)
  }, TIMEOUT_MS)

  test('gives back the place of an answer that made no row', async () => {
    const { wiki, admin, owner, id, view, publish, publication, answer, rows } = await setUp()
    const token = (await publish('public', owner, view.id, { maxAnswers: 2 })).body.form.token as string
    await wiki.must('POST', '/api/admin/page-rules', admin.token, { subjectType: 'user', subjectId: owner.id, action: 'page:create', effect: 'deny', matcher: 'prefix', pattern: 'docs/requests/salary' })
    const values = (title: string): Json => ({ title, [id('Details')]: 'More.' })
    for (let number = 0; number < 2; number += 1) expect((await answer(token, values('salary'))).status).toBe(409)
    expect(await publication()).toMatchObject({ answers: 0 })
    later(61)
    expect((await answer(token, values('A chair'))).status).toBe(200)
    expect((await answer(token, values('A desk'))).status).toBe(200)
    expect(await publication()).toMatchObject({ answers: 2, closed: 'full' })
    expect(await rows()).toHaveLength(2)
  }, TIMEOUT_MS)

  test('closes when a property that it asks becomes another thing or gets choices that nobody approved', async () => {
    const { wiki, admin, baseId, id, view, addView, saveView, publish, publication, load } = await setUp()
    for (const name of ['Acme Ltd', 'Secret Client SA']) await wiki.must('POST', `/api/bases/${baseId}/rows`, admin.token, { title: name, values: { [id('Budget code')]: name } })
    const company = { form: { fields: [{ property: id('Budget code'), label: 'Your company' }, { property: id('Priority') }] } }
    await saveView(view, company)
    const members = await addView({ form: { fields: [{ property: id('Priority') }] } })
    const token = (await publish('public')).body.form.token as string
    const inside = (await publish('members', admin, members.id)).body.form.token as string
    const change = async (property: string, patch: Json): Promise<void> => {
      const current = ((await wiki.must('GET', `/api/bases/${baseId}`, admin.token)).base as any)
      await wiki.must('PATCH', `/api/bases/${baseId}/properties/${id(property)}`, admin.token, { ...patch, expectedVersion: current.schemaVersion })
    }
    const high = { id: 'high', name: 'High', color: 'red' }
    const low = { id: 'low', name: 'Low', color: 'gray' }
    const reopen = async (): Promise<void> => { expect((await publish('public')).status).toBe(200) }

    // Fewer choices, another order and another colour show nothing new.
    await change('Priority', { config: { options: [{ ...low, color: 'blue' }] } })
    expect((await load(token)).status).toBe(200)

    // The names of clients become the choices of a select: nobody outside gets to see them.
    await change('Budget code', { type: 'select' })
    const closed = await load(token)
    expect(closed.status).toBe(404)
    expect(JSON.stringify(closed.body)).not.toContain('Secret Client')
    expect(await publication(admin)).toMatchObject({ closed: 'changed' })
    // Saving something else about the questions does not approve it; taking the question out does.
    await saveView(view, { form: { ...company.form, description: 'Please.' } })
    expect((await load(token)).status).toBe(404)
    await saveView(view, { form: { fields: [{ property: id('Priority') }] } })
    expect((await load(token)).status).toBe(200)

    later(61)
    await change('Priority', { config: { options: [low, high, { id: 'now', name: 'Before the audit of Acme', color: 'red' }] } })
    expect((await load(token)).status).toBe(404)
    // Those who see the Base see its choices anyway, so their form stays open.
    expect((await load(inside, admin)).status).toBe(200)
    await reopen()
    expect((await load(token)).body.form.fields[1].options.map((option: any) => option.name)).toEqual(['Low', 'High', 'Before the audit of Acme'])
    await change('Priority', { config: { options: [{ ...low, name: 'Acme can wait' }, high] } })
    expect((await load(token)).status).toBe(404)

    await change('Priority', { type: 'multi_select' })
    expect((await load(inside, admin)).status).toBe(404)

    // Also when a form cannot ask what a property became.
    await reopen()
    expect((await load(token)).status).toBe(200)
    await change('Priority', { type: 'person' })
    expect((await load(token)).status).toBe(404)
    expect(await publication(admin)).toMatchObject({ closed: 'changed' })
  }, TIMEOUT_MS)

  test('stops when its owner may no longer change the Base, when the page is restricted, and when it is closed', async () => {
    const { wiki, admin, owner, id, view, publish, publication, load, send, answer, rows, restrict } = await setUp()
    const token = (await publish('public')).body.form.token as string
    const values = { title: 'A chair', [id('Details')]: 'Mine broke.' }
    const ticket = (await load(token)).body.form.ticket as string
    later(3)

    await restrict('docs/requests', [[admin, 'full'], [owner, 'editor']])
    expect((await load(token)).status).toBe(404)
    expect((await send(token, { ticket, values })).status).toBe(404)
    expect(await publication()).toMatchObject({ closed: 'restricted', publicBlocked: 'restricted' })
    expect((await publish('public')).status).toBe(403)
    await wiki.must('DELETE', '/api/page/access?path=docs/requests', admin.token)
    later(61)
    expect((await load(token)).status).toBe(200)

    // The one behind it may only view the page now: nothing is written in their name any more.
    await restrict('docs/requests', [[admin, 'full'], [owner, 'viewer']])
    expect((await send(token, { ticket, values })).body.error.message).toBe('This form is not open')
    await wiki.must('DELETE', '/api/page/access?path=docs/requests', admin.token)
    await wiki.must('PUT', '/api/admin/users/role', admin.token, { userId: owner.id, role: 'viewer' })
    later(61)
    expect((await answer(token, values)).status).toBe(404)
    expect(await publication(admin)).toMatchObject({ closed: 'owner', owner: 'owner' })
    await wiki.must('PUT', '/api/admin/users/role', admin.token, { userId: owner.id, role: 'editor' })

    await wiki.must('DELETE', `/api/base-views/${view.id}/form`, admin.token)
    later(61)
    expect((await load(token)).status).toBe(404)
    expect(await publication(admin)).toMatchObject({ audience: null })
    expect(await rows()).toHaveLength(0)
  }, TIMEOUT_MS)

  test('follows the site and space settings, and asks for no file', async () => {
    const { wiki, admin, id, view, fields, addView, publish, publication, load } = await setUp()
    await wiki.must('PUT', '/api/admin/settings', admin.token, { publicSharing: false })
    expect((await publish('public')).body.error.message).toBe('Public links are turned off on this site')
    expect(await publication()).toMatchObject({ audience: null, publicBlocked: 'site' })
    await wiki.must('PUT', '/api/admin/settings', admin.token, { publicSharing: true })
    const token = (await publish('public')).body.form.token as string
    await wiki.must('PUT', '/api/admin/settings', admin.token, { publicSharing: false })
    expect((await load(token)).status).toBe(404)
    await wiki.must('PUT', '/api/admin/settings', admin.token, { publicSharing: true })

    const uploading = await addView({ form: { fields: [...fields, { property: id('Attachment') }] } })
    expect((await publish('public', admin, uploading.id)).body.error.message).toBe('A public form cannot take files; only signed-in people upload')
    expect((await publication(admin, uploading.id)).publicBlocked).toBe('files')
    expect((await publish('members', admin, uploading.id)).status).toBe(200)
    // A table view is no form.
    expect((await publish('public', admin, ((await wiki.must('GET', `/api/bases/${view.baseId}`, admin.token)).base as any).views[0].id)).status).toBe(404)
  }, TIMEOUT_MS)
})

describe('a form for signed-in people', () => {
  test('is for those who can see the page, also when they may only view it, and notes who answered', async () => {
    const { wiki, admin, owner, viewer, outsider, id, fields, addView, publish, load, answer, rows, restrict } = await setUp()
    const view = await addView({ form: { fields, respondent: id('Requester') } })
    const token = (await publish('members', owner, view.id)).body.form.token as string
    await restrict('docs/requests', [[admin, 'full'], [owner, 'editor'], [viewer, 'viewer']])

    expect((await load(token)).status).toBe(401)
    // A key has the rights that it was issued with; a form would widen them.
    const key = (await wiki.must('POST', '/api/admin/api-keys', admin.token, { name: 'Reader', role: 'viewer' })) as any
    expect((await load(token, { id: '', token: key.secret })).status).toBe(401)
    const left = await load(token, outsider)
    expect([left.status, left.body.error.message]).toEqual([404, 'This form is not open'])
    expect((await load('no-form-has-this-address', outsider)).body.error.message).toBe('This form is not open')

    expect((await answer(token, { title: 'A lamp', [id('Details')]: 'It is dark.' }, viewer)).status).toBe(200)
    const row = (await rows()).find((item) => item.title === 'A lamp')
    expect(row.values[id('Requester')]).toEqual([viewer.id])
    // They may still not add a row by hand, or publish the form.
    expect((await wiki.request('POST', `/api/bases/${view.baseId}/rows`, viewer.token, { title: 'By hand' })).status).toBe(403)
    expect((await publish('public', viewer, view.id)).status).toBe(403)
    expect((await wiki.request('DELETE', `/api/base-views/${view.id}/form`, viewer.token)).status).toBe(403)
    expect((await wiki.must('GET', `/api/base-views/${view.id}/form`, viewer.token)).form).toEqual({ canEdit: false, audience: 'members', token })
    expect((await wiki.request('GET', `/api/base-views/${view.id}/form`, outsider.token)).status).toBe(404)
  }, TIMEOUT_MS)

  test('takes the files that whoever answers has uploaded, and no other', async () => {
    const { wiki, admin, owner, viewer, id, fields, addView, publish, answer, rows } = await setUp()
    const view = await addView({ form: { fields: [...fields, { property: id('Attachment') }] } })
    const token = (await publish('members', owner, view.id)).body.form.token as string
    const upload = async (account: Account, name: string): Promise<string> => {
      const body = new FormData()
      body.set('file', new File([`contents of ${name}`], name, { type: 'text/plain' }))
      const response = await wiki.app.handle(new Request('http://localhost/api/assets', { method: 'POST', headers: { authorization: `Bearer ${account.token}` }, body }))
      expect(response.status).toBe(200)
      return ((await response.json()) as { id: string }).id
    }
    const theirs = await upload(admin, 'salaries.txt')
    const own = await upload(viewer, 'photo.txt')
    const values = { title: 'A lamp', [id('Details')]: 'It is dark.' }

    const borrowed = await answer(token, { ...values, [id('Attachment')]: [theirs] }, viewer)
    expect([borrowed.status, borrowed.body.error.message]).toEqual([422, 'Only files that you have uploaded can be sent'])
    later(61)
    expect((await answer(token, { ...values, [id('Attachment')]: [own] }, viewer)).status).toBe(200)
    expect((await rows())[0].values[id('Attachment')]).toEqual([own])
  }, TIMEOUT_MS)

  test('closes when someone changes it who could not open it, and is taken over by whoever can', async () => {
    const { wiki, admin, owner, id, view, saveView, publish, publication, load } = await setUp()
    const token = (await publish('members')).body.form.token as string
    const changed = { form: { fields: [{ property: id('Details') }, { property: id('Budget code') }] } }

    await saveView(view, changed, admin)
    expect(await publication(admin)).toMatchObject({ audience: 'members', owner: 'admin' })
    expect((await load(token, owner)).body.form.fields.map((field: any) => field.label)).toEqual(['', 'Details', 'Budget code'])

    // Removing the view closes the form for good.
    await wiki.must('DELETE', `/api/base-views/${view.id}`, admin.token)
    expect((await load(token, owner)).status).toBe(404)
  }, TIMEOUT_MS)
})

describe('a form view', () => {
  test('is a view of the Base itself, names only what can be asked, and comes back closed from a backup', async () => {
    const { wiki, admin, baseId, id, view, addView, publish, load } = await setUp()
    expect((await wiki.request('POST', `/api/bases/${baseId}/views`, admin.token, { name: 'Bad', type: 'form', config: { form: { fields: [{ property: id('Requester') }] } } })).status).toBe(422)
    await wiki.must('POST', '/api/pages', admin.token, { path: 'docs/other', title: 'Other', content: '', status: 'verified' })
    const embedded = await wiki.request('POST', `/api/bases/${baseId}/views`, admin.token, { name: 'Here', type: 'form', page: 'docs/other' })
    expect([embedded.status, (embedded.body.error as any).message]).toEqual([422, 'A form is a view of the Base itself, not of a page'])
    expect((await addView({})).config).toEqual({})

    const token = (await publish('public')).body.form.token as string
    const file = await wiki.must('GET', '/api/export/site', admin.token) as any
    const saved = file.bases[0].views.find((item: any) => item.id === view.id)
    expect(saved.config.form.fields).toHaveLength(2)
    expect(JSON.stringify(file)).not.toContain(token)
    // Restored over the Base that is there, with the form still open.
    await wiki.must('POST', '/api/import/site', admin.token, file)
    expect((await load(token)).status).toBe(404)
    expect((await wiki.must('GET', `/api/base-views/${view.id}/form`, admin.token) as any).form.audience).toBeNull()
  }, TIMEOUT_MS)
})
