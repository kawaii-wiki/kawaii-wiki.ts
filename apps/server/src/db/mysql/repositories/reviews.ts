import { and, asc, desc, eq, getTableColumns, gt, gte, inArray, isNull, lt, or, sql, type SQL } from 'drizzle-orm'
import { parseReviewers } from '@kawaii-wiki/core'
import { isUniqueConstraintError } from '../../errors.ts'
import type { MysqlDb } from '../client.ts'
import {
  notifications,
  pageExternalReviews,
  pageReviewDecisions,
  pageReviewPeople,
  pageReviewReminders,
  pageReviews,
  pageRevisions,
  pages,
  pageMetadataRevisions,
  pageTextAuthors,
  reviewPolicies,
} from '../schema.ts'
import { DuplicateReviewPolicyError, type ReviewReminderRecord, type ReviewRepository } from '../../../repositories/reviews.ts'

const DAY_MS = sql.raw(String(24 * 60 * 60 * 1000))

type Tx = Parameters<Parameters<MysqlDb['transaction']>[0]>[0]

/** Undoes a transaction whose page or review is no longer what the caller read. */
class ChangedMeanwhile extends Error {}

const { content: _content, renderedHtml: _renderedHtml, toc: _toc, ...pageColumns } = getTableColumns(pages)
const selection = {
  review: getTableColumns(pageReviews),
  page: pageColumns,
  // By bytes. The collation takes texts for equal that differ in case, accents or spaces at the end.
  textMatches: sql<number | null>`cast(${pages.title} as binary) = cast(${pageRevisions.title} as binary) and cast(${pages.description} as binary) = cast(${pageRevisions.description} as binary) and cast(${pages.content} as binary) = cast(${pageRevisions.content} as binary)`,
  submittedPath: pageRevisions.path,
}
const isCurrent = sql`${pageReviews.number} = (select max(newer.number) from page_reviews newer where newer.page_id = ${pageReviews.pageId})`
/** The same rule as `reviewExpiry` in core. */
const expiry = sql`case when ${pages.reviewAt} > ${pageReviews.decidedAt} and (${pageReviews.expiresAt} is null or ${pages.reviewAt} < ${pageReviews.expiresAt}) then ${pages.reviewAt} else ${pageReviews.expiresAt} end`
const isReminder = ({ reviewId, kind, dueAt }: ReviewReminderRecord): SQL | undefined => and(
  eq(pageReviewReminders.reviewId, reviewId),
  eq(pageReviewReminders.kind, kind),
  eq(pageReviewReminders.dueAt, dueAt),
)

/** MySQL implementation of the driver-neutral review contract. */
export const createMysqlReviewRepository = (db: MysqlDb): ReviewRepository => {
  const list = async (where: SQL | undefined) => {
    const rows = await db.select(selection).from(pageReviews)
      .innerJoin(pages, eq(pages.id, pageReviews.pageId))
      .leftJoin(pageRevisions, eq(pageRevisions.id, pageReviews.revisionId))
      .where(where)
      .orderBy(asc(pages.path))
    return rows.map((row) => ({ ...row, textMatches: Boolean(row.textMatches) }))
  }

  const attempt = async (work: (tx: Tx) => Promise<void>): Promise<boolean> => {
    try {
      await db.transaction(work)
      return true
    } catch (error) {
      if (error instanceof ChangedMeanwhile || isUniqueConstraintError(error)) return false
      throw error
    }
  }

  /** Submissions and decisions on one page wait for each other here, and for a save that is under way. */
  const lockPage = async (tx: Tx, pageId: string, expectedUpdatedAt: number): Promise<void> => {
    const [page] = await tx.select({ updatedAt: pages.updatedAt }).from(pages).where(eq(pages.id, pageId)).for('update')
    if (page?.updatedAt !== expectedUpdatedAt) throw new ChangedMeanwhile()
  }

  return {
    async current(pageId) {
      return (await list(and(eq(pageReviews.pageId, pageId), isCurrent)))[0]
    },
    async listCurrent(step) {
      return list(and(eq(pages.lifecycle, 'active'), isCurrent, step && eq(pageReviews.step, step)))
    },
    async lastApproved(pageId) {
      const [row] = await db.select().from(pageReviews)
        .where(and(eq(pageReviews.pageId, pageId), eq(pageReviews.step, 'approved')))
        .orderBy(desc(pageReviews.number)).limit(1)
      return row
    },
    async listPeople(reviewIds) {
      if (!reviewIds.length) return []
      return db.select().from(pageReviewPeople).where(inArray(pageReviewPeople.reviewId, [...reviewIds]))
    },
    async listDecisions(reviewIds) {
      if (!reviewIds.length) return []
      return db.select().from(pageReviewDecisions).where(inArray(pageReviewDecisions.reviewId, [...reviewIds]))
        .orderBy(asc(pageReviewDecisions.createdAt))
    },

    submit: ({ review, people, revision, pageUpdatedAt }) => attempt(async (tx) => {
      await lockPage(tx, review.pageId, pageUpdatedAt)
      await tx.insert(pageReviews).values(review)
      if (revision) await tx.insert(pageRevisions).values(revision)
      if (people.length) await tx.insert(pageReviewPeople).values([...people])
    }),
    decide: ({ review, pageUpdatedAt, changes, decision }) => attempt(async (tx) => {
      await lockPage(tx, review.pageId, pageUpdatedAt)
      const [newest] = await tx.select({ id: pageReviews.id }).from(pageReviews)
        .where(eq(pageReviews.pageId, review.pageId)).orderBy(desc(pageReviews.number)).limit(1)
      if (newest?.id !== review.id) throw new ChangedMeanwhile()
      const [decided] = await tx.update(pageReviews).set({ ...changes, version: review.version + 1 })
        .where(and(eq(pageReviews.id, review.id), eq(pageReviews.version, review.version)))
      if (!decided.affectedRows) throw new ChangedMeanwhile()
      await tx.insert(pageReviewDecisions).values(decision)
    }),
    async textAuthorsAfter(pageId, version) {
      const rows = await db.select({ userId: pageTextAuthors.userId }).from(pageTextAuthors)
        .where(and(eq(pageTextAuthors.pageId, pageId), gt(pageTextAuthors.changedAt, version)))
      return rows.map(({ userId }) => userId)
    },

    async listMetadataRevisions(pageId) {
      const rows = await db.select({ id: pageMetadataRevisions.revisionId }).from(pageMetadataRevisions)
        .where(eq(pageMetadataRevisions.pageId, pageId))
      return rows.map(({ id }) => id)
    },

    async listReminderCandidates(now, changedSince) {
      const told = (kind: SQL): SQL => sql`exists (select 1 from page_review_reminders told where told.review_id = ${pageReviews.id} and ${kind})`
      return list(and(
        eq(pages.lifecycle, 'active'),
        eq(pageReviews.step, 'approved'),
        isCurrent,
        or(
          and(
            sql`${expiry} - ${pageReviews.remindDays} * ${DAY_MS} <= ${now}`,
            sql`not ${told(sql`told.kind = 'expired' and told.due_at = ${expiry}`)}`,
            sql`(${expiry} <= ${now} or not ${told(sql`told.kind = 'expiring' and told.due_at = ${expiry}`)})`,
          ),
          and(gte(pages.updatedAt, changedSince), sql`not ${told(sql`told.kind = 'outdated'`)}`),
        ),
      ))
    },
    claimReminder: (reminder, messages) => attempt(async (tx) => {
      await tx.insert(pageReviewReminders).values(reminder)
      if (messages.length) await tx.insert(notifications).values([...messages])
    }),
    async listUnpublishedReminders(claimedBefore) {
      return db.select().from(pageReviewReminders)
        .where(and(isNull(pageReviewReminders.publishedAt), lt(pageReviewReminders.claimedAt, claimedBefore)))
    },
    async reclaimReminder(reminder, claimedAt) {
      const [claimed] = await db.update(pageReviewReminders).set({ claimedAt })
        .where(and(isReminder(reminder), isNull(pageReviewReminders.publishedAt), eq(pageReviewReminders.claimedAt, reminder.claimedAt)))
      return claimed.affectedRows > 0
    },
    async markReminderPublished(reminder, publishedAt) {
      await db.update(pageReviewReminders).set({ publishedAt }).where(isReminder(reminder))
    },
    async findCurrentByReview(reviewId) {
      return (await list(eq(pageReviews.id, reviewId)))[0]
    },

    async listPolicies() {
      const rows = await db.select().from(reviewPolicies).orderBy(asc(reviewPolicies.pathPrefix))
      return rows.map((row) => ({ ...row, reviewers: parseReviewers(row.reviewers) }))
    },
    async savePolicy(policy) {
      const { id, createdAt, ...rest } = policy
      const changes = { ...rest, reviewers: JSON.stringify(policy.reviewers) }
      try {
        // Not ON DUPLICATE KEY UPDATE, which would also replace another policy that has this path.
        const [updated] = await db.update(reviewPolicies).set(changes).where(eq(reviewPolicies.id, id))
        if (!updated.affectedRows) await db.insert(reviewPolicies).values({ id, createdAt, ...changes })
      } catch (error) {
        if (isUniqueConstraintError(error)) throw new DuplicateReviewPolicyError()
        throw error
      }
    },
    async deletePolicy(id) {
      await db.delete(reviewPolicies).where(eq(reviewPolicies.id, id))
    },

    async listExternal(pageId) {
      return db.select().from(pageExternalReviews)
        .where(pageId === undefined ? undefined : eq(pageExternalReviews.pageId, pageId))
        .orderBy(asc(pageExternalReviews.importedAt), asc(pageExternalReviews.id))
    },
    async addExternal(records) {
      if (!records.length) return
      await db.insert(pageExternalReviews).values([...records]).onDuplicateKeyUpdate({ set: { id: sql`id` } })
    },
  }
}
