/**
 * The contract between a source of pages (an adapter) and the platform that
 * imports them. An adapter only reads: it says what the source contains and
 * hands over pages and files. Everything else is the work of the platform:
 * uploads, credentials, staging, conflicts, links, writing, retries, reports
 * and rollback. `docs/MIGRATION.md` explains how to write an adapter.
 */
import type { AppError, CommentAnchor, PageStatus, Result } from '@kawaii-wiki/core'
import type { MigrationArchive } from './archive.ts'
import type { MigrationHttp } from './source-http.ts'

/** What happened to a detail of a page: nothing to worry about, simplified, or left out. */
export type MigrationSeverity = 'info' | 'lossy' | 'unsupported'

export interface MigrationIssue {
  readonly severity: MigrationSeverity
  /** Short and stable, such as `macro-dropped`. The web client translates the codes it knows. */
  readonly code: string
  /** In English, for the report. */
  readonly message: string
  /** Where in the source, such as a heading or a line. */
  readonly position?: string
}

export interface MigrationFinding {
  /** A `blocker` keeps the job from going on, for example a missing permission. */
  readonly severity: 'info' | 'warning' | 'blocker'
  readonly code: string
  readonly message: string
  /** How many things in the source it is about. */
  readonly count?: number
}

/** What the source contains, before anything is read from it. */
export interface MigrationInventory {
  /**
   * Names the source, such as its address and space. Two jobs with the same
   * name and folder update the same pages. Leave it out when the source does not
   * say where it comes from: then an administrator chooses the import that it is
   * a newer version of, and without that choice it counts as another source.
   */
  readonly sourceId?: string
  /** Version of the other system or of its export format. */
  readonly sourceVersion?: string
  readonly pages: number
  readonly assets: number
  /** Things that will not come, such as comments or whiteboards. */
  readonly unsupported: number
  /** Size of all files to import, if the source tells it. */
  readonly bytes: number
  readonly findings: readonly MigrationFinding[]
}

export interface SourceItem {
  /** Stays the same for the same thing in every export of the source, and is unique in it. */
  readonly externalId: string
  readonly title: string
  /** Address in the source. */
  readonly url?: string
  readonly issues?: readonly MigrationIssue[]
  /** Authors, dates and the like in the source. Kept with the origin of the page and shown in the report. */
  readonly metadata?: Readonly<Record<string, string | number | boolean | null>>
  /**
   * The source shows this to some people only. It is not imported until an
   * administrator says so for this item.
   */
  readonly restricted?: boolean
}

/**
 * A person as the source knows them. The platform never matches them to an
 * account of this wiki by itself: only an administrator does.
 */
export interface SourcePerson {
  /**
   * Stays the same for the same person in the source, such as an account id.
   * Empty when the source only gives a name: then it is shown, and nobody can
   * say which account it is.
   */
  readonly key: string
  /** As the source shows it, when it says. */
  readonly name?: string
  readonly deactivated?: boolean
}

/**
 * Somebody whom a permission of the source names. They count here only once an
 * administrator has connected them to an account or a group of this wiki.
 */
export interface SourcePrincipal {
  readonly kind: 'user' | 'group'
  /** The account id of a person, as in `SourcePerson`; the id of a group, or else its name. */
  readonly key: string
  readonly name?: string
  readonly deactivated?: boolean
}

/** What one page or folder of the source restricts. */
export interface SourceRestriction {
  /** The item of this source that has it, when it is a page. */
  readonly externalId?: string
  /** Only these view it and what is below it. Left out: not limited. */
  readonly view?: readonly SourcePrincipal[]
  /** Only these change it. It counts for that item alone. */
  readonly edit?: readonly SourcePrincipal[]
}

/** Who wrote a page and when, as far as the source says. Dates are ISO 8601. */
export interface SourceProvenance {
  readonly createdAt?: string
  readonly updatedAt?: string
  readonly version?: number
  readonly author?: SourcePerson
  /** Who made the version that is imported. */
  readonly editor?: SourcePerson
  readonly owner?: SourcePerson
}

/** An earlier version of a page. */
export interface SourceRevision {
  readonly version: number
  readonly title: string
  /** Markdown, with references like the content of the page. */
  readonly content: string
  readonly author?: SourcePerson
  readonly createdAt?: string
}

export interface SourceComment {
  /** Unique among the comments of the source. */
  readonly key: string
  /** The comment that this one answers. */
  readonly parentKey?: string
  readonly author?: SourcePerson
  readonly createdAt?: string
  readonly updatedAt?: string
  readonly resolved?: boolean
  /** Text of a comment of this wiki. Links to other things in the source are written with `migrationReference`. */
  readonly body: string
  /** The words that the comment is about, as the source has them. It is matched against the page when it is written. */
  readonly anchor?: CommentAnchor
  /** The source marks the words of the anchor in the page as it is now. */
  readonly marked?: boolean
}

export interface SourcePage extends SourceItem {
  readonly kind: 'page'
  /** Path below the folder that the administrator chose. The platform makes it valid and unique. */
  readonly path: string
  /**
   * The page of this source that this one stands below, and the rest of `path`
   * after it. The page stays below it also when it gets another path.
   */
  readonly parent?: { readonly externalId: string; readonly rest: string }
  /** Left out: the page counts as written by the import. */
  readonly provenance?: SourceProvenance
  readonly history?: readonly SourceRevision[]
  readonly comments?: readonly SourceComment[]
  /** Markdown. Links to other things in the source are written with `migrationReference`. */
  readonly content: string
  readonly description?: string
  readonly icon?: string
  /** An http(s) address or a `migrationReference`. */
  readonly coverUrl?: string
  readonly coverPosition?: string
  readonly labels?: readonly string[]
  /** Left out: what the administrator chose for this job. */
  readonly status?: PageStatus
  readonly reviewAt?: number | null
  readonly publishAt?: number | null
  readonly locale?: string | null
  readonly navOrder?: number | null
  readonly pinned?: boolean
  /** Reviews from an export of this wiki. */
  readonly reviews?: readonly unknown[]
  /**
   * Every restriction that holds for this page, those from above first and its
   * own last. Left out when one of them cannot be known: then nothing is
   * mapped, and `restricted` decides alone. Empty when nothing is restricted.
   */
  readonly restrictions?: readonly SourceRestriction[]
  /** Who views the whole space, on its home page and only for the report: space permissions are not carried over. */
  readonly spaceReaders?: readonly SourcePrincipal[]
}

export interface SourceAsset extends SourceItem {
  readonly kind: 'asset'
  readonly filename: string
  readonly folder?: string
  /** Left out: found out from the name and the content. */
  readonly mime?: string
  /** What the source says about the content, to check what arrives against. */
  readonly expectedSize?: number
  /** `externalId` of the page that holds the file in the source. It decides who may see the file. */
  readonly pageExternalId?: string
  /**
   * Called once, right after the batch was received, so that addresses that
   * expire still work. Throws `MigrationSourceError` for a file that is larger
   * than `maxBytes`.
   */
  load(maxBytes: number): Promise<Uint8Array>
}

/** Something that this wiki has no place for. It appears in the report. */
export interface SourceUnsupported extends SourceItem {
  readonly kind: 'unsupported'
  readonly code: string
  readonly message: string
}

/** Something that could not be read, while the rest of the source can. */
export interface SourceUnreadable extends SourceItem {
  readonly kind: 'unreadable'
  readonly of: 'page' | 'asset'
  readonly code: string
  readonly message: string
}

export type MigrationItem = SourcePage | SourceAsset | SourceUnsupported | SourceUnreadable

export interface MigrationBatch {
  /** Parents before children. A few dozen at a time, so that little is lost when the server stops. */
  readonly items: readonly MigrationItem[]
  /** `read` continues after these items when it is called with this cursor, also in another process. */
  readonly cursor: string
}

/** How well something in the source survives the import. */
export interface MigrationCapability {
  /** Short and stable, such as `tables`. The web client translates the names it knows. */
  readonly feature: string
  readonly support: 'full' | 'partial' | 'none'
}

/** A value that the administrator enters for a job. */
export interface MigrationField {
  readonly name: string
  /** A `secret` is encrypted, reaches the adapter as `context.secrets`, and is in no other place. */
  readonly kind: 'text' | 'url' | 'choice' | 'flag' | 'secret'
  readonly required?: boolean
  /** For a `choice`. The first one is the default. */
  readonly choices?: readonly string[]
}

export interface MigrationLimits {
  /** Pages, files and other things in one job. */
  readonly items: number
  /** Text of one page. */
  readonly pageBytes: number
  /** One file. */
  readonly assetBytes: number
}

interface ReadContext<Options> {
  readonly options: Options
  readonly limits: MigrationLimits
  /** Aborts when the job is cancelled, the server stops, or another process has taken over. */
  readonly signal: AbortSignal
  /**
   * Runs a script of ours in a process of its own, with limited time and memory
   * and without environment, for parsers that get untrusted binary files. Gives
   * back what the script wrote to its standard output.
   */
  isolated(script: string, input: Uint8Array, args?: readonly string[]): Promise<string>
}

export interface ArchiveContext<Options> extends ReadContext<Options> {
  readonly archive: MigrationArchive
}

export interface ConnectionContext<Options> extends ReadContext<Options> {
  /** The only way to the source: reads, never writes, and keeps to the rate limit. */
  readonly http: MigrationHttp
  readonly secrets: Readonly<Record<string, string>>
}

interface AdapterBase<Options, Context> {
  /** Lower case, with hyphens. It is stored with every job. */
  readonly id: string
  /** Raise it when the same source gives another result. */
  readonly version: number
  readonly fields: readonly MigrationField[]
  readonly capabilities: readonly MigrationCapability[]
  /** Checks what the administrator entered in `fields`, without the secrets. */
  parseOptions(values: Readonly<Record<string, unknown>>): Result<Options, AppError>
  /** Looks at the source without changing it. Throws `MigrationSourceError` when it cannot be read at all. */
  preflight(context: Context): Promise<MigrationInventory>
  /** The same source always gives the same items in the same order. `cursor` is null at the start. */
  read(context: Context, cursor: string | null): AsyncIterable<MigrationBatch>
}

/** Reads a ZIP archive that an administrator uploads. */
export interface ArchiveAdapter<Options = unknown> extends AdapterBase<Options, ArchiveContext<Options>> {
  readonly input: 'archive'
}

/** Reads from another system over HTTP. */
export interface ConnectionAdapter<Options = unknown> extends AdapterBase<Options, ConnectionContext<Options>> {
  readonly input: 'connection'
  /** The most that the other system takes. The operator's limit holds where it is lower. */
  readonly requestsPerSecond?: number
}

export type MigrationAdapter = ArchiveAdapter | ConnectionAdapter
