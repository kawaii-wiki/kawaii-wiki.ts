/**
 * A large Base, the same for every database: it is filled by CSV, read to its end, sorted, filtered,
 * grouped, searched, changed and exported. The bounds are many times what a developer's laptop takes,
 * so that only something that has become far slower fails them, and not a busy machine.
 */
import { expect, test } from 'bun:test'
import type { Json, createWiki } from './mcp-test-support.ts'

type Wiki = ReturnType<typeof createWiki>

/** One answer to one person. A query gives up on itself after 5 seconds. */
const ANSWER_MS = 15_000
/** One part of an import: 100 rows. */
const PART_MS = 60_000
const TIMEOUT_MS = 900_000

const within = async <T>(milliseconds: number, what: string, work: () => Promise<T>): Promise<T> => {
  const started = performance.now()
  const value = await work()
  const took = performance.now() - started
  if (took > milliseconds) throw new Error(`${what} took ${Math.round(took)} ms, more than ${milliseconds}`)
  return value
}

export const baseLoadTests = (start: () => Promise<Wiki> | Wiki, size: number): void => {
  test(`a Base of ${size} rows is filled, read to its end, searched and exported`, async () => {
    const wiki = await start()
    const admin = await wiki.account('admin')
    await wiki.must('POST', '/api/pages', admin.token, { path: 'stock', title: 'Stock', content: '', status: 'verified' })
    const { base } = await wiki.must('POST', '/api/bases', admin.token, {
      page: 'stock',
      properties: [
        { name: 'Number', type: 'number' },
        { name: 'Note', type: 'text' },
        { name: 'Tag', type: 'select', config: { options: [{ id: 'odd', name: 'Odd' }, { id: 'even', name: 'Even' }] } },
      ],
    }) as { base: { id: string; properties: { id: string }[] } }
    const [number, note, tag] = base.properties.map(({ id }) => id) as [string, string, string]
    const at = `/api/bases/${base.id}`

    for (let from = 0; from < size; from += 100) {
      const rows = Array.from({ length: Math.min(100, size - from) }, (_, index) => {
        const n = from + index
        return [`Item ${n}`, String(n), `crate-${n}`, n % 2 ? 'Odd' : 'Even']
      })
      const answer = await within(PART_MS, `rows from ${from}`, () =>
        wiki.must('POST', `${at}/import`, admin.token, { columns: ['title', number, note, tag], rows, importId: 'load', firstRow: from + 1 }))
      expect(answer).toMatchObject({ created: rows.length })
    }

    const query = (body: Json): Promise<Json> => within(ANSWER_MS, JSON.stringify(body), () => wiki.must('POST', `${at}/query`, admin.token, body))
    const titles = (answer: Json): string[] => (answer.rows as { title: string }[]).map(({ title }) => title)

    expect(await query({ count: true, sorts: [{ property: number, direction: 'desc' }], limit: 3 }))
      .toMatchObject({ total: size, rows: [{ title: `Item ${size - 1}` }, { title: `Item ${size - 2}` }, { title: `Item ${size - 3}` }] })
    expect(titles(await query({ filter: { property: note, operator: 'is', value: `crate-${size - 7}` } }))).toEqual([`Item ${size - 7}`])
    expect(titles(await query({ search: `Item ${size - 11}` }))).toEqual([`Item ${size - 11}`])
    expect(await query({ groupBy: [tag], aggregates: [{ property: number, function: 'sum' }], count: true }))
      .toMatchObject({ total: size, aggregates: [{ value: size * (size - 1) / 2 }], groups: [{ key: 'odd', total: size / 2 }, { key: 'even', total: size / 2 }] })

    // Page by page to the end: every row once, in order.
    const seen: string[] = []
    let cursor: unknown = null
    do {
      const answer: Json = await query({ sorts: [{ property: number, direction: 'asc' }], limit: 200, ...(cursor ? { cursor } : {}) })
      seen.push(...titles(answer))
      cursor = answer.cursor
    } while (cursor && seen.length <= size)
    expect(seen).toEqual(Array.from({ length: size }, (_, index) => `Item ${index}`))

    // Twenty people look at once.
    const together = await within(ANSWER_MS * 4, 'twenty queries at once', () => Promise.all(Array.from({ length: 20 }, () =>
      wiki.request('POST', `${at}/query`, admin.token, { sorts: [{ property: note, direction: 'asc' }], count: true }))))
    expect(together.map(({ status }) => status)).toEqual(Array<number>(20).fill(200))

    const found = await within(ANSWER_MS, 'the search of the wiki', () => wiki.must('GET', `/api/search?q=crate-${size - 13}`, admin.token))
    expect(JSON.stringify(found)).toContain(`Item ${size - 13}`)

    // The work of every day stays as quick on a Base of this size.
    const added = (await within(ANSWER_MS, 'a new row', () => wiki.must('POST', `${at}/rows`, admin.token, { title: 'One more' }))).row as { id: string }
    const first = (await query({ limit: 1 })).rows as { id: string }[]
    await within(ANSWER_MS, 'a row moved to the front', () => wiki.must('PATCH', `${at}/rows/${added.id}`, admin.token, { before: first[0]!.id }))
    await within(ANSWER_MS, 'a changed cell', () => wiki.must('PATCH', `${at}/rows/${added.id}`, admin.token, { values: { [number]: -1 } }))
    expect(titles(await query({ limit: 1 }))).toEqual(['One more'])

    const file = await within(ANSWER_MS * 4, 'the export', async () => {
      const response = await wiki.app.handle(new Request(`http://localhost${at}/export`, {
        method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${admin.token}` }, body: '{}',
      }))
      expect(response.status).toBe(200)
      return await response.text()
    })
    expect(file.trimEnd().split(/\r?\n/)).toHaveLength(size + 2)
  }, TIMEOUT_MS)
}
