import type {
  CONTENT_ORIGIN_KINDS,
  MIGRATION_FIDELITIES,
  MIGRATION_ITEM_ACTIONS,
  MIGRATION_ITEM_KINDS,
  MIGRATION_ITEM_STATES,
  MIGRATION_LOG_LEVELS,
  MIGRATION_OUTCOMES,
  MIGRATION_PHASES,
  MIGRATION_STATUSES,
} from '../db/schema-enums.ts'

/**
 * - `source`: the archive is being uploaded, or the connection was entered
 * - `preflight`: what is in the source, and may it be imported
 * - `stage`: read the source into the staging space and plan the changes; the wiki stays as it is
 * - `apply`: write the pages and files
 * - `rollback`: take back what `apply` wrote
 */
export type MigrationPhase = (typeof MIGRATION_PHASES)[number]
export type MigrationStatus = (typeof MIGRATION_STATUSES)[number]
/**
 * - `complete`: everything in the source is in the wiki, unchanged in meaning
 * - `lossy`: everything came, but something was simplified or has no place here
 * - `partial`: something that should have come did not
 */
export type MigrationOutcome = (typeof MIGRATION_OUTCOMES)[number]
export type MigrationItemKind = (typeof MIGRATION_ITEM_KINDS)[number]
/**
 * - `staged`: read, not in the wiki yet
 * - `writing`: this process, or one that has died, is writing it
 * - `written`: in the wiki, but what follows from it (audit, webhooks) may be missing
 * - `applied`: in the wiki
 * - `skipped`: deliberately not written, `reason` says why
 * - `failed`: could not be read or written
 * - `withdrawing`, `withdrawn`: being taken back, taken back
 * - `kept`: left in the wiki by a rollback, `reason` says why
 */
export type MigrationItemState = (typeof MIGRATION_ITEM_STATES)[number]
export type MigrationItemAction = (typeof MIGRATION_ITEM_ACTIONS)[number]
export type MigrationFidelity = (typeof MIGRATION_FIDELITIES)[number]
export type MigrationLogLevel = (typeof MIGRATION_LOG_LEVELS)[number]
export type ContentOriginKind = (typeof CONTENT_ORIGIN_KINDS)[number]

export interface MigrationJobRecord {
  readonly id: string
  readonly adapter: string
  readonly adapterVersion: number
  readonly name: string
  /** JSON. Never contains credentials. */
  readonly options: string
  readonly phase: MigrationPhase
  readonly status: MigrationStatus
  readonly outcome: MigrationOutcome | null
  /** Where the files of this job are stored. Unguessable, and only ever used by the server. */
  readonly sourceKey: string
  readonly sourceSize: number
  /** JSON: SHA-256 of every uploaded part, in order. */
  readonly sourceParts: string
  readonly sourceHash: string | null
  /** Names what was imported from where to where, so that a later import finds the same things again. */
  readonly source: string | null
  /** The same for two jobs that would do the same: source, options and version of the adapter. */
  readonly fingerprint: string | null
  /** JSON: what the preflight found. */
  readonly inventory: string | null
  /** JSON: where the running phase continues. */
  readonly checkpoint: string | null
  /** Encrypted. */
  readonly credentials: string | null
  /** Why the job has failed. */
  readonly reason: string | null
  readonly message: string | null
  readonly cancelRequested: boolean
  /** Attempts since the job last got further. */
  readonly attempts: number
  readonly nextAttemptAt: number
  readonly claimId: string | null
  /** Whose permissions the job uses: the person who started the current phase. */
  readonly actorId: string | null
  readonly createdBy: string | null
  readonly createdAt: number
  readonly updatedAt: number
  readonly finishedAt: number | null
  /** The staged content and the source were deleted; only the report is left. */
  readonly cleanedAt: number | null
}

export interface MigrationItemSummary {
  readonly id: string
  readonly jobId: string
  readonly position: number
  readonly kind: MigrationItemKind
  readonly externalId: string
  readonly title: string
  readonly url: string | null
  /** The id that the page or file gets, chosen before it is written. */
  readonly targetId: string
  /** The path of a page, the storage name of a file. */
  readonly targetPath: string | null
  readonly sourceHash: string
  readonly size: number
  /** JSON */
  readonly issues: string
  readonly issueCount: number
  readonly fidelity: MigrationFidelity
  readonly included: boolean
  readonly action: MigrationItemAction
  readonly state: MigrationItemState
  readonly reason: string | null
  readonly message: string | null
  readonly retryable: boolean
  readonly updatedAt: number
}

export interface MigrationItemRecord extends MigrationItemSummary {
  /** JSON: the content to write. */
  readonly data: string
  /** JSON: what an updated page was before, for a rollback. */
  readonly previous: string | null
}

export interface MigrationLogRecord {
  readonly id: number
  readonly jobId: string
  readonly level: MigrationLogLevel
  readonly code: string
  readonly message: string
  readonly createdAt: number
}

/** Where a page or a file came from. Later imports from the same source use it to update instead of adding. */
export interface ContentOriginRecord {
  readonly id: string
  readonly source: string
  readonly externalId: string
  readonly kind: ContentOriginKind
  readonly targetId: string
  /** `updatedAt` of the page right after the import. Another value means that people changed the page. */
  readonly targetVersion: number
  readonly sourceHash: string
  /** Hash of what was written, with all links resolved. */
  readonly appliedHash: string
  readonly url: string | null
  /** JSON: authors and dates in the source. */
  readonly metadata: string
  readonly jobId: string | null
  readonly importedAt: number
}

/** What one source has brought and is still known, by kind. */
export interface ContentSourceCount {
  readonly source: string
  readonly kind: ContentOriginKind
  /** Pages or files: what several records name counts once. */
  readonly items: number
  /** When the last of them came. */
  readonly importedAt: number
}

/** A job is only changed while it still looks like this. */
export type MigrationJobGuard = Partial<Pick<MigrationJobRecord, 'phase' | 'status' | 'claimId' | 'sourceSize'>>
export type MigrationJobChanges = Partial<Omit<MigrationJobRecord, 'id'>>
export type MigrationItemChanges = Partial<Omit<MigrationItemRecord, 'id' | 'jobId' | 'position' | 'kind' | 'externalId'>>

export interface MigrationItemFilter {
  readonly states?: readonly MigrationItemState[]
  readonly kind?: MigrationItemKind
  readonly action?: MigrationItemAction
  readonly sourceHash?: string
  /** Only items with a remark. */
  readonly withIssues?: boolean
  readonly reason?: string
  /** Any of these reasons. */
  readonly reasons?: readonly string[]
  readonly targetPath?: string
}

export interface MigrationItemPage {
  /** Only items after this position. */
  readonly after?: number
  readonly offset?: number
  readonly limit: number
}

export interface MigrationItemCount {
  readonly kind: MigrationItemKind
  readonly state: MigrationItemState
  readonly action: MigrationItemAction
  readonly fidelity: MigrationFidelity
  readonly reason: string | null
  readonly retryable: boolean
  readonly items: number
  readonly bytes: number
}

/** What people have added to a page without changing its text. */
export type PageUse = 'comment' | 'review' | 'share' | 'redirect' | 'base'

/**
 * Migration jobs. Several server processes share the work, so a process claims
 * a job, and every write that names a `claimId` does nothing once another
 * process has taken over.
 */
export interface MigrationRepository {
  insertJob(job: MigrationJobRecord): Promise<void>
  findJob(id: string): Promise<MigrationJobRecord | undefined>
  /** Newest first. */
  listJobs(limit: number, offset: number): Promise<MigrationJobRecord[]>
  countJobs(): Promise<number>
  /** Jobs that would do the same as this one. */
  listByFingerprint(fingerprint: string): Promise<MigrationJobRecord[]>
  /** Returns false, and changes nothing, when the job no longer looks as `guard` says. */
  changeJob(id: string, guard: MigrationJobGuard, changes: MigrationJobChanges): Promise<boolean>
  /** Active jobs that no process is working on, those that have waited longest first. */
  listDue(now: number, limit: number): Promise<MigrationJobRecord[]>
  /** After `leaseUntil` another process may take over. */
  claim(id: string, claimId: string, now: number, leaseUntil: number): Promise<boolean>
  /** Jobs that nobody has touched since `before` and whose files are still there. */
  listIdle(before: number, limit: number): Promise<MigrationJobRecord[]>
  /** The job with its items and its log. What it wrote to the wiki stays. */
  removeJob(id: string): Promise<void>

  /** Add items and move the checkpoint, or do neither. An item that is already there stays as it is. */
  addItems(jobId: string, claimId: string, items: readonly MigrationItemRecord[], changes: MigrationJobChanges): Promise<boolean>
  changeItem(jobId: string, claimId: string, itemId: string, changes: MigrationItemChanges): Promise<boolean>
  /** A person changes the plan. Only while the job waits for them after staging. */
  decideItem(jobId: string, itemId: string, changes: MigrationItemChanges): Promise<boolean>
  /** Put items that could not be written back to `staged`, if another attempt can help. Returns how many. */
  retryItems(jobId: string, now: number): Promise<number>
  /** Forget the staged content, keep what the report needs. */
  clearItems(jobId: string): Promise<void>
  /** Forget the items from `position` on, before the source is read again from there. */
  removeItems(jobId: string, claimId: string, position?: number): Promise<boolean>
  findItem(id: string): Promise<MigrationItemRecord | undefined>
  findItems(ids: readonly string[]): Promise<MigrationItemSummary[]>
  /** Whether another page of this job goes to the path already. */
  isPathTaken(jobId: string, path: string, exceptItemId: string): Promise<boolean>
  /** In the order of the source. */
  listItems(jobId: string, filter: MigrationItemFilter, page: MigrationItemPage): Promise<MigrationItemSummary[]>
  countItems(jobId: string): Promise<MigrationItemCount[]>

  addLog(entry: Omit<MigrationLogRecord, 'id'>): Promise<void>
  /** Oldest first. */
  listLog(jobId: string, afterId: number, limit: number): Promise<MigrationLogRecord[]>

  /** What people have added to a page, also when its text is as it was imported. */
  usesOfPage(pageId: string, path: string): Promise<PageUse[]>
  /**
   * Whether something names a file by its id that does not count as using it:
   * the cover of a page, a comment, a template, or a page in the trash.
   */
  isFileMentioned(assetId: string): Promise<boolean>
}

export interface ContentOriginRepository {
  find(ids: readonly string[]): Promise<ContentOriginRecord[]>
  listByTargets(targetIds: readonly string[]): Promise<ContentOriginRecord[]>
  listSources(): Promise<ContentSourceCount[]>
  listBySource(source: string, kind: ContentOriginKind): Promise<ContentOriginRecord[]>
  save(record: ContentOriginRecord): Promise<void>
  remove(id: string): Promise<void>
}
