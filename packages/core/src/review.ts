/**
 * Page reviews — the state machine and everything that is derived from it.
 *
 * A review is about one revision. What is stored is only how far the review
 * got (`ReviewStep`). Whether the page counts as verified right now is worked
 * out from that, from the text the page has at the moment, and from the time.
 * So no writer has to remember to take a mark away: a page whose text is no
 * longer the approved one is not verified, however it was changed.
 */
import { conflict, type AppError } from './errors.ts'
import { err, ok, type Result } from './result.ts'

/** How far a review got. This is stored. */
export type ReviewStep = 'in-review' | 'approved' | 'changes-requested' | 'withdrawn' | 'revoked'

/**
 * What a review means for the page as it is now. This is derived.
 *
 * `draft`: no review stands behind the present text. `approved`: it is
 * approved, but readers cannot see the page yet. `verified`: it is approved,
 * and it is what readers see.
 */
export type ReviewState = 'draft' | 'in-review' | 'approved' | 'verified' | 'changes-requested' | 'expired'

export type ReviewAction = 'submit' | 'approve' | 'request-changes' | 'withdraw' | 'revoke'

export const REVIEW_STATES: readonly ReviewState[] = ['draft', 'in-review', 'approved', 'verified', 'changes-requested', 'expired']

export const isReviewState = (value: unknown): value is ReviewState =>
  REVIEW_STATES.includes(value as ReviewState)

export interface ReviewDates {
  readonly decidedAt: number | null
  /** End of the approval by policy. */
  readonly expiresAt: number | null
  /** The review date of the page. It can shorten an approval that was given before it, not extend it. */
  readonly reviewAt: number | null
}

export const reviewExpiry = ({ decidedAt, expiresAt, reviewAt }: ReviewDates): number | null => {
  if (decidedAt === null) return null
  const pageDate = reviewAt !== null && reviewAt > decidedAt ? reviewAt : null
  if (pageDate === null || expiresAt === null) return pageDate ?? expiresAt
  return Math.min(pageDate, expiresAt)
}

export interface ReviewFacts extends ReviewDates {
  readonly step: ReviewStep
  /** The page still has the text, and is under the policy, that the review is about. */
  readonly current: boolean
  readonly isPublic: boolean
}

export const reviewStateOf = (review: ReviewFacts, now: number): ReviewState => {
  // Someone who was asked for changes edits the page. That does not answer the request yet.
  if (review.step === 'changes-requested') return 'changes-requested'
  if (review.step === 'withdrawn' || review.step === 'revoked' || !review.current) return 'draft'
  if (review.step === 'in-review') return 'in-review'
  const expiry = reviewExpiry(review)
  if (expiry !== null && expiry <= now) return 'expired'
  return review.isPublic ? 'verified' : 'approved'
}

/** Whether the page was changed since a submission or an approval that would otherwise stand. */
export const isReviewOutdated = ({ step, current }: Pick<ReviewFacts, 'step' | 'current'>): boolean =>
  !current && (step === 'in-review' || step === 'approved')

export interface ReviewProgress {
  /** Approvals that count, including the one being given. */
  readonly approvals: number
  readonly requiredApprovals: number
}

/** The step an action leads to, or why it is not possible. `null` is a page without a review. */
export const nextReviewStep = (
  review: Pick<ReviewFacts, 'step' | 'current'> | null,
  action: ReviewAction,
  progress: ReviewProgress = { approvals: 0, requiredApprovals: 1 },
): Result<ReviewStep, AppError> => {
  const step = review?.step ?? null
  switch (action) {
    case 'submit':
      return step === 'in-review' && review?.current
        ? err(conflict('This version of the page is already in review'))
        : ok('in-review')
    case 'approve':
    case 'request-changes':
      if (step !== 'in-review') return err(conflict('This page is not waiting for a review'))
      if (!review?.current) return err(conflict('The page changed after it was submitted for review'))
      if (action === 'request-changes') return ok('changes-requested')
      return ok(progress.approvals >= progress.requiredApprovals ? 'approved' : 'in-review')
    case 'withdraw':
      return step === 'in-review' || step === 'changes-requested'
        ? ok('withdrawn')
        : err(conflict('There is no review to withdraw'))
    case 'revoke':
      return step === 'approved' ? ok('revoked') : err(conflict('There is no approval to revoke'))
  }
}

export interface ReviewerRef {
  readonly type: 'user' | 'group'
  /** User id, or group key. */
  readonly id: string
}

export const isSameReviewer = (a: ReviewerRef, b: ReviewerRef): boolean => a.type === b.type && a.id === b.id

/** Read a stored list of reviewers. Anything that is not one is left out. */
export const parseReviewers = (json: string): ReviewerRef[] => {
  try {
    const parsed = JSON.parse(json) as unknown
    if (!Array.isArray(parsed)) return []
    return parsed.flatMap((item: { type?: unknown; id?: unknown } | null) =>
      (item?.type === 'user' || item?.type === 'group') && typeof item.id === 'string' ? [{ type: item.type, id: item.id }] : [])
  } catch {
    return []
  }
}

/** What it takes to verify the pages at and below a path. */
export interface ReviewRules {
  readonly requiredApprovals: number
  /** People who wrote or submitted a change cannot approve it. */
  readonly separateDuties: boolean
  /** Who may approve. Empty: whoever the submitter names, or anyone who may review the page. */
  readonly reviewers: readonly ReviewerRef[]
  readonly validDays: number | null
  readonly remindDays: number
}

export interface ReviewPolicy extends ReviewRules {
  readonly id: string
  /** Empty for the whole wiki. */
  readonly pathPrefix: string
}

export const DEFAULT_REVIEW_RULES: ReviewRules = {
  requiredApprovals: 1,
  separateDuties: true,
  reviewers: [],
  validDays: null,
  remindDays: 14,
}

/** The policy with the longest matching path. */
export const reviewPolicyFor = <T extends Pick<ReviewPolicy, 'pathPrefix'>>(policies: readonly T[], path: string): T | null =>
  policies
    .filter(({ pathPrefix }) => !pathPrefix || path === pathPrefix || path.startsWith(`${pathPrefix}/`))
    .reduce<T | null>((best, policy) => (best && best.pathPrefix.length >= policy.pathPrefix.length ? best : policy), null)

const DAY_MS = 24 * 60 * 60 * 1000

export const reviewValidUntil = (decidedAt: number, validDays: number | null): number | null =>
  validDays === null ? null : decidedAt + validDays * DAY_MS

export type ReviewReminderKind = 'expiring' | 'expired' | 'outdated'

/**
 * The reminder that an approval calls for now. `expiry` identifies it: with
 * another end date, people are reminded again.
 */
export const dueReviewReminder = (
  dates: ReviewDates & { readonly remindDays: number },
  now: number,
): { readonly kind: 'expiring' | 'expired'; readonly expiry: number } | null => {
  const expiry = reviewExpiry(dates)
  if (expiry === null || dates.decidedAt === null) return null
  if (expiry <= now) return { kind: 'expired', expiry }
  // Not in the first half of the approval, or a short one would start with its reminder.
  const notice = Math.min(dates.remindDays * DAY_MS, (expiry - dates.decidedAt) / 2)
  return notice > 0 && now >= expiry - notice ? { kind: 'expiring', expiry } : null
}
