import type { ReviewPolicy, ReviewReminderKind, ReviewStep } from '@kawaii-wiki/core'
import type { REVIEW_DECISIONS, REVIEW_PERSON_ROLES, REVIEWER_TYPES } from '../db/schema-enums.ts'
import type { NotificationRecord } from './notifications.ts'
import type { PageListingRecord, PageRevisionRecord } from './pages.ts'

export interface ReviewRecord {
  /** Made of the page and the number, so two submissions cannot both be the next one. */
  readonly id: string
  readonly pageId: string
  readonly number: number
  /** The revision with exactly the text that was submitted. */
  readonly revisionId: string
  readonly step: ReviewStep
  /** Goes up with every decision. */
  readonly version: number
  readonly requiredApprovals: number
  readonly separateDuties: boolean
  readonly validDays: number | null
  readonly remindDays: number
  readonly submittedBy: string
  readonly submittedAt: number
  /** `updatedAt` of the page that was submitted. Later changes have a higher one, whatever clock a server has. */
  readonly pageVersion: number
  readonly message: string
  readonly decidedAt: number | null
  readonly expiresAt: number | null
}

export const reviewId = (pageId: string, number: number): string => `${pageId}:${number}`

/** The newest review of a page, together with the page as it is now. */
export interface CurrentReview {
  readonly review: ReviewRecord
  readonly page: PageListingRecord
  /** The page has exactly the title, description and text of the revision under review. */
  readonly textMatches: boolean
  /** Where the page was when it was submitted. */
  readonly submittedPath: string | null
}

export interface ReviewPersonRecord {
  readonly reviewId: string
  readonly role: (typeof REVIEW_PERSON_ROLES)[number]
  readonly subjectType: (typeof REVIEWER_TYPES)[number]
  readonly subjectId: string
}

export interface ReviewDecisionRecord {
  readonly reviewId: string
  readonly userId: string
  readonly decision: (typeof REVIEW_DECISIONS)[number]
  readonly comment: string
  readonly createdAt: number
}

export interface ReviewSubmission {
  readonly review: ReviewRecord
  readonly people: readonly ReviewPersonRecord[]
  /** The text of the page, unless `review.revisionId` exists already. */
  readonly revision: PageRevisionRecord | null
  /** The version of the page that was read. */
  readonly pageUpdatedAt: number
}

export interface ReviewDecision {
  readonly review: Pick<ReviewRecord, 'id' | 'pageId' | 'version'>
  readonly pageUpdatedAt: number
  readonly changes: Pick<ReviewRecord, 'step' | 'decidedAt' | 'expiresAt'>
  readonly decision: ReviewDecisionRecord
}

export interface ReviewPolicyRecord extends ReviewPolicy {
  readonly createdAt: number
  readonly updatedAt: number
}

export class DuplicateReviewPolicyError extends Error {
  constructor() {
    super('A review policy for this path exists')
    this.name = 'DuplicateReviewPolicyError'
  }
}

export interface ExternalReviewRecord {
  readonly id: string
  readonly pageId: string
  /** The wiki that the review was made on. */
  readonly origin: string
  /** Hash of the text the page was imported with. */
  readonly textHash: string
  /** The review as JSON, as the other wiki described it. */
  readonly data: string
  readonly importedBy: string | null
  readonly importedAt: number
}

export interface ReviewReminderRecord {
  readonly reviewId: string
  readonly kind: ReviewReminderKind
  readonly dueAt: number
  readonly claimedAt: number
  /** When webhooks and automation were told, too. */
  readonly publishedAt: number | null
}

export interface ReviewRepository {
  current(pageId: string): Promise<CurrentReview | undefined>
  /** The current reviews of all active pages, or of those at one step. */
  listCurrent(step?: ReviewStep): Promise<CurrentReview[]>
  /** The newest review of a page that is approved, which may be an earlier one than the current. */
  lastApproved(pageId: string): Promise<ReviewRecord | undefined>
  listPeople(reviewIds: readonly string[]): Promise<ReviewPersonRecord[]>
  listDecisions(reviewIds: readonly string[]): Promise<ReviewDecisionRecord[]>
  /** Returns false, and stores nothing, when the page changed or someone else submitted it first. */
  submit(submission: ReviewSubmission): Promise<boolean>
  /** Returns false, and stores nothing, when the page changed or someone else decided first. */
  decide(decision: ReviewDecision): Promise<boolean>
  /** People who changed the text after this version of the page, where no revision names them. */
  textAuthorsAfter(pageId: string, version: number): Promise<string[]>
  /** Ids of the revisions of saves that left the text alone. */
  listMetadataRevisions(pageId: string): Promise<string[]>

  /**
   * Approved reviews that may need a reminder: their end is near and was not
   * announced yet, or their page was written to after `changedSince`.
   */
  listReminderCandidates(now: number, changedSince: number): Promise<CurrentReview[]>
  /** Take on a reminder and store its notifications. Returns false when another server did. */
  claimReminder(reminder: ReviewReminderRecord, notifications: readonly NotificationRecord[]): Promise<boolean>
  /** Reminders whose server stopped before it told webhooks and automation. */
  listUnpublishedReminders(claimedBefore: number): Promise<ReviewReminderRecord[]>
  /** Take over such a reminder. Returns false when another server did. */
  reclaimReminder(reminder: ReviewReminderRecord, claimedAt: number): Promise<boolean>
  markReminderPublished(reminder: ReviewReminderRecord, publishedAt: number): Promise<void>
  findCurrentByReview(reviewId: string): Promise<CurrentReview | undefined>

  listPolicies(): Promise<ReviewPolicyRecord[]>
  /** Create or replace. Throws DuplicateReviewPolicyError when another policy has the path. */
  savePolicy(policy: ReviewPolicyRecord): Promise<void>
  deletePolicy(id: string): Promise<void>

  /** Of one page, or of all. */
  listExternal(pageId?: string): Promise<ExternalReviewRecord[]>
  /** Records that are there already are left alone. */
  addExternal(records: readonly ExternalReviewRecord[]): Promise<void>
}
