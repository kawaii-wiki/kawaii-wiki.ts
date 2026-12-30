import { and, eq, notExists, sql, type SQL } from 'drizzle-orm'
import type { PostgresDb } from '../client.ts'
import {
  pageMetadataRevisions,
  pageReviewDecisions,
  pageReviewPeople,
  pageReviewReminders,
  pageReviews,
  pageRevisions,
  pageTextAuthors,
} from '../schema.ts'

type Writer = Pick<PostgresDb, 'select' | 'insert' | 'delete'>

export const isNotUnderReview = (db: Pick<PostgresDb, 'select'>): SQL =>
  notExists(db.select({ id: pageReviews.id }).from(pageReviews).where(eq(pageReviews.revisionId, pageRevisions.id)))

/** Delete a version that no review is about. Who changed the text with it stays known to later reviews. */
export const deleteRevision = async (tx: Writer, id: string): Promise<void> => {
  const [purged] = await tx.delete(pageRevisions).where(and(eq(pageRevisions.id, id), isNotUnderReview(tx))).returning()
  if (!purged) return
  const [keptText] = await tx.select().from(pageMetadataRevisions).where(eq(pageMetadataRevisions.revisionId, id))
  await tx.delete(pageMetadataRevisions).where(eq(pageMetadataRevisions.revisionId, id))
  if (keptText || !purged.authorId || (purged.action !== 'created' && purged.action !== 'updated')) return
  await tx.insert(pageTextAuthors).values({ pageId: purged.pageId, userId: purged.authorId, changedAt: purged.createdAt })
    .onConflictDoUpdate({
      target: [pageTextAuthors.pageId, pageTextAuthors.userId],
      set: { changedAt: sql`greatest(${pageTextAuthors.changedAt}, ${purged.createdAt})` },
    })
}

export const deleteReview = async (tx: Writer, id: string): Promise<void> => {
  await tx.delete(pageReviewPeople).where(eq(pageReviewPeople.reviewId, id))
  await tx.delete(pageReviewDecisions).where(eq(pageReviewDecisions.reviewId, id))
  await tx.delete(pageReviewReminders).where(eq(pageReviewReminders.reviewId, id))
  await tx.delete(pageReviews).where(eq(pageReviews.id, id))
}
