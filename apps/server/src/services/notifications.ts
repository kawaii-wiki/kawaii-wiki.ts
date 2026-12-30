import {
  can,
  denies,
  err,
  isPersonalPath,
  normalizePath,
  notFound,
  ok,
  type AppError,
  type Principal,
  type RestrictionMap,
  type Result,
  unauthorized,
  requirePermission,
} from '@kawaii-wiki/core'
import type { NotificationRecord, NotificationRepository, NotificationTargetRecord } from '../repositories/notifications.ts'
import type { PageListingRecord } from '../repositories/pages.ts'
import {
  commentNotification,
  commentRecipients,
  pageMentionNotification,
  pageMentionRecipients,
  type CommentNews,
  type PageMentionNews,
} from './mention-notifications.ts'
import type { MentionService } from './mentions.ts'
import { isPublished } from './page-access.ts'

export interface NotificationView {
  readonly id: string
  readonly kind: string
  readonly path: string | null
  readonly message: string
  readonly payload: Record<string, unknown>
  readonly readAt: number | null
  readonly createdAt: number
}

export interface NotificationList {
  readonly notifications: NotificationView[]
  readonly unread: number
}

export interface NotificationService {
  list(principal: Principal | null, limit?: number): Promise<Result<NotificationList, AppError>>
  markRead(principal: Principal | null, id?: string): Promise<Result<{ readAt: number }, AppError>>
  watch(principal: Principal | null, path: string, watching: boolean): Promise<Result<{ path: string; watching: boolean }, AppError>>
  watching(principal: Principal | null, path: string): Promise<Result<{ path: string; watching: boolean }, AppError>>
  /** Tells everybody a comment concerns, once each, and only if they may read the page. */
  notifyComment(news: CommentNews): Promise<void>
  /** Tells the people that an edit of a page mentions for the first time. */
  notifyPageMentions(news: PageMentionNews): Promise<void>
  notifyReview(
    userIds: readonly string[],
    event: ReviewNotificationEvent,
    page: Pick<PageListingRecord, 'path' | 'title'>,
    author: string | null,
  ): Promise<void>
  /** `held` are the restrictions from before the change, when it may have taken some along or dropped them. */
  pageChanged(action: string, path: string, from: string | undefined, actorId: string | null, held?: RestrictionMap): Promise<void>
}

export type ReviewNotificationEvent =
  | 'requested' | 'approved' | 'changes-requested' | 'withdrawn' | 'revoked' | 'expiring' | 'expired' | 'outdated'

const REVIEW_MESSAGES: Record<ReviewNotificationEvent, (title: string, author: string) => string> = {
  requested: (title, author) => `${author} asks you to review ${title}`,
  approved: (title, author) => `${author} approved ${title}`,
  'changes-requested': (title, author) => `${author} requested changes to ${title}`,
  withdrawn: (title, author) => `${author} withdrew ${title} from review`,
  revoked: (title, author) => `${author} revoked the approval of ${title}`,
  expiring: (title) => `The approval of ${title} ends soon`,
  expired: (title) => `The approval of ${title} has ended`,
  outdated: (title) => `${title} changed after it was approved`,
}

export const reviewNotification = (
  userId: string,
  event: ReviewNotificationEvent,
  page: Pick<PageListingRecord, 'path' | 'title'>,
  { author = null, until = null }: { readonly author?: string | null; readonly until?: number | null },
  createdAt: number,
): NotificationRecord => ({
  id: crypto.randomUUID(),
  userId,
  kind: 'review',
  path: page.path,
  message: REVIEW_MESSAGES[event](page.title, author ?? 'Someone'),
  payload: JSON.stringify({ event, title: page.title, author, until }),
  readAt: null,
  createdAt,
})

const parsePayload = (value: string): Record<string, unknown> => {
  try {
    const parsed = JSON.parse(value) as unknown
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed as Record<string, unknown> : {}
  } catch {
    return {}
  }
}

interface NotificationTarget {
  readonly commentId?: string
  readonly pageId?: string
}

/** Comments and mentions are about something that can move, be deleted or be hidden after they were announced. */
const targetOf = (payload: Record<string, unknown>): NotificationTarget => ({
  ...(typeof payload.commentId === 'string' ? { commentId: payload.commentId } : {}),
  ...(typeof payload.pageId === 'string' ? { pageId: payload.pageId } : {}),
})

export const createNotificationService = (
  repository: NotificationRepository,
  mentions: Pick<MentionService, 'directory'>,
): NotificationService => {
  const requireUser = (principal: Principal | null): Result<Principal, AppError> =>
    principal ? ok(principal) : err(unauthorized())

  const insert = async (userId: string, kind: string, path: string | null, message: string, payload: Record<string, unknown>): Promise<void> => {
    const notification: NotificationRecord = {
      id: crypto.randomUUID(),
      userId,
      kind,
      path,
      message,
      payload: JSON.stringify(payload),
      readAt: null,
      createdAt: Date.now(),
    }
    await repository.insert(notification)
  }

  /**
   * Of the people who watch a page, those who may know of a change to it, now and as things were before.
   * Nothing is stored for the others: an entry would show them its title once the page is moved or gone.
   */
  const readersOfChange = async (
    ids: readonly string[],
    page: { readonly path: string; readonly status: string; readonly publishAt: number | null },
    before: string,
    held: RestrictionMap | undefined,
  ): Promise<string[]> => {
    if (!ids.length) return []
    const directory = await mentions.directory()
    const readers = await directory.readersAmong(ids, page)
    return held ? directory.admittedAmong(readers, before, held) : readers
  }

  const requireVisiblePage = async (principal: Principal, path: string): Promise<Result<void, AppError>> => {
    const allowed = requirePermission(principal, 'page:read', { path })
    if (!allowed.ok) return allowed
    const page = await repository.findPage(path)
    if (!page) return err(notFound(`No page at "${path}"`))
    if (!isPublished(page) && !can(principal, 'page:update', { path, asActive: true })) {
      return err(notFound(`No page at "${path}"`))
    }
    return ok(undefined)
  }

  /** Leads to where the comment or page is now, and leaves out what is gone. */
  const withCurrentPages = async (records: readonly NotificationRecord[]): Promise<NotificationView[]> => {
    const rows = records.map((row) => ({ ...row, payload: parsePayload(row.payload) }))
    const targets = rows.map(({ payload }) => targetOf(payload))
    const [ofComments, ofPages] = await Promise.all([
      repository.findCommentPages([...new Set(targets.flatMap(({ commentId }) => commentId ?? []))]),
      repository.findPagesById([...new Set(targets.flatMap(({ pageId }) => pageId ?? []))]),
    ])
    const pages = new Map<string, NotificationTargetRecord>([
      ...ofComments.map(({ commentId, ...page }) => [`comment:${commentId}`, page] as const),
      ...ofPages.map(({ pageId, ...page }) => [`page:${pageId}`, page] as const),
    ])
    return rows.flatMap((row, index) => {
      const { commentId, pageId } = targets[index]!
      if (!commentId && !pageId) return [row]
      const page = pages.get(commentId ? `comment:${commentId}` : `page:${pageId}`)
      return page?.lifecycle === 'active' ? [{ ...row, path: page.path, payload: { ...row.payload, title: page.title } }] : []
    })
  }

  /** A lively thread is one unread entry, not one for each answer. An entry about a deleted answer is not on the list. */
  const hasUnreadReply = async (userId: string, threadId: string | null): Promise<boolean> =>
    (await withCurrentPages(await repository.listByUser(userId, 50)))
      .some(({ readAt, payload }) => readAt === null && payload.event === 'reply' && payload.threadId === threadId)

  /** The page may be read now, and its comments where it is about one. */
  const mayRead = (principal: Principal, { path, payload }: NotificationView): boolean =>
    !path || (requirePermission(principal, 'page:read', { path }).ok && !(targetOf(payload).commentId && denies(principal, 'comment:read', { path })))

  return {
    async list(principal, limit = 50) {
      const user = requireUser(principal)
      if (!user.ok) return user
      const capped = Math.min(Math.max(Math.trunc(limit), 1), 100)
      const located = await withCurrentPages(await repository.listByUser(user.value.id, capped))
      const readable = located.filter((row) => mayRead(user.value, row))
      // A page that went back to draft hides its title from people who cannot edit it.
      const hiddenPaths = new Set<string>()
      for (const path of new Set(readable.flatMap((row) => row.path ?? []))) {
        const page = await repository.findPage(path)
        if (page && !isPublished(page) && !can(principal, 'page:update', { path, asActive: true })) hiddenPaths.add(path)
      }
      const rows = readable.filter((row) => !row.path || !hiddenPaths.has(row.path))
      const unread = rows.filter((row) => row.readAt === null).length
      return ok({ notifications: rows, unread })
    },

    async markRead(principal, id) {
      const user = requireUser(principal)
      if (!user.ok) return user
      const readAt = Date.now()
      await repository.markRead(user.value.id, id, readAt)
      return ok({ readAt })
    },

    async watch(principal, path, watching) {
      const user = requireUser(principal)
      if (!user.ok) return user
      const normalized = normalizePath(path)
      const allowed = await requireVisiblePage(user.value, normalized)
      if (!allowed.ok) return allowed
      await repository.setWatching(user.value.id, normalized, watching, Date.now())
      return ok({ path: normalized, watching })
    },

    async watching(principal, path) {
      const user = requireUser(principal)
      if (!user.ok) return user
      const normalized = normalizePath(path)
      const allowed = await requireVisiblePage(user.value, normalized)
      if (!allowed.ok) return allowed
      const watching = await repository.isWatching(user.value.id, normalized)
      return ok({ path: normalized, watching })
    },

    async notifyComment(news) {
      const page = await repository.findPage(news.comment.path)
      if (!page) return
      const watchers = news.comment.threadId ? [] : (await repository.listWatchers(page.path)).map(({ userId }) => userId)
      const recipients = await commentRecipients(await mentions.directory(), news, page, watchers)
      for (const [userId, event] of recipients) {
        if (event === 'reply' && await hasUnreadReply(userId, news.comment.threadId)) continue
        await repository.insertOnce(commentNotification(userId, event, news.comment, page, Date.now()))
      }
    },

    async notifyPageMentions(news) {
      const recipients = await pageMentionRecipients(mentions.directory, news)
      const author = recipients.length && news.actorId
        ? (await repository.listUsers()).find(({ id }) => id === news.actorId)?.name ?? null
        : null
      for (const userId of recipients) {
        await repository.insertOnce(pageMentionNotification(userId, news.page, author, Date.now()))
      }
    },

    async notifyReview(userIds, event, page, author) {
      const now = Date.now()
      for (const userId of userIds) await repository.insert(reviewNotification(userId, event, page, { author }, now))
    },

    async pageChanged(action, path, from, actorId, held) {
      if (from && from !== path) {
        await repository.moveWatchers(from, path)
      }
      const page = await repository.findPage(path)
      const title = page?.title ?? path
      const watching = (await repository.listWatchers(path)).map(({ userId }) => userId).filter((userId) => userId !== actorId)
      // A page that was removed for good has no record left, and its path says where it was.
      const known = { path, status: page?.status ?? 'verified', publishAt: page?.publishAt ?? null }
      for (const userId of await readersOfChange(watching, known, from ?? path, held)) {
        // Autosaves update a page every few seconds; one unread entry says enough.
        if (action === 'updated' && (await repository.listByUser(userId, 50)).some((row) =>
          row.readAt === null && row.kind === 'page' && row.path === path && parsePayload(row.payload).action === 'updated')) continue
        await insert(userId, 'page', path, `${title} was ${action}`, { action, from: from && !isPersonalPath(from) ? from : null, title })
      }
      if (action === 'deleted') await repository.deleteWatchers(path)
    },
  }
}
