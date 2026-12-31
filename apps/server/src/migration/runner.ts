/**
 * Works on migration jobs in the background. The queue is the table of jobs:
 * a process claims a job for a minute at a time, and when it dies, another
 * process or the next start goes on from the last checkpoint.
 */
import type { Principal } from '@kawaii-wiki/core'
import type { StructuredLogger } from '../observability/logging.ts'
import { audit } from '../observability/logging.ts'
import type { ImportedContentRepository } from '../repositories/imported-content.ts'
import type { ContentOriginRepository, MigrationJobChanges, MigrationJobRecord, MigrationRepository } from '../repositories/migrations.ts'
import { unrefTimer } from '../utils/timers.ts'
import type { MigrationAdapter, MigrationLimits } from './adapter.ts'
import { applyJob } from './apply.ts'
import { createRedactor, type CredentialBox, type MigrationSecrets } from './credentials.ts'
import { errorText, MigrationSourceError } from './errors.ts'
import { hashSource, sha256Hex, type MigrationFiles } from './files.ts'
import { createPlanner } from './plan.ts'
import { rollBackJob } from './rollback.ts'
import { createJobRun, RunStopped, type JobRun } from './run.ts'
import { openSource, sourcePartsOf, type OpenedSource, type SourceDeps } from './source.ts'
import { cleanInventory, stageJob } from './stage.ts'
import { historyFileOf, parseJson, sourceOf, stableJson, type JobOptions, type StagedPage } from './staged.ts'
import { outcomeOf, summarize } from './summary.ts'
import type { MigrationTarget } from './target.ts'

const POLL_MS = 10_000
const LEASE_MS = 60_000
const HEARTBEAT_MS = 5_000
/** Waits before the next attempt, when the source does not ask for another. */
const RETRY_AFTER_MS = [5_000, 30_000, 2 * 60_000, 10 * 60_000]
/** Attempts without getting any further before the job waits for a person. */
const MAX_ATTEMPTS = RETRY_AFTER_MS.length + 1
const CLEANUP_INTERVAL_MS = 60 * 60_000
const DAY_MS = 24 * 60 * 60_000

export interface MigrationRunnerDeps extends SourceDeps {
  readonly jobs: MigrationRepository
  readonly origins: ContentOriginRepository
  readonly content: ImportedContentRepository
  readonly adapters: readonly MigrationAdapter[]
  readonly target: MigrationTarget
  readonly credentials: CredentialBox | null
  readonly files: MigrationFiles
  readonly limits: Omit<MigrationLimits, 'assetBytes'>
  readonly retentionDays: number
  readonly logger: StructuredLogger
}

export interface MigrationRunner {
  /** Work on one job as far as it goes. Returns false when there is nothing to do. */
  runNext(): Promise<boolean>
  /** Look for work now instead of at the next poll. Does nothing before `start`. */
  wake(): void
  /** Stop working on a job that this process has claimed. */
  interrupt(jobId: string): void
  /** Delete the files and the staged content of jobs that nobody has touched for a while. */
  cleanUp(): Promise<void>
  /** The job as it is after a person has deleted its content. */
  discard(job: MigrationJobRecord): Promise<void>
  start(): void
  stop(): void
}

export const createMigrationRunner = (deps: MigrationRunnerDeps): MigrationRunner => {
  const { jobs, origins, content, target, files, logger } = deps
  const stopping = new AbortController()
  const running = new Map<string, AbortController>()
  let timer: ReturnType<typeof setInterval> | undefined
  let isWorking = false
  let isAwake = false
  let cleanedAt = 0

  const secretsOf = (job: MigrationJobRecord): MigrationSecrets => {
    if (!job.credentials) return {}
    if (!deps.credentials) throw new MigrationSourceError('credentials-unreadable', 'The secret that protects stored credentials is not configured.')
    return deps.credentials.open(job.id, job.credentials)
  }

  const requireActor = async (job: MigrationJobRecord): Promise<Principal> => {
    const principal = await target.principalFor(job.actorId)
    if (!principal) {
      throw new MigrationSourceError('actor', 'The person who started this step may not administer the wiki any more. Another administrator can continue it.')
    }
    return principal
  }

  const open = async (run: JobRun, secrets: MigrationSecrets): Promise<OpenedSource> => {
    const adapter = deps.adapters.find(({ id }) => id === run.job.adapter)
    if (!adapter) throw new MigrationSourceError('adapter-missing', 'This version of the wiki cannot read this kind of source.')
    if (adapter.version !== run.job.adapterVersion) {
      throw new MigrationSourceError('adapter-changed', 'The wiki was updated and reads this source differently now. Create the job again.')
    }
    return await openSource(deps, adapter, run.job, secrets, { ...deps.limits, assetBytes: target.assetMaxBytes() }, run.signal)
  }

  const preflight = async (run: JobRun, secrets: MigrationSecrets): Promise<MigrationJobChanges> => {
    const { job } = run
    const options = parseJson<JobOptions>(job.options)
    const sourceHash = job.sourceSize ? await hashSource(files.openSource(sourcePartsOf(job)), run.signal) : null
    const inventory = cleanInventory(await (await open(run, secrets)).preflight(), run.redact)
    const { continues, ...choices } = options
    const source = continues?.source
      ?? sourceOf({ adapter: job.adapter, jobId: job.id, sourceId: inventory.sourceId, pathPrefix: choices.target.pathPrefix })
    // A connection has no hash: its content may be different every time.
    const fingerprint = sourceHash && sha256Hex(stableJson([job.adapter, job.adapterVersion, sourceHash, choices]))
    return { sourceHash, source, fingerprint, inventory: JSON.stringify(inventory), status: 'waiting' }
  }

  const stage = async (run: JobRun, secrets: MigrationSecrets): Promise<MigrationJobChanges> => {
    const limits = { ...deps.limits, assetBytes: target.assetMaxBytes() }
    const strictSizes = deps.adapters.find(({ id }) => id === run.job.adapter)?.input === 'connection'
    await stageJob(
      run, { jobs, origins, content, files, limits, strictSizes }, createPlanner({ jobs, origins, content, target }, run.job),
      () => open(run, secrets), limits.assetBytes,
    )
    return { status: 'waiting' }
  }

  const finish = async (run: JobRun): Promise<MigrationJobChanges> =>
    ({ status: 'done', outcome: outcomeOf(summarize(await jobs.countItems(run.job.id))), finishedAt: Date.now(), credentials: null })

  const apply = async (run: JobRun): Promise<MigrationJobChanges> => {
    const planner = createPlanner({ jobs, origins, content, target }, run.job, { spacesPrepared: true })
    await applyJob(run, deps, planner, await requireActor(run.job))
    return await finish(run)
  }

  const rollBack = async (run: JobRun): Promise<MigrationJobChanges> => {
    await rollBackJob(run, deps, createPlanner({ jobs, origins, content, target }, run.job), await requireActor(run.job))
    const kept = summarize(await jobs.countItems(run.job.id))
    return { status: 'done', outcome: kept.pages.kept + kept.assets.kept ? 'partial' : 'complete', finishedAt: Date.now(), credentials: null }
  }

  const work = (run: JobRun, secrets: MigrationSecrets): Promise<MigrationJobChanges> => {
    switch (run.job.phase) {
      case 'preflight': return preflight(run, secrets)
      case 'stage': return stage(run, secrets)
      case 'apply': return apply(run)
      case 'rollback': return rollBack(run)
      case 'source': return Promise.resolve({ status: 'waiting' })
    }
  }

  /** Ends the claim. Does nothing when another process has it by now. */
  const release = async (run: JobRun, changes: MigrationJobChanges): Promise<void> => {
    const released = await jobs.changeJob(run.job.id, { claimId: run.claimId }, {
      claimId: null, cancelRequested: false, updatedAt: Date.now(), ...changes,
    })
    if (!released) return
    const status = changes.status ?? 'active'
    await run.log(status === 'failed' ? 'error' : 'info', `${run.job.phase}-${status}`, changes.message ?? '')
    if (run.job.phase !== 'apply' && run.job.phase !== 'rollback') return
    if (status === 'active') return
    const { pages, assets } = summarize(await jobs.countItems(run.job.id))
    audit(logger, 'migration.finish', {
      userId: run.job.actorId, migrationId: run.job.id, phase: run.job.phase, status,
      outcome: changes.outcome ?? null, reason: changes.reason ?? null, pages, assets,
    })
  }

  const fail = async (run: JobRun, error: unknown): Promise<void> => {
    const known = error instanceof MigrationSourceError ? error : null
    const message = run.redact(known ? known.message : `Unexpected error: ${errorText(error)}`)
    const reason = known?.code ?? 'unexpected'
    const attempts = run.attempts()
    if ((known && !known.retryable) || attempts >= MAX_ATTEMPTS) return await release(run, { status: 'failed', reason, message })
    const waitMs = Math.max(known?.retryAfterMs ?? 0, RETRY_AFTER_MS[Math.max(0, attempts - 1)] ?? 0)
    await run.log('warning', reason, message)
    await jobs.changeJob(run.job.id, { claimId: run.claimId }, { claimId: null, reason, message, nextAttemptAt: Date.now() + waitMs })
  }

  /** Keeps the claim while this process works, and notices when it should stop. */
  const keepAlive = (job: MigrationJobRecord, claimId: string, control: AbortController): (() => void) => {
    const beat = async (): Promise<void> => {
      const isHeld = await jobs.changeJob(job.id, { claimId }, { nextAttemptAt: Date.now() + LEASE_MS })
      if (!isHeld) control.abort(new RunStopped('taken-over'))
      else if ((await jobs.findJob(job.id))?.cancelRequested) control.abort(new RunStopped('cancelled'))
    }
    // When the database is away for longer than the lease, the next write notices that.
    const heartbeat = setInterval(() => void beat().catch(() => undefined), HEARTBEAT_MS)
    unrefTimer(heartbeat)
    return () => clearInterval(heartbeat)
  }

  const stopRun = async (run: JobRun, reason: RunStopped['reason']): Promise<void> => {
    if (reason === 'cancelled') await release(run, { status: 'cancelled', reason: null, message: null })
    // Another process can go on at once.
    else if (reason === 'shutdown') await jobs.changeJob(run.job.id, { claimId: run.claimId }, { claimId: null, nextAttemptAt: Date.now() })
  }

  const runJob = async (job: MigrationJobRecord, claimId: string): Promise<void> => {
    const control = new AbortController()
    const shutDown = () => control.abort(new RunStopped('shutdown'))
    stopping.signal.addEventListener('abort', shutDown, { once: true })
    running.set(job.id, control)
    const endHeartbeat = keepAlive(job, claimId, control)
    const started = performance.now()
    let run = createJobRun(jobs, job, claimId, control.signal, createRedactor())
    try {
      if (job.cancelRequested) throw new RunStopped('cancelled')
      // Every attempt before this one ended together with its server process.
      if (job.attempts > MAX_ATTEMPTS) throw new MigrationSourceError('interrupted', 'The server stopped several times at the same place.')
      const secrets = secretsOf(job)
      run = createJobRun(jobs, job, claimId, control.signal, createRedactor(secrets))
      await release(run, { reason: null, message: null, checkpoint: null, ...await work(run, secrets) })
    } catch (error) {
      const stopped = control.signal.aborted ? control.signal.reason as unknown : error
      await (stopped instanceof RunStopped ? stopRun(run, stopped.reason) : fail(run, error))
    } finally {
      endHeartbeat()
      running.delete(job.id)
      stopping.signal.removeEventListener('abort', shutDown)
      logger.info({
        type: 'migration', migrationId: job.id, adapter: job.adapter, phase: job.phase, attempt: job.attempts,
        durationMs: Math.round(performance.now() - started),
      })
    }
  }

  const runNext = async (): Promise<boolean> => {
    for (const { id } of await jobs.listDue(Date.now(), 10)) {
      const claimId = crypto.randomUUID()
      const now = Date.now()
      if (!await jobs.claim(id, claimId, now, now + LEASE_MS)) continue
      const job = await jobs.findJob(id)
      if (job?.claimId === claimId) await runJob(job, claimId)
      return true
    }
    return false
  }

  const discard = async (job: MigrationJobRecord): Promise<void> => {
    await files.removeSource(sourcePartsOf(job))
    for (let after = -1; ;) {
      const items = await jobs.listItems(job.id, {}, { after, limit: 200 })
      for (const { id, kind } of items) {
        if (kind === 'asset') await files.removeFile(job.sourceKey, id)
        else if (kind === 'page' && parseJson<StagedPage>((await jobs.findItem(id))?.data || '{}').revisions) {
          await files.removeFile(job.sourceKey, historyFileOf(id))
        }
      }
      const last = items.at(-1)
      if (!last) return
      after = last.position
    }
  }

  const cleanUp = async (): Promise<void> => {
    for (const job of await jobs.listIdle(Date.now() - deps.retentionDays * DAY_MS, 20)) {
      await discard(job)
      await jobs.clearItems(job.id)
      await jobs.changeJob(job.id, { status: job.status }, { credentials: null, cleanedAt: Date.now() })
      logger.info({ type: 'migration', migrationId: job.id, action: 'cleaned' })
    }
  }

  const loop = async (): Promise<void> => {
    if (isWorking) {
      isAwake = true
      return
    }
    isWorking = true
    try {
      do {
        isAwake = false
        while (!stopping.signal.aborted && await runNext());
      } while (isAwake)
      if (!stopping.signal.aborted && Date.now() - cleanedAt > CLEANUP_INTERVAL_MS) {
        cleanedAt = Date.now()
        await cleanUp()
      }
    } catch (error) {
      if (!stopping.signal.aborted) logger.warn({ type: 'migration', state: 'error', error: errorText(error) })
    } finally {
      isWorking = false
    }
  }

  return {
    runNext,
    wake: () => { if (timer) void loop() },
    interrupt: (jobId) => running.get(jobId)?.abort(new RunStopped('cancelled')),
    cleanUp,
    discard,
    start() {
      timer ??= setInterval(() => void loop(), POLL_MS)
      unrefTimer(timer)
    },
    stop() {
      clearInterval(timer)
      stopping.abort()
    },
  }
}
