import type { BaseRowWrite } from './bases.ts'
import type { PageRestrictionRecord } from './page-restrictions.ts'
import type { PAGE_REVISION_ACTIONS } from '../db/schema-enums.ts'

export type PageLifecycle = 'active' | 'archived' | 'deleted'
export type PageStatus = 'draft' | 'in-review' | 'verified' | 'outdated'

export interface PageRecord {
  readonly id: string
  readonly path: string
  readonly title: string
  readonly description: string
  readonly icon: string
  readonly coverUrl: string
  readonly coverPosition: string
  readonly content: string
  readonly renderedHtml: string
  readonly toc: string
  readonly contentType: string
  readonly lifecycle: PageLifecycle
  readonly status: PageStatus
  readonly labels: string
  readonly ownerId: string | null
  readonly reviewAt: number | null
  readonly publishAt: number | null
  readonly navOrder: number | null
  readonly pinned: boolean
  readonly spaceKey: string
  readonly locale: string
  readonly authorId: string | null
  readonly createdAt: number
  readonly updatedAt: number
}

/** A page without its text, for lists. */
export type PageListingRecord = Omit<PageRecord, 'content' | 'renderedHtml' | 'toc'>

export interface PageRevisionWithAuthorRecord {
  readonly id: string
  readonly pageId?: string
  readonly path: string
  readonly title: string
  readonly description?: string
  readonly content?: string
  readonly authorId: string | null
  readonly authorName: string | null
  readonly action: (typeof PAGE_REVISION_ACTIONS)[number]
  readonly createdAt: number
}

export interface PageRedirectRecord {
  readonly fromPath: string
  readonly toPath: string
  readonly createdAt: number
}

export interface PageRevisionContributorRecord {
  readonly authorId: string | null
  readonly authorName: string | null
  readonly revisions: number
  readonly lastContributionAt: number
}

export interface PageReadRepository {
  listActive(): Promise<PageRecord[]>
  /** The same pages, without reading their text from the database. */
  listActiveSummaries(): Promise<PageListingRecord[]>
  listInactive(): Promise<PageRecord[]>
  listRecentRevisions(before: number | null, limit: number): Promise<PageRevisionWithAuthorRecord[]>
  listRedirects(): Promise<PageRedirectRecord[]>
  listRevisions(pageId: string): Promise<PageRevisionWithAuthorRecord[]>
  revisionContributors(pageId: string): Promise<PageRevisionContributorRecord[]>
}

export class DuplicatePagePathError extends Error {
  constructor() {
    super('Page path already exists')
    this.name = 'DuplicatePagePathError'
  }
}

/** The page changed between reading it and writing it, so nothing was written. */
export class StalePageWriteError extends Error {
  constructor() {
    super('Page changed since it was read')
    this.name = 'StalePageWriteError'
  }
}

export interface PageRevisionRecord {
  readonly id: string
  readonly pageId: string
  readonly path: string
  readonly title: string
  readonly description: string
  readonly content: string
  readonly authorId: string | null
  readonly action: PageRevisionWithAuthorRecord['action']
  readonly createdAt: number
}

export interface NewPageWrite {
  readonly page: PageRecord
  readonly revision: PageRevisionRecord
  readonly asRow?: BaseRowWrite
  /** Restrictions that hold from the first moment, for a copy of a restricted page. */
  readonly restrictions?: readonly PageRestrictionRecord[]
}

export interface ExistingPageWrite {
  readonly pageId: string
  readonly changes: Partial<Omit<PageRecord, 'id'>>
  readonly revision: PageRevisionRecord | null
  /** Write only while the stored page still has this version; otherwise throw StalePageWriteError. */
  readonly expectedUpdatedAt?: number
  /** Who edits the page. When the page is a row of a Base, the row counts as edited by them. */
  readonly editorId?: string | null
  /** The save changed other things than title, description and content. */
  readonly keepsText?: boolean
  /** People who changed the text, for a write without a revision that names them. */
  readonly textAuthorIds?: readonly string[]
}

export interface PageLifecycleWrite {
  readonly pageId: string
  readonly lifecycle: PageLifecycle
  readonly updatedAt: number
  readonly revision: PageRevisionRecord
  readonly index: boolean
}

export interface RewrittenPageWrite {
  readonly pageId: string
  readonly content: string
  readonly renderedHtml: string
  readonly toc: string
  readonly updatedAt: number
  readonly revision: PageRevisionRecord
}

export interface MovedPageWrite {
  readonly pageId: string
  readonly oldPath: string
  readonly newPath: string
  readonly spaceKey: string
  readonly updatedAt: number
  readonly revision: PageRevisionRecord
}

/**
 * Public links to the old and the new paths end: a link is for the page that was at its path then. A
 * link with subpages above them leaves the moved pages out from now on. Restrictions below `root.from`
 * go along with their pages, see `carriedRestrictions`.
 */
export interface MovePagesWrite {
  /** The path that moves and where it goes. Every moved page is at or below it. */
  readonly root: { readonly from: string; readonly to: string }
  /** In an order in which every new path is free when its turn comes. */
  readonly pages: readonly MovedPageWrite[]
  readonly rewrittenPages: readonly RewrittenPageWrite[]
  /** Whether the old paths lead to the new ones. Otherwise nothing leads there any more. */
  readonly leaveRedirects: boolean
  /** Pages that are no row of a Base any more. */
  readonly endedRows: readonly string[]
}

export interface RemovePageWrite {
  readonly pageId: string
  readonly path: string
  readonly updatedAt: number
  readonly revision: PageRevisionRecord
}

export interface PageWriteRepository {
  findByPath(path: string): Promise<PageRecord | undefined>
  findById(id: string): Promise<PageRecord | undefined>
  findRevision(id: string): Promise<PageRevisionRecord | undefined>
  findRedirect(path: string): Promise<string | null>
  writeExisting(input: ExistingPageWrite): Promise<PageRecord | undefined>
  /** `asRow` makes the new page a row of a Base, in the same transaction. */
  create(page: PageRecord, revision: PageRevisionRecord, asRow?: BaseRowWrite): Promise<PageRecord | undefined>
  /** All or none. */
  createAll(entries: readonly NewPageWrite[]): Promise<PageRecord[]>
  createRedirect(record: PageRedirectRecord): Promise<void>
  deleteRedirect(fromPath: string): Promise<void>
  setLifecycle(input: PageLifecycleWrite): Promise<PageRecord | undefined>
  /** All or none. Returns the moved pages, and throws DuplicatePagePathError when a new path is taken. */
  move(input: MovePagesWrite): Promise<PageRecord[]>
  remove(input: RemovePageWrite): Promise<PageRecord | undefined>
  /** With `expectedUpdatedAt`, only while the stored page still has this version; otherwise throw StalePageWriteError. */
  purge(pageId: string, path: string, expectedUpdatedAt?: number): Promise<void>
  /**
   * Delete what is still recorded under the paths of a space whose pages are gone: the versions of pages
   * that moved out of it, with the reviews of these versions, redirects, public links and view counts.
   */
  forgetSpace(key: string): Promise<void>
}
