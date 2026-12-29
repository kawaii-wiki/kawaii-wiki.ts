import { describe, expect, test } from 'vitest'
import { anchorOn, comment } from '@/test/comments'
import { commentHash, commentIdFromHash, groupThreads, threadsOf, threadWith } from './commentThreads'

const PAGE = 'First paragraph here.\n\nSecond paragraph here.\n'

describe('threads of a page', () => {
  test('put replies under their first comment, and never leave one out', () => {
    const threads = threadsOf([
      comment({ id: 'a' }),
      comment({ id: 'b', threadId: 'a' }),
      comment({ id: 'c', threadId: 'missing' }),
      comment({ id: 'd', threadId: 'a' }),
    ])
    expect(threads.map(({ root, replies }) => [root.id, replies.map(({ id }) => id)])).toEqual([['a', ['b', 'd']], ['c', []]])
    expect(threadWith(threads, 'd')?.root.id).toBe('a')
  })

  test('stand in the order of the text, apart from those whose text is gone', () => {
    const groups = groupThreads(threadsOf([
      comment({ id: 'page' }),
      comment({ id: 'second', anchor: anchorOn(PAGE, 'Second') }),
      comment({ id: 'gone', anchor: { ...anchorOn(PAGE, 'First'), state: 'detached' } }),
      comment({ id: 'first', anchor: { ...anchorOn(PAGE, 'First'), state: 'changed' } }),
    ]))
    const ids = (threads: { root: { id: string } }[]) => threads.map(({ root }) => root.id)
    expect([ids(groups.placed), ids(groups.detached), ids(groups.page)]).toEqual([['first', 'second'], ['gone'], ['page']])
  })

  test('can be linked to', () => {
    expect(commentIdFromHash(commentHash('c1'))).toBe('c1')
    expect(commentIdFromHash('#rollback')).toBeNull()
  })
})
