import { and, eq, notExists, sql, type SQL } from 'drizzle-orm'
import type { DB } from '../client.ts'
import {
  pageMetadataRevisions,
  pageReviewDecisions,
  pageReviewPeople,
  pageReviewReminders,
  pageReviews,
  pageRevisions,
  pageTextAuthors,
} from '../schema.ts'

type Writer = Pick<DB, 'select' | 'insert' | 'delete'>

export const isNotUnderReview = (db: Pick<DB, 'select'>): SQL =>
  notExists(db.select({ id: pageReviews.id }).from(pageReviews).where(eq(pageReviews.revisionId, pageRevisions.id)))

/** Delete a version that no review is about. Who changed the text with it stays known to later reviews. */
export const deleteRevision = (tx: Writer, id: string): void => {
  const [purged] = tx.delete(pageRevisions).where(and(eq(pageRevisions.id, id), isNotUnderReview(tx))).returning().all()
  if (!purged) return
  const keptText = tx.select().from(pageMetadataRevisions).where(eq(pageMetadataRevisions.revisionId, id)).get()
  tx.delete(pageMetadataRevisions).where(eq(pageMetadataRevisions.revisionId, id)).run()
  if (keptText || !purged.authorId || (purged.action !== 'created' && purged.action !== 'updated')) return
  tx.insert(pageTextAuthors).values({ pageId: purged.pageId, userId: purged.authorId, changedAt: purged.createdAt })
    .onConflictDoUpdate({
      target: [pageTextAuthors.pageId, pageTextAuthors.userId],
      set: { changedAt: sql`max(${pageTextAuthors.changedAt}, ${purged.createdAt})` },
    }).run()
}

export const deleteReview = (tx: Writer, id: string): void => {
  tx.delete(pageReviewPeople).where(eq(pageReviewPeople.reviewId, id)).run()
  tx.delete(pageReviewDecisions).where(eq(pageReviewDecisions.reviewId, id)).run()
  tx.delete(pageReviewReminders).where(eq(pageReviewReminders.reviewId, id)).run()
  tx.delete(pageReviews).where(eq(pageReviews.id, id)).run()
}
