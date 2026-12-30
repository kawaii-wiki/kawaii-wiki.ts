import type { PageRecord } from './pages.ts'

export interface PageShareRecord {
  readonly token: string
  readonly path: string
  readonly createdBy: string
  readonly expiresAt: number | null
  readonly revokedAt: number | null
  readonly createdAt: number
  /** The pages below the shared one are open through the link too. */
  readonly includeSubpages: boolean
  /** Search engines may list what the link opens. */
  readonly allowIndexing: boolean
}

export type PageShareChanges = Partial<Pick<PageShareRecord, 'expiresAt' | 'includeSubpages' | 'allowIndexing'>>

export class DuplicatePageShareTokenError extends Error {
  constructor() {
    super('Page share token already exists')
    this.name = 'DuplicatePageShareTokenError'
  }
}

export interface PageShareRepository {
  findActivePage(path: string): Promise<PageRecord | undefined>
  findActivePageById(id: string): Promise<PageRecord | undefined>
  /** The active pages below a path, at any depth. */
  listActivePagesBelow(path: string): Promise<PageRecord[]>
  findByToken(token: string): Promise<PageShareRecord | undefined>
  findActiveForPath(path: string, now: number): Promise<PageShareRecord | undefined>
  /** The links that are neither revoked nor expired. */
  listActive(now: number): Promise<PageShareRecord[]>
  insert(share: PageShareRecord): Promise<void>
  /** `forgetExclusions` lets the pages that were moved back into the link. */
  update(token: string, changes: PageShareChanges, forgetExclusions: boolean): Promise<PageShareRecord | undefined>
  /** End a link and put `share` in its place, which leaves out the same pages. */
  replace(token: string, share: PageShareRecord, revokedAt: number): Promise<void>
  revoke(token: string, revokedAt: number): Promise<PageShareRecord | undefined>
  revokeForPath(path: string, revokedAt: number): Promise<void>
  /** The pages that a link with subpages must not open. */
  listExcludedPageIds(token: string): Promise<string[]>
  exclude(exclusions: ReadonlyArray<{ readonly token: string; readonly pageId: string }>): Promise<void>
  /** Whether the page came to its path after this time, as far as its history says. */
  hasMovedSince(pageId: string, since: number): Promise<boolean>
}
