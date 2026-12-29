import { and, asc, eq } from 'drizzle-orm'
import type { DB } from '../client.ts'
import { pageCommentAnchors, pageCommentReplies, pageComments, pageCommentSources, pages, users } from '../schema.ts'
import type { CommentRepository } from '../../repositories/comments.ts'

export const createSqliteCommentRepository = (db: DB): CommentRepository => {
  const listWithAuthors = (pageId?: string) =>
    db.select({ comment: pageComments, authorName: users.name })
      .from(pageComments)
      .leftJoin(users, eq(users.id, pageComments.authorId))
      .where(pageId === undefined ? undefined : eq(pageComments.pageId, pageId))
      .orderBy(asc(pageComments.createdAt))
      .all()
      .map((row) => ({ comment: row.comment, authorName: row.authorName ?? null }))

  const findThreadId = (id: string): string | null =>
    db.select({ threadId: pageCommentReplies.threadId }).from(pageCommentReplies)
      .where(eq(pageCommentReplies.commentId, id)).get()?.threadId ?? null

  return {
    async findActivePage(path) {
      return db.select({ id: pages.id, path: pages.path, labels: pages.labels })
        .from(pages)
        .where(and(eq(pages.path, path), eq(pages.lifecycle, 'active')))
        .get()
    },

    async findById(id) {
      return db.select().from(pageComments).where(eq(pageComments.id, id)).get()
    },

    async listByPageId(pageId) {
      return listWithAuthors(pageId)
    },

    async listAll() {
      return listWithAuthors()
    },

    async listDetails(pageId) {
      const of = <T extends typeof pageCommentAnchors | typeof pageCommentReplies | typeof pageCommentSources>(table: T) =>
        pageId === undefined ? undefined : eq(table.pageId, pageId)
      return {
        anchors: db.select().from(pageCommentAnchors).where(of(pageCommentAnchors)).all(),
        replies: db.select().from(pageCommentReplies).where(of(pageCommentReplies)).all(),
        sources: db.select().from(pageCommentSources).where(of(pageCommentSources)).all(),
      }
    },

    async findAuthorName(userId) {
      return db.select({ name: users.name }).from(users).where(eq(users.id, userId)).get()?.name ?? null
    },

    async findThreadId(id) {
      return findThreadId(id)
    },

    async findAnchor(commentId) {
      return db.select().from(pageCommentAnchors).where(eq(pageCommentAnchors.commentId, commentId)).get()
    },

    async insert(comment, anchor) {
      db.transaction((tx) => {
        tx.insert(pageComments).values(comment).run()
        if (anchor) tx.insert(pageCommentAnchors).values(anchor).run()
      })
      await db.$syncAfterWrite?.()
    },

    async insertReply(comment, threadId) {
      const added = db.transaction((tx) => {
        if (!tx.select({ id: pageComments.id }).from(pageComments).where(eq(pageComments.id, threadId)).get()) return false
        tx.insert(pageComments).values(comment).run()
        tx.insert(pageCommentReplies).values({ commentId: comment.id, threadId, pageId: comment.pageId }).run()
        return true
      })
      await db.$syncAfterWrite?.()
      return added
    },

    async updateBody(id, body, updatedAt) {
      const result = db.$client.prepare('UPDATE page_comments SET body = ?, updated_at = ? WHERE id = ?')
        .run(body, updatedAt, id)
      await db.$syncAfterWrite?.()
      return Number(result.changes ?? 0) > 0
    },

    async resolve(id, resolvedAt, updatedAt) {
      const result = db.$client.prepare('UPDATE page_comments SET resolved_at = ?, updated_at = ? WHERE id = ?')
        .run(resolvedAt, updatedAt, id)
      await db.$syncAfterWrite?.()
      return Number(result.changes ?? 0) > 0
    },

    async saveAnchor(anchor) {
      db.insert(pageCommentAnchors).values(anchor)
        .onConflictDoUpdate({ target: pageCommentAnchors.commentId, set: anchor }).run()
      await db.$syncAfterWrite?.()
    },

    async moveAnchors(anchors) {
      for (const anchor of anchors) {
        db.update(pageCommentAnchors).set(anchor)
          .where(and(eq(pageCommentAnchors.commentId, anchor.commentId), eq(pageCommentAnchors.version, anchor.version - 1))).run()
      }
      await db.$syncAfterWrite?.()
    },

    async delete(id) {
      const threadId = findThreadId(id)
      const deleted = db.transaction((tx) => {
        const root = tx.select({ body: pageComments.body }).from(pageComments).where(eq(pageComments.id, threadId ?? id)).get()
        const forget = (commentId: string): boolean => {
          tx.delete(pageCommentAnchors).where(eq(pageCommentAnchors.commentId, commentId)).run()
          tx.delete(pageCommentReplies).where(eq(pageCommentReplies.commentId, commentId)).run()
          tx.delete(pageCommentSources).where(eq(pageCommentSources.commentId, commentId)).run()
          return tx.delete(pageComments).where(eq(pageComments.id, commentId)).returning({ id: pageComments.id }).all().length > 0
        }
        const hasReplies = (): boolean => Boolean(tx.select({ id: pageCommentReplies.commentId }).from(pageCommentReplies)
          .where(eq(pageCommentReplies.threadId, threadId ?? id)).limit(1).get())

        if (threadId) {
          const gone = forget(id)
          if (root?.body === '' && !hasReplies()) forget(threadId)
          return gone
        }
        if (!root || !hasReplies()) return forget(id)
        tx.update(pageComments).set({ body: '', authorId: null }).where(eq(pageComments.id, id)).run()
        tx.delete(pageCommentSources).where(eq(pageCommentSources.commentId, id)).run()
        return true
      })
      await db.$syncAfterWrite?.()
      return deleted
    },

    async importMissing(comments) {
      const added = db.transaction((tx) => {
        let count = 0
        for (const { comment, threadId, anchor, source } of comments) {
          const [inserted] = tx.insert(pageComments).values(comment).onConflictDoNothing().returning({ id: pageComments.id }).all()
          if (!inserted) continue
          count += 1
          if (threadId) tx.insert(pageCommentReplies).values({ commentId: comment.id, threadId, pageId: comment.pageId }).run()
          if (anchor) tx.insert(pageCommentAnchors).values(anchor).run()
          tx.insert(pageCommentSources).values(source).run()
        }
        return count
      })
      await db.$syncAfterWrite?.()
      return added
    },
  }
}
