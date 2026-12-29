/**
 * Finds attachments by their text and their file name.
 *
 * Access comes first: the reader's own attachments are determined before any
 * text is looked at. Hits, their order, snippets and the total depend on nothing
 * else, so they cannot tell that another file has a word. The database may still
 * need a few microseconds for each other file that has it, as in page search.
 */
import { DOCX_MIME, PDF_MIME } from '../attachments/types.ts'
import { containsWords, queryWords, wordsOf } from '../attachments/words.ts'
import type { AttachmentSearchRepository, AttachmentUse } from '../repositories/attachment-search.ts'
import { parseSearchQuery } from './search-query.ts'
import { bestTextWindow, finalScore, highlightedText } from './search-support.ts'
import type { SearchFileType, SearchFilters, SearchHit } from './search.ts'

/** More words than this do not make a search more precise, only slower. */
const MAX_TERMS = 32

const FILE_TYPES: Record<SearchFileType, string> = { pdf: PDF_MIME, docx: DOCX_MIME }

export interface AttachmentQuery {
  readonly filters: SearchFilters
  readonly fileType?: SearchFileType
  /** Where a word may be found. An attachment whose name alone matches is only a result with `inNames`. */
  readonly inText: boolean
  readonly inNames: boolean
}

export interface AttachmentSearchOptions {
  readonly urlForStorageName: (storageName: string) => string
  /** False when the administrator has switched the text of attachments off. File names stay searchable. */
  readonly searchText: boolean
}

export interface AttachmentSearch {
  /** Every match among the attachments that this reader may open, without snippets. */
  find(query: string, options: AttachmentQuery, canRead: (path: string) => boolean): Promise<SearchHit[]>
  addSnippets(query: string, hits: readonly SearchHit[]): Promise<SearchHit[]>
}

const matchesFilters = (use: AttachmentUse, filters: SearchFilters): boolean => {
  const label = filters.label?.trim()
  const author = filters.author?.trim().toLowerCase()
  const is = (wanted: string | undefined, value: string): boolean => !wanted?.trim() || wanted.trim() === value
  return use.path.startsWith(filters.pathPrefix?.trim() ?? '')
    && (!label || use.labels.includes(JSON.stringify(label)))
    && is(filters.status, use.status)
    && is(filters.spaceKey, use.spaceKey)
    && is(filters.locale, use.locale)
    && (!author || use.authorId === filters.author?.trim()
      || [use.authorName, use.authorEmail].some((value) => value?.toLowerCase().includes(author)))
    && use.updatedAt >= (filters.updatedAfter ?? -Infinity)
    && use.updatedAt <= (filters.updatedBefore ?? Infinity)
}

const isNewer = (use: AttachmentUse, other: AttachmentUse | undefined): boolean =>
  !other || use.updatedAt > other.updatedAt || (use.updatedAt === other.updatedAt && use.path < other.path)

interface Candidate {
  readonly use: AttachmentUse
  readonly name: string
  termsInText: number
  termsInName: number
}

const highlightTerms = (query: string): string[] => {
  const { positive, phrases } = parseSearchQuery(query.normalize('NFKC'))
  return [...phrases, ...positive]
}

export const createAttachmentSearch = (
  repository: AttachmentSearchRepository,
  { urlForStorageName, searchText }: AttachmentSearchOptions,
): AttachmentSearch => {
  /** One entry per attachment, with the newest of the reader's pages that use it. */
  const candidatesFor = async ({ filters, fileType }: AttachmentQuery, canRead: (path: string) => boolean): Promise<Candidate[]> => {
    const uses = new Map<string, AttachmentUse>()
    for (const use of await repository.listUses()) {
      if (fileType && use.mime !== FILE_TYPES[fileType]) continue
      if (!canRead(use.path) || !matchesFilters(use, filters)) continue
      if (isNewer(use, uses.get(use.assetId))) uses.set(use.assetId, use)
    }
    return [...uses.values()].map((use) => ({ use, name: wordsOf(use.filename), termsInText: 0, termsInName: 0 }))
  }

  const withTerm = async (words: readonly string[], candidates: readonly Candidate[]): Promise<Set<string>> =>
    new Set(await repository.containing(words, candidates.map(({ use }) => use.assetId)))

  const toHit = ({ use, termsInText, termsInName }: Candidate, query: string, now: number): SearchHit => ({
    path: use.path,
    title: use.title,
    icon: use.icon,
    coverUrl: use.coverUrl,
    coverPosition: use.coverPosition,
    snippet: '',
    rank: finalScore({ title: use.filename, rank: -10 * termsInName - termsInText, updatedAt: use.updatedAt }, query, now),
    kind: 'asset',
    anchor: 'attachments',
    updatedAt: use.updatedAt,
    attachment: { id: use.assetId, filename: use.filename, mime: use.mime, url: urlForStorageName(use.storageName) },
  })

  return {
    async find(query, options, canRead) {
      const { positive, phrases, negative } = parseSearchQuery(query)
      const wanted = [...positive, ...phrases].slice(0, MAX_TERMS).map(queryWords).filter((words) => words.length)
      const unwanted = negative.slice(0, MAX_TERMS).map(queryWords).filter((words) => words.length)
      const inTextAllowed = options.inText && searchText
      if (!wanted.length || !(inTextAllowed || options.inNames)) return []

      let candidates = await candidatesFor(options, canRead)
      for (const words of wanted) {
        const inText = inTextAllowed ? await withTerm(words, candidates) : new Set<string>()
        candidates = candidates.filter((candidate) => {
          const inName = containsWords(candidate.name, words)
          if (inName) candidate.termsInName += 1
          if (inText.has(candidate.use.assetId)) candidate.termsInText += 1
          return inName || inText.has(candidate.use.assetId)
        })
      }
      if (!options.inNames) candidates = candidates.filter(({ termsInText }) => termsInText > 0)
      for (const words of unwanted) {
        const inText = inTextAllowed ? await withTerm(words, candidates) : new Set<string>()
        candidates = candidates.filter(({ use, name }) => !inText.has(use.assetId) && !containsWords(name, words))
      }
      const now = Date.now()
      return candidates.map((candidate) => toHit(candidate, query, now))
    },

    async addSnippets(query, hits) {
      const ids = hits.flatMap(({ attachment }) => attachment ? [attachment.id] : [])
      if (!ids.length) return [...hits]
      const terms = highlightTerms(query)
      const excerpts = searchText ? await repository.excerpts(ids, terms[0] ?? '') : new Map<string, string>()
      return hits.map((hit) => {
        if (!hit.attachment) return hit
        const excerpt = excerpts.get(hit.attachment.id)
        return { ...hit, snippet: excerpt ? bestTextWindow(excerpt, terms) : highlightedText(hit.attachment.filename, terms) }
      })
    },
  }
}
