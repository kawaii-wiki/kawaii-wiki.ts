/** The page of a form: what it sends, and what it says when it cannot be filled in. */
import { enableAutoUnmount, flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import type { FormToFill } from '@/lib/api'
import FormView from './FormView.vue'

const forms = vi.hoisted(() => ({ read: vi.fn(), submit: vi.fn() }))
const uploadAsset = vi.hoisted(() => vi.fn())
vi.mock('@/lib/api', async (original) => ({ ...await original<typeof import('@/lib/api')>(), Api: { forms, uploadAsset } }))
vi.mock('vue-router', () => ({ useRoute: () => ({ params: { token: 'the-token' }, fullPath: '/_form/the-token' }) }))
enableAutoUnmount(afterEach)
const { ApiClientError } = await import('@/lib/api')

const form: FormToFill = {
  audience: 'public', title: 'Ask us', description: 'Within a week.', thanks: '', ticket: 'ticket-1',
  fields: [
    { id: 'title', type: 'title', label: '', help: '', required: true },
    { id: 'count', type: 'number', label: 'How many?', help: '', required: false },
    { id: 'tags', type: 'multi_select', label: 'Tags', help: '', required: false, options: [{ id: 'a', name: 'Alpha', color: 'blue' }, { id: 'b', name: 'Beta', color: 'gray' }] },
    { id: 'day', type: 'date', label: 'When?', help: '', required: false },
    { id: 'ok', type: 'checkbox', label: 'Agreed', help: '', required: false },
    { id: 'note', type: 'long_text', label: 'Note', help: 'Anything else', required: false },
  ],
}

const open = async (): Promise<VueWrapper> => {
  const wrapper = mount(FormView, { attachTo: document.body, global: { stubs: { RouterLink: { template: '<a><slot /></a>' } } } })
  await flushPromises()
  return wrapper
}
const sendForm = async (wrapper: VueWrapper): Promise<void> => {
  await wrapper.get('form').trigger('submit')
  // The form is not sent sooner than a person could write it.
  await vi.advanceTimersByTimeAsync(3_000)
  await flushPromises()
}

describe('FormView', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.resetAllMocks()
    forms.read.mockResolvedValue(form)
    forms.submit.mockResolvedValue({ received: true })
  })
  afterEach(() => { vi.useRealTimers() })

  test('sends what was entered in the form of its type, and says that it arrived', async () => {
    const wrapper = await open()
    expect(wrapper.get('h1').text()).toBe('Ask us')
    expect(wrapper.text()).toContain('Title (required)')
    await wrapper.get('[data-field="title"] input').setValue('A chair')
    await wrapper.get('[data-field="count"] input').setValue('2')
    await wrapper.findAll('[data-field="tags"] input')[1]!.setValue(true)
    await wrapper.get('[data-field="day"] input').setValue('2026-12-30')
    await wrapper.get('[data-field="ok"] input').setValue(true)

    await wrapper.get('form').trigger('submit')
    await flushPromises()
    expect(forms.submit).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(2_100)
    await flushPromises()
    expect(forms.submit).toHaveBeenCalledWith('the-token', {
      ticket: 'ticket-1', values: { title: 'A chair', count: 2, tags: ['b'], day: { start: '2026-12-30' }, ok: true },
    })
    expect(wrapper.get('[role=status]').text()).toBe('Your answer was received.')
  })

  test('shows a refusal at its field, and replaces a ticket that is too old without losing what was written', async () => {
    forms.submit.mockRejectedValueOnce(new ApiClientError('This answer is too long.', 'validation', 422, 'This answer is too long', 'note'))
    const wrapper = await open()
    await wrapper.get('[data-field="title"] input').setValue('A chair')
    await sendForm(wrapper)
    expect(wrapper.get('[data-field="note"]').text()).toContain('This answer is too long.')
    expect(document.activeElement).toBe(wrapper.get('[data-field="note"] textarea').element)

    forms.submit.mockRejectedValueOnce(new ApiClientError('Load it again.', 'validation', 422, 'x', 'ticket'))
    forms.read.mockResolvedValue({ ...form, ticket: 'ticket-2' })
    await sendForm(wrapper)
    expect(wrapper.get('[role=alert]').text()).toBe('Load it again.')
    await sendForm(wrapper)
    expect(forms.submit).toHaveBeenLastCalledWith('the-token', { ticket: 'ticket-2', values: { title: 'A chair' } })
  })

  test.each([
    ['unauthorized', 'Sign in to fill in this form'],
    ['not_found', 'This form is not open'],
  ])('says %s in words of its own', async (kind, heading) => {
    forms.read.mockRejectedValue(new ApiClientError('x', kind, 0))
    const wrapper = await open()
    expect(wrapper.get('h1').text()).toBe(heading)
    expect(wrapper.find('form').exists()).toBe(false)
  })
})
