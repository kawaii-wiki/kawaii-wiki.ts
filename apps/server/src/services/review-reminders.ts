/**
 * Reminders that an approval ends, has ended, or no longer covers the page.
 *
 * Every server instance looks for them once a minute. A row per reminder in
 * the database decides who sends it, and holds the notifications in the same
 * transaction, so people get each one exactly once. Webhooks and automation
 * are told after that. If a server stops in between, another one does it
 * later under the same event id, and what was delivered is not repeated.
 */
import { dueReviewReminder, reviewExpiry, type ReviewReminderKind } from '@kawaii-wiki/core'
import type { CurrentReview, ReviewPolicyRecord, ReviewReminderRecord, ReviewRepository } from '../repositories/reviews.ts'
import { reviewNotification } from './notifications.ts'
import type { PageAccessService } from './page-access.ts'
import { loadReviewDirectory, type ReviewDirectory, type ReviewPeopleOptions } from './review-people.ts'
import { isAboutPage } from './reviews.ts'

const MINUTE_MS = 60_000
/** Pages written to in this time are checked for changes after their approval. */
const CHANGED_WITHIN_MS = 24 * 60 * MINUTE_MS
/** After this, the server that took on a reminder is thought to have stopped. */
const LEASE_MS = 5 * MINUTE_MS

export interface ReviewReminderEvent {
  /** The same at every attempt. */
  readonly id: string
  readonly kind: ReviewReminderKind
  readonly current: CurrentReview
  readonly expiresAt: number | null
}

export interface ReviewReminderService {
  /** Send what is due. `publish` may run again for the same event if it fails. */
  sendDue(publish: (event: ReviewReminderEvent) => Promise<void>): Promise<void>
}

export interface ReviewReminderOptions {
  readonly repository: ReviewRepository
  readonly people: ReviewPeopleOptions
  readonly access: Pick<PageAccessService, 'canSee'>
  readonly now?: () => number
}

interface Due {
  readonly kind: ReviewReminderKind
  readonly dueAt: number
}

const datesOf = ({ review, page }: CurrentReview) => ({ ...review, reviewAt: page.reviewAt })

const dueOf = (current: CurrentReview, policies: readonly ReviewPolicyRecord[], now: number): Due | null => {
  if (!isAboutPage(current, policies)) return { kind: 'outdated', dueAt: 0 }
  const due = dueReviewReminder(datesOf(current), now)
  return due && { kind: due.kind, dueAt: due.expiry }
}

export const createReviewReminderService = ({ repository, people, access, now: clock = Date.now }: ReviewReminderOptions): ReviewReminderService => {
  /** The owner and the submitter, or else the author. Only those who may see the page. */
  const recipientsOf = async ({ page, review }: CurrentReview, directory: ReviewDirectory): Promise<string[]> => {
    for (const ids of [[page.ownerId, review.submittedBy], [page.authorId]]) {
      const recipients: string[] = []
      for (const id of new Set(ids)) {
        const principal = directory.principal(id)
        if (principal && await access.canSee(principal, page)) recipients.push(principal.id)
      }
      if (recipients.length) return recipients
    }
    return []
  }

  const claim = async (current: CurrentReview, due: Due, directory: ReviewDirectory, now: number): Promise<ReviewReminderRecord | null> => {
    const reminder: ReviewReminderRecord = { reviewId: current.review.id, ...due, claimedAt: now, publishedAt: null }
    const notifications = (await recipientsOf(current, directory)).map((userId) =>
      reviewNotification(userId, due.kind, current.page, { until: due.dueAt || null }, now))
    return await repository.claimReminder(reminder, notifications) ? reminder : null
  }

  /** The end of an approval that covers nothing any more is not worth a message, or another look every minute. */
  const settleExpiry = async (current: CurrentReview, now: number): Promise<void> => {
    const dueAt = reviewExpiry(datesOf(current))
    if (dueAt === null || dueAt > now) return
    await repository.claimReminder({ reviewId: current.review.id, kind: 'expired', dueAt, claimedAt: now, publishedAt: now }, [])
  }

  return {
    async sendDue(publish) {
      const now = clock()
      const publishAndMark = async (reminder: ReviewReminderRecord, current: CurrentReview | undefined): Promise<void> => {
        if (current) {
          await publish({
            id: `review-reminder:${reminder.reviewId}:${reminder.kind}:${reminder.dueAt}`,
            kind: reminder.kind,
            current,
            expiresAt: reminder.dueAt || null,
          })
        }
        await repository.markReminderPublished(reminder, clock())
      }

      const candidates = await repository.listReminderCandidates(now, now - CHANGED_WITHIN_MS)
      if (candidates.length) {
        const [policies, directory] = await Promise.all([repository.listPolicies(), loadReviewDirectory(people)])
        for (const current of candidates) {
          const due = dueOf(current, policies, now)
          if (!due) continue
          const claimed = await claim(current, due, directory, now)
          if (due.kind === 'outdated') await settleExpiry(current, now)
          if (claimed) await publishAndMark(claimed, current)
        }
      }

      for (const reminder of await repository.listUnpublishedReminders(now - LEASE_MS)) {
        if (!await repository.reclaimReminder(reminder, now)) continue
        await publishAndMark(reminder, await repository.findCurrentByReview(reminder.reviewId))
      }
    },
  }
}
