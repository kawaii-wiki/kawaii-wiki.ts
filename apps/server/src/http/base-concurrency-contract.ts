/**
 * People who write to one Base at once, the same for every database. What somebody was told was saved
 * is there afterwards, and whoever came too late is told so.
 *
 * `start` gives one wiki, or several server processes on one database: the requests are dealt out among
 * them, so that nothing may rest on what one process remembers.
 */
import { expect, test } from 'bun:test'
import type { Account, Json, createWiki } from './mcp-test-support.ts'

const TIMEOUT_MS = 120_000
type Wiki = ReturnType<typeof createWiki>
type Answer = { status: number; body: Json }
type Row = { id: string; title: string; version: number; values: Record<string, unknown> }

const setUp = async (start: () => Promise<readonly Wiki[]> | readonly Wiki[]) => {
  const wikis = await start()
  const first = wikis[0]!
  const admin: Account = await first.account('admin')
  await first.must('POST', '/api/pages', admin.token, { path: 'work', title: 'Work', content: '', status: 'verified' })
  const id = ((await first.must('POST', '/api/bases', admin.token, { page: 'work' })).base as Json).id as string
  let turn = 0
  /** One request, each from the next process. */
  const send = (method: string, path: string, body?: unknown): Promise<Answer> => wikis[turn++ % wikis.length]!.request(method, path, admin.token, body)
  const must = (method: string, path: string, body?: unknown): Promise<Json> => wikis[turn++ % wikis.length]!.must(method, path, admin.token, body)
  const detail = async (baseId = id): Promise<Json> => (await must('GET', `/api/bases/${baseId}`)).base as Json
  const addProperty = async (name: string, type: string, config?: Json, baseId = id): Promise<string> => {
    await must('POST', `/api/bases/${baseId}/properties`, { name, type, ...(config ? { config } : {}), expectedVersion: (await detail(baseId)).schemaVersion })
    return ((await detail(baseId)).properties as Json[]).find((property) => property.name === name)!.id as string
  }
  const addRow = async (title: string, values: Json = {}, baseId = id): Promise<Row> => (await must('POST', `/api/bases/${baseId}/rows`, { title, values })).row as Row
  const row = async (rowId: string, baseId = id): Promise<Row> => (await must('GET', `/api/bases/${baseId}/rows/${rowId}`)).row as Row
  const patch = (rowId: string, body: Json, baseId = id): Promise<Answer> => send('PATCH', `/api/bases/${baseId}/rows/${rowId}`, body)
  const allRows = async (): Promise<Row[]> => (await must('POST', `/api/bases/${id}/query`, { limit: 200 })).rows as Row[]
  return { id, send, must, detail, addProperty, addRow, row, patch, allRows }
}

const statuses = (answers: readonly Answer[]): number[] => answers.map(({ status }) => status).sort()

export const baseConcurrencyTests = (start: () => Promise<readonly Wiki[]> | readonly Wiki[]): void => {
  test('keeps every value when many fill in different cells of one row at once', async () => {
    const t = await setUp(start)
    const cells: string[] = []
    for (let index = 0; index < 12; index += 1) cells.push(await t.addProperty(`Field ${index}`, 'text'))
    const { id } = await t.addRow('Shared')
    const answers = await Promise.all(cells.map((cell, index) => t.patch(id, { values: { [cell]: `by writer ${index}` } })))
    expect(answers.filter(({ status }) => status !== 200).map(({ body }) => body)).toEqual([])
    expect((await t.row(id)).values).toMatchObject(Object.fromEntries(cells.map((cell, index) => [cell, `by writer ${index}`])))
  }, TIMEOUT_MS)

  test('counts every step when each writer looks again after being told', async () => {
    const t = await setUp(start)
    const count = await t.addProperty('Count', 'number')
    const { id } = await t.addRow('Counter', { [count]: 0 })
    const step = async (): Promise<void> => {
      for (let attempt = 0; attempt < 200; attempt += 1) {
        const now = await t.row(id)
        const answer = await t.patch(id, { values: { [count]: Number(now.values[count]) + 1 }, expectedVersion: now.version })
        if (answer.status === 200) return
        expect(answer.status).toBe(409)
      }
      throw new Error('never came through')
    }
    await Promise.all(Array.from({ length: 6 }, async () => { for (let round = 0; round < 5; round += 1) await step() }))
    expect((await t.row(id)).values[count]).toBe(30)
  }, TIMEOUT_MS)

  test('takes one of those who write over the same value, and tells the others', async () => {
    const t = await setUp(start)
    const note = await t.addProperty('Note', 'text')
    const { id } = await t.addRow('Contested', { [note]: 'old' })
    const writers = Array.from({ length: 8 }, (_, index) => `writer ${index}`)
    const answers = await Promise.all(writers.map((value) => t.patch(id, { values: { [note]: value }, expected: { [note]: 'old' } })))
    expect(statuses(answers)).toEqual([200, ...Array<number>(writers.length - 1).fill(409)])
    expect((await t.row(id)).values[note]).toBe(writers[answers.findIndex(({ status }) => status === 200)])
  }, TIMEOUT_MS)

  test('keeps every row that is added or moved at once', async () => {
    const t = await setUp(start)
    const titles = Array.from({ length: 20 }, (_, index) => `Row ${index}`)
    const added = await Promise.all(titles.map((title) => t.send('POST', `/api/bases/${t.id}/rows`, { title })))
    expect(added.filter(({ status }) => status !== 200).map(({ body }) => body)).toEqual([])
    const rows = await t.allRows()
    expect(rows.map(({ title }) => title).sort()).toEqual([...titles].sort())

    // Everybody puts a row of their own in front of the same one.
    const moved = await Promise.all(rows.slice(1, 11).map(({ id }) => t.patch(id, { before: rows[0]!.id })))
    expect(moved.filter(({ status }) => status !== 200).map(({ body }) => body)).toEqual([])
    const order = (await t.allRows()).map(({ title }) => title)
    expect([...order].sort()).toEqual([...titles].sort())
    expect(order.indexOf(rows[0]!.title)).toBeGreaterThanOrEqual(10)
  }, TIMEOUT_MS)

  test('keeps both of two settings that are changed at once', async () => {
    const t = await setUp(start)
    const template = async (name: string): Promise<string> => ((await t.must('POST', `/api/bases/${t.id}/templates`, { name })).template as Json).id as string
    const weekly = await template('Weekly')
    const lock = await Promise.all([
      t.send('PATCH', `/api/bases/${t.id}`, { locked: true }),
      t.send('PATCH', `/api/bases/${t.id}`, { defaultTemplate: weekly }),
    ])
    expect(statuses(lock)).toEqual([200, 200])
    expect(await t.detail()).toMatchObject({ locked: true, defaultTemplate: weekly })

    // Taking away the default template must not take away the lock that is set meanwhile.
    await t.must('PATCH', `/api/bases/${t.id}`, { locked: false })
    const removal = await Promise.all([
      t.send('PATCH', `/api/bases/${t.id}`, { locked: true }),
      t.send('DELETE', `/api/bases/${t.id}/templates/${weekly}`),
    ])
    expect(removal[0]!.status).toBe(200)
    // Where the lock came first, the template stays and its removal is refused.
    expect((await t.detail()).locked).toBe(true)
  }, TIMEOUT_MS)

  test('takes one of two changes to the properties and to a view, and tells the other', async () => {
    const t = await setUp(start)
    const { schemaVersion, views } = await t.detail() as { schemaVersion: number; views: Json[] }
    const properties = await Promise.all(['One', 'Two'].map((name) => t.send('POST', `/api/bases/${t.id}/properties`, { name, type: 'text', expectedVersion: schemaVersion })))
    expect(statuses(properties)).toEqual([200, 409])
    const view = views[0]!
    const renamed = await Promise.all(['Mine', 'Yours'].map((name) => t.send('PATCH', `/api/base-views/${view.id as string}`, { name, expectedVersion: view.version })))
    expect(statuses(renamed)).toEqual([200, 409])
  }, TIMEOUT_MS)

  test('loses no cell that is saved while its property changes its type', async () => {
    const t = await setUp(start)
    const size = await t.addProperty('Size', 'number')
    const rows: Row[] = []
    for (let index = 0; index < 10; index += 1) rows.push(await t.addRow(`Row ${index}`, { [size]: index }))
    const { schemaVersion } = await t.detail()
    const [changed, ...written] = await Promise.all([
      t.send('PATCH', `/api/bases/${t.id}/properties/${size}`, { type: 'text', expectedVersion: schemaVersion }),
      ...rows.map(({ id }, index) => t.patch(id, { values: { [size]: 1000 + index } })),
    ])
    expect([200, 409]).toContain(changed!.status)
    const converted = changed!.status === 200
    for (const [index, { id }] of rows.entries()) {
      // Saved, or told otherwise: a number that no longer fits the property is refused.
      const saved = written[index]!.status === 200
      if (!saved) expect([400, 409, 422]).toContain(written[index]!.status)
      const value = (await t.row(id)).values[size]
      expect(value).toBe(converted ? String(saved ? 1000 + index : index) : saved ? 1000 + index : index)
    }
  }, TIMEOUT_MS)

  test('keeps every link when many rows are linked to one at once', async () => {
    const t = await setUp(start)
    await t.must('POST', '/api/pages', { path: 'people', title: 'People', content: '', status: 'verified' })
    const people = ((await t.must('POST', '/api/bases', { page: 'people' })).base as Json).id as string
    const who = await t.addProperty('Who', 'relation', { relation: { base: people, twoWay: true, inverseName: 'Tasks' } })
    const inverse = ((await t.detail(people)).properties as Json[]).find((property) => property.name === 'Tasks')!.id as string
    const ada = await t.addRow('Ada', {}, people)
    const tasks: Row[] = []
    for (let index = 0; index < 10; index += 1) tasks.push(await t.addRow(`Task ${index}`))
    const linked = await Promise.all(tasks.map(({ id }) => t.patch(id, { values: { [who]: [ada.id] } })))
    expect(linked.filter(({ status }) => status !== 200).map(({ body }) => body)).toEqual([])
    expect([...(await t.row(ada.id, people)).values[inverse] as string[]].sort()).toEqual(tasks.map(({ id }) => id).sort())
  }, TIMEOUT_MS)
}
