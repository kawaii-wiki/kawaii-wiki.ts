/** What the administration sees of a job. Credentials and the place of the files are not in here. */
import type {
  MigrationFidelity,
  MigrationItemAction,
  MigrationItemCount,
  MigrationItemKind,
  MigrationItemState,
  MigrationItemSummary,
  MigrationJobRecord,
  MigrationLogLevel,
  MigrationOutcome,
  MigrationPhase,
  MigrationStatus,
} from '../repositories/migrations.ts'
import type { MigrationAdapter, MigrationCapability, MigrationField, MigrationInventory, MigrationIssue } from './adapter.ts'
import { sha256Hex, SOURCE_PART_BYTES } from './files.ts'
import { parseJson, type JobOptions, type TargetOptions } from './staged.ts'
import { remainingIn, resultOf, summarize, type MigrationResult, type MigrationSummary } from './summary.ts'

export interface MigrationAdapterView {
  readonly id: string
  readonly version: number
  readonly input: 'archive' | 'connection'
  readonly fields: readonly MigrationField[]
  readonly capabilities: readonly MigrationCapability[]
}

/** What earlier imports have brought from one source. */
export interface MigrationImportedView {
  /** To pass as `continues` when a job has a newer version of the source. */
  readonly id: string
  readonly adapter: string
  /** Name of the job that last brought something, or null when that job is gone. */
  readonly name: string | null
  /** The folder of that import. */
  readonly pathPrefix: string
  /** What else that job was told, so that a job that continues it can start from the same. Absent when the job is gone. */
  readonly settings?: Omit<TargetOptions, 'pathPrefix'>
  /** That job was told that everyone who can read where the pages go may see them. */
  readonly allPagesOpen?: boolean
  readonly pages: number
  readonly assets: number
  readonly importedAt: number
}

/** What a person can do with a job right now. */
export type MigrationJobAction = 'upload' | 'check' | 'prepare' | 'apply' | 'cancel' | 'resume' | 'roll-back' | 'delete'

export interface MigrationJobView {
  readonly id: string
  readonly adapter: string
  readonly adapterVersion: number
  readonly name: string
  readonly phase: MigrationPhase
  readonly status: MigrationStatus
  readonly outcome: MigrationOutcome | null
  readonly actions: readonly MigrationJobAction[]
  readonly reason: string | null
  readonly message: string | null
  /** Someone asked for the job to stop, and it is about to. */
  readonly cancelling: boolean
  /** When a job that waits for its source tries again. */
  readonly retryAt: number | null
  readonly createdAt: number
  readonly updatedAt: number
  readonly finishedAt: number | null
  /** Its content was deleted, so it can no longer be applied or rolled back. */
  readonly cleanedAt: number | null
}

export interface MigrationJobDetails extends MigrationJobView {
  readonly target: TargetOptions
  readonly options: Readonly<Record<string, unknown>>
  /** The earlier import that this job has a newer version of. */
  readonly continues: Pick<MigrationImportedView, 'name' | 'importedAt'> | null
  /** What a newer job passes as `continues` to bring a newer version of what this one brought. */
  readonly importedId: string | null
  readonly sourceSize: number
  readonly sourceHash: string | null
  /** Send the source in parts of this size. */
  readonly partSize: number
  readonly inventory: MigrationInventory | null
  readonly summary: MigrationSummary | null
  /** Items that the running phase still has to write or take back. */
  readonly remaining: number
  /** Items that another attempt could write. */
  readonly retryable: number
  /** The latest job after this one that wrote a newer version of the same source. */
  readonly newer: { readonly id: string; readonly name: string; readonly createdAt: number } | null
  /** Earlier jobs that applied the same source with the same options. */
  readonly sameAs: ReadonlyArray<{ readonly id: string; readonly name: string; readonly finishedAt: number | null }>
}

export interface MigrationItemView {
  readonly id: string
  readonly kind: MigrationItemKind
  readonly externalId: string
  readonly title: string
  readonly url: string | null
  /** Path of a page, or of the page that a Base is on. */
  readonly path: string | null
  readonly size: number
  readonly included: boolean
  readonly action: MigrationItemAction
  readonly state: MigrationItemState
  /** `action`, `state` and `reason` in one word, as in the numbers of the job. */
  readonly result: MigrationResult | 'unsupported'
  readonly fidelity: MigrationFidelity
  readonly reason: string | null
  readonly message: string | null
  readonly retryable: boolean
  readonly issues: readonly MigrationIssue[]
}

export interface MigrationLogView {
  readonly id: number
  readonly level: MigrationLogLevel
  readonly code: string
  readonly message: string
  readonly createdAt: number
}

export const adapterView = ({ id, version, input, fields, capabilities }: MigrationAdapter): MigrationAdapterView =>
  ({ id, version, input, fields, capabilities })

const blocked = (job: MigrationJobRecord): boolean =>
  parseJson<MigrationInventory>(job.inventory ?? '{"findings":[]}').findings.some(({ severity }) => severity === 'blocker')

const canResume = (job: MigrationJobRecord, retryable: number): boolean =>
  job.status === 'cancelled' || job.status === 'failed' || (job.phase === 'apply' && job.status === 'done' && retryable > 0)

export const actionsOf = (job: MigrationJobRecord, isArchive: boolean, retryable = 0): MigrationJobAction[] => {
  if (job.status === 'active') return job.cancelRequested ? [] : ['cancel']
  if (job.cleanedAt !== null) return ['delete']
  const actions: MigrationJobAction[] = []
  const isWaiting = job.status === 'waiting'
  if (isWaiting && job.phase === 'source') {
    if (isArchive) actions.push('upload')
    if (!isArchive || job.sourceSize > 0) actions.push('check')
  }
  // What is behind a connection may have changed since.
  if (isWaiting && job.phase === 'preflight' && !isArchive) actions.push('check')
  if (isWaiting && ((job.phase === 'preflight' && !blocked(job)) || job.phase === 'stage')) actions.push('prepare')
  if (isWaiting && job.phase === 'stage') actions.push('apply')
  if (canResume(job, retryable)) actions.push('resume')
  if (job.phase === 'apply') actions.push('roll-back')
  return [...actions, 'delete']
}

export const retryableIn = (counts: readonly MigrationItemCount[]): number =>
  counts.filter(({ state, retryable, action }) => state === 'failed' && retryable && action !== 'none').reduce((sum, { items }) => sum + items, 0)

export const jobView = (job: MigrationJobRecord, isArchive: boolean, retryable = 0): MigrationJobView => ({
  id: job.id,
  adapter: job.adapter,
  adapterVersion: job.adapterVersion,
  name: job.name,
  phase: job.phase,
  status: job.status,
  outcome: job.outcome,
  actions: actionsOf(job, isArchive, retryable),
  reason: job.reason,
  message: job.message,
  cancelling: job.cancelRequested,
  retryAt: job.status === 'active' && job.claimId === null && job.reason ? job.nextAttemptAt : null,
  createdAt: job.createdAt,
  updatedAt: job.updatedAt,
  finishedAt: job.finishedAt,
  cleanedAt: job.cleanedAt,
})

export const jobDetails = (
  job: MigrationJobRecord, isArchive: boolean, counts: readonly MigrationItemCount[], same: readonly MigrationJobRecord[],
  newer: MigrationJobRecord | null = null,
): MigrationJobDetails => {
  const options = parseJson<JobOptions>(job.options)
  const retryable = retryableIn(counts)
  return {
    ...jobView(job, isArchive, retryable),
    target: options.target,
    options: options.source,
    continues: options.continues ? { name: options.continues.name, importedAt: options.continues.importedAt } : null,
    importedId: job.phase === 'apply' && job.source ? sha256Hex(job.source) : null,
    sourceSize: job.sourceSize,
    sourceHash: job.sourceHash,
    partSize: SOURCE_PART_BYTES,
    inventory: job.inventory === null ? null : parseJson<MigrationInventory>(job.inventory),
    summary: counts.length ? summarize(counts) : null,
    remaining: job.phase === 'apply' || job.phase === 'rollback' ? remainingIn(job.phase, counts) : 0,
    retryable,
    newer: newer && { id: newer.id, name: newer.name, createdAt: newer.createdAt },
    sameAs: same.filter(({ id, phase, status }) => id !== job.id && phase === 'apply' && status === 'done')
      .map(({ id, name, finishedAt }) => ({ id, name, finishedAt })),
  }
}

export const itemView = (item: MigrationItemSummary): MigrationItemView => ({
  id: item.id,
  kind: item.kind,
  externalId: item.externalId,
  title: item.title,
  url: item.url,
  // For a Base, the page that it is on.
  path: item.kind === 'page' || item.kind === 'base' ? item.targetPath : null,
  size: item.size,
  included: item.included,
  action: item.action,
  state: item.state,
  result: item.kind === 'other' ? 'unsupported' : resultOf(item),
  fidelity: item.fidelity,
  reason: item.reason,
  message: item.message,
  retryable: item.retryable,
  issues: parseJson<MigrationIssue[]>(item.issues),
})
