/**
 * Public links: a page, and if wanted the pages below it, for whoever has the address.
 *
 * A link opens a page of the tree only while everything here holds, and it is
 * asked again for every request, so a change shows at once.
 */
import { Buffer } from 'node:buffer'
import {
  type AppError,
  type PermissionPolicy,
  type Principal,
  type Result,
  can,
  denies,
  err,
  forbidden,
  isHidden,
  normalizePath,
  notFound,
  ok,
  requirePermission,
  restrictionsAt,
  validationError,
} from '@kawaii-wiki/core'
import { isAtOrBelow, linkExclusionsFor } from '../repositories/page-restrictions.ts'
import type { PageShareRecord, PageShareRepository, PageShareTreePage } from '../repositories/page-shares.ts'
import type { PageRecord } from '../repositories/pages.ts'
import { assetStorageNamesFromContent } from './asset-references.ts'
import { isPublished } from './page-access.ts'

export interface PageShareView {
  readonly token: string
  readonly path: string
  readonly createdBy: string
  readonly expiresAt: number | null
  readonly revokedAt: number | null
  readonly createdAt: number
  readonly includeSubpages: boolean
  readonly allowIndexing: boolean
}

export interface ActivePageShareView extends PageShareView {
  /** How many pages below the link opens, and how many it leaves out. Only pages that the person asking can see. */
  readonly subpages: { readonly open: number; readonly closed: number } | null
}

/** A page below the shared one, as the reader of a link finds their way to it. */
export interface SharedTreeEntry {
  readonly id: string
  readonly path: string
  readonly title: string
  readonly icon: string
  /** The nearest page above it that the link opens too. Null directly below the shared page. */
  readonly parentId: string | null
}

/** Why no public link can be made for a page. */
export type ShareBlock = 'site' | 'space' | 'restricted'

export interface SharedPage {
  readonly share: PageShareView
  readonly page: PageRecord
  /** The page that the link is for, and the pages below it that it opens. */
  readonly root: Pick<PageRecord, 'id' | 'path' | 'title' | 'icon'>
  readonly pages: SharedTreeEntry[]
}

export interface CreatePageShareInput {
  readonly path: string
  readonly expiresAt?: number | null
  readonly includeSubpages?: boolean
  readonly allowIndexing?: boolean
}

export interface UpdatePageShareInput {
  readonly expiresAt?: number | null
  readonly includeSubpages?: boolean
  readonly allowIndexing?: boolean
}

export interface PageShareService {
  activeForPath(path: string, principal: Principal | null): Promise<Result<ActivePageShareView | null, AppError>>
  blockedBy(path: string, principal: Principal | null): Promise<Result<ShareBlock | null, AppError>>
  /** The pages above whose link with subpages opens this one too. */
  openedBy(path: string, principal: Principal | null): Promise<Result<Array<{ path: string; title: string }>, AppError>>
  /** The pages below that a link with subpages opens, or would open if this person made it one now. */
  opensBelow(path: string, principal: Principal | null): Promise<Result<ReadonlySet<string>, AppError>>
  /** Returns the link that there is, as it is, when there is one already. */
  create(input: CreatePageShareInput, principal: Principal | null): Promise<Result<PageShareView, AppError>>
  update(token: string, input: UpdatePageShareInput, principal: Principal | null): Promise<Result<PageShareView, AppError>>
  /** Give the link a new address. The old one stops working at once. */
  rotate(token: string, principal: Principal | null): Promise<Result<PageShareView, AppError>>
  revoke(token: string, principal: Principal | null): Promise<Result<PageShareView, AppError>>
  /** Whether a link of its own leads to the page at this path. */
  isShared(path: string): Promise<boolean>
  /** The paths of the links that open the page at this path, its own and those from above. */
  linksOpening(path: string): Promise<string[]>
  /** The paths of all pages that have a link. */
  activeLinkPaths(): Promise<string[]>
  /** The pages that a link from above stops opening when they move like this. */
  closedByMoving(moves: ReadonlyArray<{ readonly pageId: string; readonly oldPath: string; readonly newPath: string }>): Promise<Set<string>>
  /** Call when a page has left this path in another way than through the page service, which ends its links itself. */
  endLinksTo(path: string): Promise<void>
  /** Call when a page has come to this path by moving, in another way than through the page service. */
  leaveOut(path: string): Promise<void>
  /** `pageId` names a page below the shared one. */
  resolve(token: string, pageId?: string): Promise<Result<SharedPage, AppError>>
  /** Whether an uploaded file is part of what the link opens. `usedAt` are the paths of the pages that use it. */
  opensFile(token: string, storageName: string, usedAt: readonly string[]): Promise<boolean>
}

const shareToken = (): string => {
  const bytes = new Uint8Array(24)
  crypto.getRandomValues(bytes)
  return Buffer.from(bytes).toString('base64url')
}

const toView = (share: PageShareRecord): PageShareView => ({
  token: share.token,
  path: share.path,
  createdBy: share.createdBy,
  expiresAt: share.expiresAt,
  revokedAt: share.revokedAt,
  createdAt: share.createdAt,
  includeSubpages: share.includeSubpages,
  allowIndexing: share.allowIndexing,
})

export interface PageShareOptions {
  /** Whether public links are allowed on the site. When they are not, the ones that exist stop working. */
  readonly siteAllowsSharing: () => boolean
  /** The same for the space of a page. */
  readonly spaceAllowsSharing: (path: string) => Promise<boolean>
  /** The rules of access as they are now. */
  readonly policy: () => Promise<PermissionPolicy>
  /** The person or key behind a link, with the rights of now. Null once they can no longer sign in. */
  readonly principalOf: (actorId: string) => Promise<Principal | null>
}

const linkGone = (): AppError => notFound('Share link not found')
const pageGone = (): AppError => notFound('Shared page not found')
const restricted = (): AppError => forbidden('A restricted page cannot have a public link')
const turnedOffOnSite = (): AppError => forbidden('Public links are turned off on this site')
const turnedOffInSpace = (): AppError => forbidden('Public links are turned off in this space')

export const createPageShareService = (
  repository: PageShareRepository,
  { siteAllowsSharing, spaceAllowsSharing, policy, principalOf }: PageShareOptions,
): PageShareService => {
  const allowsSharing = async (path: string): Promise<boolean> => siteAllowsSharing() && await spaceAllowsSharing(path)
  const ensureManageShare = (path: string, principal: Principal | null): Result<Principal, AppError> => {
    const allowed = requirePermission(principal, 'page:update', { path })
    if (!allowed.ok) return allowed
    return principal ? ok(principal) : err(forbidden())
  }

  const uniqueToken = async (): Promise<string> => {
    for (let attempt = 0; attempt < 5; attempt += 1) {
      const token = shareToken()
      if (!await repository.findByToken(token)) return token
    }
    return `${crypto.randomUUID().replace(/-/g, '')}${crypto.randomUUID().replace(/-/g, '')}`
  }

  /**
   * A link only knows a path. It is for the page that was there when somebody
   * made it, and not for one that has come to this path since.
   */
  const isFor = async (share: PageShareRecord, page: PageRecord): Promise<boolean> =>
    page.createdAt <= share.createdAt && !await repository.hasMovedSince(page.id, share.createdAt)

  const isRestricted = async (path: string): Promise<boolean> => restrictionsAt(path, (await policy()).restrictions).length > 0

  const activeShare = async (path: string): Promise<PageShareRecord | null> => {
    const share = await repository.findActiveForPath(path, Date.now())
    if (!share || await isRestricted(path)) return null
    const page = await repository.findActivePage(path)
    return !page || await isFor(share, page) ? share : null
  }

  /**
   * Of pages below a link with subpages, those that it opens. Each one has to be published, not moved
   * since the link was made, free of restrictions, not kept from visitors by a page rule, and
   * readable by whoever stands behind the link, who has to be able to sign in still.
   */
  const openAmong = async (share: PageShareRecord, below: readonly PageShareTreePage[]): Promise<PageShareTreePage[]> => {
    if (!below.length) return []
    const [excluded, creator] = await Promise.all([
      repository.listExcludedPageIds(share.token).then((ids) => new Set(ids)),
      principalOf(share.createdBy),
    ])
    return openFor(creator, excluded, below)
  }

  const openFor = async (
    creator: Principal | null, excluded: ReadonlySet<string>, below: readonly PageShareTreePage[],
  ): Promise<PageShareTreePage[]> => {
    const rules = await policy()
    return creator
      ? below.filter((page) =>
          isPublished(page)
          && !excluded.has(page.id)
          && !restrictionsAt(page.path, rules.restrictions).length
          && !denies(null, 'page:read', { path: page.path }, rules)
          && can(creator, 'page:read', { path: page.path }))
      : []
  }

  const treeOf = async (share: PageShareRecord): Promise<{ below: PageShareTreePage[]; open: PageShareTreePage[] }> => {
    const below = share.includeSubpages ? await repository.listActivePagesBelow(share.path) : []
    return { below, open: await openAmong(share, below) }
  }

  /** A link and its page, when the link works now. */
  const openShare = async (token: string): Promise<Result<{ share: PageShareRecord; page: PageRecord }, AppError>> => {
    const share = await repository.findByToken(token.trim())
    if (!share || share.revokedAt !== null || (share.expiresAt !== null && share.expiresAt <= Date.now())) return err(linkGone())
    const page = await repository.findActivePage(share.path)
    if (!page || !await isFor(share, page)) return err(pageGone())
    if (await isRestricted(share.path) || !await allowsSharing(share.path)) return err(linkGone())
    return ok({ share, page })
  }

  /** A link that works, for somebody who may manage it. */
  const managed = async (token: string, principal: Principal | null): Promise<Result<PageShareRecord, AppError>> => {
    const existing = await repository.findByToken(token.trim())
    if (!existing) return err(linkGone())
    const allowed = ensureManageShare(existing.path, principal)
    if (!allowed.ok) return allowed
    const open = await openShare(existing.token)
    return open.ok ? ok(open.value.share) : open
  }

  const checkExpiry = (expiresAt: number | null): Result<number | null, AppError> =>
    expiresAt !== null && expiresAt <= Date.now()
      ? err(validationError('Share expiration must be in the future', 'expiresAt'))
      : ok(expiresAt)

  const entriesOf = (pages: readonly PageShareTreePage[]): SharedTreeEntry[] => {
    const sorted = [...pages].sort((a, b) =>
      (a.navOrder ?? Number.MAX_SAFE_INTEGER) - (b.navOrder ?? Number.MAX_SAFE_INTEGER) || a.path.localeCompare(b.path))
    const idByPath = new Map(sorted.map(({ path, id }) => [path, id]))
    return sorted.map(({ id, path, title, icon }) => {
      const segments = path.split('/')
      let parentId: string | null = null
      for (let length = segments.length - 1; length > 0 && parentId === null; length -= 1) {
        parentId = idByPath.get(segments.slice(0, length).join('/')) ?? null
      }
      return { id, path, title, icon, parentId }
    })
  }

  return {
    async activeForPath(path, principal) {
      const normalized = normalizePath(path)
      const allowed = ensureManageShare(normalized, principal)
      if (!allowed.ok) return allowed
      const share = await activeShare(normalized)
      if (!share || !await allowsSharing(normalized)) return ok(null)
      const { below, open } = await treeOf(share)
      const rules = await policy()
      // What this person must not know of is not counted for them.
      const known = below.filter((page) => !isHidden(allowed.value, page.path, { ...allowed.value.policy, restrictions: rules.restrictions }))
      const opened = new Set(open.map(({ id }) => id))
      const shown = known.filter(({ id }) => opened.has(id)).length
      return ok({ ...toView(share), subpages: share.includeSubpages ? { open: shown, closed: known.length - shown } : null })
    },

    async opensBelow(path, principal) {
      const normalized = normalizePath(path)
      const allowed = ensureManageShare(normalized, principal)
      if (!allowed.ok) return allowed
      const share = await activeShare(normalized)
      const below = await repository.listActivePagesBelow(normalized)
      // Turning subpages on starts over: the pages are then those that this person can open.
      const open = share?.includeSubpages ? await openAmong(share, below) : await openFor(allowed.value, new Set(), below)
      return ok(new Set(open.map(({ id }) => id)))
    },

    async blockedBy(path, principal) {
      const normalized = normalizePath(path)
      const allowed = ensureManageShare(normalized, principal)
      if (!allowed.ok) return allowed
      if (!siteAllowsSharing()) return ok('site')
      if (!await spaceAllowsSharing(normalized)) return ok('space')
      return ok(await isRestricted(normalized) ? 'restricted' : null)
    },

    async openedBy(path, principal) {
      const normalized = normalizePath(path)
      const allowed = ensureManageShare(normalized, principal)
      if (!allowed.ok) return allowed
      const page = await repository.findActivePage(normalized)
      if (!page) return ok([])
      const found = new Map<string, string>()
      for (const share of await repository.listActive(Date.now())) {
        if (!share.includeSubpages || !normalized.startsWith(`${share.path}/`)) continue
        const root = await openShare(share.token)
        if (root.ok && (await treeOf(share)).open.some(({ id }) => id === page.id)) found.set(share.path, root.value.page.title)
      }
      return ok([...found].map(([at, title]) => ({ path: at, title })))
    },

    async create(input, principal) {
      const path = normalizePath(input.path)
      const allowed = ensureManageShare(path, principal)
      if (!allowed.ok) return allowed
      const page = await repository.findActivePage(path)
      if (!page) return err(notFound(`No page at "${path}"`))
      if (await isRestricted(path)) return err(restricted())
      if (!await allowsSharing(path)) return err(siteAllowsSharing() ? turnedOffInSpace() : turnedOffOnSite())

      const expiresAt = checkExpiry(input.expiresAt ?? null)
      if (!expiresAt.ok) return expiresAt

      const existing = await activeShare(path)
      if (existing) return ok(toView(existing))

      const share: PageShareRecord = {
        token: await uniqueToken(),
        path,
        createdBy: allowed.value.id,
        expiresAt: expiresAt.value,
        revokedAt: null,
        // The version of a page can be ahead of the clock, and this link is for the page as it is now.
        createdAt: Math.max(Date.now(), page.updatedAt),
        includeSubpages: input.includeSubpages ?? false,
        allowIndexing: input.allowIndexing ?? false,
      }
      await repository.insert(share)
      return ok(toView(share))
    },

    async update(token, input, principal) {
      const found = await managed(token, principal)
      if (!found.ok) return found
      if (input.expiresAt !== undefined) {
        const expiresAt = checkExpiry(input.expiresAt)
        if (!expiresAt.ok) return expiresAt
      }
      // Turning subpages on is a new decision about all the pages that are below now. Whoever takes it
      // stands behind the link from then on, so that it opens nothing below that they cannot read.
      const startsOver = input.includeSubpages === true && !found.value.includeSubpages
      const { expiresAt, includeSubpages, allowIndexing } = input
      const updated = await repository.update(found.value.token, {
        expiresAt,
        includeSubpages,
        allowIndexing,
        ...(startsOver ? { createdBy: principal!.id } : {}),
      }, startsOver)
      return updated ? ok(toView(updated)) : err(linkGone())
    },

    async rotate(token, principal) {
      const found = await managed(token, principal)
      if (!found.ok) return found
      const now = Date.now()
      const page = await repository.findActivePage(found.value.path)
      // Whoever made the link stays behind it, so a new address never opens more pages.
      const share: PageShareRecord = { ...found.value, token: await uniqueToken(), createdAt: Math.max(now, page?.updatedAt ?? now) }
      await repository.replace(found.value.token, share, now)
      return ok(toView(share))
    },

    async revoke(token, principal) {
      const existing = await repository.findByToken(token.trim())
      if (!existing) return err(linkGone())
      const allowed = ensureManageShare(existing.path, principal)
      if (!allowed.ok) return allowed
      const share = await repository.revoke(existing.token, Date.now())
      return share ? ok(toView(share)) : err(linkGone())
    },

    async isShared(path) {
      return await activeShare(normalizePath(path)) !== null
    },

    async linksOpening(path) {
      const normalized = normalizePath(path)
      const page = await repository.findActivePage(normalized)
      if (!page) return []
      const found: string[] = []
      for (const share of await repository.listActive(Date.now())) {
        if (!isAtOrBelow(normalized, share.path) || !(await openShare(share.token)).ok) continue
        if (share.path === normalized || (await treeOf(share)).open.some(({ id }) => id === page.id)) found.push(share.path)
      }
      return [...new Set(found)]
    },

    async activeLinkPaths() {
      return [...new Set((await repository.listActive(Date.now())).map(({ path }) => path))]
    },

    async closedByMoving(moves) {
      const links = (await repository.listActive(Date.now())).filter(({ includeSubpages }) => includeSubpages)
      const leaving = links.length ? linkExclusionsFor(links, moves) : []
      // Only a page that a link opens now has something to lose.
      const opened = new Set<string>()
      for (const link of links.filter(({ token }) => leaving.some((entry) => entry.token === token))) {
        const { open } = await treeOf(link)
        for (const { id } of open) if (leaving.some((entry) => entry.token === link.token && entry.pageId === id)) opened.add(id)
      }
      return opened
    },

    async endLinksTo(path) {
      await repository.revokeForPath(normalizePath(path), Date.now())
    },

    async leaveOut(path) {
      const normalized = normalizePath(path)
      const page = await repository.findActivePage(normalized)
      if (!page) return
      await repository.exclude((await repository.listActive(Date.now()))
        .filter((share) => share.includeSubpages && normalized.startsWith(`${share.path}/`))
        .map(({ token }) => ({ token, pageId: page.id })))
    },

    async resolve(token, pageId) {
      const found = await openShare(token)
      if (!found.ok) return found
      const { share, page: root } = found.value
      const { open } = await treeOf(share)
      const page = pageId === undefined || pageId === root.id
        ? root
        : open.some(({ id }) => id === pageId) ? await repository.findActivePageById(pageId) : undefined
      if (!page) return err(pageGone())
      return ok({
        share: toView(share),
        page,
        root: { id: root.id, path: root.path, title: root.title, icon: root.icon },
        pages: entriesOf(open),
      })
    },

    async opensFile(token, storageName, usedAt) {
      const found = await openShare(token)
      if (!found.ok) return false
      const { share, page: root } = found.value
      const uses = new Set(usedAt)
      const usesFile = (page: Pick<PageRecord, 'path' | 'coverUrl'>): boolean =>
        uses.has(page.path) || assetStorageNamesFromContent(page.coverUrl).includes(storageName)
      if (usesFile(root)) return true
      // A page with pictures asks for each of them, so only the pages that use this one are looked into.
      const using = share.includeSubpages ? (await repository.listActivePagesBelow(share.path)).filter(usesFile) : []
      return (await openAmong(share, using)).length > 0
    },
  }
}
