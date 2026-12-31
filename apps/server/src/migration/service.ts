/** What administrators do with migration jobs. The work itself is done by the runner, in the background. */
import {
  conflict,
  err,
  isPersonalPath,
  normalizePath,
  notFound,
  ok,
  validationError,
  type AppError,
  type PageStatus,
  type Principal,
  type Result,
} from '@kawaii-wiki/core'
import { audit, type StructuredLogger } from '../observability/logging.ts'
import type { ExternalGroupListing, ExternalIdentityListing, ImportedContentRepository } from '../repositories/imported-content.ts'
import type {
  ContentOriginRepository,
  MigrationItemFilter,
  MigrationJobChanges,
  MigrationJobGuard,
  MigrationJobRecord,
  MigrationLogRecord,
  MigrationRepository,
} from '../repositories/migrations.ts'
import { createRedactor, type CredentialBox, type MigrationSecrets } from './credentials.ts'
import { sha256Hex, SOURCE_PART_BYTES, type MigrationFiles } from './files.ts'
import type { MigrationAdapter, MigrationField, MigrationIssue } from './adapter.ts'
import { cellHashes } from './bases.ts'
import { createPlanner, REPLACED_BY_REVIEW, RESOLVABLE } from './plan.ts'
import { cellsChangedHere } from './bases.ts'
import { createInspection } from './checks.ts'
import { reportParts, type ReportFormat, type ReportLanguage, type ReportSection } from './report.ts'
import { forecastRollBack, type RollBackForecast } from './rollback.ts'
import type { MigrationRunner } from './runner.ts'
import { sourcePartsOf } from './source.ts'
import {
  parseJson, readSource, stableId, type ContinuedSource, type JobOptions, type StageCheckpoint, type StagedAsset, type TargetOptions,
} from './staged.ts'
import type { MigrationTarget } from './target.ts'
import {
  actionsOf,
  adapterView,
  itemView,
  jobDetails,
  jobView,
  retryableIn,
  type MigrationAdapterView,
  type MigrationImportedView,
  type MigrationItemView,
  type MigrationJobAction,
  type MigrationJobDetails,
  type MigrationJobView,
} from './views.ts'

/** Jobs that still wait for a person or run. Each may hold a large source. */
const MAX_OPEN_JOBS = 20
/** How many of the latest jobs are looked through for an open one or for a name. */
const RECENT_JOBS = 500
const MAX_NAME = 200
const MAX_PREFIX = 200
/** Shorter ones could not be told from ordinary text, and so not be kept out of logs and reports. */
const MIN_SECRET = 4

export interface MigrationJobInput {
  readonly adapter: string
  readonly name?: string
  readonly target?: Partial<TargetOptions>
  /** Id of the earlier import that the source is a newer version of, from `imported`. */
  readonly continues?: string
  /** Values for the fields of the adapter, without secrets. */
  readonly options?: Readonly<Record<string, string | boolean>>
  readonly secrets?: MigrationSecrets
}

export interface MigrationItemDecision {
  readonly included?: boolean
  /** Where the page goes, as a full path. */
  readonly path?: string
  /** For a conflict: take the source's version or keep the wiki's. Null takes the decision back. */
  readonly resolution?: 'source' | 'target' | null
}

/** One step of making the drafts of an import readable. */
export interface MigrationPublished {
  readonly published: number
  /** Pages that the wiki refused to change. */
  readonly failed: number
  /** What to pass to go on, or null when every page has been looked at. */
  readonly next: number | null
}

/** A page of the wiki beside what the job would write to it. */
export interface MigrationComparison {
  readonly wiki: { readonly path: string; readonly title: string; readonly content: string } | null
  readonly source: { readonly title: string; readonly content: string }
  /** For a database row: the columns that were changed here, which writing the source's version replaces. */
  readonly cells: readonly string[]
}

export interface MigrationReport {
  readonly filename: string
  readonly parts: AsyncIterable<string>
}

type Answer<T> = Promise<Result<T, AppError>>

export interface MigrationService {
  adapters(): MigrationAdapterView[]
  /** The sources of earlier imports, as far as the wiki still knows what came from them. Newest first. */
  imported(): Promise<MigrationImportedView[]>
  /** Whether pages of the wiki can be read without signing in. */
  guestsRead(): Promise<boolean>
  list(page: { readonly limit: number; readonly offset: number }): Promise<{ readonly total: number; readonly jobs: MigrationJobView[] }>
  get(id: string): Answer<MigrationJobDetails>
  create(input: MigrationJobInput, principal: Principal): Answer<MigrationJobDetails>
  /** `offset` is how much has arrived so far. Sending the last part once more changes nothing. */
  upload(id: string, offset: number, bytes: Uint8Array): Answer<MigrationJobDetails>
  check(id: string, principal: Principal): Answer<MigrationJobDetails>
  /** Read the source and plan the changes. Once that is done, plan them again. */
  prepare(id: string, principal: Principal): Answer<MigrationJobDetails>
  apply(id: string, backupConfirmed: boolean, principal: Principal): Answer<MigrationJobDetails>
  cancel(id: string, principal: Principal): Answer<MigrationJobDetails>
  resume(id: string, principal: Principal): Answer<MigrationJobDetails>
  rollBack(id: string, principal: Principal): Answer<MigrationJobDetails>
  forecastRollBack(id: string): Answer<RollBackForecast>
  /**
   * Opens the drafts that the import brought to the readers of their place, a few at a time. Drafts of the
   * source stay drafts, as do pages that more people could read here than there.
   */
  publish(id: string, after: number, principal: Principal, changedUntil?: number): Answer<MigrationPublished>
  compare(id: string, itemId: string): Answer<MigrationComparison>
  /** The job, its files and its report. What it brought to the wiki stays. */
  remove(id: string, principal: Principal): Answer<{ readonly id: string }>
  items(id: string, filter: MigrationItemFilter, page: { readonly limit: number; readonly offset: number }): Answer<MigrationItemView[]>
  decide(id: string, itemId: string, decision: MigrationItemDecision, principal: Principal): Answer<MigrationItemView>
  log(id: string, after: number, limit: number): Answer<MigrationLogRecord[]>
  logText(id: string): Answer<MigrationReport>
  /** Without options: the whole report, and for CSV the items alone. */
  report(
    id: string, format: ReportFormat, language: ReportLanguage, options?: { readonly section?: ReportSection; readonly hashFiles?: boolean },
  ): Answer<MigrationReport>
  /** The people of the sources that imports have brought content of, and which account each one is. */
  identities(page: { readonly limit: number; readonly offset: number }): Promise<MigrationIdentityList>
  /** Says which account a person is, or takes that back with null. */
  mapIdentity(id: string, userId: string | null, principal: Principal): Answer<{ readonly id: string; readonly userId: string | null }>
  /** The groups of the sources that the permissions of imports name, and which wiki group each one is. */
  groups(page: { readonly limit: number; readonly offset: number }): Promise<MigrationGroupList>
  /** Says which wiki group a group is, or takes that back with null. */
  mapGroup(id: string, groupKey: string | null, principal: Principal): Answer<{ readonly id: string; readonly groupKey: string | null }>
}

/** How many pages one request of publishing looks at. */
const PUBLISH_BATCH = 25

export interface MigrationIdentityList {
  readonly total: number
  readonly identities: ReadonlyArray<Omit<ExternalIdentityListing, 'mappedBy'>>
}

export interface MigrationGroupList {
  readonly total: number
  readonly groups: ReadonlyArray<Omit<ExternalGroupListing, 'mappedBy'>>
}

export interface MigrationServiceDeps {
  readonly jobs: MigrationRepository
  readonly origins: ContentOriginRepository
  readonly content: ImportedContentRepository
  readonly files: MigrationFiles
  readonly target: MigrationTarget
  readonly runner: Pick<MigrationRunner, 'wake' | 'interrupt' | 'discard'>
  readonly adapters: readonly MigrationAdapter[]
  /** Null when this server has no lasting secret to encrypt with. */
  readonly credentials: CredentialBox | null
  readonly maxSourceBytes: number
  readonly logger: StructuredLogger
}

const notNow = (): AppError => conflict('The import job is not in a state that allows this. Reload it and try again.')

/** Every administrator can read a job, with the text of its pages. */
const notPersonal = (field: string): AppError => validationError('An import cannot go into a personal space', field)

const checkField = (field: MigrationField, value: unknown): AppError | null => {
  const isEmpty = value === undefined || value === ''
  if (isEmpty) return field.required ? validationError('A required value is missing', field.name) : null
  if (field.kind === 'flag') return typeof value === 'boolean' ? null : validationError('The value is not valid', field.name)
  if (typeof value !== 'string' || value.length > 2_000) return validationError('The value is not valid', field.name)
  if (field.kind === 'choice') return field.choices?.includes(value) ? null : validationError('The value is not valid', field.name)
  if (field.kind === 'url' && !/^https?:\/\/\S+$/i.test(value)) return validationError('The address must start with http:// or https://', field.name)
  return null
}

const checkValues = (
  adapter: MigrationAdapter, options: Readonly<Record<string, unknown>>, secrets: MigrationSecrets,
): AppError | null => {
  const redact = createRedactor(secrets)
  for (const field of adapter.fields) {
    const error = checkField(field, field.kind === 'secret' ? secrets[field.name] : options[field.name])
    if (error) return error
  }
  const kindOf = (name: string) => adapter.fields.find((field) => field.name === name)?.kind
  for (const [name, value] of Object.entries(options)) {
    if (!kindOf(name) || kindOf(name) === 'secret') return validationError('The value is not valid', name)
    if (typeof value === 'string' && redact(value) !== value) {
      return validationError('This value contains a credential. Enter it in the field for credentials.', name)
    }
  }
  for (const [name, value] of Object.entries(secrets)) {
    if (kindOf(name) !== 'secret') return validationError('The value is not valid', name)
    if (value.length < MIN_SECRET) return validationError('The credential is too short', name)
  }
  return null
}

export const createMigrationService = (deps: MigrationServiceDeps): MigrationService => {
  const { jobs, runner, files } = deps
  const adapterOf = (job: Pick<MigrationJobRecord, 'adapter'>) => deps.adapters.find(({ id }) => id === job.adapter)
  const isArchive = (job: MigrationJobRecord): boolean => adapterOf(job)?.input !== 'connection'

  const find = async (id: string): Answer<MigrationJobRecord> => {
    const job = await jobs.findJob(id)
    return job ? ok(job) : err(notFound('Import job not found'))
  }
  /** Newest first, so the first that fits is the one to look at. */
  const newerThan = async ({ id, source, phase, createdAt }: MigrationJobRecord): Promise<MigrationJobRecord | null> =>
    source && phase === 'apply'
      ? (await jobs.listJobs(RECENT_JOBS, 0)).find((other) =>
        other.id !== id && other.source === source && other.phase === 'apply' && other.createdAt > createdAt) ?? null
      : null
  const detailsOf = async (job: MigrationJobRecord): Promise<MigrationJobDetails> => jobDetails(
    job, isArchive(job), await jobs.countItems(job.id), job.fingerprint ? await jobs.listByFingerprint(job.fingerprint) : [],
    await newerThan(job),
  )
  const get = async (id: string): Answer<MigrationJobDetails> => {
    const job = await find(id)
    return job.ok ? ok(await detailsOf(job.value)) : job
  }
  const record = (action: string, job: Pick<MigrationJobRecord, 'id' | 'adapter' | 'name'>, principal: Principal, details = {}): void =>
    audit(deps.logger, `migration.${action}`, {
      userId: principal.id, migrationId: job.id, adapter: job.adapter, name: job.name, ...details,
    })

  /** The job, if it allows the action now. */
  const allowed = async (id: string, action: MigrationJobAction): Answer<MigrationJobRecord> => {
    const job = await find(id)
    if (!job.ok) return job
    return actionsOf(job.value, isArchive(job.value), retryableIn(await jobs.countItems(id))).includes(action) ? job : err(notNow())
  }

  const guardOf = ({ phase, status, claimId }: MigrationJobRecord): MigrationJobGuard => ({ phase, status, claimId })

  const start = async (
    action: MigrationJobAction, job: MigrationJobRecord, changes: MigrationJobChanges, principal: Principal,
  ): Answer<MigrationJobDetails> => {
    const now = Date.now()
    const changed = await jobs.changeJob(job.id, guardOf(job), {
      status: 'active', outcome: null, reason: null, message: null, cancelRequested: false, attempts: 0, nextAttemptAt: now,
      actorId: principal.id, updatedAt: now, finishedAt: null, ...changes,
    })
    if (!changed) return err(notNow())
    record(action === 'roll-back' ? 'roll_back' : action, job, principal)
    runner.wake()
    return await get(job.id)
  }

  const cleanTarget = async (input: Partial<TargetOptions> = {}): Promise<Result<TargetOptions, AppError>> => {
    const pathPrefix = normalizePath(input.pathPrefix ?? '')
    if (pathPrefix.length > MAX_PREFIX) return err(validationError('The folder for the imported pages is too long', 'pathPrefix'))
    if (isPersonalPath(pathPrefix)) return err(notPersonal('pathPrefix'))
    // Each space of the source becomes a space here, which it only can at the top.
    if (pathPrefix && input.mapSpacePermissions) {
      return err(validationError('Space permissions can only be carried over when the pages go to the top, without a folder', 'pathPrefix'))
    }
    const restrictedSpace = input.restrictedSpace?.trim() ?? ''
    if (restrictedSpace && !await deps.target.isPrivateSpace(restrictedSpace)) {
      return err(validationError('The space for restricted content must be a team space for members only, and every member an administrator', 'restrictedSpace'))
    }
    return ok({
      pathPrefix, conflicts: input.conflicts ?? 'keep', defaultStatus: input.defaultStatus ?? 'draft' satisfies PageStatus,
      ...(restrictedSpace ? { restrictedSpace } : {}),
      ...(input.mapRestrictions ? { mapRestrictions: true } : {}),
      ...(input.mapSpacePermissions ? { mapSpacePermissions: true } : {}),
    })
  }

  /** What a job was told besides its folder. */
  const settingsOf = (job: MigrationJobRecord): Omit<TargetOptions, 'pathPrefix'> => {
    const { pathPrefix: _folder, ...settings } = parseJson<JobOptions>(job.options).target
    return settings
  }

  const importedSources = async (): Promise<Array<{ readonly source: string; readonly view: MigrationImportedView }>> => {
    const last = new Map((await jobs.listJobs(RECENT_JOBS, 0)).reverse().flatMap((job) =>
      (job.source && job.phase === 'apply' ? [[job.source, job] as const] : [])))
    const views = new Map<string, MigrationImportedView>()
    for (const { source, kind, items, importedAt } of await deps.origins.listSources()) {
      const read = readSource(source)
      if (!read) continue
      const job = last.get(source)
      const known = views.get(source) ?? {
        id: sha256Hex(source), ...read, name: job?.name ?? null, pages: 0, assets: 0, importedAt: 0,
        ...(job ? { settings: settingsOf(job) } : {}),
        ...(job && parseJson<JobOptions>(job.options).source.allPagesOpen === true ? { allPagesOpen: true } : {}),
      }
      // Bases and their rows are not counted apart.
      const counted = kind === 'page' ? { pages: items } : kind === 'asset' ? { assets: items } : {}
      views.set(source, { ...known, ...counted, importedAt: Math.max(known.importedAt, importedAt) })
    }
    return [...views].map(([source, view]) => ({ source, view })).sort((left, right) => right.view.importedAt - left.view.importedAt)
  }

  const continuedSource = async (adapter: MigrationAdapter, id: string): Promise<ContinuedSource | null> => {
    const found = (await importedSources()).find(({ view }) => view.id === id && view.adapter === adapter.id)
    return found ? { source: found.source, name: found.view.name, importedAt: found.view.importedAt } : null
  }

  /** The files that are part of a page follow it at once, so that the counts say what will be written. */
  const followPage = async (job: MigrationJobRecord, pageExternalId: string): Promise<void> => {
    const planner = createPlanner({ jobs, origins: deps.origins, content: deps.content, target: deps.target }, job)
    const limit = 200
    for (let after = -1; ;) {
      const files = await jobs.listItems(job.id, { kind: 'asset', states: ['staged'] }, { after, limit })
      for (const { id } of files) {
        const file = await jobs.findItem(id)
        const staged = file && parseJson<StagedAsset>(file.data)
        if (!file || !staged?.withPage || staged.pageExternalId !== pageExternalId) continue
        await jobs.decideItem(job.id, file.id, { ...await planner.decideAsset(file), updatedAt: Date.now() })
      }
      if (files.length < limit) return
      after = files.at(-1)!.position
    }
  }

  const itemOf = async (jobId: string, itemId: string) => {
    const item = await jobs.findItem(itemId)
    return item?.jobId === jobId ? item : undefined
  }

  async function* logLines(id: string): AsyncGenerator<string> {
    for (let after = 0; ;) {
      const entries = await jobs.listLog(id, after, 500)
      for (const { createdAt, level, code, message } of entries) {
        yield `${new Date(createdAt).toISOString()} ${level.toUpperCase()} ${code} ${message.replace(/\s+/g, ' ')}`.trimEnd() + '\n'
      }
      const last = entries.at(-1)
      if (!last) return
      after = last.id
    }
  }

  return {
    async identities({ limit, offset }) {
      const [total, identities] = await Promise.all([deps.content.countIdentities(), deps.content.listIdentities(limit, offset)])
      return { total, identities: identities.map(({ mappedBy: _mappedBy, ...identity }) => identity) }
    },

    async groups({ limit, offset }) {
      const [total, groups] = await Promise.all([deps.content.countGroups(), deps.content.listGroups(limit, offset)])
      return { total, groups: groups.map(({ mappedBy: _mappedBy, ...group }) => group) }
    },

    async mapGroup(id, groupKey, principal) {
      const [group] = await deps.content.findGroups([id])
      if (!group) return err(notFound('This group of an import is not known'))
      if (groupKey !== null && !await deps.target.isGroup(groupKey)) return err(validationError('Unknown group', 'groupKey'))
      await deps.content.mapGroup(id, groupKey, principal.id, Date.now())
      audit(deps.logger, 'migration.map_group', { userId: principal.id, sourceGroupId: id, groupKey })
      return ok({ id, groupKey })
    },

    async mapIdentity(id, userId, principal) {
      const [identity] = await deps.content.findIdentities([id])
      if (!identity) return err(notFound('This person of an import is not known'))
      if (userId !== null && !await deps.target.isAccount(userId)) return err(validationError('Unknown account', 'userId'))
      await deps.content.mapIdentity(id, userId, principal.id, Date.now())
      audit(deps.logger, 'migration.map_identity', { userId: principal.id, identityId: id, accountId: userId })
      return ok({ id, userId })
    },

    adapters: () => deps.adapters.map(adapterView),
    imported: async () => (await importedSources()).map(({ view }) => view),
    // Asked of an ordinary path at the top, where imported pages go unless somebody says otherwise.
    guestsRead: () => deps.target.isReadableByGuests('page'),

    async list({ limit, offset }) {
      const [total, records] = await Promise.all([jobs.countJobs(), jobs.listJobs(limit, offset)])
      return { total, jobs: records.map((job) => jobView(job, isArchive(job))) }
    },
    get,

    async create({ adapter: adapterId, name = '', target: targetInput, continues: earlier, options = {}, secrets: given = {} }, principal) {
      const adapter = deps.adapters.find(({ id }) => id === adapterId)
      if (!adapter) return err(validationError('Unknown kind of source', 'adapter'))
      const secrets = Object.fromEntries(Object.entries(given).filter(([, value]) => value !== ''))
      const invalid = checkValues(adapter, options, secrets)
      if (invalid) return err(invalid)
      const parsed = adapter.parseOptions(options)
      if (!parsed.ok) return parsed
      const target = await cleanTarget(targetInput)
      if (!target.ok) return target
      const continues = earlier === undefined ? undefined : await continuedSource(adapter, earlier)
      if (continues === null) return err(validationError('This wiki does not know that earlier import any more', 'continues'))
      const hasSecrets = Object.keys(secrets).length > 0
      if (hasSecrets && !deps.credentials) {
        return err(conflict('Credentials cannot be stored safely. An operator has to set KAWAII_WIKI_MIGRATION_SECRET or JWT_SECRET.'))
      }
      const recent = await jobs.listJobs(RECENT_JOBS, 0)
      if (recent.filter(({ status }) => status === 'waiting' || status === 'active').length >= MAX_OPEN_JOBS) {
        return err(conflict('There are too many open import jobs. Finish or delete some first.'))
      }
      const id = crypto.randomUUID()
      const now = Date.now()
      const job: MigrationJobRecord = {
        id,
        adapter: adapter.id,
        adapterVersion: adapter.version,
        name: createRedactor(secrets)(name).trim().slice(0, MAX_NAME) || adapter.id,
        options: JSON.stringify({ target: target.value, continues, source: options } satisfies JobOptions),
        phase: 'source',
        status: 'waiting',
        outcome: null,
        sourceKey: `${crypto.randomUUID()}${crypto.randomUUID()}`.replaceAll('-', ''),
        sourceSize: 0,
        sourceParts: '[]',
        sourceHash: null,
        source: null,
        fingerprint: null,
        inventory: null,
        checkpoint: null,
        credentials: hasSecrets && deps.credentials ? deps.credentials.seal(id, secrets) : null,
        reason: null,
        message: null,
        cancelRequested: false,
        attempts: 0,
        nextAttemptAt: 0,
        claimId: null,
        actorId: principal.id,
        createdBy: principal.id,
        createdAt: now,
        updatedAt: now,
        finishedAt: null,
        cleanedAt: null,
      }
      await jobs.insertJob(job)
      record('create', job, principal)
      return ok(await detailsOf(job))
    },

    async upload(id, offset, bytes) {
      const found = await allowed(id, 'upload')
      if (!found.ok) return found
      const job = found.value
      const { hashes } = sourcePartsOf(job)
      const part = offset / SOURCE_PART_BYTES
      if (!Number.isInteger(part) || !bytes.byteLength || bytes.byteLength > SOURCE_PART_BYTES) {
        return err(validationError('A part of the file has the wrong size'))
      }
      const hash = sha256Hex(bytes)
      if (part === hashes.length - 1 && hashes[part] === hash) return ok(await detailsOf(job))
      if (offset !== job.sourceSize) return err(conflict('The upload does not continue where it stopped. Reload it and try again.'))
      if (offset + bytes.byteLength > deps.maxSourceBytes) {
        return err(validationError('The file is larger than this wiki accepts for an import'))
      }
      await files.putPart(job.sourceKey, part, bytes)
      const changed = await jobs.changeJob(id, { ...guardOf(job), sourceSize: offset }, {
        sourceSize: offset + bytes.byteLength, sourceParts: JSON.stringify([...hashes, hash]), updatedAt: Date.now(),
      })
      return changed ? await get(id) : err(notNow())
    },

    async check(id, principal) {
      const job = await allowed(id, 'check')
      return job.ok ? await start('check', job.value, { phase: 'preflight', inventory: null, checkpoint: null }, principal) : job
    },

    async prepare(id, principal) {
      const job = await allowed(id, 'prepare')
      if (!job.ok) return job
      const { mapRestrictions, restrictedSpace } = parseJson<JobOptions>(job.value.options).target
      // Whom is connected decides there whether a page needs the space for restricted content.
      const planAgain: StageCheckpoint = { step: mapRestrictions && restrictedSpace ? 'unplace' : 'plan', after: -1 }
      const checkpoint = job.value.phase === 'stage' ? JSON.stringify(planAgain) : null
      return await start('prepare', job.value, { phase: 'stage', checkpoint }, principal)
    },

    async apply(id, backupConfirmed, principal) {
      const job = await allowed(id, 'apply')
      if (!job.ok) return job
      if (!backupConfirmed) return err(validationError('Confirm that there is a backup of this wiki', 'backupConfirmed'))
      return await start('apply', job.value, { phase: 'apply', checkpoint: null }, principal)
    },

    async cancel(id, principal) {
      const job = await allowed(id, 'cancel')
      if (!job.ok) return job
      const now = Date.now()
      const isIdle = job.value.claimId === null
      const changed = await jobs.changeJob(id, guardOf(job.value), isIdle ? { status: 'cancelled', updatedAt: now } : { cancelRequested: true, updatedAt: now })
      if (!changed) return err(notNow())
      record('cancel', job.value, principal, { phase: job.value.phase })
      if (!isIdle) {
        runner.interrupt(id)
        runner.wake()
      }
      return await get(id)
    },

    async resume(id, principal) {
      const job = await allowed(id, 'resume')
      if (!job.ok) return job
      if (job.value.phase === 'apply') await jobs.retryItems(id, Date.now())
      return await start('resume', job.value, {}, principal)
    },

    async rollBack(id, principal) {
      const job = await allowed(id, 'roll-back')
      return job.ok ? await start('roll-back', job.value, { phase: 'rollback', checkpoint: null }, principal) : job
    },

    async forecastRollBack(id) {
      const job = await allowed(id, 'roll-back')
      return job.ok ? ok(await forecastRollBack(deps, job.value)) : job
    },

    async publish(id, after, principal, changedUntil) {
      // What may be rolled back is what the job wrote, so that is what may be published.
      const job = await allowed(id, 'roll-back')
      if (!job.ok) return job
      // The newer job knows what the source has now, and what it left as it is here.
      if (await newerThan(job.value)) return err(conflict('This source was imported again after this job. Publish from the newest import.'))
      // The job may have been told to release nothing while a conflict waits to be decided.
      if (parseJson<JobOptions>(job.value.options).target.conflicts === 'review' && (await jobs.countItems(id))
        .some(({ kind, reason }) => kind === 'page' && (reason === 'changed-here' || reason === 'path-taken'))) {
        return err(conflict('Conflicts wait to be decided. Nothing is published until they are.'))
      }
      const inspection = createInspection(deps, job.value)
      const items = await jobs.listItems(id, { kind: 'page' }, { after, limit: PUBLISH_BATCH })
      let published = 0
      let failed = 0
      for (const item of items) {
        const found = await inspection.inspect(item)
        // A draft that was changed here may be one on purpose: only when asked for, and as it was when it was named.
        const asked = changedUntil !== undefined && found.changedDraft && found.changedDraft.updatedAt <= changedUntil
        const page = found.publishable ?? (asked ? found.changedDraft : undefined)
        if (!page) continue
        const changed = await deps.target.updatePage(page, { status: 'verified', description: page.description }, principal)
        if (!changed.ok) {
          failed += 1
          continue
        }
        // What an import knew as it left the page is still so, apart from who can read it.
        for (const origin of await deps.origins.listByTargets([page.id])) {
          if (origin.targetVersion === page.updatedAt) await deps.origins.save({ ...origin, targetVersion: changed.value.updatedAt })
        }
        await deps.target.announcePage({
          action: 'updated', path: page.path, page: changed.value, jobId: id, eventId: stableId(`${id}\npublish\n${item.id}\n${page.updatedAt}`),
          repeated: false,
        }, principal)
        published += 1
      }
      if (published) record('publish', job.value, principal, { published })
      const last = items.at(-1)
      return ok({ published, failed, next: last && items.length === PUBLISH_BATCH ? last.position : null })
    },

    async compare(id, itemId) {
      const job = await find(id)
      if (!job.ok) return job
      const item = await itemOf(id, itemId)
      if (!item || item.kind !== 'page' || !item.data) return err(notFound('Import job not found'))
      const planner = createPlanner({ jobs, origins: deps.origins, content: deps.content, target: deps.target }, job.value)
      const page = await planner.pageMetBy(item)
      const { input } = await planner.contentOf(item, true)
      const changed = page ? await cellsChangedHere(deps, job.value.source ?? '', item.externalId, page.id) : []
      const current = page && changed.length ? (await deps.target.bases.rows([page.id])).get(page.id) : undefined
      const schema = current ? await deps.target.bases.schema(current.baseId) : null
      return ok({
        wiki: page ? { path: page.path, title: page.title, content: page.content } : null,
        source: { title: input.title, content: input.content ?? '' },
        cells: changed.map((cell) => schema?.properties.find((property) => property.id === cell)?.name ?? cell),
      })
    },

    async remove(id, principal) {
      const job = await allowed(id, 'delete')
      if (!job.ok) return job
      // From here on nobody can start it any more.
      const now = Date.now()
      const isTaken = await jobs.changeJob(id, guardOf(job.value), { status: 'cancelled', credentials: null, cleanedAt: now, updatedAt: now })
      if (!isTaken) return err(notNow())
      if (job.value.cleanedAt === null) await runner.discard(job.value)
      await jobs.removeJob(id)
      record('delete', job.value, principal)
      return ok({ id })
    },

    async items(id, filter, { limit, offset }) {
      const job = await find(id)
      return job.ok ? ok((await jobs.listItems(id, filter, { limit, offset })).map(itemView)) : job
    },

    async decide(id, itemId, decision, principal) {
      const job = await find(id)
      if (!job.ok) return job
      const item = await itemOf(id, itemId)
      if (!item) return err(notFound('Import job not found'))
      const path = decision.path === undefined ? undefined : normalizePath(decision.path)
      if (path !== undefined && (item.kind !== 'page' || !path || path.length > 500)) return err(validationError('Path is required', 'path'))
      if (path !== undefined && isPersonalPath(path)) return err(notPersonal('path'))
      const isTaken = path !== undefined && path !== item.targetPath
        && (await jobs.listItems(id, { kind: 'page', targetPath: path }, { limit: 2 })).some((other) => other.id !== itemId)
      if (isTaken) return err(conflict('Another page of this import already goes to this path'))
      const { resolution } = decision
      const isContested = item.kind === 'page'
        && (RESOLVABLE.has(item.reason ?? '') || parseJson<MigrationIssue[]>(item.issues).some(({ code }) => code === REPLACED_BY_REVIEW))
      if (resolution !== undefined && !isContested) return err(validationError('This item has no conflict to decide', 'resolution'))
      // The path that an administrator chose is noted: it is the one way out of the space for restricted content.
      // So is the word to import what is held back for its restriction. The preview sends `included` with every
      // change, so only turning such an item on says that: not a new path, and not ticking one again that had
      // its restriction. Taking an item out takes the word back.
      const isAsked = decision.included === true && !item.included && item.reason === 'restricted'
      const noted = {
        ...(path === undefined || path === item.targetPath ? {} : { chosenPath: path }),
        ...(decision.included === false ? { includedByAdmin: false } : {}),
      }
      let data = Object.keys(noted).length ? JSON.stringify({ ...parseJson<object>(item.data), ...noted }) : item.data
      const changed = { ...item, targetPath: path ?? item.targetPath, included: decision.included ?? item.included }
      // `restricted` stays the reason until someone includes the item.
      const planner = createPlanner({ jobs, origins: deps.origins, content: deps.content, target: deps.target }, job.value)
      if (resolution !== undefined) {
        // It holds for what is there now: a page that changes again is a new conflict, and a cell of its row
        // that changes again stays.
        const met = resolution && await planner.pageMetBy(changed)
        const decided = met ? { take: resolution, version: met.updatedAt, cells: await cellHashes(deps.target.bases, met.id) } : undefined
        data = JSON.stringify({ ...parseJson<object>(data), resolution: decided })
      }
      const planned = async () => {
        if (item.kind === 'page') return (await planner.decidePage({ ...changed, data })).changes
        return await (item.kind === 'base' ? planner.decideBase({ ...changed, data }) : planner.decideAsset({ ...changed, data }))
      }
      let plan = await planned()
      // The word counts only where the item is held back without it. What the administrator saw may be older
      // than the connections: where the restriction can be set by now, nothing is kept that would outlast it.
      if (isAsked && plan.included === false) {
        data = JSON.stringify({ ...parseJson<object>(data), includedByAdmin: true })
        plan = await planned()
      }
      const next = { included: changed.included, targetPath: changed.targetPath, data, ...plan, updatedAt: Date.now() }
      if (!await jobs.decideItem(id, itemId, next)) return err(notNow())
      const isPlannedAnew = next.included !== item.included || next.targetPath !== item.targetPath || resolution !== undefined
      if (item.kind === 'page' && isPlannedAnew) await followPage(job.value, item.externalId)
      record('decide', job.value, principal, {
        item: item.externalId, included: next.included, path: item.kind === 'page' ? next.targetPath : null,
        ...(resolution === undefined ? {} : { resolution }),
      })
      return ok(itemView({ ...item, ...next }))
    },

    async log(id, after, limit) {
      const job = await find(id)
      return job.ok ? ok(await jobs.listLog(id, after, limit)) : job
    },
    async logText(id) {
      const job = await find(id)
      return job.ok ? ok({ filename: `import-${id}.log`, parts: logLines(id) }) : job
    },
    async report(id, format, language, { section = format === 'csv' ? 'items' : 'all', hashFiles = false } = {}) {
      const record = await find(id)
      if (!record.ok) return record
      const job = await get(id)
      if (!job.ok) return job
      const inspection = createInspection(
        { jobs, origins: deps.origins, content: deps.content, target: deps.target, adapters: deps.adapters }, record.value, { hashFiles },
      )
      const name = section === 'checks' ? `import-${id}-checks` : `import-${id}`
      return ok({ filename: `${name}.${format}`, parts: reportParts(jobs, job.value, inspection, { format, language, section }) })
    },
  }
}
