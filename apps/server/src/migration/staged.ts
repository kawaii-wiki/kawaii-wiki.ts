/** What a job stores as JSON between its phases, and how its ids are made. */
import type { PageStatus } from '@kawaii-wiki/core'
import type { ContentOriginRecord, MigrationFidelity } from '../repositories/migrations.ts'
import type { MigrationIssue, SourceAsset, SourceItem, SourcePage } from './adapter.ts'
import { sha256Hex } from './files.ts'

/** What to do when the wiki already has something else where a page would go. */
export type ConflictPolicy = 'keep' | 'replace'

/** Choices that every job has, whatever its source is. */
export interface TargetOptions {
  /** Folder for the pages, or an empty string for the top level. */
  readonly pathPrefix: string
  readonly conflicts: ConflictPolicy
  /** For pages whose source names no status. */
  readonly defaultStatus: PageStatus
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

export type StagedPage = Omit<SourcePage, 'kind' | 'externalId' | 'title' | 'url' | 'issues' | 'restricted'>
export type StagedAsset = Pick<SourceAsset, 'filename' | 'metadata'> & { readonly folder: string; readonly mime: string }

/** What an updated page was before, and what was known about where it came from. */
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
  | { readonly step: 'read'; readonly cursor: string; readonly position: number }
  | { readonly step: 'place' | 'plan'; readonly after: number }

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

export const itemIdOf = (jobId: string, externalId: string): string => sha256Hex(`${jobId}\n${externalId}`)
export const originIdOf = (source: string, externalId: string): string => sha256Hex(`${source}\n${externalId}`)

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
