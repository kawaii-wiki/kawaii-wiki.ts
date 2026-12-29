import { and, asc, desc, eq, getTableColumns, gt, gte, inArray, isNull, lt, or, sql, type SQL } from 'drizzle-orm'
import { parseReviewers } from '@kawaii-wiki/core'
import type { DB } from '../client.ts'
import { isUniqueConstraintError } from '../errors.ts'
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
import { DuplicateReviewPolicyError, type ReviewReminderRecord, type ReviewRepository } from '../../repositories/reviews.ts'

const DAY_MS = sql.raw(String(24 * 60 * 60 * 1000))

/** Undoes a transaction whose page or review is no longer what the caller read. */
class ChangedMeanwhile extends Error {}

const { content: _content, renderedHtml: _renderedHtml, toc: _toc, ...pageColumns } = getTableColumns(pages)
const selection = {
  review: getTableColumns(pageReviews),
  page: pageColumns,
  textMatches: sql<number | null>`${pages.title} = ${pageRevisions.title} and ${pages.description} = ${pageRevisions.description} and ${pages.content} = ${pageRevisions.content}`,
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

/** SQLite/libSQL implementation of the driver-neutral review contract. */
export const createSqliteReviewRepository = (db: DB): ReviewRepository => {
  const list = (where: SQL | undefined) =>
    db.select(selection).from(pageReviews)
      .innerJoin(pages, eq(pages.id, pageReviews.pageId))
      .leftJoin(pageRevisions, eq(pageRevisions.id, pageReviews.revisionId))
      .where(where)
      .orderBy(asc(pages.path))
      .all()
      .map((row) => ({ ...row, textMatches: Boolean(row.textMatches) }))

  const attempt = async (work: Parameters<DB['transaction']>[0]): Promise<boolean> => {
    try {
      db.transaction(work)
    } catch (error) {
      if (error instanceof ChangedMeanwhile || isUniqueConstraintError(error)) return false
      throw error
    }
    await db.$syncAfterWrite?.()
    return true
  }

  return {
    async current(pageId) {
      return list(and(eq(pageReviews.pageId, pageId), isCurrent))[0]
    },
    async listCurrent(step) {
      return list(and(eq(pages.lifecycle, 'active'), isCurrent, step && eq(pageReviews.step, step)))
    },
    async lastApproved(pageId) {
      return db.select().from(pageReviews)
        .where(and(eq(pageReviews.pageId, pageId), eq(pageReviews.step, 'approved')))
        .orderBy(desc(pageReviews.number)).limit(1).get()
    },
    async listPeople(reviewIds) {
      if (!reviewIds.length) return []
      return db.select().from(pageReviewPeople).where(inArray(pageReviewPeople.reviewId, [...reviewIds])).all()
    },
    async listDecisions(reviewIds) {
      if (!reviewIds.length) return []
      return db.select().from(pageReviewDecisions).where(inArray(pageReviewDecisions.reviewId, [...reviewIds]))
        .orderBy(asc(pageReviewDecisions.createdAt)).all()
    },

    // Both start with a write, so that SQLite takes its write lock before anything is read.
    submit: ({ review, people, revision, pageUpdatedAt }) => attempt((tx) => {
      tx.insert(pageReviews).values(review).run()
      const page = tx.select({ updatedAt: pages.updatedAt }).from(pages).where(eq(pages.id, review.pageId)).get()
      if (page?.updatedAt !== pageUpdatedAt) throw new ChangedMeanwhile()
      if (revision) tx.insert(pageRevisions).values(revision).run()
      if (people.length) tx.insert(pageReviewPeople).values([...people]).run()
    }),
    decide: ({ review, pageUpdatedAt, changes, decision }) => attempt((tx) => {
      const decided = tx.update(pageReviews).set({ ...changes, version: review.version + 1 })
        .where(and(eq(pageReviews.id, review.id), eq(pageReviews.version, review.version), isCurrent))
        .returning({ id: pageReviews.id }).all()
      const page = tx.select({ updatedAt: pages.updatedAt }).from(pages).where(eq(pages.id, review.pageId)).get()
      if (!decided.length || page?.updatedAt !== pageUpdatedAt) throw new ChangedMeanwhile()
      tx.insert(pageReviewDecisions).values(decision).run()
    }),
    async textAuthorsAfter(pageId, version) {
      return db.select({ userId: pageTextAuthors.userId }).from(pageTextAuthors)
        .where(and(eq(pageTextAuthors.pageId, pageId), gt(pageTextAuthors.changedAt, version)))
        .all().map(({ userId }) => userId)
    },

    async listMetadataRevisions(pageId) {
      return db.select({ id: pageMetadataRevisions.revisionId }).from(pageMetadataRevisions)
        .where(eq(pageMetadataRevisions.pageId, pageId)).all().map(({ id }) => id)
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
    claimReminder: (reminder, messages) => attempt((tx) => {
      tx.insert(pageReviewReminders).values(reminder).run()
      if (messages.length) tx.insert(notifications).values([...messages]).run()
    }),
    async listUnpublishedReminders(claimedBefore) {
      return db.select().from(pageReviewReminders)
        .where(and(isNull(pageReviewReminders.publishedAt), lt(pageReviewReminders.claimedAt, claimedBefore))).all()
    },
    async reclaimReminder(reminder, claimedAt) {
      const claimed = db.update(pageReviewReminders).set({ claimedAt })
        .where(and(isReminder(reminder), isNull(pageReviewReminders.publishedAt), eq(pageReviewReminders.claimedAt, reminder.claimedAt)))
        .returning({ reviewId: pageReviewReminders.reviewId }).all()
      await db.$syncAfterWrite?.()
      return claimed.length > 0
    },
    async markReminderPublished(reminder, publishedAt) {
      db.update(pageReviewReminders).set({ publishedAt }).where(isReminder(reminder)).run()
      await db.$syncAfterWrite?.()
    },
    async findCurrentByReview(reviewId) {
      return list(eq(pageReviews.id, reviewId))[0]
    },

    async listPolicies() {
      return db.select().from(reviewPolicies).orderBy(asc(reviewPolicies.pathPrefix)).all()
        .map((row) => ({ ...row, reviewers: parseReviewers(row.reviewers) }))
    },
    async savePolicy(policy) {
      const { id, createdAt, ...rest } = policy
      const changes = { ...rest, reviewers: JSON.stringify(policy.reviewers) }
      try {
        db.insert(reviewPolicies).values({ id, createdAt, ...changes })
          .onConflictDoUpdate({ target: reviewPolicies.id, set: changes }).run()
      } catch (error) {
        if (isUniqueConstraintError(error)) throw new DuplicateReviewPolicyError()
        throw error
      }
      await db.$syncAfterWrite?.()
    },
    async deletePolicy(id) {
      db.delete(reviewPolicies).where(eq(reviewPolicies.id, id)).run()
      await db.$syncAfterWrite?.()
    },

    async listExternal(pageId) {
      return db.select().from(pageExternalReviews)
        .where(pageId === undefined ? undefined : eq(pageExternalReviews.pageId, pageId))
        .orderBy(asc(pageExternalReviews.importedAt), asc(pageExternalReviews.id)).all()
    },
    async addExternal(records) {
      if (!records.length) return
      db.insert(pageExternalReviews).values([...records]).onConflictDoNothing().run()
      await db.$syncAfterWrite?.()
    },
  }
}
