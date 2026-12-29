/**
 * Comments in exports and imports. They keep their ids, so that a backup can be
 * imported again without a second copy, and so that links to a comment stay valid.
 */
import { BLOCK_KINDS, type BlockKind, type CommentAnchor, MAX_ANCHOR_TEXT } from '@kawaii-wiki/core'
import type { CommentImport, CommentRepository } from '../repositories/comments.ts'
import type { PageRecord } from '../repositories/pages.ts'
import { newAnchorRecord } from './comment-anchors.ts'

/** One comment in an export file. */
export interface TransferredComment {
  readonly id: string
  readonly threadId: string | null
  readonly body: string
  readonly authorId: string | null
  readonly authorName: string | null
  readonly resolvedAt: number | null
  readonly createdAt: number
  readonly updatedAt: number
  readonly anchor: CommentAnchor | null
}

const MAX_ID = 255
const MAX_NAME = 255
const MAX_BODY = 5000
const MAX_COMMENTS = 10_000

export const exportComments = async (
  comments: Pick<CommentRepository, 'listAll' | 'listDetails'>,
): Promise<Map<string, TransferredComment[]>> => {
  const [rows, { anchors, replies, sources }] = await Promise.all([comments.listAll(), comments.listDetails()])
  const anchorOf = new Map(anchors.map((anchor) => [anchor.commentId, anchor]))
  const threadOf = new Map(replies.map(({ commentId, threadId }) => [commentId, threadId]))
  const sourceOf = new Map(sources.map((source) => [source.commentId, source]))
  const byPage = new Map<string, TransferredComment[]>()
  for (const { comment, authorName } of rows) {
    const { id, pageId, body, authorId, resolvedAt, createdAt, updatedAt } = comment
    const anchor = anchorOf.get(id)
    const list = byPage.get(pageId) ?? []
    byPage.set(pageId, list)
    list.push({
      id,
      threadId: threadOf.get(id) ?? null,
      body,
      authorId,
      authorName: authorName ?? sourceOf.get(id)?.authorName ?? null,
      resolvedAt,
      createdAt,
      updatedAt,
      anchor: anchor ? readAnchor(anchor) : null,
    })
  }
  return byPage
}

type Fields = Readonly<Record<string, unknown>>

const fieldsOf = (value: unknown): Fields | null =>
  value && typeof value === 'object' && !Array.isArray(value) ? value as Fields : null
const text = (value: unknown, limit: number): string => (typeof value === 'string' ? value.slice(0, limit) : '')
const time = (value: unknown): number | null =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : null

const readAnchor = (value: unknown): CommentAnchor | null => {
  const fields = fieldsOf(value)
  if (!fields || !BLOCK_KINDS.includes(fields.kind as BlockKind)) return null
  return {
    blockId: text(fields.blockId, MAX_ID),
    kind: fields.kind as BlockKind,
    quote: text(fields.quote, MAX_ANCHOR_TEXT),
    exact: text(fields.exact, MAX_ANCHOR_TEXT),
    prefix: text(fields.prefix, MAX_NAME),
    suffix: text(fields.suffix, MAX_NAME),
    blockText: text(fields.blockText, MAX_ANCHOR_TEXT),
    position: time(fields.position) ?? 0,
    lost: fields.lost === true,
  }
}

const readComment = (value: unknown): TransferredComment | null => {
  const fields = fieldsOf(value)
  const id = text(fields?.id, MAX_ID)
  const createdAt = time(fields?.createdAt)
  if (!fields || !id || createdAt === null) return null
  return {
    id,
    threadId: text(fields.threadId, MAX_ID) || null,
    body: text(fields.body, MAX_BODY),
    authorId: text(fields.authorId, MAX_ID) || null,
    authorName: text(fields.authorName, MAX_NAME) || null,
    resolvedAt: time(fields.resolvedAt),
    createdAt,
    updatedAt: time(fields.updatedAt) ?? createdAt,
    anchor: readAnchor(fields.anchor),
  }
}

/** Takes over what is understood. Threads come before their replies, and a reply without a thread begins one. */
export const readTransferredComments = (
  page: Pick<PageRecord, 'id' | 'path'>,
  values: readonly unknown[],
  importedBy: string | null,
  importedAt: number,
): CommentImport[] => {
  const all = new Map(values.slice(0, MAX_COMMENTS).flatMap((value) => {
    const comment = readComment(value)
    return comment ? [[comment.id, comment] as const] : []
  }))
  const threadOf = ({ id, threadId }: TransferredComment): string | null => {
    const thread = threadId && threadId !== id ? all.get(threadId) : undefined
    return thread && !thread.threadId ? thread.id : null
  }
  const answered = new Set([...all.values()].map(threadOf))
  return [...all.values()]
    // Only a deleted comment has no text, and only its replies keep it.
    .filter((comment) => comment.body.trim() || answered.has(comment.id))
    .map((comment) => ({
      comment: {
        id: comment.id,
        pageId: page.id,
        path: page.path,
        body: comment.body.trim(),
        authorId: comment.authorId,
        resolvedAt: comment.resolvedAt,
        createdAt: comment.createdAt,
        updatedAt: comment.updatedAt,
      },
      threadId: threadOf(comment),
      anchor: comment.anchor && !threadOf(comment) ? newAnchorRecord(comment.anchor, comment.id, page.id, importedAt) : null,
      source: { commentId: comment.id, pageId: page.id, authorName: comment.authorName, importedBy, importedAt },
    }))
    .sort((a, b) => Number(Boolean(a.threadId)) - Number(Boolean(b.threadId)))
}
