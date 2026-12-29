import type { PageLifecycle, PageStatus } from './pages.ts'

export interface NotificationRecord {
  readonly id: string
  readonly userId: string
  readonly kind: string
  readonly path: string | null
  readonly message: string
  readonly payload: string
  readonly readAt: number | null
  readonly createdAt: number
}

export interface NotificationPageRecord {
  readonly path: string
  readonly title: string
  readonly status: PageStatus
  readonly publishAt: number | null
  readonly ownerId: string | null
  readonly authorId: string | null
}

/** Where a page is now, for a notification that names it by its id. */
export interface NotificationTargetRecord {
  readonly path: string
  readonly title: string
  readonly status: PageStatus
  readonly publishAt: number | null
  readonly lifecycle: PageLifecycle
}

export interface NotificationUserRecord {
  readonly id: string
  readonly email: string
  readonly name: string
}

export interface PageWatcherRecord {
  readonly userId: string
  readonly path: string
  readonly createdAt: number
}

export interface NotificationRepository {
  listByUser(userId: string, limit: number): Promise<NotificationRecord[]>
  markRead(userId: string, id: string | undefined, readAt: number): Promise<void>
  findPage(path: string): Promise<NotificationPageRecord | undefined>
  listUsers(): Promise<NotificationUserRecord[]>
  /** The pages that these comments are on now. Comments that are gone are left out. */
  findCommentPages(commentIds: readonly string[]): Promise<Array<NotificationTargetRecord & { readonly commentId: string }>>
  findPagesById(pageIds: readonly string[]): Promise<Array<NotificationTargetRecord & { readonly pageId: string }>>
  insert(notification: NotificationRecord): Promise<void>
  /** Does nothing when there is a notification with this id. */
  insertOnce(notification: NotificationRecord): Promise<void>
  setWatching(userId: string, path: string, watching: boolean, createdAt: number): Promise<void>
  isWatching(userId: string, path: string): Promise<boolean>
  listWatchers(path: string): Promise<PageWatcherRecord[]>
  moveWatchers(fromPath: string, toPath: string): Promise<void>
  deleteWatchers(path: string): Promise<void>
}
