import { reviewExpiry } from '@kawaii-wiki/core'
import { audit, type StructuredLogger } from '../observability/logging.ts'
import type { PageListingRecord } from '../repositories/pages.ts'
import type { ReviewRecord } from '../repositories/reviews.ts'
import type { ReviewReminderEvent } from '../services/review-reminders.ts'
import type { AutomationEvent } from '../services/webhooks.ts'
import { pageSnapshot } from './representations.ts'

/** What webhooks are told about a review. Comments and messages stay in the wiki. */
export const reviewSnapshot = (review: ReviewRecord, page: Pick<PageListingRecord, 'reviewAt'>) => ({
  id: review.id,
  revisionId: review.revisionId,
  step: review.step,
  requiredApprovals: review.requiredApprovals,
  submittedBy: review.submittedBy,
  submittedAt: review.submittedAt,
  decidedAt: review.decidedAt,
  expiresAt: review.step === 'approved' ? reviewExpiry({ ...review, reviewAt: page.reviewAt }) : null,
})

const TYPES = {
  expiring: { audit: 'page.review.expiring', webhook: 'page.review_expiring' },
  expired: { audit: 'page.review.expire', webhook: 'page.review_expired' },
  outdated: { audit: 'page.review.outdate', webhook: 'page.review_outdated' },
} as const satisfies Record<ReviewReminderEvent['kind'], { audit: string; webhook: string }>

/** Errors of `publish` go to the caller, so that the event is published again later. */
export const announceReviewReminder = async (
  { id, kind, current: { page, review } }: ReviewReminderEvent,
  { logger, publish }: { readonly logger: StructuredLogger; readonly publish: (event: AutomationEvent) => Promise<unknown> },
): Promise<void> => {
  await publish({
    id,
    type: TYPES[kind].webhook,
    actorId: null,
    data: { page: pageSnapshot(page), review: reviewSnapshot(review, page) },
  })
  audit(logger, TYPES[kind].audit, { userId: null, path: page.path, reviewId: review.id, revisionId: review.revisionId })
}
