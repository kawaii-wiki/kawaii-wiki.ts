/**
 * The first half of a job: find out what is in the source, read it into the
 * staging space, and plan the changes. Neither the source nor the wiki changes.
 */
import type { ExternalGroupRecord, ExternalIdentityRecord, ImportedContentRepository } from '../repositories/imported-content.ts'
import type { ContentOriginRepository, MigrationItemRecord, MigrationRepository } from '../repositories/migrations.ts'
import type {
  MigrationInventory, MigrationIssue, MigrationItem, MigrationLimits, SourceAsset, SourceBase, SourceCell, SourcePage, SourcePerson,
  SourcePrincipal, SourceRevision, SourceUnsupported,
} from './adapter.ts'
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
  historyFileOf,
  identityIdOf,
  itemIdOf,
  parseJson,
  siteOf,
  sourceTime,
  stableJson,
  type StageCheckpoint,
  type StagedAsset,
  type StagedBase,
  type StagedPage,
} from './staged.ts'

const PLAN_BATCH = 100
const MAX_TITLE = 255
const MAX_ISSUES = 200
const MAX_EXTERNAL_ID = 2_000
const MAX_MESSAGE = 1_000
const MAX_PERSON = 255
const MAX_GONE = 1_000
/** Earlier versions of one page, all together. */
const MAX_HISTORY_BYTES = 20 * 1024 * 1024

export interface StageDeps {
  readonly jobs: MigrationRepository
  readonly files: MigrationFiles
  readonly limits: MigrationLimits
  readonly content: Pick<ImportedContentRepository, 'saveIdentities' | 'saveGroups'>
  readonly origins: Pick<ContentOriginRepository, 'listBySource'>
  /** A file over a connection that is not of the size the source says was cut off on the way. */
  readonly strictSizes: boolean
}

const timesOf = (page: SourcePage, now: number): StagedPage['times'] => {
  const created = sourceTime(page.provenance?.createdAt, now)
  const updated = sourceTime(page.provenance?.updatedAt, now)
  const createdAt = created ?? updated
  return createdAt === undefined ? undefined : { createdAt, updatedAt: Math.max(createdAt, updated ?? createdAt) }
}

const isPerson = (value: unknown): value is SourcePerson =>
  typeof value === 'object' && value !== null && typeof (value as SourcePerson).key === 'string'

/** The people in the cells of a row, so that an administrator can connect them. */
const peopleInCells = (values: Readonly<Record<string, SourceCell | null>>): SourcePerson[] =>
  Object.values(values).flatMap((value) => (Array.isArray(value) ? (value as readonly unknown[]).filter(isPerson) : []))

const peopleOf = ({ provenance, history = [], comments = [], row }: SourcePage): SourcePerson[] =>
  [
    provenance?.author, provenance?.editor, provenance?.owner, ...history.map(({ author }) => author), ...comments.map(({ author }) => author),
    ...peopleInCells(row?.values ?? {}),
  ].flatMap((person) => (person?.key ? [person] : []))

/** Whom the permissions of a page name, so that an administrator can connect them. */
const principalsOf = ({ restrictions = [], spaceReaders = [] }: SourcePage): SourcePrincipal[] =>
  [...restrictions.flatMap(({ view = [], edit = [] }) => [...view, ...edit]), ...spaceReaders].filter(({ key }) => key)

const groupsOf = (principals: readonly SourcePrincipal[], source: string, now: number): ExternalGroupRecord[] => {
  const found = new Map<string, ExternalGroupRecord>()
  for (const { kind, key, name = '' } of principals) {
    if (kind !== 'group') continue
    const id = identityIdOf(source, key)
    found.set(id, {
      id,
      site: siteOf(source),
      externalId: key.slice(0, MAX_PERSON),
      name: found.get(id)?.name || name.slice(0, MAX_PERSON),
      groupKey: null,
      mappedBy: null,
      mappedAt: null,
      createdAt: now,
    })
  }
  return [...found.values()]
}

const identitiesOf = (people: readonly SourcePerson[], source: string, now: number): ExternalIdentityRecord[] => {
  const found = new Map<string, ExternalIdentityRecord>()
  for (const { key, name = '', deactivated = false } of people) {
    const id = identityIdOf(source, key)
    const known = found.get(id)
    found.set(id, {
      id,
      site: siteOf(source),
      externalId: key.slice(0, MAX_PERSON),
      name: known?.name || name.slice(0, MAX_PERSON),
      deactivated: deactivated || (known?.deactivated ?? false),
      userId: null,
      mappedBy: null,
      mappedAt: null,
      createdAt: now,
    })
  }
  return [...found.values()]
}

/** The newest versions that fit. */
const historyWithin = (history: readonly SourceRevision[]): SourceRevision[] => {
  const kept: SourceRevision[] = []
  let bytes = 0
  for (const revision of [...history].sort((a, b) => b.version - a.version)) {
    bytes += Buffer.byteLength(revision.content)
    if (bytes > MAX_HISTORY_BYTES) break
    kept.unshift(revision)
  }
  return kept
}

const withoutChecksum = (metadata: StagedAsset['metadata']) => {
  const { sha256: _sha256, ...rest } = metadata ?? {}
  return rest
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

/** What a job noted of the batch that was being read when it stopped. */
type Noted = ReadonlyMap<string, MigrationItemRecord>

const createStager = (run: JobRun, deps: StageDeps, secrets: MigrationSecrets, assetBytes: number, noted: Noted): ToRecord => {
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

  const page = async (item: SourcePage, position: number): Promise<MigrationItemRecord> => {
    const { kind: _kind, externalId: _id, title, url: _url, issues = [], history = [], ...staged } = item
    // Who wrote it, what was said about it and where it stands do not change what the page says, nor do the
    // cells of its row, which are compared one by one.
    const {
      path: _path, metadata: _metadata, restricted: _restricted, parent: _parent, provenance: _provenance, comments: _comments,
      restrictions: _restrictions, spaceReaders: _spaceReaders, row, ...hashed
    } = staged
    const size = Buffer.byteLength(staged.content) + (row ? Buffer.byteLength(JSON.stringify(row)) : 0)
    const shortened: MigrationIssue[] = title.trim().length > MAX_TITLE
      ? [{ severity: 'lossy', code: 'title-shortened', message: `The title was cut off: ${title}`.slice(0, MAX_MESSAGE) }]
      : []
    const revisions = historyWithin(history).map((revision) => ({ ...revision, title: revision.title.slice(0, MAX_TITLE).toWellFormed() }))
    const cut: MigrationIssue[] = revisions.length < history.length
      ? [{ severity: 'lossy', code: 'history-cut', message: `Only the newest ${revisions.length} of ${history.length} earlier versions fit.` }]
      : []
    const record: MigrationItemRecord = {
      ...base({ ...item, issues: [...shortened, ...cut, ...issues] }, position), size, sourceHash: sha256Hex(stableJson({ ...hashed, title })),
    }
    if (size > deps.limits.pageBytes) return failed(record, 'too-large', 'The text of the page is too large.')
    const principals = principalsOf(item)
    const users = principals.filter(({ kind }) => kind === 'user')
    await deps.content.saveIdentities(identitiesOf([...peopleOf(item), ...users], job.source ?? '', now))
    await deps.content.saveGroups(groupsOf(principals, job.source ?? '', now))
    if (revisions.length) await deps.files.putFile(job.sourceKey, historyFileOf(record.id), new TextEncoder().encode(JSON.stringify(revisions)))
    const times = timesOf(item, now)
    const data: StagedPage = { ...staged, ...(times ? { times } : {}), ...(revisions.length ? { revisions: revisions.length } : {}) }
    return { ...record, data: JSON.stringify(data) }
  }

  const database = (item: SourceBase, position: number): MigrationItemRecord => {
    const { kind: _kind, externalId: _id, title, url: _url, issues = [], ...staged } = item
    const record: MigrationItemRecord = {
      ...base(item, position), sourceHash: sha256Hex(stableJson({ ...staged, title })), size: Buffer.byteLength(JSON.stringify(staged)),
      issues: JSON.stringify(mapStrings(issues.slice(0, MAX_ISSUES), redact)),
    }
    if (record.size > deps.limits.pageBytes) return failed(record, 'too-large', 'The description of the database is too large.')
    return { ...record, data: JSON.stringify(staged satisfies StagedBase) }
  }

  /**
   * The content that an earlier attempt loaded of this file, when the source
   * still says the same of it. Only the content: whether the file is restricted,
   * and where it goes, is taken from what was read now.
   */
  const loadedBefore = async (item: SourceAsset, id: string): Promise<Uint8Array | null> => {
    const known = noted.get(id)
    if (known?.kind !== 'asset' || known.state !== 'staged') return null
    const staged = parseJson<StagedAsset>(known.data)
    if (stableJson(withoutChecksum(staged.metadata)) !== stableJson(item.metadata ?? {})) return null
    const bytes = await deps.files.getFile(job.sourceKey, id)
    return bytes && sha256Hex(bytes) === staged.metadata?.sha256 ? bytes : null
  }

  const asset = async (item: SourceAsset, position: number, load: SourceAsset['load']): Promise<MigrationItemRecord> => {
    const record = base(item, position)
    try {
      const isWhole = (bytes: Uint8Array) => item.expectedSize === undefined || bytes.byteLength === item.expectedSize
      const earlier = await loadedBefore(item, record.id)
      let bytes = earlier && (!deps.strictSizes || isWhole(earlier)) ? earlier : await load(assetBytes)
      // A download that ended early is asked for once more.
      if (deps.strictSizes && !isWhole(bytes) && bytes.byteLength <= assetBytes) bytes = await load(assetBytes)
      if (bytes.byteLength > assetBytes) throw new MigrationSourceError('too-large', 'The file is too large.')
      const size = `The source says that the file has ${item.expectedSize} bytes, and ${bytes.byteLength} arrived.`
      if (!isWhole(bytes) && deps.strictSizes) throw new MigrationSourceError('size-mismatch', size)
      const filename = item.filename.split(/[/\\]/).at(-1)?.trim().slice(0, 200).toWellFormed() || 'file'
      const mime = await acceptedMime(bytes, filename, item.mime)
      if (!mime) {
        return { ...failed(record, 'asset-type', 'The content of the file does not match its name, or files of this type cannot be stored here.'), fidelity: 'unsupported', size: bytes.byteLength }
      }
      const checksum = sha256Hex(bytes)
      const staged: StagedAsset = {
        filename, mime, folder: item.folder ?? '', metadata: { ...item.metadata, sha256: checksum },
        ...(item.restricted ? { restricted: true } : {}),
        ...(item.pageExternalId ? { pageExternalId: item.pageExternalId } : {}),
      }
      await deps.files.putFile(job.sourceKey, record.id, bytes)
      const issues = isWhole(bytes)
        ? parseJson<MigrationIssue[]>(record.issues)
        : [...parseJson<MigrationIssue[]>(record.issues), { severity: 'lossy', code: 'size-mismatch', message: size } satisfies MigrationIssue]
      return {
        ...record, data: JSON.stringify(staged), size: bytes.byteLength, sourceHash: sha256Hex(`${checksum}\n${filename}`),
        issues: JSON.stringify(issues), issueCount: issues.length, fidelity: fidelityOf(issues),
      }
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
    if (item.kind === 'page') return await page(item, position)
    if (item.kind === 'base') return database(item, position)
    if (item.kind === 'asset' && source.kind === 'asset') return await asset(item, position, (maxBytes) => source.load(maxBytes))
    if (item.kind === 'unreadable') return failed(base(item, position), item.code, item.message)
    const { code, message } = item as SourceUnsupported
    return {
      ...base(item, position), included: false, action: 'none', state: 'skipped',
      fidelity: 'unsupported', reason: code, message: redact(message).slice(0, MAX_MESSAGE),
    }
  }
}

/**
 * Takes out what was noted from `position` on: files of the batch that an
 * interrupted attempt was reading. The batch is read again as a whole, and the
 * source may say something else of it by now: a restriction may be new.
 */
const takeNoted = async (run: JobRun, deps: StageDeps, position: number): Promise<Noted> => {
  const noted = new Map<string, MigrationItemRecord>()
  for (let after = position - 1; ;) {
    const items = await deps.jobs.listItems(run.job.id, {}, { after, limit: PLAN_BATCH })
    for (const { id } of items) {
      const item = await deps.jobs.findItem(id)
      if (item) noted.set(id, item)
    }
    const last = items.at(-1)
    if (!last) break
    after = last.position
  }
  if (noted.size) await deps.jobs.removeItems(run.job.id, run.claimId, position)
  return noted
}

const readSource = async (run: JobRun, deps: StageDeps, source: OpenedSource, assetBytes: number, start: StageCheckpoint | null): Promise<void> => {
  const noted = start?.step === 'read' ? await takeNoted(run, deps, start.position) : new Map<string, MigrationItemRecord>()
  const toRecord = createStager(run, deps, source.secrets, assetBytes, noted)
  let position = start?.step === 'read' ? start.position : 0
  if (!start) {
    await run.pause()
    await deps.jobs.removeItems(run.job.id, run.claimId)
    // Noted before anything is read, so that a later attempt keeps the files that this one brings. Not through
    // the run: nothing has come along yet, so this does not count against the attempts that are left.
    const checkpoint = JSON.stringify({ step: 'read', cursor: null, position: 0 } satisfies StageCheckpoint)
    await deps.jobs.addItems(run.job.id, run.claimId, [], { checkpoint })
  }
  for await (const { items, cursor } of source.read(start?.step === 'read' ? start.cursor : null)) {
    const records: MigrationItemRecord[] = []
    for (const item of items) {
      await run.pause()
      if (position >= deps.limits.items) {
        throw new MigrationSourceError('too-many-items', `The source contains more than ${deps.limits.items} pages and files.`)
      }
      const record = await toRecord(item, position)
      // A file that has arrived is noted at once, so that an interruption does not load it again.
      if (record.kind === 'asset' && record.state === 'staged') {
        // Noting once more what an earlier attempt noted gets the job no further: a batch that fails must run out.
        if (noted.has(record.id)) await run.addItemsAgain([record])
        else await run.addItems([record], {})
      }
      records.push(record)
      position += 1
    }
    await run.addItems(records, { checkpoint: JSON.stringify({ step: 'read', cursor, position } satisfies StageCheckpoint) })
  }
}

/** A page is placed after the one that it stands below, which the source may give later. */
const placeItem = async (
  run: JobRun, deps: StageDeps, planner: Planner, item: MigrationItemRecord, seen = new Set<string>(),
): Promise<void> => {
  if (item.kind === 'page') {
    if (item.targetPath !== null) return
    const { parent } = parseJson<StagedPage>(item.data)
    seen.add(item.externalId)
    if (parent && !seen.has(parent.externalId)) {
      const above = await deps.jobs.findItem(itemIdOf(run.job.id, parent.externalId))
      if (above?.kind === 'page' && above.state === 'staged') await placeItem(run, deps, planner, above, seen)
    }
  }
  await run.changeItem(item.id, await planner.place(item))
}

/** Forgets the place of a page that no administrator chose. */
const unplaceItem = async (run: JobRun, item: MigrationItemRecord): Promise<void> => {
  if (item.kind === 'page' && !parseJson<StagedPage>(item.data).chosenPath) await run.changeItem(item.id, { targetPath: null })
}

const decided = async (planner: Planner, kind: MigrationItemRecord['kind'], item: MigrationItemRecord) => {
  if (kind === 'page') return (await planner.decidePage(item)).changes
  return await (kind === 'base' ? planner.decideBase(item) : planner.decideAsset(item))
}

const planItems = async (run: JobRun, deps: StageDeps, planner: Planner, step: 'unplace' | 'place' | 'plan', from: number): Promise<void> => {
  for (let after = from; ;) {
    const items = await deps.jobs.listItems(run.job.id, { states: ['staged'] }, { after, limit: PLAN_BATCH })
    for (const { id, kind } of items) {
      await run.pause()
      const item = await deps.jobs.findItem(id)
      if (!item) continue
      if (step === 'unplace') await unplaceItem(run, item)
      else if (step === 'place') await placeItem(run, deps, planner, item)
      else await run.changeItem(id, await decided(planner, kind, item))
    }
    const last = items.at(-1)
    if (!last) return
    after = last.position
    await run.advance({ checkpoint: JSON.stringify({ step, after } satisfies StageCheckpoint) })
  }
}

/**
 * Notes pages of an earlier import that the source no longer gives: deleted or
 * moved to the trash there, or not selected this time. They stay in the wiki.
 */
const noteGone = async (run: JobRun, deps: StageDeps): Promise<void> => {
  const known = (await deps.origins.listBySource(run.job.source ?? '', 'page'))
    .map((origin) => ({ ...origin, space: parseJson<{ spaceKey?: string }>(origin.metadata).spaceKey }))
  if (!known.some(({ space }) => space)) return
  const found = new Set((await deps.jobs.findItems(known.map(({ externalId }) => itemIdOf(run.job.id, externalId))))
    .map(({ externalId }) => externalId))
  // Only spaces that this job reads say anything about their pages.
  const read = new Set(known.filter(({ externalId }) => found.has(externalId)).map(({ space }) => space))
  const gone = known.filter(({ externalId, space }) => !found.has(externalId) && read.has(space))
  for (const { externalId, url } of gone.slice(0, MAX_GONE)) {
    await run.log('warning', 'gone-from-source', `The source no longer gives ${externalId}${url ? ` (${url})` : ''}. The wiki keeps what was imported.`)
  }
  if (gone.length > MAX_GONE) await run.log('warning', 'gone-from-source', `And ${gone.length - MAX_GONE} more.`)
}

/** Reads and plans from wherever an earlier attempt stopped. */
export const stageJob = async (
  run: JobRun, deps: StageDeps, planner: Planner, openSource: () => Promise<OpenedSource>, assetBytes: number,
): Promise<void> => {
  const start = run.job.checkpoint ? parseJson<StageCheckpoint>(run.job.checkpoint) : null
  if (!start || start.step === 'read') await readSource(run, deps, await openSource(), assetBytes, start)
  if (start?.step === 'unplace') await planItems(run, deps, planner, 'unplace', start.after)
  if (start?.step !== 'plan') await planItems(run, deps, planner, 'place', start?.step === 'place' ? start.after : -1)
  await planItems(run, deps, planner, 'plan', start?.step === 'plan' ? start.after : -1)
  if (start?.step !== 'plan' && start?.step !== 'unplace') await noteGone(run, deps)
}
