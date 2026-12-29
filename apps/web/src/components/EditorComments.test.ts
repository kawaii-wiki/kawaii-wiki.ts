import { flushPromises, mount } from '@vue/test-utils'
import { createPinia } from 'pinia'
import { afterEach, describe, expect, test, vi } from 'vitest'
import type { CommentPlace } from '@/lib/api'
import { threadsOf } from '@/lib/commentThreads'
import type { PageComments } from '@/composables/usePageComments'
import { anchorOn, comment, pageComments } from '@/test/comments'
import EditorComments from './EditorComments.vue'

const PAGE = 'First paragraph here.\n\nSecond paragraph here.\n'

describe('EditorComments', () => {
  afterEach(() => { document.body.innerHTML = '' })

  const show = (place: CommentPlace | null, patch: Partial<PageComments> = {}) => {
    const comments = [
      comment({ id: 'gone', anchor: { ...anchorOn(PAGE, 'First'), state: 'detached' } }),
      comment({ id: 'done', resolvedAt: 5 }),
    ]
    const add = vi.fn().mockResolvedValue(comment())
    const attach = vi.fn().mockResolvedValue(comment())
    const wrapper = mount(EditorComments, {
      attachTo: document.body,
      props: {
        path: 'docs/deploy',
        comments: pageComments(comments, { add, attach, ...patch }),
        threads: threadsOf(comments),
        currentPlace: () => place,
        textOf: ({ exact }: CommentPlace) => exact ?? 'the block',
      },
      global: { plugins: [createPinia()] },
    })
    const press = async (name: string): Promise<void> => {
      await wrapper.findAll('button').find((item) => item.text() === name)!.trigger('click')
      await flushPromises()
    }
    return { wrapper, add, attach, press }
  }

  test('comments on the words at the cursor', async () => {
    const place = { blockId: 'p-1', exact: 'Second' }
    const { wrapper, add, press } = show(place)
    await press('Comment at the cursor')
    expect(wrapper.get('blockquote').text()).toBe('Second')
    await wrapper.get('textarea').setValue('Which one?')
    await wrapper.get('form').trigger('submit')
    await flushPromises()
    expect(add).toHaveBeenCalledWith('Which one?', { anchor: place })
    expect(wrapper.find('form').exists()).toBe(false)
  })

  test('keeps the text and its place while the comment is not sent', async () => {
    const place = { blockId: 'p-1', exact: 'Second' }
    const kept = pageComments([])
    const { drafts, begunAt, beginAt } = kept
    const refused = vi.fn().mockRejectedValue(new Error('Save first'))
    const first = show(place, { drafts, begunAt, beginAt, add: refused })
    await first.press('Comment at the cursor')
    await first.wrapper.get('textarea').setValue('Which one?')
    await first.wrapper.get('form').trigger('submit')
    await flushPromises()
    expect(first.wrapper.get('[role="alert"]').text()).not.toBe('')
    first.wrapper.unmount()

    const again = show(null, { drafts, begunAt, beginAt })
    expect(again.wrapper.get('blockquote').text()).toBe('Second')
    expect(again.wrapper.get('textarea').element.value).toBe('Which one?')
    await again.press('Cancel')
    expect([drafts.size, begunAt()]).toEqual([0, null])
  })

  test('attaches a thread to the place of the cursor, and leaves out resolved ones', async () => {
    const { wrapper, attach, press } = show({ blockId: 'p-2' })
    expect(wrapper.find('#comment-done').exists()).toBe(false)
    await press('Attach again')
    expect(attach).toHaveBeenCalledWith(expect.objectContaining({ root: expect.objectContaining({ id: 'gone' }) }), { blockId: 'p-2' })
  })

  test('says what to do when the cursor is in no saved text', async () => {
    const { wrapper, attach, press } = show(null)
    await press('Attach again')
    expect(attach).not.toHaveBeenCalled()
    expect(wrapper.get('[role="alert"]').text()).toContain('cursor')
  })
})
