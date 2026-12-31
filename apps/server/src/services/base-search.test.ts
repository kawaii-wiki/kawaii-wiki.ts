/** What a search over the values of a large Base may cost. What it finds is in `http/base-search-contract.ts`. */
import { describe, expect, test } from 'bun:test'
import { createBaseSearch, type BaseSearchOptions } from './base-search.ts'

const ROWS = 600
const ids = Array.from({ length: ROWS }, (_, index) => `row-${String(index).padStart(4, '0')}`)
const row = (id: string) => ({
  id, baseId: 'tasks', basePath: 'tasks', path: `tasks/${id}`, title: id, icon: '', coverUrl: '', coverPosition: '',
  description: '', labels: '[]', status: 'verified', spaceKey: '', locale: 'en', authorId: null, authorName: null, updatedAt: 0,
})
const cell = (rowId: string) => ({ rowId, propertyId: 'note', value: JSON.stringify(`remark on ${rowId}`) })

const setUp = () => {
  const reads = { cells: 0, rows: 0, texts: 0, excerpted: 0 }
  const search = createBaseSearch({
    repository: {
      properties: async () => [{ id: 'note', baseId: 'tasks', name: 'Note', type: 'text', config: '{}', position: 'a', createdAt: 0, updatedAt: 0 }],
      rowsAfter: async (after, limit) => ids.filter((id) => id > after).slice(0, limit).map((id) => ({ id, baseId: 'tasks' })),
      cellsBetween: async (after, upto) => {
        reads.cells += 1
        return ids.filter((id) => id > after && id <= upto).map(cell)
      },
      pagesAfter: async () => [],
      rows: async (asked) => {
        reads.rows += 1
        return asked.map(row)
      },
      textsHolding: async () => {
        reads.texts += 1
        return []
      },
    },
    bases: {
      list: async () => [{ id: 'tasks', pageId: 'home' }],
      findPages: async () => [{ id: 'home', path: 'tasks', lifecycle: 'active' }],
      cellsOfRows: async (asked: readonly string[]) => {
        reads.excerpted += asked.length
        return asked.map(cell)
      },
      listLinks: async () => [],
      listBackLinks: async () => [],
    } as unknown as BaseSearchOptions['bases'],
    users: async () => [],
  })
  return { search, reads }
}

const manyWords = `${Array.from({ length: 16 }, (_, index) => `none${index}`).join(' ')} ${Array.from({ length: 16 }, (_, index) => `-never${index}`).join(' ')}`

describe('the cost of searching the values of a Base', () => {
  test('reads the values once, whatever the number of words', async () => {
    const one = setUp()
    await one.search.find('remark', {}, () => true)
    const many = setUp()
    await many.search.find(manyWords, {}, () => true)
    expect(many.reads.cells).toBe(one.reads.cells)
    expect(many.reads.rows).toBe(one.reads.rows)
  })

  test('lets other work in between batches of rows', async () => {
    let othersRan = false
    setImmediate(() => { othersRan = true })
    await setUp().search.find('remark', {}, () => true)
    expect(othersRan).toBe(true)
  })

  test('reads nothing of a Base whose page the reader may not see', async () => {
    const { search, reads } = setUp()
    expect((await search.find('remark', {}, (path) => path !== 'tasks')).hits).toEqual([])
    expect(reads).toEqual({ cells: 0, rows: 0, texts: 0, excerpted: 0 })
  })

  test('makes excerpts only for the hits that are asked for', async () => {
    const { search, reads } = setUp()
    const found = await search.find('remark', {}, () => true)
    expect(found.hits).toHaveLength(ROWS)
    const shown = await found.addSnippets(found.hits.slice(0, 20))
    expect(reads.excerpted).toBe(20)
    expect(shown.every((hit) => hit.snippet.startsWith('Note: '))).toBe(true)
  })
})
