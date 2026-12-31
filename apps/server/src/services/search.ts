import {
  type AppError,
  type Principal,
  type Result,
  ok,
  requirePermission,
} from '@kawaii-wiki/core'
import type { PageRecord } from '../repositories/pages.ts'
import type { AttachmentSearch } from './attachment-search.ts'
import { type BaseSearch, noRows } from './base-search.ts'
import { emptyResponse, sortHits } from './search-support.ts'
export { buildMatchQuery, containsCjk } from './search-query.ts'

/** `property`: the match is in a value that the page has as a row of a Base. */
export type SearchHitKind = 'page' | 'comment' | 'asset' | 'property'
/** `all` covers comments and file names too, `page` only what the page itself says. */
export type SearchScope = 'all' | 'uncommented' | 'title' | 'page'
export type SearchSort = 'relevance' | 'recent'
export type SearchResultType = 'page' | 'attachment'
export type SearchFileType = 'pdf' | 'docx'
export type SearchTokenizer = 'unicode61' | 'trigram'

/** The file that a hit was found in. The rest of the hit describes a page that uses it. */
export interface SearchHitAttachment {
  readonly id: string
  readonly filename: string
  readonly mime: string
  readonly url: string
}

export interface SearchHit {
  readonly path: string
  readonly title: string
  readonly icon: string
  readonly coverUrl: string
  readonly coverPosition: string
  readonly snippet: string
  readonly rank: number
  readonly kind: SearchHitKind
  readonly anchor?: string
  readonly updatedAt: number
  readonly attachment?: SearchHitAttachment
}

export interface SearchFilters {
  readonly pathPrefix?: string
  readonly label?: string
  readonly status?: string
  readonly spaceKey?: string
  readonly locale?: string
  readonly author?: string
  readonly updatedAfter?: number
  readonly updatedBefore?: number
}

export interface SearchRequest {
  readonly limit?: number
  readonly offset?: number
  readonly filters?: SearchFilters
  readonly scope?: SearchScope
  readonly sort?: SearchSort
}

/** What the search service accepts. Search indexes only know pages, so they get a `SearchRequest`. */
export interface SearchOptions extends SearchRequest {
  /** Only pages, or only attachments. Both by default. */
  readonly type?: SearchResultType
  /** Only attachments of this type. */
  readonly fileType?: SearchFileType
  /** Pages are also found by the values they have as rows of Bases, unless this is false. */
  readonly values?: boolean
}

/**
 * Authorization context for a search request.
 *
 * `readablePaths` lets every backend apply ACLs inside the query, before it
 * limits the candidates or computes totals, highlights and pages. Otherwise the
 * number of hidden matches would show in the number of visible ones. The
 * optional predicate is retained as a defence-in-depth check and for callers
 * that only have a local permission function.
 */
export type SearchAccess =
  | ((path: string) => boolean)
  | {
      readonly readablePaths: readonly string[]
      /** Who searches, for limited columns of Bases. Without them, no limited column is searched. */
      readonly reader?: Principal | null
      readonly canRead?: (path: string) => boolean
      /** Of these paths, the ones whose comments the reader may not see. */
      readonly commentsHiddenAt?: readonly string[]
      /** The reader may open attachments. Without it, none are searched. */
      readonly attachments?: boolean
    }

export const canReadNothing = (access: SearchAccess | undefined): boolean =>
  typeof access === 'object' && access.readablePaths.length === 0

/** The paths a query may match as a JSON array, or null when only the predicate decides. */
export const readablePathsJson = (access: SearchAccess | undefined): string | null =>
  typeof access === 'object' ? JSON.stringify(access.readablePaths) : null

export const canReadSearchPath = (access: SearchAccess | undefined, path: string): boolean =>
  !access || (typeof access === 'function' ? access(path) : access.canRead?.(path) ?? access.readablePaths.includes(path))

export interface SearchTokenizerHint {
  readonly kind: 'cjk-tokenizer'
  readonly tokenizer: SearchTokenizer
  readonly recommendedTokenizer: 'trigram'
  readonly message: string
}

export interface SearchShortQueryHint {
  readonly kind: 'trigram-short-query'
  readonly tokenizer: 'trigram'
  readonly terms: readonly string[]
  readonly message: string
}

export interface SearchResponse {
  readonly query: string
  readonly hits: SearchHit[]
  readonly total: number
  readonly limit: number
  readonly offset: number
  readonly hasMore: boolean
  readonly tokenizerHint?: SearchTokenizerHint
  readonly shortQueryHint?: SearchShortQueryHint
  readonly truncatedTerms?: readonly string[]
}

export interface SearchIndexStatus {
  readonly backend: 'builtin' | 'elasticsearch'
  readonly tokenizer: SearchTokenizer
  readonly configuredTokenizer: SearchTokenizer
  readonly totalPages: number
  readonly cjkPages: number
  readonly cjkPageRatio: number
  readonly indexedCharacters: number
  readonly cjkCharacters: number
  readonly cjkCharacterRatio: number
  readonly recommendedTokenizer: SearchTokenizer
  readonly needsTrigram: boolean
}

export interface SearchIndexRebuildInput {
  readonly tokenizer?: SearchTokenizer
}

/**
 * A synchronous value or a promise of one. The SQLite/FTS5 indexer resolves
 * these synchronously; async drivers (Postgres) return promises, and callers
 * simply await — awaiting a plain value is transparent.
 */
export type Awaitable<T> = T | Promise<T>

export interface SearchIndexer {
  indexPage(page: PageRecord): Awaitable<void>
  indexPageById(pageId: string): Awaitable<void>
  removePage(pageId: string): Awaitable<void>
  search(query: string, request: Required<SearchRequest>, access?: SearchAccess): Awaitable<SearchResponse>
  rebuild(tokenizer: SearchTokenizer): Awaitable<void>
  status(): Awaitable<SearchIndexStatus>
}

export interface SearchService {
  search(query: string, options?: SearchOptions, access?: SearchAccess): Promise<SearchResponse>
  search(query: string, limit?: number, filters?: SearchFilters, access?: SearchAccess): Promise<SearchResponse>
  indexStatus(principal: Principal | null): Promise<Result<SearchIndexStatus, AppError>>
  rebuildIndex(principal: Principal | null, input?: SearchIndexRebuildInput): Promise<Result<SearchIndexStatus, AppError>>
}

const DEFAULT_LIMIT = 20
const MAX_LIMIT = 100
const asLimit = (value: number | undefined): number =>
  Math.min(Math.max(Math.trunc(value ?? DEFAULT_LIMIT), 1), MAX_LIMIT)
const asOffset = (value: number | undefined): number => Math.max(Math.trunc(value ?? 0), 0)
const isScope = (value: unknown): value is SearchScope => value === 'all' || value === 'title' || value === 'page'
const isSort = (value: unknown): value is SearchSort => value === 'relevance' || value === 'recent'

const normalizeRequest = (options: SearchRequest): Required<SearchRequest> => ({
  limit: asLimit(options.limit),
  offset: asOffset(options.offset),
  filters: options.filters ?? {},
  scope: isScope(options.scope) ? options.scope : 'all',
  sort: isSort(options.sort) ? options.sort : 'relevance',
})

const mayOpenAttachments = (access: SearchAccess | undefined): boolean =>
  typeof access === 'object' && access.attachments === true

/** The same access, to all pages but these. */
const without = (access: SearchAccess, paths: ReadonlySet<string>): SearchAccess => {
  if (!paths.size) return access
  if (typeof access === 'function') return (path) => !paths.has(path) && access(path)
  return { ...access, readablePaths: access.readablePaths.filter((path) => !paths.has(path)) }
}

export const createSearchService = (indexer: SearchIndexer, attachments?: AttachmentSearch, bases?: BaseSearch): SearchService => {
  /** Hidden comments must not even show in the number of hits, so the pages with them are asked for apart. */
  const searchPages = async (query: string, request: Required<SearchRequest>, access?: SearchAccess): Promise<SearchResponse> => {
    if (typeof access !== 'object' || !access.commentsHiddenAt?.length || request.scope !== 'all') {
      return await indexer.search(query, request, access)
    }
    const hidden = new Set(access.commentsHiddenAt)
    const end = request.offset + request.limit
    const searchAmong = async (scope: SearchScope, isAmong: (path: string) => boolean): Promise<SearchResponse> =>
      await indexer.search(query, { ...request, scope, offset: 0, limit: end }, { ...access, readablePaths: access.readablePaths.filter(isAmong) })
    const [whole, uncommented] = await Promise.all([
      searchAmong('all', (path) => !hidden.has(path)),
      searchAmong('uncommented', (path) => hidden.has(path)),
    ])
    const total = whole.total + uncommented.total
    return {
      ...uncommented,
      ...whole,
      hits: sortHits([...whole.hits, ...uncommented.hits], request.sort).slice(request.offset, end),
      total,
      limit: request.limit,
      offset: request.offset,
      hasMore: end < total,
    }
  }

  const searchEverything = async (query: string, options: SearchOptions, access?: SearchAccess): Promise<SearchResponse> => {
    const request = normalizeRequest(options)
    const onlyAttachments = options.type === 'attachment' || options.fileType !== undefined
    const files = attachments && mayOpenAttachments(access) && (onlyAttachments || options.type !== 'page')
      ? await attachments.find(query, {
          filters: request.filters,
          fileType: options.fileType,
          inText: request.scope === 'all',
          inNames: onlyAttachments,
        }, (path) => canReadSearchPath(access, path))
      : []
    // Without an access to hold them to, no values are searched.
    const searchesValues = !onlyAttachments && options.values !== false && (request.scope === 'all' || request.scope === 'page')
    const rows = bases && access && searchesValues
      ? await bases.find(query, request.filters, (path) => canReadSearchPath(access, path), typeof access === 'object' ? access.reader ?? null : null)
      : noRows()
    if (!onlyAttachments && files.length === 0 && rows.hits.length === 0 && rows.ruledOut.size === 0) return await searchPages(query, request, access)

    const end = request.offset + request.limit
    // A row that was found by its values is not asked of the pages again, so that it is listed and counted once.
    const others = access ? without(access, new Set([...rows.ruledOut, ...rows.hits.map((hit) => hit.path)])) : access
    const pages = onlyAttachments
      ? emptyResponse(query, request)
      : await searchPages(query, { ...request, offset: 0, limit: end }, others)
    const shown = sortHits([...pages.hits, ...rows.hits, ...files], request.sort).slice(request.offset, end)
    // Only what is returned gets an excerpt.
    const hits = await rows.addSnippets(shown)
    const total = pages.total + rows.hits.length + files.length
    return {
      ...pages,
      hits: await attachments?.addSnippets(query, hits) ?? hits,
      total,
      limit: request.limit,
      offset: request.offset,
      hasMore: end < total,
    }
  }

  return {
    async search(query, limitOrOptions?: number | SearchOptions, filtersOrAccess?: SearchFilters | SearchAccess, maybeAccess?: SearchAccess) {
      if (typeof limitOrOptions === 'number') {
        const filters = typeof filtersOrAccess === 'function' || (filtersOrAccess && 'readablePaths' in filtersOrAccess)
          ? {}
          : filtersOrAccess ?? {}
        const access = typeof filtersOrAccess === 'function' || (filtersOrAccess && 'readablePaths' in filtersOrAccess)
          ? filtersOrAccess
          : maybeAccess
        return searchEverything(query, { limit: limitOrOptions, filters }, access)
      }
      return searchEverything(query, limitOrOptions ?? {}, filtersOrAccess as SearchAccess | undefined)
    },
    async indexStatus(principal) {
      const allowed = requirePermission(principal, 'admin:access')
      if (!allowed.ok) return allowed
      return ok(await indexer.status())
    },
    async rebuildIndex(principal, input = {}) {
      const allowed = requirePermission(principal, 'admin:access')
      if (!allowed.ok) return allowed
      const tokenizer = input.tokenizer ?? (await indexer.status()).tokenizer
      await indexer.rebuild(tokenizer)
      return ok(await indexer.status())
    },
  }
}
