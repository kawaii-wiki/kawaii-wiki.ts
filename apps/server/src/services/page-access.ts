/**
 * The one place that decides who may see a page.
 *
 * Three rules apply together: `can()` in core (roles, spaces, grants and page
 * rules), the private-wiki setting, and publication (drafts and scheduled pages
 * are only for people who can update them). Every route that returns page
 * content, a title or a path must ask here instead of checking `page:read`
 * itself.
 */
import {
  type AppError,
  type Principal,
  type Result,
  can,
  denies,
  err,
  forbidden,
  notFound,
  ok,
  unauthorized,
} from '@kawaii-wiki/core'
import type { PageLifecycle, PageRecord } from '../repositories/pages.ts'
import type { AuthzService } from './authz.ts'
import type { PageService, RecentChange, ResolvedPage } from './pages.ts'

export interface PageVisibility {
  readonly path: string
  readonly status: string
  readonly publishAt: number | null
  readonly lifecycle?: PageLifecycle
}

export const isPublished = (
  page: Pick<PageVisibility, 'status' | 'publishAt'>,
  now: number = Date.now(),
): boolean => page.status !== 'draft' && (page.publishAt === null || page.publishAt <= now)

export interface PageAccessService {
  /** Path rules only, for paths that may not have a page. */
  canReadPath(principal: Principal | null, path?: string): Promise<boolean>
  /** Whether the title and path may be shown, for example that a page was deleted. */
  canKnow(principal: Principal | null, page: PageVisibility): Promise<boolean>
  /** Whether the page itself may be read. Pages in the trash need `page:delete`. */
  canSee(principal: Principal | null, page: PageVisibility): Promise<boolean>
  /** Whether no rule hides the comments of the pages at this path. Whether the page may be read is another question. */
  canReadComments(principal: Principal | null, path: string): Promise<boolean>
  visible<T extends PageVisibility>(principal: Principal | null, pages: readonly T[]): Promise<T[]>
  requireRead(principal: Principal | null, path?: string): Promise<Result<true, AppError>>
  /** Load an active page, following redirects, and check every page rule on the final path. */
  read(principal: Principal | null, path: string): Promise<Result<ResolvedPage, AppError>>
  /** Load a page at exactly this path, including one in the trash. */
  readExact(principal: Principal | null, path: string): Promise<Result<PageRecord, AppError>>
  recentChanges(principal: Principal | null, limit?: number, before?: number | null): Promise<RecentChange[]>
  /** Whether the path lies in a space that the reader must not learn about. */
  hides(principal: Principal | null, path: string): Promise<boolean>
}

export interface PageAccessOptions {
  readonly authz: Pick<AuthzService, 'canAnonymous' | 'deniesAnonymous' | 'hides'>
  readonly pages: Pick<PageService, 'findAny' | 'resolveByPath' | 'recentChanges'>
  readonly privateWiki: () => boolean
}

export const createPageAccessService = ({ authz, pages, privateWiki }: PageAccessOptions): PageAccessService => {
  const canReadPath = async (principal: Principal | null, path?: string): Promise<boolean> => {
    if (principal) return can(principal, 'page:read', { path })
    return !privateWiki() && await authz.canAnonymous('page:read', path)
  }

  const canKnow = async (principal: Principal | null, page: PageVisibility): Promise<boolean> =>
    await canReadPath(principal, page.path)
    && (isPublished(page) || can(principal, 'page:update', { path: page.path, asActive: true }))

  const canSee = async (principal: Principal | null, page: PageVisibility): Promise<boolean> =>
    await canKnow(principal, page)
    && ((page.lifecycle ?? 'active') === 'active' || can(principal, 'page:delete', { path: page.path, asActive: true }))

  // A hidden page answers exactly like a missing one, so nothing tells them apart.
  const missing = (path: string): Result<never, AppError> => err(notFound(`No page at "${path}"`))

  const requireRead = async (principal: Principal | null, path?: string): Promise<Result<true, AppError>> => {
    if (!principal && privateWiki()) return err(unauthorized())
    if (await canReadPath(principal, path)) return ok(true)
    return path && await authz.hides(principal, path) ? missing(path) : err(forbidden())
  }

  return {
    canReadPath,
    canKnow,
    canSee,
    requireRead,

    async canReadComments(principal, path) {
      return !(principal ? denies(principal, 'comment:read', { path }) : await authz.deniesAnonymous('comment:read', path))
    },

    async visible(principal, candidates) {
      const allowed = await Promise.all(candidates.map((page) => canSee(principal, page)))
      return candidates.filter((_, index) => allowed[index])
    },

    async read(principal, path) {
      const allowed = await requireRead(principal, path)
      if (!allowed.ok) return allowed
      const resolved = await pages.resolveByPath(path)
      if (!resolved.ok) return resolved
      return await canSee(principal, resolved.value.page) ? resolved : missing(path)
    },

    async readExact(principal, path) {
      const allowed = await requireRead(principal, path)
      if (!allowed.ok) return allowed
      const page = await pages.findAny(path)
      return page && await canSee(principal, page) ? ok(page) : missing(path)
    },

    async recentChanges(principal, limit, before) {
      return await pages.recentChanges(limit, before, async (change, page) =>
        Boolean(page) && await canReadPath(principal, change.path) && await canKnow(principal, page!))
    },

    hides: authz.hides,
  }
}
