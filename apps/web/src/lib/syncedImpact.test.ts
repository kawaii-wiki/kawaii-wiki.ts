import { describe, expect, test } from 'vitest'
import { offeredDifference } from './syncedImpact'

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
