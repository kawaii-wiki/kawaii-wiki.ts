import { flushPromises, mount } from '@vue/test-utils'
import { beforeEach, describe, expect, test, vi } from 'vitest'
import type { ReviewOverview, ReviewPolicyView } from '@/lib/api'
import AdminReviewPoliciesPanel from './AdminReviewPoliciesPanel.vue'
import AdminReviewsPanel from './AdminReviewsPanel.vue'

const api = vi.hoisted(() => ({
  adminReviews: vi.fn(), adminUsers: vi.fn(), adminGroups: vi.fn(), adminReviewPolicies: vi.fn(), adminSaveReviewPolicy: vi.fn(),
}))
vi.mock('@/lib/api', () => ({ Api: api }))
const global = { stubs: { teleport: true, RouterLink: { props: ['to'], template: '<a :href="to"><slot /></a>' } } }

const overview: ReviewOverview = {
  pages: [
    {
      path: 'docs/a', title: 'Guide', status: 'verified', owner: { id: 'ann', name: 'Ann' }, reviewAt: null, updatedAt: 1, stale: true,
      review: { state: 'draft', outdated: true, revisionId: 'r', submittedAt: 1, decidedAt: 2, expiresAt: null },
    },
    { path: 'docs/b', title: 'Plan', status: 'draft', owner: null, reviewAt: null, updatedAt: 1, stale: true, review: null },
  ],
  total: 60, limit: 25, offset: 0, counts: { all: 80, verified: 5, unverified: 75, stale: 60 },
}
const policy: ReviewPolicyView = {
  id: 'p', pathPrefix: 'legal', requiredApprovals: 2, separateDuties: true, validDays: 90, remindDays: 7, createdAt: 1, updatedAt: 1,
  reviewers: [{ type: 'group', id: 'legal', name: 'Legal' }, { type: 'user', id: 'gone', name: null }],
}

beforeEach(() => {
  vi.resetAllMocks()
  api.adminReviews.mockResolvedValue(overview)
  api.adminUsers.mockResolvedValue([{ id: 'ann', name: 'Ann', disabledAt: null }, { id: 'bob', name: 'Bob', disabledAt: 1 }])
  api.adminGroups.mockResolvedValue([{ key: 'legal', name: 'Legal' }])
  api.adminReviewPolicies.mockResolvedValue([policy])
  api.adminSaveReviewPolicy.mockResolvedValue(policy)
})

describe('AdminReviewsPanel', () => {
  test('starts with stale pages, and filters and pages through the list', async () => {
    const wrapper = mount(AdminReviewsPanel, { global })
    await flushPromises()
    expect(api.adminReviews).toHaveBeenLastCalledWith(expect.objectContaining({ show: 'stale', offset: 0 }))
    expect(wrapper.text()).toContain('Stale (60)')
    expect(wrapper.findAll('tbody tr').map((row) => row.text())).toEqual([
      expect.stringContaining('Changed since review'), expect.stringContaining('Never submitted'),
    ])

    const next = wrapper.findAll('button').find((button) => button.text() === 'Next')!
    await next.trigger('click')
    await flushPromises()
    expect(api.adminReviews).toHaveBeenLastCalledWith(expect.objectContaining({ show: 'stale', offset: 25 }))

    await wrapper.get('[role="group"]').findAll('button')[1]!.trigger('click')
    const [state, owner] = wrapper.findAll('select')
    await state!.setValue('expired')
    await owner!.setValue('ann')
    await wrapper.get('form').trigger('submit')
    await flushPromises()
    expect(api.adminReviews).toHaveBeenLastCalledWith(expect.objectContaining({ show: 'unverified', state: 'expired', ownerId: 'ann', offset: 0 }))
  })
})

describe('AdminReviewPoliciesPanel', () => {
  test('creates a policy without an end from an empty form', async () => {
    const wrapper = mount(AdminReviewPoliciesPanel, { global })
    await flushPromises()
    await wrapper.get('#policy-path').setValue('docs')
    await wrapper.get('form').trigger('submit')
    await flushPromises()
    expect(api.adminSaveReviewPolicy).toHaveBeenCalledWith({
      id: undefined, pathPrefix: 'docs', requiredApprovals: 1, separateDuties: true, reviewers: [], validDays: null, remindDays: 14,
    })
  })

  test('an edited policy keeps a reviewer who left until someone takes them out', async () => {
    const wrapper = mount(AdminReviewPoliciesPanel, { global })
    await flushPromises()
    await wrapper.findAll('button').find((button) => button.text() === 'Edit')!.trigger('click')
    expect(wrapper.findAll('fieldset label').map((label) => label.text())).toEqual(['Legal (group)', 'Ann', 'Unknown'])
    await wrapper.get('form').trigger('submit')
    await flushPromises()
    expect(api.adminSaveReviewPolicy).toHaveBeenCalledWith(expect.objectContaining({
      id: 'p', validDays: 90, reviewers: [{ type: 'group', id: 'legal' }, { type: 'user', id: 'gone' }],
    }))
  })
})
