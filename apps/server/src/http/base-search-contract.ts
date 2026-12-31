/**
 * The search of the wiki over the values of Bases, the same for every database and search engine.
 * Above all: nobody learns of a row, a Base or a title from a search who may not read it.
 */
import { expect, test } from 'bun:test'
import { type Account, type Json, type createWiki, callTool } from './mcp-test-support.ts'

const TIMEOUT_MS = 300_000

export interface SearchWiki extends ReturnType<typeof createWiki> {
  /** Waited for before a search, for an index that is written behind the pages. */
  readonly settle?: () => Promise<void>
}

interface Found {
  readonly total: number
  readonly titles: string[]
  readonly hits: { path: string; title: string; kind: string; snippet: string }[]
  /** The whole answer, to look for what must not be in it. */
  readonly raw: string
}

const setUp = async (start: () => Promise<SearchWiki> | SearchWiki) => {
  const wiki = await start()
  const admin = await wiki.account('admin')
  const editor = await wiki.editor(admin, 'Editha')
  /** Left out of every restriction below. */
  const other = await wiki.editor(admin, 'Otto')

  const page = async (path: string, title = path, content = '', status = 'verified'): Promise<void> => {
    await wiki.must('POST', '/api/pages', admin.token, { path, title, content, status })
  }
  const base = async (path: string): Promise<string> => {
    await page(path)
    return ((await wiki.must('POST', '/api/bases', admin.token, { page: path })).base as Json).id as string
  }
  const detail = async (baseId: string): Promise<Json> => (await wiki.must('GET', `/api/bases/${baseId}`, admin.token)).base as Json
  const propertyId = async (baseId: string, name: string): Promise<string> =>
    ((await detail(baseId)).properties as Json[]).find((property) => property.name === name)!.id as string
  const optionId = async (baseId: string, property: string, name: string): Promise<string> => {
    const found = ((await detail(baseId)).properties as Json[]).find((item) => item.name === property)!
    return ((found.config as Json).options as Json[]).find((option) => option.name === name)!.id as string
  }
  const addProperty = async (baseId: string, name: string, type: string, config?: Json): Promise<string> => {
    // New options are told apart by an id that the caller chooses.
    const options = (config?.options as Json[] | undefined)?.map((option) => ({ id: crypto.randomUUID(), ...option }))
    await wiki.must('POST', `/api/bases/${baseId}/properties`, admin.token, {
      name, type, config: options ? { ...config, options } : config, expectedVersion: (await detail(baseId)).schemaVersion,
    })
    return propertyId(baseId, name)
  }
  const changeProperty = async (baseId: string, id: string, patch: Json): Promise<void> => {
    await wiki.must('PATCH', `/api/bases/${baseId}/properties/${id}`, admin.token, { ...patch, expectedVersion: (await detail(baseId)).schemaVersion })
  }
  const addRow = async (baseId: string, title: string, values: Json = {}, content?: string): Promise<Json> => {
    const row = (await wiki.must('POST', `/api/bases/${baseId}/rows`, admin.token, { title, values })).row as Json
    if (content !== undefined) await wiki.must('PUT', `/api/page?path=${row.path as string}`, admin.token, { content })
    return row
  }
  const setValues = async (baseId: string, row: Json, values: Json): Promise<void> => {
    await wiki.must('PATCH', `/api/bases/${baseId}/rows/${row.id as string}`, admin.token, { values })
  }
  /** Only the administrator and Editha may read. */
  const restrict = async (path: unknown, scope: 'page' | 'subtree' = 'page'): Promise<void> => {
    await wiki.must('PUT', '/api/page/access', admin.token, {
      path, scope, members: [{ subjectType: 'user', subjectId: editor.id, role: 'editor' }],
    })
  }
  const lift = async (path: unknown): Promise<void> => {
    await wiki.must('DELETE', `/api/page/access?path=${encodeURIComponent(path as string)}`, admin.token)
  }
  const search = async (account: Account | null, query: string, more = ''): Promise<Found> => {
    await wiki.settle?.()
    const body = await wiki.must('GET', `/api/search?q=${encodeURIComponent(query)}&limit=100${more}`, account?.token)
    const hits = body.hits as Found['hits']
    return { total: body.total as number, titles: hits.map(({ title }) => title).sort(), hits, raw: JSON.stringify(body) }
  }
  return { wiki, admin, editor, other, page, base, detail, propertyId, optionId, addProperty, changeProperty, addRow, setValues, restrict, lift, search }
}

export const baseValueSearchTests = (start: () => Promise<SearchWiki> | SearchWiki): void => {
  test('finds a row by what stands in its values', async () => {
    const t = await setUp(start)
    const tasks = await t.base('docs/tasks')
    const projects = await t.base('docs/projects')
    const status = await t.addProperty(tasks, 'State', 'status', { options: [{ name: 'Blocked', color: 'red', group: 'doing' }, { name: 'Done', color: 'green', group: 'done' }] })
    const areas = await t.addProperty(tasks, 'Area', 'multi_select', { options: [{ name: 'Backend', color: 'blue' }, { name: 'Billing', color: 'pink' }] })
    const notes = await t.addProperty(tasks, 'Notes', 'long_text')
    const owner = await t.addProperty(tasks, 'Owner', 'person')
    const due = await t.addProperty(tasks, 'Due', 'date', { withTime: true })
    const points = await t.addProperty(tasks, 'Points', 'number')
    const link = await t.addProperty(tasks, 'Link', 'url')
    const mail = await t.addProperty(tasks, 'Contact', 'email')
    const phone = await t.addProperty(tasks, 'Phone', 'phone')
    const spec = await t.addProperty(tasks, 'Spec', 'page')
    await t.addProperty(tasks, 'Ready', 'checkbox')
    const project = await t.addProperty(tasks, 'Project', 'relation', { relation: { base: projects, twoWay: true, inverseName: 'Work' } })
    await t.page('docs/spec', 'Kestrel specification')
    const apollo = await t.addRow(projects, 'Apollo')
    const login = await t.addRow(tasks, 'Fix login', {
      [status]: await t.optionId(tasks, 'State', 'Blocked'),
      [areas]: [await t.optionId(tasks, 'Area', 'Backend'), await t.optionId(tasks, 'Area', 'Billing')],
      [notes]: 'Waiting for the Kerberos ticket.\n請求書の確認が必要です。 Пишет МОСКВА, 100% sure, under_score.',
      [owner]: [t.editor.id],
      [due]: { start: '2027-03-14T09:30', timeZone: 'Asia/Tokyo' },
      [points]: 1250,
      [link]: 'https://tracker.example/JIRA-77',
      [mail]: 'hopper@example.org',
      [phone]: '+81 3-1234-5678',
      [spec]: [(await t.wiki.must('GET', '/api/page?path=docs/spec', t.admin.token) as { page: Json }).page.id],
      [project]: [apollo.id],
    })
    await t.addRow(tasks, 'Write minutes', { [status]: await t.optionId(tasks, 'State', 'Done') })
    await t.addRow(tasks, 'Paint fence', { [owner]: [(await t.wiki.account('佐藤 花')).id] })
    // A name is found with the space between its parts, and without it.
    for (const query of ['佐藤', '佐藤 花', '佐藤花']) {
      expect([query, (await t.search(t.other, query)).titles]).toEqual([query, ['Paint fence']])
    }

    for (const query of [
      'blocked', 'Block', 'backend', 'billing', 'kerberos', '請求書', '確認', 'москва', '100%', 'under_score', 'editha',
      '2027-03-14', '09:30', '1250', 'JIRA-77', 'tracker.example', 'hopper@example.org', '1234-5678', 'kestrel',
      '"kerberos ticket"', 'login blocked', 'fix "jira-77" backend',
    ]) {
      expect([query, (await t.search(t.other, query)).titles.filter((title) => title === 'Fix login')]).toEqual([query, ['Fix login']])
    }
    // Both sides of a relation: the task by its project, and the project by its task.
    expect((await t.search(t.other, 'apollo')).titles).toEqual(['Apollo', 'Fix login'])
    expect((await t.search(t.other, 'fix login')).titles).toContain('Apollo')
    // A word is found from its start, the zone of a date is not a word of it, and a check mark has none.
    for (const query of ['lock', 'erberos', '00%', 'tokyo', 'asia', '250', 'ready', 'true', 'state', 'login done', 'kerberos zebra', 'blocked -kerberos']) {
      expect([query, (await t.search(t.other, query)).total]).toEqual([query, 0])
    }
    expect((await t.search(t.other, 'write -blocked')).titles).toEqual(['Write minutes'])
    // The project shows the task by its title, and has no area of its own.
    expect((await t.search(t.other, 'fix -backend')).titles).toEqual(['Apollo'])

    const [hit] = (await t.search(t.other, 'kerberos')).hits
    expect([hit!.kind, hit!.path]).toEqual(['property', login.path as string])
    expect(hit!.snippet).toContain('Notes: ')
    expect(hit!.snippet).toContain('<mark>Kerberos</mark>')
    // The excerpt goes on with what tells rows of one title apart: choices, people and dates.
    expect((await t.search(t.other, 'blocked')).hits[0]!.snippet).toBe('State: <mark>Blocked</mark> · Owner: Editha · Due: 2027-03-14 09:30')
    // A day or a month is found as people write it.
    for (const query of ['2027-03-14', '2027/03/14', '2027/3/14', '3/14', '3月14日', '2027年3月14日', '2027/3', '2027年3月', '3/14 blocked']) {
      expect([query, (await t.search(t.other, query)).titles]).toEqual([query, ['Fix login']])
    }
    for (const query of ['3/15', '2027/04', '2026/03/14', '14/3', '3/14 -3/14']) expect([query, (await t.search(t.other, query)).total]).toEqual([query, 0])
    expect((await t.search(t.other, '3/14')).hits[0]!.snippet).toContain('Due: 2027-<mark>03-14</mark> 09:30')
    expect((await t.search(t.other, 'kerberos blocked')).hits[0]!.snippet).toContain('State: <mark>Blocked</mark> · Notes: ')

    // A word in the title, the text and a value still lists the row once.
    await t.addRow(tasks, 'Heron release', { [notes]: 'heron heron' }, 'The heron flies.')
    const heron = await t.search(t.other, 'heron')
    expect([heron.total, heron.titles]).toEqual([1, ['Heron release']])
    // Words may be spread over the title, the text and the values.
    expect((await t.search(t.other, 'release flies heron')).titles).toEqual(['Heron release'])
    await t.addRow(tasks, 'Plain', { [notes]: 'ibis' }, 'Contains a vulture.')
    expect((await t.search(t.other, 'ibis vulture')).titles).toEqual(['Plain'])
    expect((await t.search(t.other, 'ibis -vulture')).total).toBe(0)
  }, TIMEOUT_MS)

  test('writes excerpts that cannot run', async () => {
    const t = await setUp(start)
    const tasks = await t.base('docs/tasks')
    const notes = await t.addProperty(tasks, '<b>Notes</b>', 'text')
    const kind = await t.addProperty(tasks, 'Kind', 'select', { options: [{ name: '<script>x</script>', color: 'red' }] })
    await t.addRow(tasks, 'Row', { [notes]: '<img src=x onerror=alert(1)> osprey', [kind]: await t.optionId(tasks, 'Kind', '<script>x</script>') })
    const [hit] = (await t.search(t.other, 'osprey')).hits
    expect(hit!.snippet).not.toContain('<img')
    expect(hit!.snippet).not.toContain('<b>')
    expect(hit!.snippet).not.toContain('<script')
    expect(hit!.snippet).toContain('<mark>osprey</mark>')
  }, TIMEOUT_MS)

  test('tells nothing of rows, Bases and titles that the reader may not see', async () => {
    const t = await setUp(start)
    const tasks = await t.base('docs/tasks')
    const projects = await t.base('docs/projects')
    const notes = await t.addProperty(tasks, 'Notes', 'text')
    const spec = await t.addProperty(tasks, 'Spec', 'page')
    const project = await t.addProperty(tasks, 'Project', 'relation', { relation: { base: projects, twoWay: true, inverseName: 'Work' } })
    await t.page('docs/spec', 'Kestrel specification')
    const specId = ((await t.wiki.must('GET', '/api/page?path=docs/spec', t.admin.token)).page as Json).id as string
    const zephyr = await t.addRow(projects, 'Zephyr takeover')
    const open = await t.addRow(tasks, 'Open task', { [notes]: 'magpie in the open', [spec]: [specId], [project]: [zephyr.id] })
    const hidden = await t.addRow(tasks, 'Secret merger', { [notes]: 'magpie behind doors', [spec]: [specId] })
    await t.restrict(hidden.path)

    // A hidden row is not counted, not listed and not quoted.
    const seen = await t.search(t.other, 'magpie')
    expect([seen.total, seen.titles]).toEqual([1, ['Open task']])
    for (const secret of ['Secret merger', 'behind doors', hidden.path as string]) expect(seen.raw).not.toContain(secret)
    expect((await t.search(t.editor, 'magpie')).titles).toEqual(['Open task', 'Secret merger'])
    for (const query of ['doors', 'merger', 'kestrel doors']) expect((await t.search(t.other, query)).total).toBe(0)
    for (const account of [t.other, null]) {
      expect((await t.search(account, 'kestrel', '&limit=1&offset=1')).total).toBe(2)
    }

    // The title of a linked page or row only to who may see it.
    expect((await t.search(t.other, 'zephyr')).titles).toEqual(['Open task', 'Zephyr takeover'])
    await t.restrict(zephyr.path)
    expect((await t.search(t.other, 'zephyr')).total).toBe(0)
    expect((await t.search(t.other, 'open zephyr')).total).toBe(0)
    // A hidden title may not rule a row out either: that would tell that the word is there.
    expect((await t.search(t.other, 'magpie -zephyr')).titles).toEqual(['Open task'])
    expect((await t.search(t.editor, 'magpie -zephyr')).titles).toEqual(['Secret merger'])
    await t.lift(zephyr.path)
    // A relation to a Base that is hidden is not there, even when the linked row can be read.
    await t.restrict('docs/projects')
    expect((await t.search(t.other, 'zephyr')).titles).toEqual(['Zephyr takeover'])
    expect((await t.search(t.other, 'zephyr')).hits[0]!.kind).toBe('page')
    await t.lift('docs/projects')
    await t.restrict('docs/spec')
    expect((await t.search(t.other, 'kestrel')).total).toBe(0)
    await t.lift('docs/spec')

    // Without the page of the Base, the rows are pages, and their values are nobody's business.
    await t.restrict('docs/tasks')
    for (const query of ['magpie', 'open magpie']) expect([query, (await t.search(t.other, query)).total]).toEqual([query, 0])
    expect((await t.search(t.other, 'kestrel')).titles).toEqual(['Kestrel specification'])
    const asPage = await t.search(t.other, 'open task')
    expect([asPage.titles, asPage.hits[0]!.kind]).toEqual([['Open task'], 'page'])
    expect(asPage.raw).not.toContain('magpie')
    expect((await t.search(t.other, 'open -magpie')).titles).toEqual(['Open task'])
    expect((await t.search(t.editor, 'magpie')).total).toBe(2)
    // A rule on a whole subtree, and somebody who is not signed in.
    await t.lift('docs/tasks')
    await t.restrict('docs', 'subtree')
    for (const account of [t.other, null]) expect((await t.search(account, 'magpie')).total).toBe(0)
    await t.lift('docs')
    expect((await t.search(null, 'magpie')).titles).toEqual(['Open task'])

    // A draft is for those who can edit it.
    await t.wiki.must('PUT', `/api/page?path=${open.path as string}`, t.admin.token, { status: 'draft' })
    expect((await t.search(null, 'magpie')).total).toBe(0)
    expect((await t.search(t.other, 'magpie')).titles).toEqual(['Open task'])

    // What an AI client searches with a key of its owner holds to the same.
    for (const [account, titles] of [[t.other, ['Open task']], [t.editor, ['Open task', 'Secret merger']]] as const) {
      const answer = await callTool(t.wiki, await t.wiki.key(account), 'search', { query: 'magpie' })
      expect(answer.refusal).toBeNull()
      expect((answer.data.hits as Json[]).map(({ title }) => title).sort()).toEqual([...titles])
      expect(answer.data.total).toBe(titles.length)
    }
  }, TIMEOUT_MS)

  test('follows changes of values, properties, rows and Bases', async () => {
    const t = await setUp(start)
    const tasks = await t.base('docs/tasks')
    const state = await t.addProperty(tasks, 'State', 'select', { options: [{ name: 'Plover', color: 'red' }] })
    const notes = await t.addProperty(tasks, 'Notes', 'text')
    const count = await t.addProperty(tasks, 'Count', 'text')
    const plover = await t.optionId(tasks, 'State', 'Plover')
    const row = await t.addRow(tasks, 'Task', { [state]: plover, [notes]: 'curlew', [count]: 'seven' })
    const total = async (query: string): Promise<number> => (await t.search(t.other, query)).total

    await t.setValues(tasks, row, { [notes]: 'dunlin' })
    expect([await total('curlew'), await total('dunlin')]).toEqual([0, 1])
    await t.changeProperty(tasks, state, { config: { options: [{ id: plover, name: 'Godwit', color: 'red' }] } })
    expect([await total('plover'), await total('godwit')]).toEqual([0, 1])
    // A new type: the option names become the text.
    await t.changeProperty(tasks, state, { type: 'text' })
    expect([await total('godwit'), await total('plover')]).toEqual([1, 0])
    // A type that cannot hold the word loses it.
    await t.changeProperty(tasks, count, { type: 'number', acceptLoss: true })
    expect(await total('seven')).toBe(0)
    await t.wiki.must('DELETE', `/api/bases/${tasks}/properties/${notes}?expectedVersion=${(await t.detail(tasks)).schemaVersion as number}`, t.admin.token)
    expect(await total('dunlin')).toBe(0)

    await t.wiki.must('DELETE', `/api/page?path=${row.path as string}`, t.admin.token)
    expect(await total('godwit')).toBe(0)
    await t.wiki.must('POST', '/api/page/restore', t.admin.token, { path: row.path })
    expect(await total('godwit')).toBe(1)
    // The page of the Base in the trash hides the values, and brings them back.
    await t.wiki.must('DELETE', '/api/page?path=docs/tasks', t.admin.token)
    expect(await total('godwit')).toBe(0)
    await t.wiki.must('POST', '/api/page/restore', t.admin.token, { path: 'docs/tasks' })
    expect(await total('godwit')).toBe(1)
    // A moved row keeps being found, where it is now.
    await t.wiki.must('POST', '/api/page/move', t.admin.token, { oldPath: row.path, newPath: 'docs/elsewhere' })
    expect((await t.search(t.other, 'godwit')).hits.map(({ path }) => path)).toEqual(['docs/elsewhere'])

    const second = await t.addRow(tasks, 'Second', {})
    await t.setValues(tasks, second, { [state]: 'godwit too' })
    expect(await total('godwit')).toBe(2)
    await t.wiki.must('DELETE', `/api/bases/${tasks}/rows/${second.id as string}`, t.admin.token)
    expect(await total('godwit')).toBe(1)
    await t.wiki.must('DELETE', `/api/bases/${tasks}`, t.admin.token)
    expect(await total('godwit')).toBe(0)
  }, TIMEOUT_MS)

  test('counts and pages through many rows with the filters of the search', async () => {
    const t = await setUp(start)
    const tasks = await t.base('docs/tasks')
    const tag = await t.addProperty(tasks, 'Tag', 'select', { options: [{ name: 'Sandpiper', color: 'red' }] })
    const sandpiper = await t.optionId(tasks, 'Tag', 'Sandpiper')
    const rows: Json[] = []
    for (let index = 0; index < 23; index += 1) rows.push(await t.addRow(tasks, `Row ${String(index).padStart(2, '0')}`, { [tag]: sandpiper }))
    for (const row of rows.slice(0, 4)) await t.restrict(row.path)
    await t.page('docs/bird', 'Sandpiper')
    await t.page('docs/field', 'Field guide', 'A sandpiper wades.')

    const pages: string[] = []
    for (let offset = 0; offset < 30; offset += 6) {
      const found = await t.search(t.other, 'sandpiper', `&limit=6&offset=${offset}`)
      expect(found.total).toBe(21)
      pages.push(...found.hits.map(({ title }) => title))
    }
    expect(pages).toHaveLength(21)
    expect(new Set(pages).size).toBe(21)
    // A page that is called so comes first.
    expect(pages[0]).toBe('Sandpiper')
    expect((await t.search(t.editor, 'sandpiper')).total).toBe(25)
    expect((await t.search(t.other, 'sandpiper', '&sort=recent')).total).toBe(21)
    expect((await t.search(t.other, 'sandpiper', '&scope=title')).titles).toEqual(['Sandpiper'])
    expect((await t.search(t.other, 'sandpiper', '&type=attachment')).total).toBe(0)
    expect((await t.search(t.other, 'sandpiper', `&pathPrefix=${encodeURIComponent(rows[5]!.path as string)}`)).titles).toEqual(['Row 05'])
    expect((await t.search(t.other, 'sandpiper', '&status=draft')).total).toBe(0)
    expect((await t.search(t.other, 'sandpiper', '&spaceKey=nowhere')).total).toBe(0)
    expect((await t.search(t.other, 'sandpiper', `&updatedAfter=${Date.now() + 100_000}`)).total).toBe(0)
  }, TIMEOUT_MS)

  /** Whatever happens in whatever order, a search answers as reading the Base answers. */
  test('agrees with what each reader can read after any order of changes', async () => {
    const seed = Number(process.env.KAWAII_WIKI_TEST_SEED ?? Math.floor(Math.random() * 1e9))
    let state = seed
    const random = (below: number): number => {
      state = (state * 48_271) % 2_147_483_647
      return state % below
    }
    const t = await setUp(start)
    const tasks = await t.base('docs/tasks')
    const names = ['Avocet', 'Bittern', 'Crake']
    const words = ['dipper', 'egret', 'fulmar']
    const status = await t.addProperty(tasks, 'State', 'select', { options: names.map((name) => ({ name, color: 'red' })) })
    const notes = await t.addProperty(tasks, 'Notes', 'text')
    const ids = await Promise.all(names.map((name) => t.optionId(tasks, 'State', name)))
    const rows = []
    for (let index = 0; index < 6; index += 1) {
      rows.push({ row: await t.addRow(tasks, `Item ${index}`), restricted: false, trashed: false })
    }
    let baseRestricted = false
    const history: string[] = []

    for (let step = 0; step < 40; step += 1) {
      const item = rows[random(rows.length)]!
      const operation = random(7)
      history.push(`${operation}:${rows.indexOf(item)}`)
      if (operation === 0 && !item.trashed) await t.setValues(tasks, item.row, { [status]: random(4) === 0 ? null : ids[random(ids.length)]! })
      else if (operation === 1 && !item.trashed) await t.setValues(tasks, item.row, { [notes]: `${words[random(3)]} ${words[random(3)]}` })
      else if (operation === 2 && !item.trashed) {
        await (item.restricted ? t.lift : t.restrict)(item.row.path)
        item.restricted = !item.restricted
      } else if (operation === 3) {
        await (baseRestricted ? t.lift : t.restrict)('docs/tasks')
        baseRestricted = !baseRestricted
      } else if (operation === 4) {
        if (item.trashed) await t.wiki.must('POST', '/api/page/restore', t.admin.token, { path: item.row.path })
        else await t.wiki.must('DELETE', `/api/page?path=${item.row.path as string}`, t.admin.token)
        item.trashed = !item.trashed
      } else if (operation === 5) {
        const at = random(names.length)
        names[at] = names[at]!.endsWith('x') ? names[at]!.slice(0, -1) : `${names[at]}x`
        await t.changeProperty(tasks, status, { config: { options: names.map((name, index) => ({ id: ids[index]!, name, color: 'red' })) } })
      } else if (operation === 6) {
        const type = ((await t.detail(tasks)).properties as Json[]).find(({ id }) => id === notes)!.type
        await t.changeProperty(tasks, notes, { type: type === 'text' ? 'long_text' : 'text' })
      }
      if (step % 4 !== 3) continue

      const word = random(2) ? words[random(3)]! : names[random(3)]!.toLowerCase()
      for (const account of [t.other, t.editor]) {
        const answer = await t.wiki.request('POST', `/api/bases/${tasks}/query`, account.token, { limit: 100 })
        const readable = (answer.status === 200 ? answer.body.rows : []) as Json[]
        const expected = readable.filter(({ values }) => {
          const option = ids.indexOf((values as Json)[status] as string)
          const texts = [option < 0 ? '' : names[option]!, ((values as Json)[notes] ?? '') as string]
          return texts.some((text) => text.toLowerCase().split(' ').some((part) => part.startsWith(word)))
        }).map(({ title }) => title as string).sort()
        const found = await t.search(account, word)
        expect({ seed, history: history.join(' '), word, titles: found.titles, total: found.total })
          .toEqual({ seed, history: history.join(' '), word, titles: expected, total: expected.length })
      }
    }
  }, TIMEOUT_MS)
}
