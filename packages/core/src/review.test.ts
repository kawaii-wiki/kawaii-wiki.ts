import { describe, expect, test } from 'bun:test'
import {
  dueReviewReminder,
  isReviewOutdated,
  nextReviewStep,
  reviewExpiry,
  reviewPolicyFor,
  reviewStateOf,
  type ReviewAction,
  type ReviewFacts,
  type ReviewStep,
} from './review.ts'

const DAY = 24 * 60 * 60 * 1000
const facts = (more: Partial<ReviewFacts> = {}): ReviewFacts =>
  ({ step: 'approved', current: true, isPublic: true, decidedAt: 100, expiresAt: null, reviewAt: null, ...more })

describe('review state', () => {
  test('an approval verifies only the text it was given for, while it lasts, on a page readers can see', () => {
    expect(reviewStateOf(facts(), 200)).toBe('verified')
    expect(reviewStateOf(facts({ isPublic: false }), 200)).toBe('approved')
    expect(reviewStateOf(facts({ expiresAt: 201 }), 200)).toBe('verified')
    expect(reviewStateOf(facts({ expiresAt: 200 }), 200)).toBe('expired')
    expect(reviewStateOf(facts({ current: false }), 200)).toBe('draft')
    expect(reviewStateOf(facts({ current: false, expiresAt: 150 }), 200)).toBe('draft')
  })

  test('unfinished and ended reviews never count as verified', () => {
    expect(reviewStateOf(facts({ step: 'in-review', decidedAt: null }), 200)).toBe('in-review')
    expect(reviewStateOf(facts({ step: 'in-review', decidedAt: null, current: false }), 200)).toBe('draft')
    for (const current of [true, false]) {
      expect(reviewStateOf(facts({ step: 'changes-requested', current }), 200)).toBe('changes-requested')
      expect(reviewStateOf(facts({ step: 'withdrawn', current }), 200)).toBe('draft')
      expect(reviewStateOf(facts({ step: 'revoked', current }), 200)).toBe('draft')
    }
  })

  test('only a review that would otherwise stand is outdated', () => {
    const outdated = (['in-review', 'approved', 'changes-requested', 'withdrawn', 'revoked'] as const)
      .filter((step) => isReviewOutdated({ step, current: false }))
    expect(outdated).toEqual(['in-review', 'approved'])
    expect(isReviewOutdated({ step: 'approved', current: true })).toBe(false)
  })

  test('the review date of the page can end an approval early, but not extend it', () => {
    const dates = { decidedAt: 100, expiresAt: 500, reviewAt: null }
    expect(reviewExpiry(dates)).toBe(500)
    expect(reviewExpiry({ ...dates, reviewAt: 300 })).toBe(300)
    expect(reviewExpiry({ ...dates, reviewAt: 900 })).toBe(500)
    expect(reviewExpiry({ ...dates, reviewAt: 90 })).toBe(500) // this approval is the answer to that date
    expect(reviewExpiry({ ...dates, expiresAt: null, reviewAt: 300 })).toBe(300)
    expect(reviewExpiry({ ...dates, expiresAt: null, reviewAt: 90 })).toBeNull()
    expect(reviewExpiry({ ...dates, decidedAt: null })).toBeNull()
  })
})

describe('review transitions', () => {
  const STEPS: ReadonlyArray<ReviewStep | null> = [null, 'in-review', 'approved', 'changes-requested', 'withdrawn', 'revoked']
  const allowed = (action: ReviewAction, current = true): Array<ReviewStep | null> =>
    STEPS.filter((step) => nextReviewStep(step && { step, current }, action, { approvals: 1, requiredApprovals: 1 }).ok)

  test('each action is possible from its own steps only', () => {
    expect(allowed('submit')).toEqual([null, 'approved', 'changes-requested', 'withdrawn', 'revoked'])
    expect(allowed('approve')).toEqual(['in-review'])
    expect(allowed('request-changes')).toEqual(['in-review'])
    expect(allowed('withdraw')).toEqual(['in-review', 'changes-requested'])
    expect(allowed('revoke')).toEqual(['approved'])
  })

  test('a text that changed cannot be decided on, but can be submitted again', () => {
    expect(allowed('submit', false)).toEqual([...STEPS])
    expect(allowed('approve', false)).toEqual([])
    expect(allowed('request-changes', false)).toEqual([])
    expect(allowed('withdraw', false)).toEqual(['in-review', 'changes-requested'])
    expect(allowed('revoke', false)).toEqual(['approved'])
  })

  test('the last required approval approves', () => {
    const review = { step: 'in-review', current: true } as const
    expect(nextReviewStep(review, 'approve', { approvals: 1, requiredApprovals: 2 })).toEqual({ ok: true, value: 'in-review' })
    expect(nextReviewStep(review, 'approve', { approvals: 2, requiredApprovals: 2 })).toEqual({ ok: true, value: 'approved' })
    expect(nextReviewStep(review, 'request-changes')).toEqual({ ok: true, value: 'changes-requested' })
  })
})

test('the most specific policy applies, on whole path segments', () => {
  const policies = ['handbook', '', 'handbook/legal'].map((pathPrefix) => ({ pathPrefix }))
  expect(reviewPolicyFor(policies, 'handbook/legal/nda')?.pathPrefix).toBe('handbook/legal')
  expect(reviewPolicyFor(policies, 'handbook/legal')?.pathPrefix).toBe('handbook/legal')
  expect(reviewPolicyFor(policies, 'handbook/legalese')?.pathPrefix).toBe('handbook')
  expect(reviewPolicyFor(policies, 'handbooks')?.pathPrefix).toBe('')
  expect(reviewPolicyFor(policies.slice(0, 1), 'blog')).toBeNull()
})

test('reminders are due before the end and at the end', () => {
  const dates = { decidedAt: 0, expiresAt: 100 * DAY, reviewAt: null, remindDays: 14 }
  expect(dueReviewReminder(dates, 85 * DAY)).toBeNull()
  expect(dueReviewReminder(dates, 86 * DAY)).toEqual({ kind: 'expiring', expiry: 100 * DAY })
  expect(dueReviewReminder(dates, 100 * DAY)).toEqual({ kind: 'expired', expiry: 100 * DAY })
  expect(dueReviewReminder({ ...dates, remindDays: 0 }, 99 * DAY)).toBeNull()
  expect(dueReviewReminder({ ...dates, expiresAt: 4 * DAY }, 1 * DAY)).toBeNull()
  expect(dueReviewReminder({ ...dates, expiresAt: 4 * DAY }, 2 * DAY)?.kind).toBe('expiring')
  expect(dueReviewReminder({ ...dates, expiresAt: null }, 500 * DAY)).toBeNull()
})
