/** One process working on one job. */
import type {
  MigrationItemChanges,
  MigrationItemRecord,
  MigrationJobChanges,
  MigrationJobRecord,
  MigrationLogLevel,
  MigrationRepository,
} from '../repositories/migrations.ts'
import type { Redact } from './credentials.ts'

/** Why the work on a job ends before its phase is done, without anything being wrong. */
export type StopReason = 'cancelled' | 'taken-over' | 'shutdown'

export class RunStopped extends Error {
  constructor(readonly reason: StopReason) {
    super(`Migration run stopped: ${reason}`)
    this.name = 'RunStopped'
  }
}

export interface JobRun {
  readonly job: MigrationJobRecord
  readonly claimId: string
  /** Aborts with a `RunStopped`. */
  readonly signal: AbortSignal
  readonly redact: Redact
  /**
   * To call before every item. Throws when the run has to stop, and lets the
   * requests of people go first: with SQLite nothing else in a job ever waits.
   */
  pause(): Promise<void>
  /** Attempts, including this one, since the job last got further. */
  attempts(): number
  /** Save how far the job is. From here on the attempts count from zero again. */
  advance(changes: MigrationJobChanges): Promise<void>
  /** The same, together with items that were read. */
  addItems(items: readonly MigrationItemRecord[], changes: MigrationJobChanges): Promise<void>
  /** Items that an earlier attempt had noted already. The job is no further, so its attempts stand. */
  addItemsAgain(items: readonly MigrationItemRecord[]): Promise<void>
  changeItem(id: string, changes: MigrationItemChanges): Promise<void>
  log(level: MigrationLogLevel, code: string, message: string): Promise<void>
}

const MAX_LOG_MESSAGE = 2_000

export const createJobRun = (
  jobs: MigrationRepository,
  job: MigrationJobRecord,
  claimId: string,
  signal: AbortSignal,
  redact: Redact,
): JobRun => {
  let attempts = job.attempts
  const progress = (changes: MigrationJobChanges): MigrationJobChanges => ({ ...changes, attempts: 0, updatedAt: Date.now() })
  const held = (isHeld: boolean): void => {
    if (!isHeld) throw new RunStopped('taken-over')
  }
  const check = (): void => signal.throwIfAborted()
  return {
    job, claimId, signal, redact,
    async pause() {
      await new Promise((resolve) => setImmediate(resolve))
      check()
    },
    attempts: () => attempts,
    async advance(changes) {
      check()
      held(await jobs.changeJob(job.id, { claimId }, progress(changes)))
      attempts = 0
    },
    async addItems(items, changes) {
      check()
      held(await jobs.addItems(job.id, claimId, items, progress(changes)))
      attempts = 0
    },
    async addItemsAgain(items) {
      check()
      held(await jobs.addItems(job.id, claimId, items, { updatedAt: Date.now() }))
    },
    async changeItem(id, changes) {
      held(await jobs.changeItem(job.id, claimId, id, { ...changes, updatedAt: Date.now() }))
    },
    log: (level, code, message) =>
      jobs.addLog({ jobId: job.id, level, code, message: redact(message).slice(0, MAX_LOG_MESSAGE), createdAt: Date.now() }),
  }
}
