import { createPinia, setActivePinia } from 'pinia'
import { flushPromises, mount } from '@vue/test-utils'
import { beforeEach, describe, expect, test, vi } from 'vitest'
import type { Page, PageReviewView, PublicUser } from '@/lib/api'
import { useAuth } from '@/stores/auth'
import SubmitReviewDialog from './SubmitReviewDialog.vue'

const api = vi.hoisted(() => ({ reviewerCandidates: vi.fn(), submitReview: vi.fn() }))
vi.mock('@/lib/api', () => ({ Api: api, getToken: () => null, setToken: () => {} }))

const page = { path: 'docs/a', updatedAt: 42, reviewAt: null } as Page
const rules: NonNullable<PageReviewView['rules']> = { requiredApprovals: 2, separateDuties: true, validDays: 90, remindDays: 14, reviewers: [] }

const open = async (value = rules) => {
  const wrapper = mount(SubmitReviewDialog, { props: { open: false, page, rules: value }, global: { stubs: { teleport: true } } })
  await wrapper.setProps({ open: true })
  await flushPromises()
  return wrapper
}

describe('SubmitReviewDialog', () => {
  beforeEach(() => {
    vi.resetAllMocks()
    setActivePinia(createPinia())
    useAuth().user = { id: 'me', name: 'Me' } as PublicUser
    api.submitReview.mockResolvedValue({})
    api.reviewerCandidates.mockResolvedValue([
      { type: 'user', id: 'me', name: 'Me' }, { type: 'user', id: 'ann', name: 'Ann' }, { type: 'group', id: 'legal', name: 'Legal' },
    ])
  })

  test('asks the selected people about the version on the screen', async () => {
    const wrapper = await open()
    expect(wrapper.text()).toContain('2 approvals are needed. An approval lasts 90 days.')
    expect(wrapper.findAll('input[type="checkbox"]')).toHaveLength(2) // not the submitter, who could not approve
    await wrapper.findAll('input[type="checkbox"]')[1]!.setValue(true)
    await wrapper.get('textarea').setValue('Please look')
    await wrapper.get('form').trigger('submit')
    await flushPromises()
    expect(api.submitReview).toHaveBeenCalledWith({
      path: 'docs/a', expectedUpdatedAt: 42, reviewers: [{ type: 'group', id: 'legal' }], message: 'Please look',
    })
    expect(wrapper.emitted('submitted')).toHaveLength(1)
    expect(wrapper.emitted('close')).toHaveLength(1)
  })

  test('shows the reviewers of the policy instead of a choice', async () => {
    const wrapper = await open({ ...rules, reviewers: [{ type: 'group', id: 'legal', name: 'Legal' }] })
    expect(wrapper.text()).toContain('asks: Legal (group)')
    expect(wrapper.find('input[type="checkbox"]').exists()).toBe(false)
    expect(api.reviewerCandidates).not.toHaveBeenCalled()
  })

  test('stays open and says why the server refused', async () => {
    api.submitReview.mockRejectedValue(new Error('Not enough people can review this page.'))
    const wrapper = await open()
    await wrapper.get('form').trigger('submit')
    await flushPromises()
    expect(wrapper.get('[role="alert"]').text()).toContain('Not enough people')
    expect(wrapper.emitted('close')).toBeUndefined()
  })
})
