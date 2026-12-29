/**
 * Who hears about a comment or a mention, and in which words.
 *
 * A notification names the page and the person, and never repeats a comment or a
 * quote: it stays readable after somebody lost access to the page.
 */
import { extractMentionedUserIds, MAX_MENTIONED_USERS } from '@kawaii-wiki/core'
import type { NotificationPageRecord, NotificationRecord } from '../repositories/notifications.ts'
import type { PageRecord } from '../repositories/pages.ts'
import type { CommentView } from './comments.ts'
import type { MentionDirectory } from './mentions.ts'

export type CommentNotificationEvent = 'comment' | 'reply' | 'mention'

export interface CommentNews {
  readonly comment: CommentView
  /** Who wrote or edited it. */
  readonly actorId: string | null
  /** The accounts that wrote in the thread before. */
  readonly participants?: readonly string[]
  /** The text before an edit. Then only people hear of it who were not mentioned before. */
  readonly previousBody?: string
}

export interface PageMentionNews {
  readonly page: PageRecord
  readonly previous: PageRecord | null
  readonly actorId: string | null
}

const COMMENT_MESSAGES: Record<CommentNotificationEvent, (author: string, title: string) => string> = {
  comment: (author, title) => `${author} commented on ${title}`,
  reply: (author, title) => `${author} replied to a comment on ${title}`,
  mention: (author, title) => `${author} mentioned you in a comment on ${title}`,
}

/** Each person once, with the most personal reason. */
export const commentRecipients = async (
  directory: MentionDirectory,
  { comment, actorId, participants = [], previousBody }: CommentNews,
  page: NotificationPageRecord,
  watchers: readonly string[],
): Promise<Map<string, CommentNotificationEvent>> => {
  const recipients = new Map<string, CommentNotificationEvent>()
  const add = (ids: readonly string[], event: CommentNotificationEvent): void => {
    for (const id of ids) if (id !== actorId && !recipients.has(id)) recipients.set(id, event)
  }
  const mentioned = (await directory.peopleIn(comment.body, page)).ids.slice(0, MAX_MENTIONED_USERS)
  if (previousBody !== undefined) {
    const before = new Set((await directory.peopleIn(previousBody, page)).ids)
    add(mentioned.filter((id) => !before.has(id)), 'mention')
    return recipients
  }
  add(mentioned, 'mention')
  if (comment.threadId) add(await directory.commentReadersAmong(participants, page), 'reply')
  else add(await directory.commentReadersAmong([page.ownerId, page.authorId, ...watchers].flatMap((id) => id ?? []), page), 'comment')
  return recipients
}

export const commentNotification = (
  userId: string,
  event: CommentNotificationEvent,
  comment: CommentView,
  page: Pick<NotificationPageRecord, 'path' | 'title'>,
  createdAt: number,
): NotificationRecord => ({
  // Somebody who heard of the comment already still wants to know that an edit names them.
  id: `comment:${comment.id}:${userId}${event === 'mention' ? ':mention' : ''}`,
  userId,
  kind: 'comment',
  path: page.path,
  message: COMMENT_MESSAGES[event](comment.authorName ?? 'Someone', page.title),
  payload: JSON.stringify({
    event,
    commentId: comment.id,
    threadId: comment.threadId ?? comment.id,
    title: page.title,
    author: comment.authorName,
  }),
  readAt: null,
  createdAt,
})

/** Publishing a draft counts, too: until then the people it mentions could not read it. */
export const pageMentionRecipients = async (
  loadDirectory: () => Promise<MentionDirectory>,
  { page, previous, actorId }: PageMentionNews,
): Promise<string[]> => {
  const mentioned = extractMentionedUserIds(page.content)
  if (!mentioned.length) return []
  const directory = await loadDirectory()
  const before = new Set(previous ? await directory.readersAmong(extractMentionedUserIds(previous.content), previous) : [])
  return (await directory.readersAmong(mentioned, page))
    .filter((id) => id !== actorId && !before.has(id))
    .slice(0, MAX_MENTIONED_USERS)
}

const DAY = 24 * 60 * 60 * 1000

export const pageMentionNotification = (
  userId: string,
  page: Pick<PageRecord, 'id' | 'path' | 'title'>,
  author: string | null,
  createdAt: number,
): NotificationRecord => ({
  // Taking a mention out and putting it in again tells nobody twice on the same day.
  id: `mention:${page.id}:${userId}:${Math.floor(createdAt / DAY)}`,
  userId,
  kind: 'mention',
  path: page.path,
  message: `${author ?? 'Someone'} mentioned you on ${page.title}`,
  payload: JSON.stringify({ pageId: page.id, title: page.title, author }),
  readAt: null,
  createdAt,
})
