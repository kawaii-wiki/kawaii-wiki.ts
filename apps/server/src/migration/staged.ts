/** What a job stores as JSON between its phases, and how its ids are made. */
import { spaceKeyOf, type Json, type PageStatus } from '@kawaii-wiki/core'
import type { ContentOriginRecord, MigrationFidelity } from '../repositories/migrations.ts'
import type { RestrictionChange } from './access.ts'
import type { MigrationIssue, SourceAsset, SourceBase, SourceCell, SourceItem, SourcePage, SourcePerson } from './adapter.ts'
import { sha256Hex } from './files.ts'

/**
 * What to do when the wiki already has something else where a page would go. `keep` leaves the wiki's,
 * `replace` takes the source's. `review` leaves it as well, and counts as open until somebody has decided.
 */
export type ConflictPolicy = 'keep' | 'replace' | 'review'

/** What an administrator said about a conflict. It holds for the version of the page that they decided about. */
export interface ConflictResolution {
  readonly take: 'source' | 'target'
  readonly version: number
  /** Where the page is a row, what its cells held then, as hashes by property id. */
  readonly cells?: Readonly<Record<string, string>>
}

/** Choices that every job has, whatever its source is. */
export interface TargetOptions {
  /** Folder for the pages, or an empty string for the top level. */
  readonly pathPrefix: string
  readonly conflicts: ConflictPolicy
  /** For pages whose source names no status. */
  readonly defaultStatus: PageStatus
  /**
   * Key of a space that only administrators can open. What only some people may
   * see in the source goes there instead of being held back.
   */
  readonly restrictedSpace?: string
  /**
   * Restrict the imported pages as the source restricts them, to the accounts and
   * groups that an administrator has connected. What cannot be said exactly is
   * held back, or goes into the restricted space.
   */
  readonly mapRestrictions?: boolean
  /**
   * Give the space of this wiki the members that the space of the source has, as far as they are
   * connected, and make it for members only. Where that cannot be done exactly, its pages are held back.
   */
  readonly mapSpacePermissions?: boolean
}

/** An earlier import whose pages and files a job updates. */
export interface ContinuedSource {
  readonly source: string
  /** Name of the job that last brought something from there, as far as it is known. */
  readonly name: string | null
  readonly importedAt: number
}

export interface JobOptions {
  readonly target: TargetOptions
  /** Set when an administrator said that the source is a newer version of an earlier one. */
  readonly continues?: ContinuedSource
  /** The fields of the adapter, without secrets. */
  readonly source: Readonly<Record<string, unknown>>
}

type Metadata = NonNullable<SourceItem['metadata']>

export type StagedPage = Omit<SourcePage, 'kind' | 'externalId' | 'title' | 'url' | 'issues' | 'history'> & {
  /** When the source wrote the version that is imported, never later than it was read. */
  readonly times?: { readonly createdAt: number; readonly updatedAt: number }
  /** How many earlier versions were read. They are in a file of their own. */
  readonly revisions?: number
  /** Where an administrator put it in the preview. */
  readonly chosenPath?: string
  /** What an administrator said about the conflict of this page. */
  readonly resolution?: ConflictResolution
  /** Its comments and versions were added to a page that was there already. */
  readonly brought?: boolean
  /** An administrator said in the preview that it is to be imported. */
  readonly includedByAdmin?: boolean
  /** A page of the job shows all of this one, which offers all of its text for that. */
  readonly includedWhole?: boolean
  /** What the job put at the path of the page. */
  readonly restrictionChange?: RestrictionChange
  /** The job has dealt with the values of its row. */
  readonly rowDone?: boolean
  /** The cells of its row that the job has dealt with. */
  readonly rowCells?: readonly string[]
  /** What the job wrote into the row, noted before it wrote it, for a rollback. */
  readonly rowChange?: RowChange
}

/** Values by property id, as cells and relations of this wiki hold them. `null`: empty. */
export type RowValues = Readonly<Record<string, Json>>

export interface RowChange {
  readonly baseId: string
  /** The page became a row. */
  readonly added: boolean
  /** Of the properties that the job writes, what they held before. */
  readonly before: RowValues
  /** And what it wrote. */
  readonly after: RowValues
  /** What earlier imports noted of the row, to note it again when this job is taken back. */
  readonly origin: ContentOriginRecord | null
}

export type StagedBase = Omit<SourceBase, 'kind' | 'externalId' | 'title' | 'url' | 'issues'> & {
  /** What the Base became, for the report: the ids by the keys of the source, and how many rows it has. */
  readonly imported?: {
    readonly properties: Readonly<Record<string, string>>
    readonly views: Readonly<Record<string, string>>
    readonly rows: number
  }
  /** The job added properties, options or views to a Base that it may not have made. */
  readonly added?: boolean
  /** Other sides of relations that the job put into Bases which it did not make. */
  readonly related?: readonly { readonly baseId: string; readonly propertyId: string }[]
}
export type StagedAsset = Pick<SourceAsset, 'filename' | 'metadata' | 'restricted' | 'pageExternalId' | 'withPage'> & {
  readonly folder: string
  readonly mime: string
  readonly includedByAdmin?: boolean
  /** The job stored it for a restricted page: that restriction is what keeps it from others. */
  readonly heldByPage?: boolean
}

/**
 * In `appliedHash` of the record of a file of which the wiki has no file of its own: that of the first file
 * with its name and content serves it. The record keeps it deleted when that file is deleted here.
 */
export const SHARED_COPY = 'copy'

/** In `previous` of a file: what was known about it before the job brought a newer version, or noted it as a copy. */
export interface NotedFile {
  readonly origin: ContentOriginRecord | null
}

/** What an updated page was before, and what was known about where it came from. */
/** In `previous` of a page that was kept by decision: the version of the source that was known before. */
export interface Acknowledged {
  readonly acknowledged: string
}

export interface PreviousPage {
  readonly version: number
  readonly page: {
    readonly title: string
    readonly description: string
    readonly content: string
    readonly icon: string
    readonly coverUrl: string
    readonly coverPosition: string
    readonly labels: readonly string[]
    readonly status: PageStatus
    readonly ownerId: string | null
    readonly reviewAt: number | null
    readonly publishAt: number | null
    readonly locale: string
    readonly navOrder: number | null
    readonly pinned: boolean
  }
  readonly origin: ContentOriginRecord | null
}

/** Where the stage phase continues. */
export type StageCheckpoint =
  /** `cursor` is null until a batch has come along. */
  | { readonly step: 'read'; readonly cursor: string | null; readonly position: number }
  /**
   * `unplace`: planning again where the connections of people and groups decide
   * the place of a page, so that the places are found anew.
   */
  | { readonly step: 'unplace' | 'place' | 'plan'; readonly after: number }

interface SourceName {
  readonly adapter: string
  readonly pathPrefix: string
}

/**
 * What an item is known by later, together with its id in the source. The names
 * of the files in an archive do not tell two archives apart, so an archive is a
 * source of its own unless an administrator says that it continues another.
 */
export const sourceOf = ({ adapter, pathPrefix, jobId, sourceId }: SourceName & { readonly jobId: string; readonly sourceId?: string }): string =>
  JSON.stringify([adapter, sourceId ? `id:${sourceId}` : `job:${jobId}`, pathPrefix])

/** Null for a source that no job can have written: a backup can be edited. */
export const readSource = (source: string): SourceName | null => {
  try {
    const parts: unknown = JSON.parse(source)
    if (!Array.isArray(parts) || parts.length !== 3) return null
    const [adapter, , pathPrefix] = parts as unknown[]
    return typeof adapter === 'string' && typeof pathPrefix === 'string' ? { adapter, pathPrefix } : null
  } catch {
    return null
  }
}

/**
 * Where an id of a person means them: the address of the site when the source
 * names one, else this source alone. Ids from different places are never taken
 * to be the same person.
 */
export const siteOf = (source: string): string => {
  const parts = parseJson<unknown[]>(source || '[]')
  return typeof parts[1] === 'string' ? parts[1] : source
}

export const identityIdOf = (source: string, key: string): string => sha256Hex(`${siteOf(source)}\n${key}`)

/** An id of the wiki that is the same every time for the same thing. */
export const stableId = (name: string): string =>
  sha256Hex(name).replace(/^(.{8})(.{4}).(.{3}).(.{3})(.{12}).*$/, '$1-$2-4$3-8$4-$5')

export const historyFileOf = (itemId: string): string => `${itemId}.history`

/** A time of the source in milliseconds. One without a zone is read as UTC, and none lies after `now`. */
export const sourceTime = (value: string | undefined, now: number): number | undefined => {
  if (!value) return undefined
  const text = /^\d{4}-\d\d-\d\d[ T]\d\d:\d\d(:\d\d(\.\d+)?)?$/.test(value) ? `${value.replace(' ', 'T')}Z` : value
  const time = Date.parse(text)
  return Number.isSafeInteger(time) && time >= 0 ? Math.min(time, now) : undefined
}

export const itemIdOf = (jobId: string, externalId: string): string => sha256Hex(`${jobId}\n${externalId}`)
export const originIdOf = (source: string, externalId: string): string => sha256Hex(`${source}\n${externalId}`)

const isPerson = (value: unknown): value is SourcePerson =>
  typeof value === 'object' && value !== null && typeof (value as SourcePerson).key === 'string'

/** The people in the cells of a row. */
export const peopleInCells = (values: Readonly<Record<string, SourceCell | null>> = {}): SourcePerson[] =>
  Object.values(values).flatMap((value) => (Array.isArray(value) ? (value as readonly unknown[]).filter(isPerson) : []))

/** What the external id of a row is known by, apart from that of its page. */
export const rowExternalId = (pageExternalId: string): string => `row:${pageExternalId}`

/** JSON with sorted keys, so that the same values always give the same text. */
export const stableJson = (value: unknown): string =>
  JSON.stringify(value, (_key, part: unknown) =>
    part && typeof part === 'object' && !Array.isArray(part)
      ? Object.fromEntries(Object.entries(part).sort(([left], [right]) => (left < right ? -1 : 1)))
      : part)

export const parseJson = <T>(value: string): T => JSON.parse(value) as T

export const metadataOf = (data: string): Metadata => parseJson<{ metadata?: Metadata }>(data).metadata ?? {}

export const fidelityOf = (issues: readonly MigrationIssue[]): MigrationFidelity =>
  issues.some(({ severity }) => severity === 'unsupported') ? 'unsupported'
    : issues.some(({ severity }) => severity === 'lossy') ? 'lossy' : 'exact'

/**
 * Whether the job has to keep this where only administrators read: the source
 * shows it to some people only, and the job has a space for that. It follows
 * from what was read and never from the state of an item, which a retry or a
 * decision changes. Only a path outside the space that an administrator gave
 * the page, or the page of a file, frees it.
 */
export const boundToSpace = (
  restrictedSpace: string | undefined, restricted: boolean | undefined,
  { chosenPath }: Pick<StagedPage, 'chosenPath'>, path: string | null,
): boolean => {
  if (!restrictedSpace || !restricted) return false
  return !(chosenPath !== undefined && chosenPath === path && spaceKeyOf(chosenPath) !== restrictedSpace)
}

/**
 * The comment that began the thread of each comment, found once for each, also
 * where replies hang on replies. A lost parent begins a thread of its own, and
 * so does the one at which a loop is noticed.
 */
export const threadRootsOf = <T>(
  comments: readonly T[], keyOf: (comment: T) => string, parentOf: (comment: T) => string | undefined,
): Map<string, T> => {
  const byKey = new Map(comments.map((comment) => [keyOf(comment), comment]))
  const roots = new Map<string, T>()
  for (const comment of comments) {
    const path = new Set<string>()
    let at = comment
    let root = roots.get(keyOf(at))
    while (!root) {
      path.add(keyOf(at))
      const parent = byKey.get(parentOf(at) ?? '')
      if (!parent) root = at
      else if (path.has(keyOf(parent))) root = parent
      else {
        at = parent
        root = roots.get(keyOf(at))
      }
    }
    for (const key of path) roots.set(key, root)
  }
  return roots
}
