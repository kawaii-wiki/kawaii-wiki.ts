import { flushPromises, mount } from '@vue/test-utils'
import { createPinia } from 'pinia'
import { ref } from 'vue'
import { afterEach, describe, expect, test, vi } from 'vitest'
import type { PageComment } from '@/lib/api'
import { anchorOn, comment, pageComments } from '@/test/comments'
import type { PageComments as Comments } from '@/composables/usePageComments'
import PageComments from './PageComments.vue'

const PAGE = 'First paragraph here.\n\nSecond paragraph here.\n'

describe('PageComments', () => {
  afterEach(() => { document.body.innerHTML = '' })

  const show = (comments: PageComment[], patch: Partial<Comments> = {}) => mount(PageComments, {
    attachTo: document.body,
    props: { path: 'docs/deploy', comments: pageComments(comments, patch) },
    global: { plugins: [createPinia()], stubs: { RouterLink: { template: '<a><slot /></a>' } } },
  })
  const button = (wrapper: ReturnType<typeof show>, name: string) => wrapper.findAll('button').filter((item) => item.text() === name)

  test('shows a comment whose text is gone with its quote, and lets it be attached again', async () => {
    const wrapper = show([
      comment({ id: 'gone', body: 'Needs a source', anchor: { ...anchorOn(PAGE, 'First paragraph'), state: 'detached' } }),
      comment({ id: 'here', anchor: anchorOn(PAGE, 'Second') }),
    ])
    expect(wrapper.findAll('h3').map((heading) => heading.text())).toEqual(['On the text', 'Text no longer on the page'])
    const gone = wrapper.get('#comment-gone')
    expect(gone.get('blockquote').text()).toBe('First paragraph')
    expect(gone.text()).toContain('Needs a source')
    expect(button(wrapper, 'Show in the text')).toHaveLength(1)
    await button(wrapper, 'Attach again')[0]!.trigger('click')
    expect(wrapper.emitted('attach')?.[0]).toMatchObject([{ root: { id: 'gone' } }])
  })

  test('says where the text has changed since', () => {
    const wrapper = show([comment({ anchor: { ...anchorOn(PAGE, 'First'), state: 'changed' } })])
    expect(wrapper.text()).toContain('The text has changed since.')
  })

  test('shows unsent answers and changes again, without taking the focus', async () => {
    const drafts = new Map([
      ['reply:c1', { text: 'Yes, since', people: new Map() }],
      ['edit:c2', { text: 'Changed, but not', people: new Map() }],
      ['edit:c3', { text: 'As before', people: new Map() }],
    ])
    const wrapper = show([comment(), comment({ id: 'c2' }), comment({ id: 'c3', body: 'As before' })], { drafts })
    await flushPromises()
    expect(wrapper.findAll('.comment-thread textarea').map(({ element }) => (element as HTMLTextAreaElement).value)).toEqual(['Yes, since', 'Changed, but not'])
    expect(document.activeElement).toBe(document.body)
  })

  test('goes on with a text that has no other place, but not over another one', async () => {
    const wrapper = show([])
    const field = () => wrapper.get<HTMLTextAreaElement>('.comments-form textarea').element
    expect(wrapper.vm.compose({ text: 'Begun in the editor', people: new Map() })).toBe(true)
    await flushPromises()
    expect(field().value).toBe('Begun in the editor')
    expect(document.activeElement).toBe(field())
    expect(wrapper.vm.compose({ text: 'Another', people: new Map() })).toBe(false)
  })

  test('replies in the thread', async () => {
    const add = vi.fn().mockResolvedValue(comment({ id: 'c2', threadId: 'c1' }))
    const wrapper = show([comment()], { add })
    await button(wrapper, 'Reply')[0]!.trigger('click')
    await wrapper.get('.comment-thread textarea').setValue('Yes, since May')
    await wrapper.get('.comment-thread form').trigger('submit')
    await flushPromises()
    expect(add).toHaveBeenCalledWith('Yes, since May', { threadId: 'c1' })
    expect(document.activeElement?.textContent).toBe('Reply')
  })

  test('opens the resolved threads for a link to one of their replies', async () => {
    const wrapper = show([comment({ id: 'done', resolvedAt: 5 }), comment({ id: 'answer', threadId: 'done' }), comment({ id: 'open' })])
    expect(wrapper.find('#comment-done').exists()).toBe(false)
    await (wrapper.vm as unknown as { reveal(id: string): Promise<void> }).reveal('answer')
    expect(document.activeElement?.id).toBe('comment-answer')
    expect(button(wrapper, 'Reopen')).toHaveLength(1)
  })

  test('keeps the answers to a comment that was deleted', () => {
    const wrapper = show([comment({ deleted: true, body: '', authorName: null }), comment({ id: 'answer', threadId: 'c1', body: 'Still here' })], { canChange: ({ deleted }) => !deleted })
    expect(wrapper.text()).toContain('Still here')
    expect(button(wrapper, 'Edit')).toHaveLength(1)
  })

  test('offers nothing to somebody who may only read', () => {
    const wrapper = show([comment({ anchor: { ...anchorOn(PAGE, 'First'), state: 'detached' } })], {
      policy: ref({ mode: 'read-only', visible: true, writable: false, groupKey: null, manageable: false, archived: false }),
      canChange: () => false,
      canManage: () => false,
    })
    expect(wrapper.findAll('button')).toHaveLength(0)
    expect(wrapper.find('textarea').exists()).toBe(false)
  })
})
