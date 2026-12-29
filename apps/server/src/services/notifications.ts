import { can, err, isPersonalPath, normalizePath, notFound, ok, type AppError, type Principal, type Result, unauthorized, requirePermission } from '@kawaii-wiki/core'
import type { NotificationRecord, NotificationRepository } from '../repositories/notifications.ts'
import type { PageListingRecord } from '../repositories/pages.ts'
import type { CommentView } from './comments.ts'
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
  notifyComment(comment: CommentView): Promise<void>
  notifyReview(
    userIds: readonly string[],
    event: ReviewNotificationEvent,
    page: Pick<PageListingRecord, 'path' | 'title'>,
    author: string | null,
  ): Promise<void>
  pageChanged(action: string, path: string, from: string | undefined, actorId: string | null): Promise<void>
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

export const createNotificationService = (repository: NotificationRepository): NotificationService => {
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

  return {
    async list(principal, limit = 50) {
      const user = requireUser(principal)
      if (!user.ok) return user
      const capped = Math.min(Math.max(Math.trunc(limit), 1), 100)
      const readable = (await repository.listByUser(user.value.id, capped))
        .filter((row) => !row.path || requirePermission(principal, 'page:read', { path: row.path }).ok)
      // A page that went back to draft hides its title from people who cannot edit it.
      const hiddenPaths = new Set<string>()
      for (const path of new Set(readable.flatMap((row) => row.path ?? []))) {
        const page = await repository.findPage(path)
        if (page && !isPublished(page) && !can(principal, 'page:update', { path, asActive: true })) hiddenPaths.add(path)
      }
      const rows = readable.filter((row) => !row.path || !hiddenPaths.has(row.path))
      const unread = rows.filter((row) => row.readAt === null).length
      return ok({
        notifications: rows.map((row) => ({ ...row, payload: parsePayload(row.payload) })),
        unread,
      })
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

    async notifyComment(comment) {
      const page = await repository.findPage(comment.path)
      if (!page) return
      const targets = new Set<string>()
      for (const user of await repository.listUsers()) {
        const aliases = [
          user.name.toLowerCase().replace(/\s+/g, '.'),
          user.name.toLowerCase().replace(/\s+/g, ''),
          user.email.split('@')[0]?.toLowerCase() ?? '',
        ]
        if (comment.mentions.some((mention) => aliases.includes(mention))) targets.add(user.id)
      }
      if (page.ownerId) targets.add(page.ownerId)
      if (page.authorId) targets.add(page.authorId)
      if (comment.authorId) targets.delete(comment.authorId)
      for (const userId of targets) {
        await insert(userId, 'comment', page.path, `${comment.authorName ?? 'Someone'} commented on ${page.title}`, {
          commentId: comment.id,
          title: page.title,
          author: comment.authorName,
        })
      }
    },

    async notifyReview(userIds, event, page, author) {
      const now = Date.now()
      for (const userId of userIds) await repository.insert(reviewNotification(userId, event, page, { author }, now))
    },

    async pageChanged(action, path, from, actorId) {
      if (from && from !== path) {
        await repository.moveWatchers(from, path)
      }
      const page = await repository.findPage(path)
      const title = page?.title ?? path
      const watchers = await repository.listWatchers(path)
      for (const watcher of watchers) {
        if (watcher.userId === actorId) continue
        // Autosaves update a page every few seconds; one unread entry says enough.
        if (action === 'updated' && (await repository.listByUser(watcher.userId, 50)).some((row) =>
          row.readAt === null && row.kind === 'page' && row.path === path && parsePayload(row.payload).action === 'updated')) continue
        await insert(watcher.userId, 'page', path, `${title} was ${action}`, { action, from: from && !isPersonalPath(from) ? from : null, title })
      }
      if (action === 'deleted') await repository.deleteWatchers(path)
    },
  }
}
