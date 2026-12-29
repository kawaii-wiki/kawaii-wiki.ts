import { flushPromises, mount } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { Api } from '@/lib/api'
import type { MentionDraft } from '@/lib/mentionDraft'
import CommentComposer from './CommentComposer.vue'

const RITA = { id: '11111111-1111-4111-8111-111111111111', name: 'Rita' }
const SECOND_RITA = { id: '22222222-2222-4222-8222-222222222222', name: 'Rita' }

describe('CommentComposer', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.spyOn(Api, 'mentions').mockResolvedValue({ users: [RITA, SECOND_RITA], pages: [{ path: 'docs/guide', title: 'Guide' }] })
  })
  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
    document.body.innerHTML = ''
  })

  const open = (send = vi.fn().mockResolvedValue(undefined), drafts = new Map<string, MentionDraft>()) => {
    const wrapper = mount(CommentComposer, {
      attachTo: document.body,
      props: { path: 'docs/deploy', label: 'Comment', submitLabel: 'Post', send, drafts, draftKey: 'page' },
    })
    const field = wrapper.get('textarea')
    const type = async (text: string): Promise<void> => {
      const { value } = field.element
      field.element.value = `${value}${text}`
      field.element.setSelectionRange(field.element.value.length, field.element.value.length)
      await field.trigger('input')
      await vi.advanceTimersByTimeAsync(300)
      await flushPromises()
    }
    return { wrapper, field, type, send, drafts }
  }

  test('offers people and pages after an @, and sends who was meant', async () => {
    const { wrapper, field, type, send } = open()
    await type('ask @Ri')
    expect(Api.mentions).toHaveBeenCalledWith('docs/deploy', 'Ri', 'comment')
    expect(wrapper.findAll('[role="option"]')).toHaveLength(3)
    expect(document.getElementById(field.attributes('aria-activedescendant')!)).not.toBeNull()

    await field.trigger('keydown', { key: 'Enter' })
    expect(field.element.value).toBe('ask @Rita ')
    await type('or @Ri')
    await field.trigger('keydown', { key: 'ArrowDown' })
    await field.trigger('keydown', { key: 'Enter' })
    await field.trigger('keydown', { key: 'Enter', ctrlKey: true })
    expect(send).toHaveBeenCalledWith(`ask [@Rita](/_u/${RITA.id}) or [@Rita](/_u/${SECOND_RITA.id}) `)
  })

  test('closes the list with Escape without closing what is around it', async () => {
    const { wrapper, field, type } = open()
    const outside = vi.fn()
    document.body.addEventListener('keydown', outside)
    await type('@Ri')
    await field.trigger('keydown', { key: 'Escape' })
    expect(wrapper.find('[role="option"]').exists()).toBe(false)
    expect(outside).not.toHaveBeenCalled()
    await field.trigger('keydown', { key: 'Escape' })
    expect(outside).toHaveBeenCalledOnce()
    document.body.removeEventListener('keydown', outside)
  })

  test('keeps the text when sending fails, and after it is closed', async () => {
    const { wrapper, type, drafts } = open(vi.fn().mockRejectedValue(new Error('Too many comments')))
    await type('Not lost')
    await wrapper.get('form').trigger('submit')
    await flushPromises()
    expect(wrapper.get('[role="alert"]').text()).not.toBe('')
    expect(wrapper.get('textarea').element.value).toBe('Not lost')
    wrapper.unmount()
    expect(open(undefined, drafts).field.element.value).toBe('Not lost')
  })
})
