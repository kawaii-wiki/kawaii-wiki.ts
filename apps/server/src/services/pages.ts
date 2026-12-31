/**
 * Page service — the core write path. Every mutation:
 *   1. checks permission (pure `can()` from @kawaii-wiki/core),
 *   2. validates & normalises input (pure `validatePageInput`),
 *   3. renders Markdown → HTML + TOC (pure `renderMarkdown`),
 *   4. persists page + revision + FTS index in ONE transaction.
 *
 * Contrast Wiki.js: render is fire-and-forget there, so fresh pages flash blank
 * and aren't searchable; storage writes aren't transactional. Here a save is
 * atomic and the page is fully rendered and indexed the instant it returns.
 */
import {
  type Result,
  ok,
  err,
  forbidden,
  type Action,
  type AppError,
  type Principal,
  type PageInput,
  notFound,
  conflict,
  validationError,
  validatePageInput,
  renderMarkdown,
  type RenderResult,
  extractPageLinks,
  extractSyncedContent,
  remapSyncedReferences,
  extractCalendarEvents,
  normalizePath,
  normalizeLabels,
  parseJsonStringArray,
  can,
  canOnSite,
  isClosedSpace,
  isHidden,
  isPersonalPath,
  isPersonalSpaceKey,
  isReadOnlySpace,
  mayRestrictScope,
  normalizeLinkPath,
  redirectPageLinks,
  requirePermission,
  restrictionsAt,
  spaceKeyOf,
  isPageStatus,
  normalizeLocale,
  type PageStatus,
  type PermissionPolicy,
  type PageFileData,
  type PageRestriction,
  type RestrictionMap,
  type ExtractedCalendarEvent,
  type SyncedUse,
  contentWithTocFrontmatter,
} from '@kawaii-wiki/core'
import {
  DuplicatePagePathError,
  StalePageWriteError,
  type PageLifecycle,
  type PageReadRepository,
  type PageRecord,
  type NewPageWrite,
  type PageRevisionContributorRecord,
  type PageRevisionRecord,
  type PageRevisionWithAuthorRecord,
  type PageWriteRepository,
} from '../repositories/pages.ts'
import {
  carriedRestrictions,
  coversPath,
  restrictionRecord,
  restrictionsNeededAt,
  type PageRestrictionRecord,
} from '../repositories/page-restrictions.ts'
import type { BaseRowEntry, BaseRowWrite } from '../repositories/bases.ts'
import { isPublished } from './page-access.ts'

export interface PageSummary {
  readonly path: string
  readonly title: string
  readonly description: string
  readonly icon: string
  readonly coverUrl: string
  readonly coverPosition: string
  readonly lifecycle: PageLifecycle
  readonly status: PageStatus
  readonly labels: string
  readonly ownerId: string | null
  readonly authorId: string | null
  readonly reviewAt: number | null
  readonly publishAt: number | null
  readonly navOrder: number | null
  readonly pinned: boolean
  readonly spaceKey: string
  readonly locale: string
  readonly updatedAt: number
}

export interface PageGraphNode {
  readonly path: string
  readonly title: string
  readonly kind: 'page' | 'missing'
}

export interface PageGraphEdge {
  readonly source: string
  readonly target: string
  readonly kind: 'wikilink' | 'markdown'
}

export interface PageGraph {
  readonly nodes: PageGraphNode[]
  readonly edges: PageGraphEdge[]
}

export interface PageBacklink {
  readonly path: string
  readonly title: string
  readonly label: string
  readonly kind: 'wikilink' | 'markdown'
}

export interface LabelCount {
  readonly label: string
  readonly count: number
}

export interface BrokenLink {
  readonly path: string
  readonly title: string
  readonly target: string
  readonly label: string
  readonly kind: 'wikilink' | 'markdown'
}

export interface RecentChange {
  readonly id: string
  readonly path: string
  readonly title: string
  readonly action: PageRevisionRecord['action']
  readonly authorId: string | null
  readonly authorName: string | null
  readonly createdAt: number
}

export interface PageRedirectView {
  readonly fromPath: string
  readonly toPath: string
  readonly createdAt: number
}

/** When and by whom something that is imported was written. Only the server passes this, never a request. */
export interface ImportedAuthorship {
  /** Who made the page, as far as an account is known. */
  readonly authorId: string | null
  readonly createdAt: number
  readonly updatedAt: number
  /** For the version that a new page begins with. */
  readonly revision: { readonly id: string; readonly action: 'created' | 'updated'; readonly authorId: string | null }
}

export interface PageRevisionSummary {
  readonly id: string
  readonly path: string
  readonly title: string
  readonly description: string
  readonly content: string
  readonly authorId: string | null
  /** Display name of the author, or null if unknown/deleted. */
  readonly authorName: string | null
  readonly action: PageRevisionRecord['action']
  readonly createdAt: number
  /** `authorName` is the name in the system that the page came from. No account here is that person. */
  readonly imported?: boolean
}

export interface PageInsightContributor {
  readonly authorId: string | null
  readonly authorName: string
  /** As in `PageRevisionSummary`. */
  readonly imported?: boolean
  readonly revisions: number
  readonly lastContributionAt: number
}

export interface PageRevisionInsight {
  readonly revisionCount: number
  readonly contributors: PageInsightContributor[]
}

export interface ResolvedPage {
  readonly page: PageRecord
  readonly redirectedFrom: readonly string[]
}

export interface UpdatePagePatch {
  readonly title?: string
  readonly content?: string
  readonly description?: string
  readonly icon?: string
  readonly coverUrl?: string
  readonly coverPosition?: string
  readonly labels?: readonly string[]
  readonly status?: PageStatus
  readonly ownerId?: string | null
  readonly reviewAt?: number | null
  readonly publishAt?: number | null
  readonly locale?: string | null
  readonly navOrder?: number | null
  readonly pinned?: boolean
  readonly expectedUpdatedAt?: number | null
}

export interface ShowingPage {
  readonly id: string
  readonly path: string
  readonly title: string
  readonly status: PageStatus
  readonly publishAt: number | null
  readonly uses: readonly SyncedUse[]
  /** The blocks that the page offers to other places. */
  readonly offers: ReadonlyArray<{ readonly id: string; readonly markdown: string }>
}

export interface UpsertPageFileOptions {
  /** The id of the page when there is none at this path yet, so that references to it can be written beforehand. */
  readonly id?: string
  readonly title?: string
  readonly description?: string
  readonly icon?: string
  readonly coverUrl?: string
  readonly coverPosition?: string
  readonly labels?: readonly string[]
  readonly status?: PageStatus
  readonly ownerId?: string | null
  readonly reviewAt?: number | null
  readonly publishAt?: number | null
  readonly locale?: string | null
  readonly navOrder?: number | null
  readonly pinned?: boolean
}

export interface UpsertPageFileResult {
  readonly page: PageRecord
  readonly created: boolean
  readonly previous?: PageRecord
}

export interface PageMove {
  readonly page: PageRecord
  readonly newPath: string
}

/**
 * Why the restrictions of the pages cannot go where the pages would: they would close a space that
 * the person does not manage, or take in pages that are already there.
 */
export type RestrictionProblem = 'space' | 'pages'

/** What a move would do. The move itself follows the same plan. */
export interface PageMovePlan {
  readonly from: string
  readonly to: string
  readonly pages: readonly PageMove[]
  /** How many pages lie below, whether they go along or not. Only those that this person can see. */
  readonly subpages: number
  /** Pages in the way, active or in the trash. */
  readonly conflicts: readonly PageRecord[]
  /** Pages that would move with the others, but that this person may not move. */
  readonly refused: readonly PageRecord[]
  /** Pages whose links would follow, with their new text. */
  readonly relinked: ReadonlyArray<{ readonly page: PageRecord; readonly content: string }>
  /** Pages that would stop being rows of their Base. */
  readonly parted: readonly BaseRowEntry[]
  readonly restrictionProblem: RestrictionProblem | null
  /** Whether columns of Bases that the mover cannot see would go to where others see them. */
  readonly movesUnseenColumns: boolean
}

/** What a copy would do. */
export interface PageCopyPlan {
  readonly from: string
  readonly to: string
  readonly pages: readonly PageMove[]
  readonly subpages: number
  readonly conflicts: readonly PageRecord[]
  /** Pages whose copies this person may not create. */
  readonly refused: readonly PageRecord[]
  readonly restrictionProblem: RestrictionProblem | null
}

export interface MovedPage {
  readonly page: PageRecord
  readonly from: string
}

export interface PageTreeOptions {
  /** Include the pages below. Pages that the person cannot see stay where they are. */
  readonly subtree?: boolean
}

export interface PageService {
  list(): Promise<PageSummary[]>
  allActive(): Promise<PageRecord[]>
  trash(): Promise<PageSummary[]>
  graph(): Promise<PageGraph>
  backlinks(path: string): Promise<PageBacklink[]>
  labels(): Promise<LabelCount[]>
  /** `unwritten` are paths that count as having no page, for a reader who must not learn that there is one. */
  brokenLinks(unwritten?: ReadonlySet<string>): Promise<BrokenLink[]>
  /** `include` decides per change, given the current state of its page, so that a full page of results comes back. */
  recentChanges(
    limit?: number,
    before?: number | null,
    include?: (change: RecentChange, page: PageRecord | undefined) => Promise<boolean>,
  ): Promise<RecentChange[]>
  redirects(principal: Principal | null): Promise<Result<PageRedirectView[], AppError>>
  createRedirect(fromPath: string, toPath: string, principal: Principal | null): Promise<Result<PageRedirectView, AppError>>
  deleteRedirect(fromPath: string, principal: Principal | null): Promise<Result<{ fromPath: string }, AppError>>
  events(): Promise<ExtractedCalendarEvent[]>
  /** The active pages that show blocks of other places, with what they show. Who may read each is for the caller to ask. */
  syncedUses(): Promise<ShowingPage[]>
  /** The active pages that offer blocks to other places. Who may read each is for the caller to ask. */
  syncedOffers(): Promise<ShowingPage[]>
  /** `include` decides per revision by the path it was made at, for example in a space the reader is not in. */
  history(path: string, include?: (path: string) => Promise<boolean>): Promise<Result<PageRevisionSummary[], AppError>>
  revisionInsights(path: string, include?: (path: string) => Promise<boolean>): Promise<Result<PageRevisionInsight, AppError>>
  getByPath(path: string): Promise<Result<PageRecord, AppError>>
  /** The page at a path in any lifecycle state, including archived and deleted pages. */
  findAny(path: string): Promise<PageRecord | undefined>
  /** The page with this id in any lifecycle state. */
  findById(id: string): Promise<PageRecord | undefined>
  resolveByPath(path: string): Promise<Result<ResolvedPage, AppError>>
  /**
   * `asRow` makes the page a row of a Base. The page and the row appear together or not at all.
   * With an `id` of the caller's choice, a caller that was interrupted can tell whether the page exists already.
   */
  create(
    input: PageInput, principal: Principal | null, asRow?: (page: PageRecord) => BaseRowWrite, id?: string, imported?: ImportedAuthorship,
  ): Promise<Result<PageRecord, AppError>>
  copy(fromPath: string, newPath: string, principal: Principal | null, keepStatus?: boolean): Promise<Result<PageRecord, AppError>>
  planCopy(fromPath: string, newPath: string, principal: Principal | null, options?: PageTreeOptions): Promise<Result<PageCopyPlan, AppError>>
  /** Copy a page and the pages below it, all or none. Links between them lead to the copies. */
  copyTree(fromPath: string, newPath: string, principal: Principal | null, keepStatus?: boolean): Promise<Result<PageRecord[], AppError>>
  /** `updatedAt` is that of an imported text. It is used only when it is later than the version of the page. */
  update(path: string, patch: UpdatePagePatch, principal: Principal | null, updatedAt?: number): Promise<Result<PageRecord, AppError>>
  upsertFromFile(
    path: string,
    file: PageFileData,
    options: UpsertPageFileOptions,
    principal: Principal | null,
  ): Promise<Result<UpsertPageFileResult, AppError>>
  /**
   * Lightweight content save (no revision) — used by collaborative autosave.
   * `expectedContent` lets a save continue after a change that left the text
   * alone, such as a label that an automation rule added.
   * `authorIds` are the people whose changes are saved, which no revision names.
   */
  saveContent(
    path: string,
    content: string,
    principal: Principal | null,
    expectedUpdatedAt?: number | null,
    authorIds?: readonly string[],
  ): Promise<Result<PageRecord, AppError>>
  restoreRevision(path: string, revisionId: string, principal: Principal | null): Promise<Result<PageRecord, AppError>>
  archive(path: string, principal: Principal | null): Promise<Result<PageRecord, AppError>>
  restore(path: string, principal: Principal | null): Promise<Result<PageRecord, AppError>>
  move(oldPath: string, newPath: string, principal: Principal | null): Promise<Result<PageRecord, AppError>>
  planMove(oldPath: string, newPath: string, principal: Principal | null, options?: PageTreeOptions): Promise<Result<PageMovePlan, AppError>>
  /** Move a page and the pages below it, all or none. */
  moveTree(oldPath: string, newPath: string, principal: Principal | null): Promise<Result<MovedPage[], AppError>>
  remove(path: string, principal: Principal | null): Promise<Result<{ path: string }, AppError>>
  /** With `expectedUpdatedAt`, only while the page still has this version. */
  purge(path: string, principal: Principal | null, expectedUpdatedAt?: number): Promise<Result<{ path: string }, AppError>>
  /** What is left of a space after its pages were purged, see the repository. The caller has checked who asks. */
  forgetSpace(key: string): Promise<void>
}

export interface PageServiceOptions {
  readonly renderMarkdown?: (content: string) => RenderResult
  readonly defaultLocale?: () => string
  /** Whether a reader must not learn about a path. Defaults to the principal's own rules. */
  readonly hides?: (principal: Principal | null, path: string) => Promise<boolean>
  /** The rules as they are now, for what a move or copy may write and restrict. Defaults to the principal's own. */
  readonly policy?: () => Promise<PermissionPolicy>
  /** The rows that a move takes away from their Base, see `rowsPartedBy`. */
  readonly partedRows?: (moves: readonly PageMove[]) => Promise<readonly BaseRowEntry[]>
  /** See `movesUnseenColumns`. */
  readonly movesUnseenColumns?: (principal: Principal | null, moves: readonly PageMove[], parted: readonly BaseRowEntry[]) => Promise<boolean>
  /** Told of every change of a page's text, whoever or whatever made it, before the change is returned. */
  readonly onTextChange?: (edit: { readonly pageId: string; readonly before: string; readonly after: string }) => Promise<void>
  /** The names that imported versions of a page were written under, by the id of the version. */
  readonly importedAuthors?: (pageId: string) => Promise<ReadonlyMap<string, string>>
}

const isInTree = (path: string, root: string): boolean => path === root || path.startsWith(`${root}/`)

type AttributedRevision = PageRevisionWithAuthorRecord & { readonly imported?: boolean }

/** The same as the repository counts for all revisions, for the ones a reader may know of. */
const contributorsOf = (revisions: readonly AttributedRevision[]): Array<PageRevisionContributorRecord & { readonly imported?: boolean }> =>
  [...Map.groupBy(revisions, ({ authorId, authorName }) => authorId ?? `\n${authorName ?? ''}`)]
    .map(([, own]) => ({
      authorId: own[0]?.authorId ?? null,
      authorName: own[0]?.authorName ?? null,
      ...(own[0]?.imported ? { imported: true } : {}),
      revisions: own.length,
      lastContributionAt: Math.max(...own.map(({ createdAt }) => createdAt)),
    }))
    .sort((a, b) => b.lastContributionAt - a.lastContributionAt)

export const createPageService = (
  pageReads: PageReadRepository,
  pageWrites: PageWriteRepository,
  options: PageServiceOptions = {},
): PageService => {
  const renderPageMarkdown = options.renderMarkdown ?? renderMarkdown
  const defaultLocale = options.defaultLocale ?? (() => 'und')
  const hides = options.hides ?? (async (principal: Principal | null, path: string) => isHidden(principal, path))
  let derivedVersion = 0
  const touchDerived = (): void => { derivedVersion += 1 }

  interface DerivedPageData extends ShowingPage {
    readonly links: ReturnType<typeof extractPageLinks>
    readonly events: ExtractedCalendarEvent[]
  }
  let derivedCache: { signature: string; pages: DerivedPageData[] } | null = null
  const derivedPages = async (): Promise<DerivedPageData[]> => {
    const activePages = await pageReads.listActive()
    const latest = activePages.reduce((value, page) => Math.max(value, page.updatedAt), 0)
    const total = activePages.reduce((value, page) => value + page.updatedAt, 0)
    const signature = `${derivedVersion}:${activePages.length}:${latest}:${total}`
    if (derivedCache?.signature === signature) return derivedCache.pages
    const indexed = activePages.map((page) => {
      const synced = extractSyncedContent(page.content)
      return {
        id: page.id,
        path: page.path,
        title: page.title,
        status: page.status,
        publishAt: page.publishAt,
        uses: synced.uses,
        offers: synced.blocks.map(({ id, markdown }) => ({ id, markdown })),
        links: extractPageLinks(page.content),
        events: extractCalendarEvents(page.content, page.path),
      }
    })
    derivedCache = { signature, pages: indexed }
    return indexed
  }

  const findByPath = (path: string): Promise<PageRecord | undefined> =>
    pageWrites.findByPath(normalizePath(path))

  const findRedirect = (path: string): Promise<string | null> =>
    pageWrites.findRedirect(normalizePath(path))

  /** A refusal does not tell a page in a hidden space from one that does not exist. */
  const requirePagePermission = async (
    principal: Principal | null,
    action: Action,
    path: string,
    /** The path as the caller wrote it, which the answer for a missing page repeats. */
    asked: string = path,
  ): Promise<Result<true, AppError>> => {
    if (can(principal, action, { path })) return ok(true)
    return err(await hides(principal, path) ? notFound(`No page at "${asked}"`) : forbidden())
  }

  const resolvePath = async (path: string): Promise<Result<ResolvedPage, AppError>> => {
    let currentPath = normalizePath(path)
    const redirectedFrom: string[] = []
    const seen = new Set<string>()

    for (let hop = 0; hop < 10; hop += 1) {
      if (seen.has(currentPath)) return err(conflict(`Redirect loop detected for "${path}"`))
      seen.add(currentPath)
      const page = await findByPath(currentPath)
      if (page?.lifecycle === 'active') return ok({ page, redirectedFrom })

      const nextPath = await findRedirect(currentPath)
      if (!nextPath) return err(notFound(`No page at "${path}"`))
      redirectedFrom.push(currentPath)
      currentPath = normalizePath(nextPath)
    }

    return err(conflict(`Redirect chain is too long for "${path}"`))
  }

  const tombstoneConflict = (path: string): AppError =>
    conflict(`A deleted page exists here at "${normalizePath(path)}"; restore it from Trash or purge it first.`)

  const pathConflict = (page: PageRecord, path: string): AppError =>
    page.lifecycle === 'active' ? conflict(`A page already exists at "${normalizePath(path)}"`) : tombstoneConflict(path)

  /** Someone who may not know of the page in the way learns only that they cannot write there. */
  const takenPath = (principal: Principal | null, existing: PageRecord, path: string): AppError =>
    canView(principal, existing) ? pathConflict(existing, path) : forbidden()

  const parseLabels = (value: string): string[] => normalizeLabels(parseJsonStringArray(value))

  const revisionFor = (
    page: Pick<PageRecord, 'id' | 'path' | 'title' | 'description' | 'content'>,
    principal: Principal | null,
    action: PageRevisionRecord['action'],
    now: number,
  ): PageRevisionRecord => ({
    id: crypto.randomUUID(), pageId: page.id, path: page.path, title: page.title,
    description: page.description, content: page.content, authorId: principal?.id ?? null,
    action, createdAt: now,
  })

  /** With the names of the source where no account is known to be the author. */
  const listRevisions = async (pageId: string): Promise<AttributedRevision[]> => {
    const revisions = await pageReads.listRevisions(pageId)
    if (!options.importedAuthors || revisions.every(({ authorId }) => authorId)) return revisions
    const names = await options.importedAuthors(pageId)
    return revisions.map((revision) => {
      const name = revision.authorId ? undefined : names.get(revision.id)
      return name ? { ...revision, authorName: name, imported: true } : revision
    })
  }

  const revisionsOf = async (
    pageId: string,
    include: (path: string) => Promise<boolean> = async () => true,
  ): Promise<AttributedRevision[]> => {
    const revisions = await listRevisions(pageId)
    const included = new Map(await Promise.all([...new Set(revisions.map(({ path }) => path))]
      .map(async (path) => [path, await include(path)] as const)))
    return revisions.filter(({ path }) => included.get(path))
  }

  /** `updatedAt` is also the version that editors and reviews compare, so every write must move it. */
  const nextVersion = (page: Pick<PageRecord, 'updatedAt'>): number => Math.max(Date.now(), page.updatedAt + 1)

  const writeExistingPage = async (
    current: PageRecord,
    next: {
      title: string
      description: string
      content: string
      icon: string
      coverUrl: string
      coverPosition: string
      labels: readonly string[]
      status: PageStatus
      ownerId: string | null
      reviewAt: number | null
      publishAt: number | null
      locale: string
      navOrder: number | null
      pinned: boolean
    },
    principal: Principal | null,
    revisionAction: 'updated' | null,
    onlyIfUnchanged = false,
    textAuthorIds: readonly string[] = [],
    updatedAt?: number,
  ): Promise<PageRecord | undefined> => {
    const { html, toc } = renderPageMarkdown(next.content)
    const now = nextVersion(current)
    const version = updatedAt !== undefined && updatedAt > current.updatedAt ? updatedAt : now

    const page = await pageWrites.writeExisting({
      pageId: current.id,
      editorId: principal?.id ?? null,
      ...(onlyIfUnchanged ? { expectedUpdatedAt: current.updatedAt } : {}),
      revision: revisionAction ? revisionFor(current, principal, revisionAction, now) : null,
      keepsText: next.title === current.title && next.description === current.description && next.content === current.content,
      textAuthorIds,
      changes: {
          title: next.title,
          description: next.description,
          content: next.content,
          icon: next.icon,
          coverUrl: next.coverUrl,
          coverPosition: next.coverPosition,
          renderedHtml: html,
          toc: JSON.stringify(toc),
          labels: JSON.stringify(next.labels),
          status: next.status,
          ownerId: next.ownerId,
          reviewAt: next.reviewAt,
          publishAt: next.publishAt,
          locale: next.locale,
          navOrder: next.navOrder,
          pinned: next.pinned,
          updatedAt: version,
      },
    })
    if (page) {
      touchDerived()
      if (current.renderedHtml !== html) await options.onTextChange?.({ pageId: current.id, before: current.renderedHtml, after: html })
    }
    return page
  }

  const canView = (principal: Principal | null, page: PageRecord): boolean =>
    can(principal, 'page:read', { path: page.path })
    && (isPublished(page) || can(principal, 'page:update', { path: page.path, asActive: true }))

  /** The new page that an input describes, when this person may create it and the path is free. */
  const candidateFor = async (
    input: PageInput, principal: Principal | null, id: string = crypto.randomUUID(),
  ): Promise<Result<PageRecord, AppError>> => {
    const validated = validatePageInput({ ...input, locale: input.locale ?? defaultLocale() })
    if (!validated.ok) return validated
    const v = validated.value
    const allowed = await requirePagePermission(principal, 'page:create', v.path)
    if (!allowed.ok) return allowed

    const existing = await findByPath(v.path)
    if (existing) return err(takenPath(principal, existing, v.path))

    const { html, toc } = renderPageMarkdown(v.content)
    const now = Date.now()
    return ok({
      id,
      path: v.path,
      title: v.title,
      description: v.description,
      content: v.content,
      icon: v.icon,
      coverUrl: v.coverUrl,
      coverPosition: v.coverPosition,
      renderedHtml: html,
      toc: JSON.stringify(toc),
      contentType: 'markdown',
      lifecycle: 'active',
      labels: JSON.stringify(v.labels),
      status: v.status,
      ownerId: v.ownerId,
      reviewAt: v.reviewAt,
      publishAt: v.publishAt,
      navOrder: v.navOrder,
      pinned: v.pinned,
      spaceKey: spaceKeyOf(v.path),
      locale: v.locale,
      authorId: principal?.id ?? null,
      createdAt: now,
      updatedAt: now,
    })
  }

  const copyOf = (source: PageRecord, path: string, principal: Principal | null, keepStatus: boolean): PageInput => ({
    path,
    title: `${source.title} (copy)`,
    content: source.content,
    description: source.description,
    icon: source.icon,
    coverUrl: source.coverUrl,
    coverPosition: source.coverPosition,
    labels: parseLabels(source.labels),
    status: keepStatus && isPageStatus(source.status) ? source.status : 'draft',
    ownerId: principal?.id ?? source.ownerId,
    reviewAt: null,
    publishAt: null,
    locale: source.locale,
  })

  /**
   * A copy is restricted like what it is a copy of, so that nothing becomes readable by being copied.
   * Whoever makes it can look after it.
   */
  const restrictionsForCopy = async (
    root: { readonly from: string; readonly to: string },
    pages: ReadonlyArray<{ readonly from: string; readonly to: string }>,
    principal: Principal | null,
  ): Promise<PageRestrictionRecord[]> => {
    const policy = await options.policy?.() ?? principal?.policy
    const now = Date.now()
    // An API key is not a person, whom a restriction could name.
    const copier = principal && !principal.id.startsWith('api-key:') ? principal.id : null
    return restrictionsNeededAt(policy?.restrictions, root, pages).map((restriction) => restrictionRecord(copier
      ? {
          ...restriction,
          members: [
            ...restriction.members.filter(({ subjectType, subjectId }) => subjectType !== 'user' || subjectId !== copier),
            { subjectType: 'user', subjectId: copier, role: 'full' },
          ],
        }
      : restriction, principal?.id ?? null, now))
  }

  /**
   * Whether restrictions may come to stand where a move or copy would put them. `moving` are the pages
   * that the restrictions belong with; every other page must stay as open as it is.
   */
  const restrictionProblemOf = async (
    principal: Principal | null,
    landingUnder: (restrictions: RestrictionMap | undefined) => ReadonlyArray<Pick<PageRestriction, 'path' | 'scope' | 'members'>>,
    moving: ReadonlySet<string> = new Set(),
  ): Promise<RestrictionProblem | null> => {
    const current = await options.policy?.() ?? principal?.policy
    const landing = landingUnder(current?.restrictions)
    if (!landing.length) return null
    const policy = principal?.policy && { ...principal.policy, spaces: current?.spaces, restrictions: current?.restrictions }
    if (landing.some(({ path, scope }) => !mayRestrictScope(principal, path, scope, policy))) return 'space'
    const others = [...await pageReads.listActive(), ...await pageReads.listInactive()].filter(({ id }) => !moving.has(id))
    const admitted = ({ members }: Pick<PageRestriction, 'members'>): string =>
      members.map(({ subjectType, subjectId, role }) => `${subjectType}:${subjectId}:${role}`).sort().join()
    return landing.some((restriction) => others.some(({ path }) => coversPath(restriction, path)
      // One that admits the same people already holds there changes nothing for this page.
      && !restrictionsAt(path, current?.restrictions).some((held) => admitted(held) === admitted(restriction))))
      ? 'pages'
      : null
  }

  const restrictionError = (problem: RestrictionProblem): AppError => problem === 'space'
    ? forbidden('Only people who manage the space can restrict all of it')
    // Not a conflict, which the editor and the dialogs read as a path that is taken.
    : validationError('This would restrict pages that are already there. Choose another path.', 'newPath')

  /** The pages that go along, each with its new path. What this person cannot see stays out of it without a word. */
  const treeFor = async (
    from: string,
    newPath: string,
    principal: Principal | null,
    subtree: boolean,
    active: readonly PageRecord[],
  ): Promise<Result<{ to: string; pages: PageMove[]; subpages: number }, AppError>> => {
    const validated = validatePageInput({ path: newPath, title: 'path', content: '' })
    if (!validated.ok) return validated
    const to = validated.value.path
    // Shorter paths first, so that a page leaves a path before another one takes it.
    const below = active.filter((page) => page.path !== from && isInTree(page.path, from) && canView(principal, page))
    const pages = [...active.filter((page) => page.path === from), ...(subtree ? below : [])]
      .map((page) => ({ page, newPath: `${to}${page.path.slice(from.length)}` }))
      .sort((a, b) => a.page.path.length - b.page.path.length || a.page.path.localeCompare(b.page.path))
    for (const move of pages) {
      const valid = validatePageInput({ path: move.newPath, title: 'path', content: '' })
      if (!valid.ok) return valid
    }
    return ok({ to, pages, subpages: below.length })
  }

  /** What stands at the new paths. A page there that this person may not know of just refuses the one that would take its place. */
  const obstaclesOf = async (principal: Principal | null, steps: readonly PageMove[], leaving: ReadonlySet<string> = new Set()) => {
    const taken = (await Promise.all(steps.map(async ({ page, newPath }) => ({
      page, existing: leaving.has(newPath) ? undefined : await findByPath(newPath),
    })))).flatMap(({ page, existing }) => existing ? [{ page, existing, isKnown: canView(principal, existing) }] : [])
    return {
      conflicts: taken.filter(({ isKnown }) => isKnown).map(({ existing }) => existing),
      blocked: new Set(taken.filter(({ isKnown }) => !isKnown).map(({ page }) => page.id)),
    }
  }

  const planCopy = async (
    fromPath: string,
    newPath: string,
    principal: Principal | null,
    { subtree = false }: PageTreeOptions = {},
  ): Promise<Result<PageCopyPlan, AppError>> => {
    const from = normalizePath(fromPath)
    const allowed = await requirePagePermission(principal, 'page:read', from, fromPath)
    if (!allowed.ok) return allowed
    const active = (await pageReads.listActive()).filter((page) => page.path !== from || canView(principal, page))
    const tree = await treeFor(from, newPath, principal, subtree, active)
    if (!tree.ok) return tree
    const { to, pages, subpages } = tree.value
    if (!pages.length) return err(notFound(`No page at "${fromPath}"`))
    const allowedThere = await requirePagePermission(principal, 'page:create', to)
    if (!allowedThere.ok) return allowedThere
    const { conflicts, blocked } = await obstaclesOf(principal, pages)
    const steps = pages.map((copy) => ({ from: copy.page.path, to: copy.newPath }))
    return ok({
      from,
      to,
      pages,
      subpages,
      conflicts,
      refused: pages.filter(({ page, newPath }) => blocked.has(page.id) || !can(principal, 'page:create', { path: newPath })).map(({ page }) => page),
      restrictionProblem: await restrictionProblemOf(principal, (held) => restrictionsNeededAt(held, { from, to }, steps)),
    })
  }

  const planMove = async (
    oldPath: string,
    newPath: string,
    principal: Principal | null,
    { subtree = false }: PageTreeOptions = {},
  ): Promise<Result<PageMovePlan, AppError>> => {
    const missing = err(notFound(`No page at "${oldPath}"`))
    const from = normalizePath(oldPath)
    const active = await pageReads.listActive()
    if (!active.some(({ path }) => path === from) && !subtree) return missing
    const allowed = await requirePagePermission(principal, 'page:move', from, oldPath)
    if (!allowed.ok) return allowed
    const tree = await treeFor(from, newPath, principal, subtree, active)
    if (!tree.ok) return tree
    const { to, pages, subpages } = tree.value
    if (!pages.length) return missing
    if (to === from) return ok({ from, to, pages: [], subpages, conflicts: [], refused: [], relinked: [], parted: [], restrictionProblem: null, movesUnseenColumns: false })
    if (subtree && isInTree(to, from)) return err(validationError('A page cannot be moved below itself', 'newPath'))
    const allowedThere = await requirePagePermission(principal, 'page:move', to)
    if (!allowedThere.ok) return allowedThere

    const newPaths = new Map(pages.map((move) => [normalizeLinkPath(move.page.path), move.newPath]))
    const leaving = new Set(pages.map(({ page }) => page.path))
    const { conflicts, blocked } = await obstaclesOf(principal, pages, leaving)

    // Others would read a path of a closed space in the pages outside of it, and nothing changes in an archived space.
    const policy = await options.policy?.() ?? principal?.policy
    const isTargetClosed = isClosedSpace(to, policy)
    const keyAfterwards = ({ path }: PageRecord): string => spaceKeyOf(newPaths.get(normalizeLinkPath(path)) ?? path)
    const mayFollow = (page: PageRecord): boolean =>
      !isReadOnlySpace(page.path, policy) && (!isTargetClosed || keyAfterwards(page) === spaceKeyOf(to))
    const relinked = active.filter(mayFollow)
      .map((page) => ({ page, content: redirectPageLinks(page.content, (path) => newPaths.get(path)) }))
      .filter(({ page, content }) => content !== page.content)

    const parted = await options.partedRows?.(pages) ?? []
    return ok({
      from,
      to,
      pages,
      subpages,
      conflicts,
      refused: pages.filter(({ page, newPath }) => blocked.has(page.id) || ![page.path, newPath].every((path) => can(principal, 'page:move', { path })))
        .map(({ page }) => page),
      relinked,
      parted,
      movesUnseenColumns: await options.movesUnseenColumns?.(principal, pages, parted) ?? false,
      restrictionProblem: await restrictionProblemOf(
        principal,
        (held) => carriedRestrictions([...held?.values() ?? []].flat(), { from, to }, pages.map(({ page }) => page.path), [])
          .map(({ restriction, toPath }) => ({ ...restriction, path: toPath })),
        new Set(pages.map(({ page }) => page.id)),
      ),
    })
  }

  const carryOut = async (
    { from, to, pages, conflicts, refused, relinked, parted, restrictionProblem, movesUnseenColumns }: PageMovePlan,
    principal: Principal | null,
  ): Promise<Result<MovedPage[], AppError>> => {
    if (refused.length) return err(pages.length > 1 ? forbidden('You do not have permission to move every page below this one') : forbidden())
    const [inTheWay] = conflicts
    if (inTheWay) return err(pathConflict(inTheWay, inTheWay.path))
    if (restrictionProblem) return err(restrictionError(restrictionProblem))
    if (movesUnseenColumns) return err(conflict('Columns that you cannot see would move with a Base; ask someone who can see every column to move this page'))

    const crossesSpaces = spaceKeyOf(from) !== spaceKeyOf(to)
    const rewrites = relinked.map(({ page, content }) => ({ page, content, ...renderPageMarkdown(content) }))
    let moved: PageRecord[]
    try {
      moved = await pageWrites.move({
        pages: pages.map(({ page, newPath }) => {
          const updatedAt = nextVersion(page)
          return {
            pageId: page.id,
            oldPath: page.path,
            newPath,
            spaceKey: spaceKeyOf(newPath),
            updatedAt,
            revision: revisionFor(page, principal, 'moved', updatedAt),
          }
        }),
        rewrittenPages: rewrites.map(({ page, content, html, toc }) => {
          const updatedAt = nextVersion(page)
          return {
            pageId: page.id,
            content,
            renderedHtml: html,
            toc: JSON.stringify(toc),
            updatedAt,
            revision: revisionFor(page, principal, 'updated', updatedAt),
          }
        }),
        leaveRedirects: !(crossesSpaces && isPersonalSpaceKey(spaceKeyOf(to))),
        endedRows: parted.map(({ id }) => id),
        root: { from, to },
      })
    } catch (error) {
      if (error instanceof DuplicatePagePathError) return err(conflict(`A page already exists at "${to}"`))
      throw error
    }
    touchDerived()
    for (const { page, html } of rewrites) await options.onTextChange?.({ pageId: page.id, before: page.renderedHtml, after: html })
    const oldPaths = new Map(pages.map(({ page }) => [page.id, page.path]))
    return ok(moved.map((page) => ({ page, from: oldPaths.get(page.id) ?? from })))
  }

  return {
    async allActive() {
      return await pageReads.listActive()
    },

    async list() {
      return await pageReads.listActiveSummaries()
    },

    async trash() {
      return await pageReads.listInactive()
    },

    async graph() {
      const allPages = await derivedPages()
      const existing = new Map(allPages.map((page) => [page.path, page]))
      const missing = new Set<string>()
      const edgeKeys = new Set<string>()
      const edges: PageGraphEdge[] = []

      for (const page of allPages) {
        for (const link of page.links) {
          if (link.path === page.path) continue
          if (!existing.has(link.path)) missing.add(link.path)
          const key = `${page.path}\u0000${link.path}\u0000${link.kind}`
          if (edgeKeys.has(key)) continue
          edgeKeys.add(key)
          edges.push({ source: page.path, target: link.path, kind: link.kind })
        }
      }

      const nodes: PageGraphNode[] = [
        ...allPages.map((page) => ({ path: page.path, title: page.title, kind: 'page' as const })),
        ...[...missing]
          .sort()
          .map((path) => ({ path, title: path.split('/').at(-1) ?? path, kind: 'missing' as const })),
      ]

      return { nodes, edges }
    },

    async backlinks(path) {
      const target = normalizePath(path)
      const out: PageBacklink[] = []
      const seen = new Set<string>()
      for (const page of await derivedPages()) {
        for (const link of page.links) {
          if (link.path !== target) continue
          const key = `${page.path}\u0000${link.kind}`
          if (seen.has(key)) continue
          seen.add(key)
          out.push({ path: page.path, title: page.title, label: link.label, kind: link.kind })
        }
      }
      return out
    },

    async labels() {
      const counts = new Map<string, number>()
      for (const page of await pageReads.listActiveSummaries()) {
        for (const label of parseLabels(page.labels)) {
          counts.set(label, (counts.get(label) ?? 0) + 1)
        }
      }
      return [...counts.entries()]
        .map(([label, count]) => ({ label, count }))
        .sort((a, b) => b.count - a.count || a.label.localeCompare(b.label))
    },

    async brokenLinks(unwritten) {
      const allPages = await derivedPages()
      const existing = new Set(allPages.map((page) => page.path).filter((path) => !unwritten?.has(path)))
      const out: BrokenLink[] = []
      const seen = new Set<string>()
      for (const page of allPages) {
        for (const link of page.links) {
          if (link.path === page.path || existing.has(link.path)) continue
          const key = `${page.path}\u0000${link.path}\u0000${link.kind}`
          if (seen.has(key)) continue
          seen.add(key)
          out.push({ path: page.path, title: page.title, target: link.path, label: link.label, kind: link.kind })
        }
      }
      return out
    },

    async recentChanges(limit = 50, before = null, include) {
      const capped = Math.min(Math.max(limit, 1), 200)
      const readable: RecentChange[] = []
      const batchSize = Math.min(Math.max(capped * 3, 50), 500)
      const pagesById = new Map<string, Promise<PageRecord | undefined>>()
      const pageFor = (id: string): Promise<PageRecord | undefined> => {
        const known = pagesById.get(id) ?? pageWrites.findById(id)
        pagesById.set(id, known)
        return known
      }
      let cursor = before ?? null
      for (let batch = 0; batch < 20 && readable.length < capped; batch += 1) {
        const rows = await pageReads.listRecentRevisions(cursor, batchSize)
        if (!rows.length) break
        for (const { pageId, ...row } of rows) {
          if (!include || await include(row, pageId ? await pageFor(pageId) : undefined)) readable.push(row)
          if (readable.length === capped) break
        }
        if (rows.length < batchSize) break
        cursor = rows.at(-1)?.createdAt ?? null
      }
      return readable
    },

    async redirects(principal) {
      return canOnSite(principal, 'page:update') ? ok(await pageReads.listRedirects()) : err(forbidden())
    },

    async createRedirect(fromPath, toPath, principal) {
      const from = normalizePath(fromPath)
      const to = normalizePath(toPath)
      const allowed = await requirePagePermission(principal, 'page:update', to)
      if (!allowed.ok) return allowed
      if (!from || !to) return err(validationError('Redirect paths are required', 'fromPath'))
      if (from === to) return err(conflict('Redirect source and target must be different'))
      if (isPersonalPath(to) && spaceKeyOf(from) !== spaceKeyOf(to)) return err(conflict('Only pages of the same personal space can lead there'))
      const allowedFrom = await requirePagePermission(principal, 'page:update', from)
      if (!allowedFrom.ok) return allowedFrom
      const sourcePage = await findByPath(from)
      if (sourcePage?.lifecycle === 'active') return err(conflict(`A page already exists at "${from}"`))
      const existing = await findRedirect(from)
      if (existing) return err(conflict(`A redirect already exists at "${from}"`))
      const resolved = await resolvePath(to)
      if (!resolved.ok) return resolved
      const target = resolved.value.page.path
      if (target === from) return err(conflict('Redirect would create a loop'))
      const redirect = { fromPath: from, toPath: target, createdAt: Date.now() }
      await pageWrites.createRedirect(redirect)
      return ok(redirect)
    },

    async deleteRedirect(fromPath, principal) {
      const from = normalizePath(fromPath)
      const allowed = await requirePagePermission(principal, 'page:update', from)
      if (!allowed.ok) return allowed
      const existing = await findRedirect(from)
      if (!existing) return err(notFound(`No redirect at "${from}"`))
      await pageWrites.deleteRedirect(from)
      return ok({ fromPath: from })
    },

    async syncedUses() {
      return (await derivedPages()).filter((page) => page.uses.length)
    },

    async syncedOffers() {
      return (await derivedPages()).filter((page) => page.offers.length)
    },

    async events() {
      return (await derivedPages())
        .flatMap((page) => page.events)
        .sort((a, b) => a.start.localeCompare(b.start) || a.title.localeCompare(b.title))
    },

    async history(path, include) {
      const page = await findByPath(path)
      if (!page) return err(notFound(`No page at "${path}"`))
      return ok(await revisionsOf(page.id, include) as PageRevisionSummary[])
    },

    async revisionInsights(path, include) {
      const page = await findByPath(path)
      if (page?.lifecycle !== 'active') return err(notFound(`No page at "${path}"`))
      const all = await listRevisions(page.id)
      const revisions = include ? await revisionsOf(page.id, include) : all
      const isAsCounted = revisions.length === all.length && !all.some(({ imported }) => imported)
      const contributed: ReturnType<typeof contributorsOf> = isAsCounted
        ? await pageReads.revisionContributors(page.id) : contributorsOf(revisions)
      const contributors = contributed.map((row) => ({
          authorId: row.authorId,
          authorName: row.authorName ?? (row.authorId ? 'Unknown user' : 'Unknown'),
          ...(row.imported ? { imported: true } : {}),
          revisions: row.revisions,
          lastContributionAt: row.lastContributionAt,
        }))
      return ok({ revisionCount: revisions.length, contributors })
    },

    async getByPath(path) {
      const page = await findByPath(path)
      if (page?.lifecycle !== 'active') return err(notFound(`No page at "${path}"`))
      return ok(page)
    },

    async findAny(path) {
      return await findByPath(path)
    },

    async findById(id) {
      return await pageWrites.findById(id)
    },

    async resolveByPath(path) {
      return await resolvePath(path)
    },

    async create(input, principal, asRow, id, imported) {
      const made = await candidateFor(input, principal, id)
      if (!made.ok) return made
      const candidate = imported
        ? ok({ ...made.value, authorId: imported.authorId, createdAt: imported.createdAt, updatedAt: imported.updatedAt })
        : made
      const revision = imported
        ? { ...revisionFor(candidate.value, null, imported.revision.action, imported.updatedAt), id: imported.revision.id, authorId: imported.revision.authorId }
        : revisionFor(candidate.value, principal, 'created', candidate.value.createdAt)
      let page: PageRecord | undefined
      try {
        page = await pageWrites.create(candidate.value, revision, asRow?.(candidate.value))
      } catch (error) {
        if (error instanceof DuplicatePagePathError) return err(conflict(`A page already exists at "${candidate.value.path}"`))
        throw error
      }
      if (page) touchDerived()
      return page ? ok(page) : err(notFound('Page disappeared while it was being created'))
    },

    async copy(fromPath, newPath, principal, keepStatus = false) {
      const source = await findByPath(fromPath)
      if (!source || source.lifecycle !== 'active') return err(notFound(`No page at "${fromPath}"`))
      const readable = await requirePagePermission(principal, 'page:read', source.path, fromPath)
      if (!readable.ok) return readable
      if (!canView(principal, source)) return err(notFound(`No page at "${fromPath}"`))
      // A page that shows a block of its own shows that of the copy in the copy.
      const id = crypto.randomUUID()
      const content = remapSyncedReferences(source.content, (page) => page === source.id ? id : undefined)
      const candidate = await candidateFor(copyOf({ ...source, content }, newPath, principal, keepStatus), principal, id)
      if (!candidate.ok) return candidate
      const root = { from: source.path, to: candidate.value.path }
      const problem = await restrictionProblemOf(principal, (held) => restrictionsNeededAt(held, root, [root]))
      if (problem) return err(restrictionError(problem))
      try {
        const [page] = await pageWrites.createAll([{
          page: candidate.value,
          revision: revisionFor(candidate.value, principal, 'created', candidate.value.createdAt),
          restrictions: await restrictionsForCopy(root, [root], principal),
        }])
        touchDerived()
        return page ? ok(page) : err(notFound('Page disappeared while it was being created'))
      } catch (error) {
        if (error instanceof DuplicatePagePathError) return err(conflict(`A page already exists at "${candidate.value.path}"`))
        throw error
      }
    },

    planCopy,

    async copyTree(fromPath, newPath, principal, keepStatus = false) {
      const plan = await planCopy(fromPath, newPath, principal, { subtree: true })
      if (!plan.ok) return plan
      const { from, to, pages, conflicts, refused, restrictionProblem } = plan.value
      if (refused.length) return err(pages.length > 1 ? forbidden('You do not have permission to create every one of these pages') : forbidden())
      const [inTheWay] = conflicts
      if (inTheWay) return err(pathConflict(inTheWay, inTheWay.path))
      if (restrictionProblem) return err(restrictionError(restrictionProblem))

      const newPaths = new Map(pages.map((copy) => [normalizeLinkPath(copy.page.path), copy.newPath]))
      // References to blocks of pages that are copied along lead to the copies, as links do.
      const newIds = new Map(pages.map((copy) => [copy.page.id, crypto.randomUUID()]))
      const entries: NewPageWrite[] = []
      for (const { page: source, newPath: path } of pages) {
        const content = remapSyncedReferences(redirectPageLinks(source.content, (link) => newPaths.get(link)), (page) => newIds.get(page))
        const input = copyOf({ ...source, content }, path, principal, keepStatus)
        const candidate = await candidateFor(source.path === from ? input : { ...input, title: source.title }, principal, newIds.get(source.id))
        if (!candidate.ok) return candidate
        entries.push({ page: candidate.value, revision: revisionFor(candidate.value, principal, 'created', candidate.value.createdAt) })
      }
      // All of them with the first page, so that no copy is ever open.
      const restrictions = await restrictionsForCopy(
        { from, to },
        pages.map((copy) => ({ from: copy.page.path, to: copy.newPath })),
        principal,
      )
      if (entries[0]) entries[0] = { ...entries[0], restrictions }
      try {
        const copies = await pageWrites.createAll(entries)
        touchDerived()
        return ok(copies)
      } catch (error) {
        if (error instanceof DuplicatePagePathError) return err(conflict(`A page already exists at "${to}"`))
        throw error
      }
    },

    async update(path, patch, principal, updatedAt) {
      const current = await findByPath(path)
      if (!current || current.lifecycle !== 'active') return err(notFound(`No page at "${path}"`))
      const allowed = await requirePagePermission(principal, 'page:update', current.path, path)
      if (!allowed.ok) return allowed
      const changedMeanwhile = conflict(`Page "${path}" changed since you opened it; reload the latest version before saving.`)
      if (patch.expectedUpdatedAt != null && current.updatedAt !== patch.expectedUpdatedAt) return err(changedMeanwhile)

      const validated = validatePageInput({
        path: current.path,
        title: patch.title ?? current.title,
        content: patch.content ?? current.content,
        // Leave undefined when not supplied so the summary is re-derived from
        // the new content rather than carrying a stale auto-description forward.
        description: patch.description,
        icon: patch.icon ?? current.icon,
        coverUrl: patch.coverUrl ?? current.coverUrl,
        coverPosition: patch.coverPosition ?? current.coverPosition,
        labels: patch.labels ?? parseLabels(current.labels),
        status: patch.status ?? current.status,
        ownerId: patch.ownerId === undefined ? current.ownerId : patch.ownerId,
        reviewAt: patch.reviewAt === undefined ? current.reviewAt : patch.reviewAt,
        publishAt: patch.publishAt === undefined ? current.publishAt : patch.publishAt,
        locale: patch.locale ?? current.locale,
        navOrder: patch.navOrder === undefined ? current.navOrder : patch.navOrder,
        pinned: patch.pinned ?? current.pinned,
      })
      if (!validated.ok) return validated
      const v = validated.value

      try {
        const page = await writeExistingPage(current, v, principal, 'updated', patch.expectedUpdatedAt != null, [], updatedAt)
        return page ? ok(page) : err(notFound(`Page "${path}" disappeared while it was being updated`))
      } catch (error) {
        if (error instanceof StalePageWriteError) return err(changedMeanwhile)
        throw error
      }
    },

    async upsertFromFile(path, file, options, principal) {
      const title = (options.title ?? file.title).trim() || normalizePath(path).split('/').at(-1) || 'Imported page'
      const description = options.description ?? file.description
      const content = contentWithTocFrontmatter(file)
      const existing = await this.getByPath(path)
      if (existing.ok) {
        const page = await this.update(path, {
          title,
          description,
          content,
          icon: options.icon ?? file.icon,
          coverUrl: options.coverUrl ?? file.coverUrl,
          coverPosition: options.coverPosition ?? file.coverPosition,
          labels: options.labels,
          status: options.status ?? file.status,
          ownerId: options.ownerId,
          reviewAt: options.reviewAt,
          publishAt: options.publishAt === undefined ? file.publishAt : options.publishAt,
          locale: options.locale,
          navOrder: options.navOrder,
          pinned: options.pinned,
        }, principal)
        if (!page.ok) return page
        return ok({ page: page.value, created: false, previous: existing.value })
      }

      const page = await this.create({
        path,
        title,
        description,
        content,
        icon: options.icon ?? file.icon,
        coverUrl: options.coverUrl ?? file.coverUrl,
        coverPosition: options.coverPosition ?? file.coverPosition,
        labels: options.labels,
        status: options.status ?? file.status,
        ownerId: options.ownerId,
        reviewAt: options.reviewAt,
        publishAt: options.publishAt === undefined ? file.publishAt : options.publishAt,
        locale: options.locale,
        navOrder: options.navOrder,
        pinned: options.pinned,
      }, principal, undefined, options.id)
      if (!page.ok) return page
      return ok({ page: page.value, created: true })
    },

    async saveContent(path, content, principal, expectedUpdatedAt = null, authorIds = principal ? [principal.id] : []) {
      const current = await findByPath(path)
      if (!current || current.lifecycle !== 'active') return err(notFound(`No page at "${path}"`))
      const allowed = await requirePagePermission(principal, 'page:update', current.path, path)
      if (!allowed.ok) return allowed
      const changedOutside = conflict(`Page "${path}" changed outside the collaborative editor`)
      if (expectedUpdatedAt !== null && current.updatedAt !== expectedUpdatedAt) return err(changedOutside)

      const validated = validatePageInput({
        path: current.path,
        title: current.title,
        content,
        labels: parseLabels(current.labels),
        icon: current.icon,
        coverUrl: current.coverUrl,
        coverPosition: current.coverPosition,
        status: isPageStatus(current.status) ? current.status : 'draft',
        ownerId: current.ownerId,
        reviewAt: current.reviewAt,
        publishAt: current.publishAt,
        locale: current.locale,
        navOrder: current.navOrder,
        pinned: current.pinned,
      })
      if (!validated.ok) return validated

      // Lightweight save for collaborative autosave: refresh content + render +
      // search index WITHOUT snapshotting a revision (explicit Save does that).
      try {
        const page = await writeExistingPage(current, validated.value, principal, null, expectedUpdatedAt !== null, authorIds)
        return page ? ok(page) : err(notFound(`Page "${path}" disappeared while it was being saved`))
      } catch (error) {
        if (error instanceof StalePageWriteError) return err(changedOutside)
        throw error
      }
    },

    async restoreRevision(path, revisionId, principal) {
      const current = await findByPath(path)
      if (!current || current.lifecycle !== 'active') return err(notFound(`No page at "${path}"`))
      const allowed = await requirePagePermission(principal, 'page:update', current.path, path)
      if (!allowed.ok) return allowed
      const revision = await pageWrites.findRevision(revisionId)
      if (!revision || revision.pageId !== current.id || await hides(principal, revision.path)) return err(notFound('Revision not found'))

      const page = await writeExistingPage(
        current,
        {
          title: revision.title,
          description: revision.description,
          content: revision.content,
          labels: parseLabels(current.labels),
          icon: current.icon,
          coverUrl: current.coverUrl,
          coverPosition: current.coverPosition,
          status: isPageStatus(current.status) ? current.status : 'draft',
          ownerId: current.ownerId,
          reviewAt: current.reviewAt,
          publishAt: current.publishAt,
          locale: normalizeLocale(current.locale),
          navOrder: current.navOrder,
          pinned: current.pinned,
        },
        principal,
        'updated',
      )
      return page ? ok(page) : err(notFound(`Page "${path}" disappeared while its revision was being restored`))
    },

    async archive(path, principal) {
      const current = await findByPath(path)
      if (!current || current.lifecycle !== 'active') return err(notFound(`No page at "${path}"`))
      const allowed = await requirePagePermission(principal, 'page:delete', current.path, path)
      if (!allowed.ok) return allowed
      const now = nextVersion(current)
      const page = await pageWrites.setLifecycle({
        pageId: current.id,
        lifecycle: 'archived',
        updatedAt: now,
        revision: revisionFor(current, principal, 'archived', now),
        index: false,
      })
      if (page) touchDerived()
      return page ? ok(page) : err(notFound(`Page "${path}" disappeared while it was being archived`))
    },

    async restore(path, principal) {
      const current = await findByPath(path)
      if (!current) return err(notFound(`No page at "${path}"`))
      const allowed = await requirePagePermission(principal, 'page:update', current.path, path)
      if (!allowed.ok) return allowed
      if (current.lifecycle === 'active') return ok(current)
      const now = nextVersion(current)
      const page = await pageWrites.setLifecycle({
        pageId: current.id,
        lifecycle: 'active',
        updatedAt: now,
        revision: revisionFor(current, principal, 'restored', now),
        index: true,
      })
      if (page) touchDerived()
      return page ? ok(page) : err(notFound(`Page "${path}" disappeared while it was being restored`))
    },

    async move(oldPath, newPath, principal) {
      const plan = await planMove(oldPath, newPath, principal)
      if (!plan.ok) return plan
      if (plan.value.from === plan.value.to) return await this.getByPath(oldPath)
      const moved = await carryOut(plan.value, principal)
      if (!moved.ok) return moved
      const [root] = moved.value
      return root ? ok(root.page) : err(notFound(`Page "${oldPath}" disappeared while it was being moved`))
    },

    planMove,

    async moveTree(oldPath, newPath, principal) {
      const plan = await planMove(oldPath, newPath, principal, { subtree: true })
      if (!plan.ok) return plan
      return plan.value.from === plan.value.to ? ok([]) : await carryOut(plan.value, principal)
    },

    async remove(path, principal) {
      const current = await findByPath(path)
      if (!current || current.lifecycle !== 'active') return err(notFound(`No page at "${path}"`))
      const allowed = await requirePagePermission(principal, 'page:delete', current.path, path)
      if (!allowed.ok) return allowed

      const now = nextVersion(current)
      const deleted = await pageWrites.remove({
        pageId: current.id,
        path: current.path,
        updatedAt: now,
        revision: revisionFor(current, principal, 'deleted', now),
      })
      if (deleted) touchDerived()
      return deleted ? ok({ path: deleted.path }) : err(notFound(`Page "${path}" disappeared while it was being deleted`))
    },

    async purge(path, principal, expectedUpdatedAt) {
      const target = normalizePath(path)
      const isPersonal = isPersonalSpaceKey(spaceKeyOf(target))
      const allowed = isPersonal ? await requirePagePermission(principal, 'space:manage', target) : requirePermission(principal, 'admin:access')
      if (!allowed.ok) return allowed

      const current = await findByPath(path)
      if (!current) return err(notFound(`No page at "${path}"`))
      try {
        await pageWrites.purge(current.id, current.path, expectedUpdatedAt)
      } catch (error) {
        if (error instanceof StalePageWriteError) return err(conflict(`Page "${path}" has changed, so it was not deleted.`))
        throw error
      }
      touchDerived()
      return ok({ path: current.path })
    },

    async forgetSpace(key) {
      await pageWrites.forgetSpace(key)
    },
  }
}
