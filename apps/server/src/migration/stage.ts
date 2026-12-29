/**
 * The first half of a job: find out what is in the source, read it into the
 * staging space, and plan the changes. Neither the source nor the wiki changes.
 */
import type { MigrationItemRecord, MigrationRepository } from '../repositories/migrations.ts'
import type { MigrationInventory, MigrationIssue, MigrationItem, MigrationLimits, SourceAsset, SourcePage, SourceUnsupported } from './adapter.ts'
import { createContentRedactor, type MigrationSecrets, type Redact } from './credentials.ts'
import { MigrationSourceError } from './errors.ts'
import { acceptedMime } from './file-types.ts'
import { sha256Hex, type MigrationFiles } from './files.ts'
import type { Planner } from './plan.ts'
import { migrationReference, replaceReferences } from './references.ts'
import type { JobRun } from './run.ts'
import type { OpenedSource } from './source.ts'
import {
  fidelityOf,
  itemIdOf,
  parseJson,
  stableJson,
  type StageCheckpoint,
  type StagedAsset,
  type StagedPage,
} from './staged.ts'

const PLAN_BATCH = 100
const MAX_TITLE = 255
const MAX_ISSUES = 200
const MAX_EXTERNAL_ID = 2_000
const MAX_MESSAGE = 1_000

export interface StageDeps {
  readonly jobs: MigrationRepository
  readonly files: MigrationFiles
  readonly limits: MigrationLimits
}

/** Applies `change` to every string in a value that came from an adapter. */
const mapStrings = <T>(value: T, change: Redact): T => {
  if (typeof value === 'string') return change(value) as T
  if (Array.isArray(value)) return value.map((part: unknown) => mapStrings(part, change)) as T
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([key, part]) => [key, mapStrings(part as unknown, change)])) as T
  }
  return value
}

export const cleanInventory = (inventory: MigrationInventory, redact: Redact): MigrationInventory => mapStrings(inventory, redact)

type ToRecord = (item: MigrationItem, position: number) => Promise<MigrationItemRecord>

const createStager = (run: JobRun, deps: StageDeps, secrets: MigrationSecrets, assetBytes: number): ToRecord => {
  const { job, redact } = run
  const withoutSecrets = createContentRedactor(secrets)
  // A link may carry a credential, and as part of a reference it is encoded. Databases refuse the zero byte.
  const clean: Redact = (text) =>
    withoutSecrets(replaceReferences(text, (reference) => migrationReference(mapStrings(reference, withoutSecrets))))
      .replaceAll('\u0000', '').toWellFormed()
  const now = Date.now()

  const base = (item: MigrationItem, position: number): MigrationItemRecord => {
    const issues = mapStrings((item.issues ?? []).slice(0, MAX_ISSUES), redact)
    return {
      id: itemIdOf(job.id, item.externalId),
      jobId: job.id,
      position,
      kind: item.kind === 'unsupported' ? 'other' : item.kind === 'unreadable' ? item.of : item.kind,
      externalId: item.externalId,
      title: (item.title.trim() || item.externalId).slice(0, MAX_TITLE).toWellFormed(),
      url: item.url ? redact(item.url).slice(0, 2_000) : null,
      targetId: crypto.randomUUID(),
      targetPath: null,
      data: JSON.stringify({ metadata: item.metadata }),
      sourceHash: '',
      size: 0,
      issues: JSON.stringify(issues),
      issueCount: issues.length,
      fidelity: fidelityOf(issues),
      included: !item.restricted,
      action: item.restricted ? 'none' : 'create',
      state: 'staged',
      reason: item.restricted ? 'restricted' : null,
      message: null,
      retryable: false,
      previous: null,
      updatedAt: now,
    }
  }

  const failed = (record: MigrationItemRecord, reason: string, message: string): MigrationItemRecord =>
    ({ ...record, state: 'failed', action: 'none', reason, message: redact(message).slice(0, MAX_MESSAGE) })

  const page = (item: SourcePage, position: number): MigrationItemRecord => {
    const { kind: _kind, externalId: _id, title, url: _url, issues = [], restricted: _restricted, ...staged } = item
    const { path: _path, metadata: _metadata, ...hashed } = staged
    const size = Buffer.byteLength(staged.content)
    const shortened: MigrationIssue[] = title.trim().length > MAX_TITLE
      ? [{ severity: 'lossy', code: 'title-shortened', message: `The title was cut off: ${title}`.slice(0, MAX_MESSAGE) }]
      : []
    const record: MigrationItemRecord = {
      ...base({ ...item, issues: [...shortened, ...issues] }, position), size, sourceHash: sha256Hex(stableJson({ ...hashed, title })),
    }
    return size > deps.limits.pageBytes
      ? failed(record, 'too-large', 'The text of the page is too large.')
      : { ...record, data: JSON.stringify(staged satisfies StagedPage) }
  }

  const asset = async (item: SourceAsset, position: number, load: SourceAsset['load']): Promise<MigrationItemRecord> => {
    const record = base(item, position)
    try {
      const bytes = await load(assetBytes)
      if (bytes.byteLength > assetBytes) throw new MigrationSourceError('too-large', 'The file is too large.')
      const filename = item.filename.split(/[/\\]/).at(-1)?.trim().slice(0, 200).toWellFormed() || 'file'
      const mime = await acceptedMime(bytes, filename, item.mime)
      if (!mime) {
        return { ...failed(record, 'asset-type', 'The content of the file does not match its name, or files of this type cannot be stored here.'), fidelity: 'unsupported', size: bytes.byteLength }
      }
      const staged: StagedAsset = { filename, mime, folder: item.folder ?? '', metadata: item.metadata }
      await deps.files.putFile(job.sourceKey, record.id, bytes)
      return { ...record, data: JSON.stringify(staged), size: bytes.byteLength, sourceHash: sha256Hex(`${sha256Hex(bytes)}\n${filename}`) }
    } catch (error) {
      // A source that is away for a moment stops the batch, and the job tries again.
      if (!(error instanceof MigrationSourceError) || error.retryable) throw error
      return failed(record, error.code, error.message)
    }
  }

  return async (source, position) => {
    if (!source.externalId || source.externalId.length > MAX_EXTERNAL_ID || clean(source.externalId) !== source.externalId) {
      throw new MigrationSourceError('external-id', 'The adapter gave an item without a usable id.')
    }
    const item = mapStrings(source, clean)
    if (item.kind === 'page') return page(item, position)
    if (item.kind === 'asset' && source.kind === 'asset') return await asset(item, position, (maxBytes) => source.load(maxBytes))
    if (item.kind === 'unreadable') return failed(base(item, position), item.code, item.message)
    const { code, message } = item as SourceUnsupported
    return {
      ...base(item, position), included: false, action: 'none', state: 'skipped',
      fidelity: 'unsupported', reason: code, message: redact(message).slice(0, MAX_MESSAGE),
    }
  }
}

const readSource = async (run: JobRun, deps: StageDeps, source: OpenedSource, assetBytes: number, start: StageCheckpoint | null): Promise<void> => {
  const toRecord = createStager(run, deps, source.secrets, assetBytes)
  let position = start?.step === 'read' ? start.position : 0
  if (!start) {
    await run.pause()
    await deps.jobs.removeItems(run.job.id, run.claimId)
  }
  for await (const { items, cursor } of source.read(start?.step === 'read' ? start.cursor : null)) {
    const records: MigrationItemRecord[] = []
    for (const item of items) {
      await run.pause()
      if (position >= deps.limits.items) {
        throw new MigrationSourceError('too-many-items', `The source contains more than ${deps.limits.items} pages and files.`)
      }
      records.push(await toRecord(item, position))
      position += 1
    }
    await run.addItems(records, { checkpoint: JSON.stringify({ step: 'read', cursor, position } satisfies StageCheckpoint) })
  }
}

const planItems = async (run: JobRun, deps: StageDeps, planner: Planner, step: 'place' | 'plan', from: number): Promise<void> => {
  for (let after = from; ;) {
    const items = await deps.jobs.listItems(run.job.id, { states: ['staged'] }, { after, limit: PLAN_BATCH })
    for (const { id, kind } of items) {
      await run.pause()
      const item = await deps.jobs.findItem(id)
      if (!item) continue
      const changes = step === 'place' ? await planner.place(item)
        : kind === 'page' ? (await planner.decidePage(item)).changes : await planner.decideAsset(item)
      await run.changeItem(id, changes)
    }
    const last = items.at(-1)
    if (!last) return
    after = last.position
    await run.advance({ checkpoint: JSON.stringify({ step, after } satisfies StageCheckpoint) })
  }
}

/** Reads and plans from wherever an earlier attempt stopped. */
export const stageJob = async (
  run: JobRun, deps: StageDeps, planner: Planner, openSource: () => Promise<OpenedSource>, assetBytes: number,
): Promise<void> => {
  const start = run.job.checkpoint ? parseJson<StageCheckpoint>(run.job.checkpoint) : null
  if (!start || start.step === 'read') await readSource(run, deps, await openSource(), assetBytes, start)
  if (start?.step !== 'plan') await planItems(run, deps, planner, 'place', start?.step === 'place' ? start.after : -1)
  await planItems(run, deps, planner, 'plan', start?.step === 'plan' ? start.after : -1)
}
