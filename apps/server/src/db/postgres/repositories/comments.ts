import { and, asc, eq } from 'drizzle-orm'
import type { PostgresDb } from '../client.ts'
import { pageCommentAnchors, pageCommentReplies, pageComments, pageCommentSources, pages, users } from '../schema.ts'
import type { CommentRepository } from '../../../repositories/comments.ts'

type Tx = Parameters<Parameters<PostgresDb['transaction']>[0]>[0]

/** PostgreSQL implementation of the driver-neutral comment contract. */
export const createPostgresCommentRepository = (db: PostgresDb): CommentRepository => {
  const listWithAuthors = async (pageId?: string) => {
    const rows = await db
      .select({ comment: pageComments, authorName: users.name })
      .from(pageComments)
      .leftJoin(users, eq(users.id, pageComments.authorId))
      .where(pageId === undefined ? undefined : eq(pageComments.pageId, pageId))
      .orderBy(asc(pageComments.createdAt))
    return rows.map((row) => ({ comment: row.comment, authorName: row.authorName ?? null }))
  }

  const findThreadId = async (id: string): Promise<string | null> => {
    const [row] = await db.select({ threadId: pageCommentReplies.threadId }).from(pageCommentReplies)
      .where(eq(pageCommentReplies.commentId, id)).limit(1)
    return row?.threadId ?? null
  }

  /** Replies to a thread and its deletion wait for each other here. */
  const lockThread = async (tx: Tx, id: string): Promise<{ body: string } | undefined> => {
    const [root] = await tx.select({ body: pageComments.body }).from(pageComments).where(eq(pageComments.id, id)).for('update')
    return root
  }

  const forget = async (tx: Tx, commentId: string): Promise<boolean> => {
    await tx.delete(pageCommentAnchors).where(eq(pageCommentAnchors.commentId, commentId))
    await tx.delete(pageCommentReplies).where(eq(pageCommentReplies.commentId, commentId))
    await tx.delete(pageCommentSources).where(eq(pageCommentSources.commentId, commentId))
    const deleted = await tx.delete(pageComments).where(eq(pageComments.id, commentId)).returning({ id: pageComments.id })
    return deleted.length > 0
  }

  const hasReplies = async (tx: Tx, threadId: string): Promise<boolean> =>
    (await tx.select({ id: pageCommentReplies.commentId }).from(pageCommentReplies)
      .where(eq(pageCommentReplies.threadId, threadId)).limit(1)).length > 0

  return {
    async findActivePage(path) {
      const [row] = await db
        .select({ id: pages.id, path: pages.path, labels: pages.labels })
        .from(pages)
        .where(and(eq(pages.path, path), eq(pages.lifecycle, 'active')))
        .limit(1)
      return row
    },

    async findById(id) {
      const [row] = await db.select().from(pageComments).where(eq(pageComments.id, id)).limit(1)
      return row
    },

    listByPageId: (pageId) => listWithAuthors(pageId),

    listAll: () => listWithAuthors(),

    async listDetails(pageId) {
      const of = <T extends typeof pageCommentAnchors | typeof pageCommentReplies | typeof pageCommentSources>(table: T) =>
        pageId === undefined ? undefined : eq(table.pageId, pageId)
      return {
        anchors: await db.select().from(pageCommentAnchors).where(of(pageCommentAnchors)),
        replies: await db.select().from(pageCommentReplies).where(of(pageCommentReplies)),
        sources: await db.select().from(pageCommentSources).where(of(pageCommentSources)),
      }
    },

    async findAuthorName(userId) {
      const [row] = await db.select({ name: users.name }).from(users).where(eq(users.id, userId)).limit(1)
      return row?.name ?? null
    },

    findThreadId,

    async findAnchor(commentId) {
      const [row] = await db.select().from(pageCommentAnchors).where(eq(pageCommentAnchors.commentId, commentId)).limit(1)
      return row
    },

    async insert(comment, anchor) {
      await db.transaction(async (tx) => {
        await tx.insert(pageComments).values(comment)
        if (anchor) await tx.insert(pageCommentAnchors).values(anchor)
      })
    },

    insertReply: (comment, threadId) => db.transaction(async (tx) => {
      if (!await lockThread(tx, threadId)) return false
      await tx.insert(pageComments).values(comment)
      await tx.insert(pageCommentReplies).values({ commentId: comment.id, threadId, pageId: comment.pageId })
      return true
    }),

    async updateBody(id, body, updatedAt) {
      const updated = await db
        .update(pageComments)
        .set({ body, updatedAt })
        .where(eq(pageComments.id, id))
        .returning({ id: pageComments.id })
      return updated.length > 0
    },

    async resolve(id, resolvedAt, updatedAt) {
      const updated = await db
        .update(pageComments)
        .set({ resolvedAt, updatedAt })
        .where(eq(pageComments.id, id))
        .returning({ id: pageComments.id })
      return updated.length > 0
    },

    async saveAnchor(anchor) {
      await db.insert(pageCommentAnchors).values(anchor)
        .onConflictDoUpdate({ target: pageCommentAnchors.commentId, set: anchor })
    },

    async moveAnchors(anchors) {
      for (const anchor of anchors) {
        await db.update(pageCommentAnchors).set(anchor)
          .where(and(eq(pageCommentAnchors.commentId, anchor.commentId), eq(pageCommentAnchors.version, anchor.version - 1)))
      }
    },

    async delete(id) {
      const threadId = await findThreadId(id)
      return db.transaction(async (tx) => {
        const root = await lockThread(tx, threadId ?? id)
        if (threadId) {
          const gone = await forget(tx, id)
          if (root?.body === '' && !await hasReplies(tx, threadId)) await forget(tx, threadId)
          return gone
        }
        if (!root || !await hasReplies(tx, id)) return forget(tx, id)
        await tx.update(pageComments).set({ body: '', authorId: null }).where(eq(pageComments.id, id))
        await tx.delete(pageCommentSources).where(eq(pageCommentSources.commentId, id))
        return true
      })
    },

    importMissing: (comments) => db.transaction(async (tx) => {
      let count = 0
      for (const { comment, threadId, anchor, source } of comments) {
        const [inserted] = await tx.insert(pageComments).values(comment).onConflictDoNothing().returning({ id: pageComments.id })
        if (!inserted) continue
        count += 1
        if (threadId) await tx.insert(pageCommentReplies).values({ commentId: comment.id, threadId, pageId: comment.pageId })
        if (anchor) await tx.insert(pageCommentAnchors).values(anchor)
        await tx.insert(pageCommentSources).values(source)
      }
      return count
    }),
  }
}
