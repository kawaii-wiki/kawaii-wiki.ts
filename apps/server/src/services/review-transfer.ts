/**
 * Reviews in exports and imports.
 *
 * An export file can be edited, and the people in it are not the people of
 * this wiki. So an imported review is only ever shown, with where it came
 * from. It cannot verify a page, also not on the wiki that it was made on.
 */
import { createHash } from 'node:crypto'
import { isReviewState, type ReviewState } from '@kawaii-wiki/core'
import type { PageRecord } from '../repositories/pages.ts'
import type { ExternalReviewRecord, ReviewDecisionRecord, ReviewRepository } from '../repositories/reviews.ts'

/** One review in an export file. */
export interface TransferredReview {
  /** The wiki that the review was made on. It stays the same when the page is exported again from another. */
  readonly origin: string
  readonly state: ReviewState
  /** The page was changed after it was submitted or approved. */
  readonly outdated: boolean
  readonly revisionId: string
  readonly submittedAt: number
  readonly decidedAt: number | null
  readonly expiresAt: number | null
  readonly approvals: ReadonlyArray<{ readonly name: string; readonly at: number }>
}

export interface ExternalReviewView extends TransferredReview {
  readonly importedAt: number
}

type PageText = Pick<PageRecord, 'title' | 'description' | 'content'>

const MAX_NAME = 255

const hashOf = (...parts: readonly string[]): string => createHash('sha256').update(JSON.stringify(parts)).digest('hex')
const textHashOf = ({ title, description, content }: PageText): string => hashOf(title, description, content)

const time = (value: unknown): number | null =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : null

/** Take over what is understood. Returns null for anything that is not a review. */
export const readTransferredReview = (value: unknown): TransferredReview | null => {
  if (!value || typeof value !== 'object') return null
  const { origin, state, outdated, revisionId, submittedAt, decidedAt, expiresAt, approvals } = value as Record<string, unknown>
  if (!isReviewState(state) || time(submittedAt) === null) return null
  return {
    origin: typeof origin === 'string' ? origin.trim().slice(0, MAX_NAME) : '',
    state,
    outdated: outdated === true,
    revisionId: typeof revisionId === 'string' ? revisionId.slice(0, MAX_NAME) : '',
    submittedAt: time(submittedAt) ?? 0,
    decidedAt: time(decidedAt),
    expiresAt: time(expiresAt),
    approvals: (Array.isArray(approvals) ? approvals.slice(0, 50) : []).flatMap((item: { name?: unknown; at?: unknown } | null) => {
      const at = time(item?.at)
      return typeof item?.name === 'string' && at !== null ? [{ name: item.name.slice(0, MAX_NAME), at }] : []
    }),
  }
}

const parseStored = (record: ExternalReviewRecord): TransferredReview | null => {
  try {
    return readTransferredReview(JSON.parse(record.data))
  } catch {
    return null
  }
}

export const externalReviewViews = (records: readonly ExternalReviewRecord[], page: PageText): ExternalReviewView[] => {
  const textHash = textHashOf(page)
  return records.flatMap((record) => {
    const review = parseStored(record)
    return review ? [{ ...review, outdated: review.outdated || record.textHash !== textHash, importedAt: record.importedAt }] : []
  })
}

export const toExternalRecords = (
  page: PageText & Pick<PageRecord, 'id'>,
  reviews: readonly unknown[],
  importedBy: string | null,
  importedAt: number,
): ExternalReviewRecord[] => {
  const textHash = textHashOf(page)
  const records = reviews.slice(0, 50).flatMap((value) => {
    const review = readTransferredReview(value)
    if (!review) return []
    const data = JSON.stringify(review)
    // Importing the same file again adds nothing.
    return [{ id: hashOf(page.id, textHash, data), pageId: page.id, origin: review.origin, textHash, data, importedBy, importedAt }]
  })
  return [...new Map(records.map((record) => [record.id, record])).values()]
}

export interface ReviewTransferOptions {
  readonly repository: Pick<ReviewRepository, 'listCurrent' | 'listDecisions' | 'listPolicies' | 'listExternal'>
  readonly summarize: typeof import('./reviews.ts').summarizeReview
  readonly names: () => Promise<ReadonlyMap<string, string>>
}

const CHUNK = 500

/** The reviews of all active pages by page id, own ones first. */
export const exportReviews = async (
  { repository, summarize, names }: ReviewTransferOptions,
  pages: readonly PageRecord[],
  origin: string,
  now: number,
): Promise<Map<string, TransferredReview[]>> => {
  const [current, policies, external, people] = await Promise.all([
    repository.listCurrent(), repository.listPolicies(), repository.listExternal(), names(),
  ])
  const decisions: ReviewDecisionRecord[] = []
  for (let start = 0; start < current.length; start += CHUNK) {
    decisions.push(...await repository.listDecisions(current.slice(start, start + CHUNK).map(({ review }) => review.id)))
  }
  const decisionsOf = Map.groupBy(decisions, ({ reviewId }) => reviewId)
  const externalOf = Map.groupBy(external, ({ pageId }) => pageId)
  const ownOf = new Map(current.map((item): [string, TransferredReview] => [item.review.pageId, {
    origin,
    ...summarize(item, policies, now),
    approvals: (decisionsOf.get(item.review.id) ?? [])
      .filter(({ decision }) => decision === 'approved')
      .map(({ userId, createdAt }) => ({ name: people.get(userId) ?? '', at: createdAt })),
  }]))
  return new Map(pages.map((page) => {
    const own = ownOf.get(page.id)
    const imported = externalReviewViews(externalOf.get(page.id) ?? [], page).map(({ importedAt: _importedAt, ...review }) => review)
    return [page.id, [...(own ? [own] : []), ...imported]]
  }))
}
