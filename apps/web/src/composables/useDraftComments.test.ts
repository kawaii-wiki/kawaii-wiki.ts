import { effectScope, nextTick, ref, shallowRef, type EffectScope } from 'vue'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { anchorOn, comment, pageComments, sourceRenderer } from '@/test/comments'
import { useDraftComments } from './useDraftComments'

const PAGE = '# Deployment\n\nThe rollback takes about ten minutes on a quiet day.\n\nTell the support team.\n'

describe('comments in a text that is being edited', () => {
  let scope: EffectScope
  beforeEach(() => {
    vi.useFakeTimers()
    scope = effectScope()
  })
  afterEach(() => {
    scope.stop()
    vi.useRealTimers()
  })

  const start = (...anchored: Array<[id: string, words: string, whole?: boolean]>) => {
    const content = ref<string | null>(PAGE)
    const comments = pageComments(anchored.map(([id, words, whole]) => comment({ id, anchor: anchorOn(PAGE, words, whole) })))
    const draft = scope.run(() => useDraftComments(content, shallowRef(sourceRenderer), comments))!
    const write = async (text: string): Promise<void> => {
      content.value = text
      await nextTick()
      vi.runAllTimers()
    }
    const stateOf = (id: string) => draft.threads.value.find(({ root }) => root.id === id)!.root.anchor!.state
    return { ...draft, comments, content, write, stateOf }
  }

  test('follow the words to another line', async () => {
    const { marks, write, stateOf } = start(['c1', 'about ten minutes'])
    expect(marks.value.marks).toMatchObject([{ threadId: 'c1', exact: 'about ten minutes', block: { line: 2 } }])
    await write(PAGE.replace('# Deployment\n', '# Deployment\n\nA new paragraph.\n').replace('The rollback', 'A full rollback'))
    expect(stateOf('c1')).toBe('attached')
    expect(marks.value.marks).toMatchObject([{ exact: 'about ten minutes', block: { line: 4 } }])
  })

  test('say so when the text is gone, and find it again when it comes back', async () => {
    const { marks, write, stateOf } = start(['c1', 'Tell the support team', true])
    await write('# Deployment\n\nThe rollback takes about ten minutes on a quiet day.\n')
    expect(stateOf('c1')).toBe('detached')
    expect(marks.value.marks).toEqual([])
    await write(PAGE)
    expect(stateOf('c1')).toBe('attached')
  })

  test('take what the server says about a thread over what was worked out here', async () => {
    const { comments, write, stateOf } = start(['c1', 'Tell the support team', true])
    await write('# Deployment\n\nThe rollback takes about ten minutes on a quiet day.\n')
    expect(stateOf('c1')).toBe('detached')
    comments.comments.value = [comment({ id: 'c1', anchor: anchorOn(PAGE, 'about ten minutes') })]
    await nextTick()
    expect(stateOf('c1')).toBe('attached')
  })

  test('mark no resolved threads and none on the whole page', () => {
    const comments = pageComments([
      comment({ id: 'done', resolvedAt: 5, anchor: anchorOn(PAGE, 'about ten minutes') }),
      comment({ id: 'page' }),
    ])
    const { marks, threads } = scope.run(() => useDraftComments(ref(PAGE), shallowRef(sourceRenderer), comments))!
    expect(threads.value).toHaveLength(2)
    expect(marks.value.marks).toEqual([])
  })
})
