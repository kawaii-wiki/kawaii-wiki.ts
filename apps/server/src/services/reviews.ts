/**
 * Reviews: asking for one, deciding on it, and what it says about a page.
 *
 * Every change of a review goes through `move`. It reads the review and the
 * page, lets the state machine in core say what follows, and stores that only
 * if neither changed in the meantime. Otherwise it starts over, so of two
 * people who decide at the same moment the second one decides on the result
 * of the first.
 */
import {
  type AppError,
  type Principal,
  type Result,
  type ReviewAction,
  type ReviewPolicy,
  type ReviewRules,
  type ReviewState,
  type ReviewerRef,
  can,
  conflict,
  DEFAULT_REVIEW_RULES,
  err,
  forbidden,
  isReviewOutdated,
  isReviewState,
  nextReviewStep,
  normalizePath,
  notFound,
  ok,
  requirePermission,
  reviewExpiry,
  reviewPolicyFor,
  reviewStateOf,
  reviewValidUntil,
  unauthorized,
  validationError,
} from '@kawaii-wiki/core'
import type { PageListingRecord, PageReadRepository, PageRecord, PageRevisionWithAuthorRecord } from '../repositories/pages.ts'
import {
  DuplicateReviewPolicyError,
  reviewId,
  type CurrentReview,
  type ReviewDecisionRecord,
  type ReviewPersonRecord,
  type ReviewPolicyRecord,
  type ReviewRecord,
  type ReviewRepository,
} from '../repositories/reviews.ts'
import { isPublished, type PageAccessService } from './page-access.ts'
import {
  loadReviewDirectory,
  uniqueReviewers,
  type ReviewDirectory,
  type ReviewerView,
  type ReviewPeopleOptions,
  type ReviewPersonView,
} from './review-people.ts'
import { externalReviewViews, exportReviews, toExternalRecords, type ExternalReviewView, type TransferredReview } from './review-transfer.ts'

/** What everyone who may see the page may know. */
export interface ReviewSummary {
  readonly state: ReviewState
  /** The page changed since it was submitted or approved. */
  readonly outdated: boolean
  /** The revision that was submitted, and approved if the state says so. */
  readonly revisionId: string
  readonly submittedAt: number
  readonly decidedAt: number | null
  readonly expiresAt: number | null
}

export interface ReviewDecisionView {
  readonly person: ReviewPersonView
  readonly decision: ReviewDecisionRecord['decision']
  readonly comment: string
  readonly createdAt: number
  /** False for an approval by someone who may no longer review the page. */
  readonly counts: boolean
}

/** For the people who work on the page. */
export interface ReviewDetails {
  readonly id: string
  readonly submittedBy: ReviewPersonView
  readonly message: string
  readonly approvals: number
  readonly requiredApprovals: number
  readonly separateDuties: boolean
  readonly reviewers: readonly ReviewerView[]
  readonly authors: readonly ReviewPersonView[]
  readonly decisions: readonly ReviewDecisionView[]
  /** Too few people are left who could still approve. */
  readonly stalled: boolean
}

export interface PageReviewView {
  /** `updatedAt` of the page that this is about. */
  readonly pageUpdatedAt: number
  readonly review: ReviewSummary | null
  readonly details: ReviewDetails | null
  /** The newest approval that was not revoked, for a page that is on its way to the next one. */
  readonly lastApproval: { readonly revisionId: string; readonly approvedAt: number } | null
  /** What the person who asks can do now. */
  readonly actions: readonly ReviewAction[]
  /** Why someone who may review pages cannot approve this version. */
  readonly blocked: 'author' | 'decided' | null
  /** What a submission will need. Only for people who can submit the page. */
  readonly rules: (Omit<ReviewRules, 'reviewers'> & { readonly reviewers: readonly ReviewerView[] }) | null
  readonly external: readonly ExternalReviewView[]
}

export interface WaitingReview {
  readonly path: string
  readonly title: string
  readonly revisionId: string
  readonly submittedBy: ReviewPersonView
  readonly submittedAt: number
  readonly message: string
  readonly approvals: number
  readonly requiredApprovals: number
}

export type ReviewOverviewShow = 'all' | 'verified' | 'unverified' | 'stale'

export interface ReviewOverviewItem {
  readonly path: string
  readonly title: string
  readonly status: PageListingRecord['status']
  readonly owner: ReviewPersonView | null
  readonly reviewAt: number | null
  readonly updatedAt: number
  readonly review: ReviewSummary | null
  readonly stale: boolean
}

export interface ReviewOverview {
  readonly pages: readonly ReviewOverviewItem[]
  readonly total: number
  readonly limit: number
  readonly offset: number
  /** Of the pages that the other filters leave. */
  readonly counts: Readonly<Record<ReviewOverviewShow, number>>
}

export interface ReviewOverviewQuery {
  readonly show?: ReviewOverviewShow
  /** A review state, or `none` for pages that were never submitted. */
  readonly state?: string
  readonly spaceKey?: string
  readonly ownerId?: string
  readonly limit?: number
  readonly offset?: number
}

export interface SubmitReviewInput {
  readonly path: string
  /** The version of the page that the submitter saw. */
  readonly expectedUpdatedAt?: number | null
  /** Ignored when the policy names the reviewers. */
  readonly reviewers?: readonly ReviewerRef[]
  readonly message?: string
}

export interface DecideReviewInput {
  readonly path: string
  /** The revision that the person looked at. */
  readonly revisionId?: string
  readonly comment?: string
}

export interface ReviewPolicyInput extends Omit<ReviewPolicy, 'id'> {
  readonly id?: string
}

export type ReviewPolicyView = Omit<ReviewPolicyRecord, 'reviewers'> & { readonly reviewers: readonly ReviewerView[] }

/** A change that was stored, with what the audit log, webhooks and notifications need. */
export interface ReviewOutcome {
  readonly action: ReviewAction
  readonly page: PageRecord
  readonly review: ReviewRecord
  readonly approvals: number
  /** People to tell. All of them may see the page. */
  readonly recipients: readonly string[]
  readonly actor: ReviewPersonView
}

export interface ReviewService {
  /** Null for a page that was never submitted. The caller has checked that the page may be seen. */
  summary(page: PageListingRecord): Promise<ReviewSummary | null>
  forPage(principal: Principal | null, path: string): Promise<Result<PageReviewView, AppError>>
  candidates(principal: Principal | null, path: string): Promise<Result<ReviewerView[], AppError>>
  submit(principal: Principal | null, input: SubmitReviewInput): Promise<Result<ReviewOutcome, AppError>>
  decide(
    principal: Principal | null,
    action: Exclude<ReviewAction, 'submit'>,
    input: DecideReviewInput,
  ): Promise<Result<ReviewOutcome, AppError>>
  waitingFor(principal: Principal | null): Promise<Result<WaitingReview[], AppError>>
  overview(principal: Principal | null, query?: ReviewOverviewQuery): Promise<Result<ReviewOverview, AppError>>
  /** What an export says about the reviews of these pages, by page id. The caller has checked who asks. */
  exportFor(pages: readonly PageRecord[], origin: string): Promise<ReadonlyMap<string, readonly TransferredReview[]>>
  /** Keep reviews from an export for reference. They do not verify the page. */
  addImported(page: PageRecord, reviews: readonly unknown[], importedBy: string | null): Promise<void>
  listPolicies(principal: Principal | null): Promise<Result<ReviewPolicyView[], AppError>>
  savePolicy(principal: Principal | null, input: ReviewPolicyInput): Promise<Result<ReviewPolicyView, AppError>>
  deletePolicy(principal: Principal | null, id: string): Promise<Result<{ id: string }, AppError>>
}

export interface ReviewServiceOptions {
  readonly repository: ReviewRepository
  readonly pageReads: Pick<PageReadRepository, 'listRevisions' | 'listActiveSummaries'>
  readonly people: ReviewPeopleOptions
  readonly access: Pick<PageAccessService, 'readExact' | 'canSee' | 'visible'>
  readonly now?: () => number
}

const ATTEMPTS = 5
const MAX_TEXT = 2_000
const MAX_REVIEWERS = 50
const MAX_PATH = 255
const MAX_APPROVALS = 20
const MAX_VALID_DAYS = 3_650
const MAX_REMIND_DAYS = 365

const cleanText = (value: string | undefined): string => (value ?? '').trim().slice(0, MAX_TEXT)

/**
 * Whether the review is about the page as it is. Moving a page can put it
 * under another policy, which its approval does not satisfy.
 */
export const isAboutPage = (
  { page, textMatches, submittedPath }: CurrentReview,
  policies: readonly ReviewPolicyRecord[],
): boolean =>
  textMatches && (submittedPath === page.path || submittedPath === null
    || reviewPolicyFor(policies, submittedPath)?.id === reviewPolicyFor(policies, page.path)?.id)

/** The review of the page as it was read. If the page changed since, the comparison is about another text. */
const reviewOfVersion = (current: CurrentReview, page: PageListingRecord): CurrentReview =>
  ({ ...current, page, textMatches: current.textMatches && current.page.updatedAt === page.updatedAt })

export const summarizeReview = (
  current: CurrentReview,
  policies: readonly ReviewPolicyRecord[],
  now: number,
): ReviewSummary => {
  const { review, page } = current
  const facts = { ...review, reviewAt: page.reviewAt, current: isAboutPage(current, policies), isPublic: isPublished(page, now) }
  return {
    state: reviewStateOf(facts, now),
    outdated: isReviewOutdated(facts),
    revisionId: review.revisionId,
    submittedAt: review.submittedAt,
    decidedAt: review.decidedAt,
    expiresAt: review.step === 'approved' ? reviewExpiry(facts) : null,
  }
}

const textOf = ({ title, description, content }: Partial<Pick<PageRecord, 'title' | 'description' | 'content'>>): string =>
  JSON.stringify([title, description, content])

/**
 * People whose changes are in the page and were not in the given version of
 * it. A revision holds the text from before the change that its author made.
 * `metadataOnly` names those whose authors left the text alone.
 */
const revisionAuthors = (
  page: PageRecord,
  newestFirst: readonly PageRevisionWithAuthorRecord[],
  metadataOnly: ReadonlySet<string>,
  version: number,
): string[] => {
  const authors: string[] = []
  let after = textOf(page)
  for (const { id, action, authorId, createdAt, ...revision } of newestFirst) {
    if (createdAt <= version) break
    if (action !== 'created' && action !== 'updated') continue
    const text = textOf(revision)
    if (authorId && !metadataOnly.has(id) && (action === 'created' || text !== after)) authors.push(authorId)
    after = text
  }
  return authors
}

const isStale = (page: PageListingRecord, review: ReviewSummary | null, now: number): boolean => {
  if (page.status === 'outdated' || review?.state === 'expired') return true
  if (review?.outdated && review.decidedAt !== null) return true
  return page.reviewAt !== null && page.reviewAt <= now && review?.state !== 'verified'
}

export const createReviewService = ({ repository, pageReads, people, access, now: clock = Date.now }: ReviewServiceOptions): ReviewService => {
  const directoryNow = (): Promise<ReviewDirectory> => loadReviewDirectory(people)

  const readActive = async (principal: Principal | null, path: string): Promise<Result<PageRecord, AppError>> => {
    const page = await access.readExact(principal, normalizePath(path))
    return page.ok && page.value.lifecycle !== 'active' ? err(notFound(`No page at "${path}"`)) : page
  }

  /** Authors at the time of submission, and those whose changes only reached the database after it. */
  const authorsOf = async (review: ReviewRecord, participants: readonly ReviewPersonRecord[]): Promise<Set<string>> => new Set([
    ...participants.filter((person) => person.role === 'author' && person.reviewId === review.id).map(({ subjectId }) => subjectId),
    ...await repository.textAuthorsAfter(review.pageId, review.pageVersion),
  ])

  const reviewersNamedIn = (review: ReviewRecord, participants: readonly ReviewPersonRecord[]): ReviewerRef[] =>
    participants
      .filter((person) => person.role === 'reviewer' && person.reviewId === review.id)
      .map(({ subjectType, subjectId }) => ({ type: subjectType, id: subjectId }))

  interface Participants {
    readonly named: ReviewerRef[]
    readonly authors: Set<string>
    readonly decisions: ReviewDecisionRecord[]
    /** May approve, whether they did already or not. */
    readonly eligible: Set<string>
    readonly approvers: string[]
  }

  const participantsOf = async (page: PageListingRecord, review: ReviewRecord, directory: ReviewDirectory): Promise<Participants> => {
    const [rows, decisions] = await Promise.all([repository.listPeople([review.id]), repository.listDecisions([review.id])])
    const named = reviewersNamedIn(review, rows)
    const authors = await authorsOf(review, rows)
    const eligible = await directory.reviewersOf(page, named)
    if (review.separateDuties) for (const author of authors) eligible.delete(author)
    const approvers = decisions.filter(({ decision, userId }) => decision === 'approved' && eligible.has(userId)).map(({ userId }) => userId)
    return { named, authors, decisions, eligible, approvers }
  }

  /** Why this person cannot approve, or null. */
  const reviewerProblem = (id: string, review: ReviewRecord, { authors, decisions, eligible }: Participants): Result<true, AppError> => {
    if (review.separateDuties && authors.has(id)) return err(forbidden('You wrote or submitted this change, so someone else has to review it'))
    if (!eligible.has(id)) return err(forbidden())
    return decisions.some(({ decision, userId }) => decision === 'approved' && userId === id)
      ? err(conflict('You approved this version already'))
      : ok(true)
  }

  const permissionFor = (
    principal: Principal,
    action: Exclude<ReviewAction, 'submit'>,
    page: PageRecord,
    review: ReviewRecord,
    participants: Participants,
  ): Result<true, AppError> => {
    if (action === 'withdraw') return requirePermission(principal, 'page:update', { path: page.path })
    if (action === 'revoke') return requirePermission(principal, 'page:review', { path: page.path })
    const problem = reviewerProblem(principal.id, review, participants)
    // Someone who approved may still find a mistake before the others have decided.
    return !problem.ok && problem.error.kind === 'conflict' && action === 'request-changes' ? ok(true) : problem
  }

  const visibleRecipients = async (page: PageRecord, directory: ReviewDirectory, ids: ReadonlyArray<string | null>, actorId: string): Promise<string[]> => {
    const recipients: string[] = []
    for (const id of new Set(ids)) {
      const principal = directory.principal(id)
      if (principal && principal.id !== actorId && await access.canSee(principal, page)) recipients.push(principal.id)
    }
    return recipients
  }

  const rulesFor = (policies: readonly ReviewPolicyRecord[], path: string): ReviewRules =>
    reviewPolicyFor(policies, path) ?? DEFAULT_REVIEW_RULES

  const cleanReviewers = (refs: readonly ReviewerRef[], directory: ReviewDirectory): Result<ReviewerRef[], AppError> => {
    const unique = uniqueReviewers(refs.map(({ type, id }) => ({ type, id })))
    if (unique.length > MAX_REVIEWERS) return err(validationError('Too many reviewers', 'reviewers'))
    const known = unique.every((ref) => (ref.type === 'user' ? directory.principal(ref.id) : directory.reviewer(ref).name !== null))
    return known ? ok(unique) : err(validationError('Unknown reviewer', 'reviewers'))
  }

  /** Repeat work whose result could not be stored because someone else was faster. */
  const retrying = async (work: () => Promise<Result<ReviewOutcome | null, AppError>>): Promise<Result<ReviewOutcome, AppError>> => {
    for (let attempt = 0; attempt < ATTEMPTS; attempt += 1) {
      const result = await work()
      if (!result.ok) return result
      if (result.value) return ok(result.value)
    }
    return err(conflict('The page is changing right now. Try again in a moment.'))
  }

  const trySubmit = async (principal: Principal, input: SubmitReviewInput): Promise<Result<ReviewOutcome | null, AppError>> => {
    const found = await readActive(principal, input.path)
    if (!found.ok) return found
    const page = found.value
    const allowed = requirePermission(principal, 'page:update', { path: page.path })
    if (!allowed.ok) return allowed
    if (input.expectedUpdatedAt != null && input.expectedUpdatedAt !== page.updatedAt) {
      return err(conflict('The page changed since you opened it. Read it again before you submit it.'))
    }
    const [directory, policies, current, approved] = await Promise.all([
      directoryNow(), repository.listPolicies(), repository.current(page.id), repository.lastApproved(page.id),
    ])
    if (!directory.principal(principal.id)) return err(forbidden('Only people can submit a page for review, not API keys'))
    const step = nextReviewStep(current ? { step: current.review.step, current: isAboutPage(current, policies) } : null, 'submit')
    if (!step.ok) return step

    const rules = rulesFor(policies, page.path)
    const named = rules.reviewers.length ? ok([...rules.reviewers]) : cleanReviewers(input.reviewers ?? [], directory)
    if (!named.ok) return named
    const approvedVersion = approved?.pageVersion ?? 0
    const [revisions, metadataOnly, unnamedAuthors] = await Promise.all([
      pageReads.listRevisions(page.id), repository.listMetadataRevisions(page.id), repository.textAuthorsAfter(page.id, approvedVersion),
    ])
    const authors = new Set([
      principal.id, ...revisionAuthors(page, revisions, new Set(metadataOnly), approvedVersion), ...unnamedAuthors,
    ])
    const eligible = await directory.reviewersOf(page, named.value)
    if (rules.separateDuties) for (const author of authors) eligible.delete(author)
    if (eligible.size < rules.requiredApprovals) {
      return err(validationError('Not enough people can review this page. Name other reviewers, or ask an administrator to change the review policy.', 'reviewers'))
    }

    const submittedAt = clock()
    const number = (current?.review.number ?? 0) + 1
    const id = reviewId(page.id, number)
    const pinned = current?.textMatches && current.submittedPath === page.path ? current.review.revisionId : null
    const revisionId = pinned ?? crypto.randomUUID()
    const review: ReviewRecord = {
      id,
      pageId: page.id,
      number,
      revisionId,
      step: step.value,
      version: 1,
      requiredApprovals: rules.requiredApprovals,
      separateDuties: rules.separateDuties,
      validDays: rules.validDays,
      remindDays: rules.remindDays,
      submittedBy: principal.id,
      submittedAt,
      pageVersion: page.updatedAt,
      message: cleanText(input.message),
      decidedAt: null,
      expiresAt: null,
    }
    const stored = await repository.submit({
      review,
      pageUpdatedAt: page.updatedAt,
      people: [
        ...[...authors].map((subjectId) => ({ reviewId: id, role: 'author' as const, subjectType: 'user' as const, subjectId })),
        ...named.value.map((ref) => ({ reviewId: id, role: 'reviewer' as const, subjectType: ref.type, subjectId: ref.id })),
      ],
      revision: pinned ? null : {
        id: revisionId, pageId: page.id, path: page.path, title: page.title, description: page.description,
        content: page.content, authorId: principal.id, action: 'submitted', createdAt: submittedAt,
      },
    })
    if (!stored) return ok(null)
    return ok({
      action: 'submit',
      page,
      review,
      approvals: 0,
      // Without names, everyone who may review the page finds it in their list.
      recipients: named.value.length ? await visibleRecipients(page, directory, [...eligible], principal.id) : [],
      actor: directory.person(principal.id),
    })
  }

  const tryDecide = async (
    principal: Principal,
    action: Exclude<ReviewAction, 'submit'>,
    input: DecideReviewInput,
  ): Promise<Result<ReviewOutcome | null, AppError>> => {
    const found = await readActive(principal, input.path)
    if (!found.ok) return found
    const page = found.value
    const [directory, policies, current] = await Promise.all([directoryNow(), repository.listPolicies(), repository.current(page.id)])
    const actor = directory.principal(principal.id)
    if (!actor) return err(forbidden('Only people can decide on a review, not API keys'))
    if (!current) {
      const step = nextReviewStep(null, action)
      return step.ok ? ok(null) : step
    }
    // Someone else wrote or submitted in between. Start over, so that the parts fit together.
    if (current.page.updatedAt !== page.updatedAt) return ok(null)

    const { review } = current
    const facts = { step: review.step, current: isAboutPage(current, policies) }
    const participants = await participantsOf(page, review, directory)
    const allowed = permissionFor(actor, action, page, review, participants)
    if (!allowed.ok) return allowed
    if (input.revisionId !== undefined && input.revisionId !== review.revisionId) {
      return err(conflict('Another version of the page is in review now. Read it before you decide.'))
    }
    const comment = cleanText(input.comment)
    const approvals = new Set([...participants.approvers, ...(action === 'approve' ? [actor.id] : [])]).size
    const step = nextReviewStep(facts, action, { approvals, requiredApprovals: review.requiredApprovals })
    if (!step.ok) return step
    if (action === 'request-changes' && !comment) return err(validationError('Say what has to change', 'comment'))
    if (action === 'revoke' && !comment) return err(validationError('Say why the approval no longer holds', 'comment'))

    const decidedAt = clock()
    const changes = {
      step: step.value,
      decidedAt: step.value === 'in-review' ? null : decidedAt,
      expiresAt: step.value === 'approved' ? reviewValidUntil(decidedAt, review.validDays) : null,
    }
    const stored = await repository.decide({
      review,
      pageUpdatedAt: page.updatedAt,
      changes,
      decision: { reviewId: review.id, userId: actor.id, decision: DECISIONS[action], comment, createdAt: decidedAt },
    })
    if (!stored) return ok(null)
    return ok({
      action,
      page,
      review: { ...review, ...changes, version: review.version + 1 },
      approvals,
      recipients: step.value === 'in-review' ? [] : await visibleRecipients(page, directory, [review.submittedBy, page.ownerId], actor.id),
      actor: directory.person(actor.id),
    })
  }

  const detailsOf = (review: ReviewRecord, participants: Participants, directory: ReviewDirectory): ReviewDetails => {
    const { named, authors, decisions, eligible, approvers } = participants
    return {
      id: review.id,
      submittedBy: directory.person(review.submittedBy),
      message: review.message,
      approvals: approvers.length,
      requiredApprovals: review.requiredApprovals,
      separateDuties: review.separateDuties,
      reviewers: named.map(directory.reviewer),
      authors: [...authors].map(directory.person),
      decisions: decisions.map(({ userId, decision, comment, createdAt }) => ({
        person: directory.person(userId), decision, comment, createdAt, counts: decision !== 'approved' || eligible.has(userId),
      })),
      stalled: review.step === 'in-review' && eligible.size < review.requiredApprovals,
    }
  }

  const actionsFor = (principal: Principal, page: PageRecord, current: CurrentReview | undefined, participants: Participants | null, policies: readonly ReviewPolicyRecord[]): ReviewAction[] => {
    const facts = current ? { step: current.review.step, current: isAboutPage(current, policies) } : null
    return (['submit', 'approve', 'request-changes', 'withdraw', 'revoke'] as const).filter((action) => {
      if (!nextReviewStep(facts, action).ok) return false
      if (action === 'submit') return can(principal, 'page:update', { path: page.path })
      return Boolean(current && participants && permissionFor(principal, action, page, current.review, participants).ok)
    })
  }

  const requireAdmin = (principal: Principal | null): Result<true, AppError> => requirePermission(principal, 'admin:access')

  const policyView = (policy: ReviewPolicyRecord, directory: ReviewDirectory): ReviewPolicyView =>
    ({ ...policy, reviewers: policy.reviewers.map(directory.reviewer) })

  const overviewItems = async (principal: Principal | null, now: number): Promise<Array<ReviewOverviewItem & { readonly spaceKey: string }>> => {
    const [pages, reviews, policies, directory] = await Promise.all([
      pageReads.listActiveSummaries(), repository.listCurrent(), repository.listPolicies(), directoryNow(),
    ])
    const byPage = new Map(reviews.map((current) => [current.review.pageId, summarizeReview(current, policies, now)]))
    return (await access.visible(principal, pages)).map((page) => {
      const review = byPage.get(page.id) ?? null
      const { path, title, status, reviewAt, updatedAt, spaceKey } = page
      return {
        path, title, status, reviewAt, updatedAt, spaceKey, review,
        owner: page.ownerId ? directory.person(page.ownerId) : null,
        stale: isStale(page, review, now),
      }
    })
  }

  return {
    async summary(page) {
      const current = await repository.current(page.id)
      return current ? summarizeReview(reviewOfVersion(current, page), await repository.listPolicies(), clock()) : null
    },

    async forPage(principal, path) {
      const found = await access.readExact(principal, normalizePath(path))
      if (!found.ok) return found
      const page = found.value
      const [stored, policies, imported] = await Promise.all([
        repository.current(page.id), repository.listPolicies(), repository.listExternal(page.id),
      ])
      const current = stored && reviewOfVersion(stored, page)
      const external = externalReviewViews(imported, page)
      const review = current ? summarizeReview(current, policies, clock()) : null
      const reader: PageReviewView = {
        pageUpdatedAt: page.updatedAt,
        review,
        details: null,
        lastApproval: null,
        actions: [],
        blocked: null,
        rules: null,
        // Who approved is for the people who work on the page, here as in a local review.
        external: external.map((item) => ({ ...item, approvals: [] })),
      }
      const canSubmit = can(principal, 'page:update', { path: page.path })
      if (!principal || page.lifecycle !== 'active' || !(canSubmit || can(principal, 'page:review', { path: page.path }))) return ok(reader)

      const [directory, approved] = await Promise.all([directoryNow(), repository.lastApproved(page.id)])
      const actor = directory.principal(principal.id)
      const participants = current ? await participantsOf(page, current.review, directory) : null
      const problem = current && participants && review?.state === 'in-review' ? reviewerProblem(principal.id, current.review, participants) : null
      const rules = rulesFor(policies, page.path)
      return ok({
        ...reader,
        external,
        details: current && participants ? detailsOf(current.review, participants, directory) : null,
        lastApproval: approved?.decidedAt ? { revisionId: approved.revisionId, approvedAt: approved.decidedAt } : null,
        actions: actor ? actionsFor(actor, page, current, participants, policies) : [],
        blocked: !problem || problem.ok ? null
          : problem.error.kind === 'conflict' ? 'decided'
            : participants?.authors.has(principal.id) ? 'author' : null,
        rules: canSubmit ? {
          requiredApprovals: rules.requiredApprovals,
          separateDuties: rules.separateDuties,
          validDays: rules.validDays,
          remindDays: rules.remindDays,
          reviewers: rules.reviewers.map(directory.reviewer),
        } : null,
      })
    },

    async candidates(principal, path) {
      const page = await readActive(principal, path)
      if (!page.ok) return page
      const allowed = requirePermission(principal, 'page:update', { path: page.value.path })
      if (!allowed.ok) return allowed
      return ok(await (await directoryNow()).candidatesFor(page.value))
    },

    async submit(principal, input) {
      return principal ? await retrying(() => trySubmit(principal, input)) : err(unauthorized())
    },

    async decide(principal, action, input) {
      return principal ? await retrying(() => tryDecide(principal, action, input)) : err(unauthorized())
    },

    async waitingFor(principal) {
      if (!principal) return err(unauthorized())
      const [submitted, policies, directory] = await Promise.all([
        repository.listCurrent('in-review'), repository.listPolicies(), directoryNow(),
      ])
      const waiting: WaitingReview[] = []
      for (const current of submitted) {
        const { page, review } = current
        if (!can(principal, 'page:review', { path: page.path }) || !isAboutPage(current, policies)) continue
        const participants = await participantsOf(page, review, directory)
        if (!reviewerProblem(principal.id, review, participants).ok) continue
        waiting.push({
          path: page.path,
          title: page.title,
          revisionId: review.revisionId,
          submittedBy: directory.person(review.submittedBy),
          submittedAt: review.submittedAt,
          message: review.message,
          approvals: participants.approvers.length,
          requiredApprovals: review.requiredApprovals,
        })
      }
      return ok(waiting.sort((a, b) => a.submittedAt - b.submittedAt))
    },

    async overview(principal, { show = 'all', state, spaceKey, ownerId, limit = 50, offset = 0 } = {}) {
      const allowed = requireAdmin(principal)
      if (!allowed.ok) return allowed
      if (state && state !== 'none' && !isReviewState(state)) return err(validationError('Unknown review state', 'state'))
      const filtered = (await overviewItems(principal, clock())).filter((item) =>
        (!spaceKey || item.spaceKey === spaceKey)
        && (!ownerId || item.owner?.id === ownerId)
        && (!state || (item.review?.state ?? 'none') === state))
      const groups = {
        all: filtered,
        verified: filtered.filter(({ review }) => review?.state === 'verified'),
        unverified: filtered.filter(({ review }) => review?.state !== 'verified'),
        stale: filtered.filter(({ stale }) => stale),
      }
      const safeLimit = Math.min(Math.max(Math.trunc(limit), 1), 200)
      const safeOffset = Math.max(Math.trunc(offset), 0)
      return ok({
        pages: groups[show].slice(safeOffset, safeOffset + safeLimit).map(({ spaceKey: _spaceKey, ...item }) => item),
        total: groups[show].length,
        limit: safeLimit,
        offset: safeOffset,
        counts: {
          all: groups.all.length,
          verified: groups.verified.length,
          unverified: groups.unverified.length,
          stale: groups.stale.length,
        },
      })
    },

    async exportFor(pages, origin) {
      const names = async () => new Map((await people.users.listUsers()).map(({ id, name }) => [id, name]))
      return await exportReviews({ repository, summarize: summarizeReview, names }, pages, origin, clock())
    },

    async addImported(page, reviews, importedBy) {
      await repository.addExternal(toExternalRecords(page, reviews, importedBy, clock()))
    },

    async listPolicies(principal) {
      const allowed = requireAdmin(principal)
      if (!allowed.ok) return allowed
      const directory = await directoryNow()
      return ok((await repository.listPolicies()).map((policy) => policyView(policy, directory)))
    },

    async savePolicy(principal, input) {
      const allowed = requireAdmin(principal)
      if (!allowed.ok) return allowed
      const [directory, policies] = await Promise.all([directoryNow(), repository.listPolicies()])
      const existing = input.id ? policies.find(({ id }) => id === input.id) : undefined
      if (input.id && !existing) return err(notFound('Review policy not found'))
      const cleaned = cleanPolicy(input)
      if (!cleaned.ok) return cleaned
      const reviewers = cleanReviewers(input.reviewers, directory)
      if (!reviewers.ok) return reviewers
      const onlyUsers = reviewers.value.length > 0 && reviewers.value.every(({ type }) => type === 'user')
      if (onlyUsers && reviewers.value.length < cleaned.value.requiredApprovals) {
        return err(validationError('A review policy cannot need more approvals than it has reviewers', 'requiredApprovals'))
      }
      const now = clock()
      const policy: ReviewPolicyRecord = {
        ...cleaned.value,
        id: existing?.id ?? crypto.randomUUID(),
        reviewers: reviewers.value,
        createdAt: existing?.createdAt ?? now,
        updatedAt: now,
      }
      try {
        await repository.savePolicy(policy)
      } catch (error) {
        if (error instanceof DuplicateReviewPolicyError) return err(conflict('There is a review policy for this path already'))
        throw error
      }
      return ok(policyView(policy, directory))
    },

    async deletePolicy(principal, id) {
      const allowed = requireAdmin(principal)
      if (!allowed.ok) return allowed
      await repository.deletePolicy(id)
      return ok({ id })
    },
  }
}

const DECISIONS = {
  approve: 'approved',
  'request-changes': 'changes-requested',
  withdraw: 'withdrawn',
  revoke: 'revoked',
} as const satisfies Record<Exclude<ReviewAction, 'submit'>, ReviewDecisionRecord['decision']>

const isWhole = (value: number, min: number, max: number): boolean => Number.isInteger(value) && value >= min && value <= max

const cleanPolicy = (input: ReviewPolicyInput): Result<Omit<ReviewPolicy, 'id' | 'reviewers'>, AppError> => {
  const { requiredApprovals, separateDuties, validDays, remindDays } = input
  const pathPrefix = normalizePath(input.pathPrefix)
  if (pathPrefix.length > MAX_PATH) return err(validationError(`Path must be ≤ ${MAX_PATH} characters`, 'pathPrefix'))
  if (!isWhole(requiredApprovals, 1, MAX_APPROVALS)) {
    return err(validationError('Required approvals must be a whole number from 1 to 20', 'requiredApprovals'))
  }
  if (validDays !== null && !isWhole(validDays, 1, MAX_VALID_DAYS)) {
    return err(validationError('An approval must last a whole number of days from 1 to 3650, or have no end', 'validDays'))
  }
  if (!isWhole(remindDays, 0, MAX_REMIND_DAYS)) {
    return err(validationError('Reminders must be a whole number of days from 0 to 365 before the end', 'remindDays'))
  }
  return ok({ pathPrefix, requiredApprovals, separateDuties, validDays, remindDays })
}
