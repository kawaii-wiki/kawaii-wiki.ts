import type { CommentAnchor } from '@kawaii-wiki/core'

/** A page with this label shows no comments, so none of their text may be found either. */
export const COMMENTS_OFF_LABEL = 'kawaii-wiki-comments-off'
export const COMMENTS_OFF_PATTERN = `%${JSON.stringify(COMMENTS_OFF_LABEL)}%`

export interface CommentRecord {
  readonly id: string
  readonly pageId: string
  readonly path: string
  /** Empty for a comment that was deleted but still has replies. */
  readonly body: string
  readonly authorId: string | null
  readonly resolvedAt: number | null
  readonly createdAt: number
  readonly updatedAt: number
}

export interface CommentWithAuthorRecord {
  readonly comment: CommentRecord
  readonly authorName: string | null
}

export interface CommentAnchorRecord extends CommentAnchor {
  readonly commentId: string
  readonly pageId: string
  readonly version: number
  readonly createdAt: number
  readonly updatedAt: number
}

export interface CommentReplyRecord {
  readonly commentId: string
  /** The comment that began the thread. */
  readonly threadId: string
  readonly pageId: string
}

export interface CommentSourceRecord {
  readonly commentId: string
  readonly pageId: string
  readonly authorName: string | null
  readonly importedBy: string | null
  readonly importedAt: number
}

/** What is stored beside the comments themselves. */
export interface CommentDetails {
  readonly anchors: CommentAnchorRecord[]
  readonly replies: CommentReplyRecord[]
  readonly sources: CommentSourceRecord[]
}

export interface CommentImport {
  readonly comment: CommentRecord
  readonly threadId: string | null
  readonly anchor: CommentAnchorRecord | null
  readonly source: CommentSourceRecord
}

export interface CommentRepository {
  findById(id: string): Promise<CommentRecord | undefined>
  listByPageId(pageId: string): Promise<CommentWithAuthorRecord[]>
  /** Of one page, or of all. */
  listDetails(pageId?: string): Promise<CommentDetails>
  listAll(): Promise<CommentWithAuthorRecord[]>
  findAuthorName(userId: string): Promise<string | null>
  /** The comment that this one answers, or null for the first of a thread. */
  findThreadId(id: string): Promise<string | null>
  findAnchor(commentId: string): Promise<CommentAnchorRecord | undefined>
  insert(comment: CommentRecord, anchor?: CommentAnchorRecord | null): Promise<void>
  /** Returns false, and stores nothing, when the thread is gone. */
  insertReply(comment: CommentRecord, threadId: string): Promise<boolean>
  updateBody(id: string, body: string, updatedAt: number): Promise<boolean>
  /** `null` opens it again. */
  resolve(id: string, resolvedAt: number | null, updatedAt: number): Promise<boolean>
  /** Create or replace. */
  saveAnchor(anchor: CommentAnchorRecord): Promise<void>
  /** Stores each anchor whose stored version is one below. Somebody else moved the others. */
  moveAnchors(anchors: readonly CommentAnchorRecord[]): Promise<void>
  /** A comment with replies loses its text and author, and goes when the last reply does. */
  delete(id: string): Promise<boolean>
  /** Comments that are there already are left alone. Returns how many were added. */
  importMissing(comments: readonly CommentImport[]): Promise<number>
}
