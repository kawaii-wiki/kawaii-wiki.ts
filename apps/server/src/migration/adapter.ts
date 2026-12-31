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
  /** Databases that become Bases. Their rows are counted as pages. */
  readonly bases?: number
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

/** What a space of the source lets one person or group do, as far as this wiki can say the same. */
export interface SourceGrant extends SourcePrincipal {
  readonly role: 'viewer' | 'editor' | 'full'
  /** They can change something there, and not all that an editor can here, so they only view. */
  readonly partial?: boolean
}

/** Whom a space of the source lets in. */
export interface SourceSpaceRights {
  /** The people and groups that are let view the space. */
  readonly grants: readonly SourceGrant[]
  /** Others who are let view it, and whom a space here cannot name. */
  readonly others?: ReadonlyArray<'anonymous' | 'signed-in' | 'unnamed'>
}

/** The space of the source that a page is in. */
export interface SourceSpaceRef {
  readonly key: string
  /** What the source calls it, for a space that an import makes. */
  readonly name?: string
  /** The external id of its home page, when it has one. */
  readonly home?: string
  /** On the home page, when the source says who is let in. */
  readonly rights?: SourceSpaceRights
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
  /** Who views the whole space, on its home page and only for the report: what is carried over is in `space.rights`. */
  readonly spaceReaders?: readonly SourcePrincipal[]
  readonly space?: SourceSpaceRef
  /**
   * The page is a row of a Base of this source. The values go into cells of the
   * Base, which are read by those who may read the page: never put in `content`
   * what only they should see.
   */
  readonly row?: SourceRow
}

/**
 * A value of a cell. The type of its property says which of these it is: a text,
 * a number, yes or no, a date, the key of an option, the keys of options, the
 * `externalId`s of the pages of a relation or of the files of a file property, or
 * people. A formula or rollup that this wiki cannot work out takes the text that
 * the source showed, only where everybody may read what it was computed from.
 */
export type SourceCell =
  | string
  | number
  | boolean
  | { readonly start: string; readonly end?: string; readonly timeZone?: string }
  | readonly string[]
  | readonly SourcePerson[]

export interface SourceRow {
  /** `externalId` of the Base. */
  readonly base: string
  /** By the key of the property. `null`: empty in the source. A property that could not be read is left out. */
  readonly values: Readonly<Record<string, SourceCell | null>>
}

export interface SourceOption {
  readonly key: string
  readonly name: string
  /** A color of this wiki, when it has a like one. */
  readonly color?: string
  /** For a status: `todo`, `doing` or `done`. */
  readonly group?: string
}

export interface SourceProperty {
  /** Stays the same for the same property of the Base in the source. */
  readonly key: string
  readonly name: string
  /** A property type of this wiki. */
  readonly type: string
  readonly options?: readonly SourceOption[]
  /** The options are values of rows, so each comes only with a row that has it. */
  readonly optionsFromRows?: boolean
  readonly numberFormat?: string
  readonly currency?: string
  /**
   * `base` is the `externalId` of the other Base, `inverse` the key of the
   * property that shows the same links there.
   */
  readonly relation?: { readonly base: string; readonly inverse?: string; readonly sourceId?: string }
  /**
   * For a formula or rollup: the rows carry the text that the source showed,
   * for a column in its place when it cannot be made here.
   */
  readonly values?: boolean
  /**
   * Written as formulas of this wiki are, with the names of the properties in
   * `prop()`. Left out when it cannot be said so; `source` is what the source has.
   */
  readonly formula?: { readonly expression?: string; readonly source: string }
  /** `relation` and `target` are property keys, `target` also `title`. Left out what has no counterpart. */
  readonly rollup?: { readonly relation: string; readonly target: string; readonly function?: string; readonly source: string }
}

export interface SourceView {
  readonly key: string
  readonly name: string
  /** A view type of this wiki. */
  readonly type: string
  /**
   * The settings of a view of this wiki, naming properties by their keys,
   * options by their keys, people by theirs and pages by their `externalId`.
   * `title` names the title of the page.
   */
  readonly config: Readonly<Record<string, unknown>>
  /** Why the view is not all that it was. */
  readonly lost?: readonly string[]
}

/** What this wiki has no counterpart for, kept as the source describes it. */
export interface SourceOpaque {
  readonly kind: 'property' | 'view'
  readonly key: string
  readonly name: string
  readonly type: string
  readonly config?: string
}

/** A database. It becomes a Base on the page named. */
export interface SourceBase extends SourceItem {
  readonly kind: 'base'
  /** `externalId` of the page of this source that holds the Base. */
  readonly pageExternalId: string
  readonly properties: readonly SourceProperty[]
  readonly views?: readonly SourceView[]
  readonly opaque?: readonly SourceOpaque[]
  /** How many rows the source has, to check against what is imported. */
  readonly rows?: number
  /** How many templates the source has; they are not imported. */
  readonly templates?: number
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
  /** The file is part of that page: it is not written when the page is left as it is here. */
  readonly withPage?: boolean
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

export type MigrationItem = SourcePage | SourceAsset | SourceBase | SourceUnsupported | SourceUnreadable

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
