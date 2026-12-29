import { flushPromises, mount } from '@vue/test-utils'
import { beforeEach, describe, expect, test, vi } from 'vitest'
import type { PageReviewView, ReviewSummary } from '@/lib/api'
import PageReviewPanel from './PageReviewPanel.vue'

const api = vi.hoisted(() => ({
  approveReview: vi.fn(),
  requestReviewChanges: vi.fn(),
  withdrawReview: vi.fn(),
  revokeApproval: vi.fn(),
}))
vi.mock('@/lib/api', () => ({ Api: api }))

const day = 24 * 60 * 60 * 1000
const summary = (changes: Partial<ReviewSummary> = {}): ReviewSummary => ({
  state: 'in-review', outdated: false, revisionId: 'r1', submittedAt: day, decidedAt: null, expiresAt: null, ...changes,
})
const view = (changes: Partial<PageReviewView> = {}): PageReviewView => ({
  pageUpdatedAt: 1, review: summary(), details: null, lastApproval: null, actions: [], blocked: null, rules: null, external: [], ...changes,
})
const details: PageReviewView['details'] = {
  id: 'a:1',
  submittedBy: { id: 'w', name: 'Writer' },
  message: 'Please check the numbers',
  approvals: 1,
  requiredApprovals: 2,
  separateDuties: true,
  reviewers: [{ type: 'group', id: 'legal', name: 'Legal' }, { type: 'user', id: 'gone', name: null }],
  authors: [{ id: 'w', name: 'Writer' }],
  decisions: [{ person: { id: 'o', name: 'One' }, decision: 'approved', comment: '', createdAt: 2 * day, counts: false }],
  stalled: true,
}

const open = (value: PageReviewView) => mount(PageReviewPanel, {
  props: { path: 'docs/a', view: value },
  global: { stubs: { teleport: true, RouterLink: { props: ['to'], template: '<a :data-to="JSON.stringify(to)"><slot /></a>' } } },
})
const buttons = (wrapper: ReturnType<typeof open>): string[] => wrapper.findAll('button').map((button) => button.text())

describe('PageReviewPanel', () => {
  beforeEach(() => { vi.resetAllMocks() })

  test('shows nothing for a page without a review', () => {
    expect(open(view({ review: null })).find('section').exists()).toBe(false)
  })

  test('links the approved revision, and never calls a changed page verified', () => {
    const approved = { decidedAt: 3 * day, expiresAt: 90 * day }
    const verified = open(view({ review: summary({ state: 'verified', ...approved }) }))
    expect(verified.text()).toContain('was approved on')
    expect(verified.text()).toContain('valid until')
    expect(JSON.parse(verified.get('a').attributes('data-to')!)).toEqual({ path: '/_history/docs/a', query: { revision: 'r1' } })

    const changed = open(view({ review: summary({ state: 'draft', outdated: true, ...approved }) }))
    expect(changed.text()).toContain('This version is not approved.')
  })

  test('tells the people who work on the page who is asked, and why an approval does not count', () => {
    const wrapper = open(view({ details, blocked: 'author' }))
    expect(wrapper.text()).toContain('1 of 2 approvals.')
    expect(wrapper.text()).toContain('Legal (group), Unknown')
    expect(wrapper.text()).toContain('Please check the numbers')
    expect(wrapper.text()).toContain('This approval does not count')
    expect(wrapper.text()).toContain('Too few people are left')
    expect(wrapper.text()).toContain('someone else has to approve it')
    expect(wrapper.get('details').attributes('open')).toBeDefined()
  })

  test('offers only what the server allows, and sends the version that was read', async () => {
    api.approveReview.mockResolvedValue(summary({ state: 'verified' }))
    const wrapper = open(view({ actions: ['approve', 'request-changes'] }))
    expect(buttons(wrapper)).toEqual(['Approve', 'Request changes'])

    await wrapper.findAll('button')[0]!.trigger('click')
    await wrapper.get('form').trigger('submit')
    await flushPromises()
    expect(api.approveReview).toHaveBeenCalledWith({ path: 'docs/a', revisionId: 'r1', comment: '' })
    expect(wrapper.emitted('changed')).toHaveLength(1)
  })

  test('asks what has to change, and keeps the text when the server refuses', async () => {
    api.requestReviewChanges.mockRejectedValue(new Error('The page changed after it was submitted for review.'))
    const wrapper = open(view({ actions: ['approve', 'request-changes'] }))
    await wrapper.findAll('button')[1]!.trigger('click')
    const send = () => wrapper.get<HTMLButtonElement>('form button[type="submit"]')
    expect(send().element.disabled).toBe(true)
    await wrapper.get('textarea').setValue('The total is wrong')
    expect(send().element.disabled).toBe(false)
    await wrapper.get('form').trigger('submit')
    await flushPromises()
    expect(wrapper.get('[role="alert"]').text()).toContain('changed after it was submitted')
    expect(wrapper.get<HTMLTextAreaElement>('textarea').element.value).toBe('The total is wrong')
    expect(wrapper.emitted('changed')).toBeUndefined()
  })

  test('shows an imported approval with its origin, as a reference only', () => {
    const wrapper = open(view({
      review: null,
      external: [{
        ...summary({ state: 'verified', decidedAt: 2 * day, outdated: true }),
        origin: 'https://old.example', approvals: [{ name: 'Ann', at: 2 * day }], importedAt: 5 * day,
      }],
    }))
    expect(wrapper.text()).toContain('for reference only')
    expect(wrapper.text()).toContain('Verified at https://old.example')
    expect(wrapper.text()).toContain('approval by Ann')
    expect(wrapper.text()).toContain('differs from that version')
  })
})
