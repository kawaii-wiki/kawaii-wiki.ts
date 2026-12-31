import { afterEach, describe, expect, test, vi } from 'vitest'
import { Api } from './api'
import { offeredDifference, syncedImpactLine } from './syncedImpact'

const offer = (body: string): string => `Before\n\n<!-- kw:synced v=1 id=abcd1234 -->\n\n${body}\n\n<!-- /kw:synced -->\n`
const BEFORE = offer('## Contacts\n\nCall 4120.')

describe('what a change does to the blocks that a page offers', () => {
  test('a block that is taken away is gone', () => {
    expect(offeredDifference(BEFORE, 'Before\n')).toEqual({ gone: ['abcd1234'], changed: [] })
  })

  test('so is one of which only the marks of a heading, a list or a table are left', () => {
    for (const left of ['', '##', '- ', '1.', '> ', '- [ ] ', '**', '|  |  |\n| --- | --- |']) {
      expect([left, offeredDifference(BEFORE, offer(left)).gone]).toEqual([left, ['abcd1234']])
    }
  })

  test('one that still shows something has changed', () => {
    for (const left of ['4120', '## Contacts', '![](/assets/plan.png)', '- 1']) {
      expect([left, offeredDifference(BEFORE, offer(left))]).toEqual([left, { gone: [], changed: ['abcd1234'] }])
    }
  })
})

describe('what a question says about the other pages', () => {
  afterEach(() => vi.restoreAllMocks())

  const named = (count: number) => Array.from({ length: count }, (_, index) => ({ path: `docs/p${index}`, title: `Page ${index}` }))

  test('names some of them and counts the rest', async () => {
    vi.spyOn(Api.syncedBlocks, 'impact').mockResolvedValue({ pages: 7, named: named(5) })
    expect(await syncedImpactLine(['docs/source'], 'syncedImpactStop')).toMatch(/^7 pages that you can open [^\n]*\nShown on: Page 0, Page 1, Page 2, Page 3, Page 4 and 2 more$/)
  })

  test('says nothing when no page shows a block', async () => {
    vi.spyOn(Api.syncedBlocks, 'impact').mockResolvedValue({ pages: 0, named: [] })
    expect(await syncedImpactLine(['docs/source'], 'syncedImpactStop')).toBe('')
  })
})
