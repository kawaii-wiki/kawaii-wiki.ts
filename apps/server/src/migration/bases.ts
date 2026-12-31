/**
 * The databases of a source. Each becomes a Base on its page, and its pages become the rows. The pages
 * come first, as every page does; then the Bases with their plain properties, then the relations, which
 * need both of their Bases, then what is computed, the cells, the links between rows and the views.
 *
 * Cells follow the page of their row, so they are only written where that page keeps out whom the source
 * keeps out. Every step looks at what is there before it writes, so that an attempt that stopped half
 * way goes on, a later import adds only what it does not know, and what people changed here stays.
 */
import {
  type BaseProperty,
  type Json,
  type Principal,
  type SelectOption,
  type ViewConfig,
  dateText,
  optionsOf,
  parseConfig,
  parseValue,
  readViewConfig,
  TITLE_PROPERTY,
  VALUE_LIMITS,
} from '@kawaii-wiki/core'
import type { ContentOriginRecord, ContentOriginRepository, MigrationItemChanges, MigrationItemRecord } from '../repositories/migrations.ts'
import type { PageRecord } from '../repositories/pages.ts'
import type { BaseImports, ImportedSchema } from '../services/base-imports.ts'
import { isCovered } from './access.ts'
import type { MigrationIssue, SourceCell, SourceOpaque, SourcePerson, SourceProperty } from './adapter.ts'
import { sha256Hex } from './files.ts'
import { createItemWork, type ItemDeps } from './items.ts'
import { KEPT_BY_REVIEW, REPLACED_BY_REVIEW, type Planner } from './plan.ts'
import type { JobRun } from './run.ts'
import type { MigrationTarget } from './target.ts'
import {
  fidelityOf,
  identityIdOf,
  itemIdOf,
  originIdOf,
  parseJson,
  rowExternalId,
  stableId,
  stableJson,
  type JobOptions,
  type RowChange,
  type StagedBase,
  type StagedPage,
} from './staged.ts'

const MAX_PROPERTIES = 200
const MAX_OPTIONS = 200
const MAX_LINKS = 100
const MAX_ISSUES = 200
const ORIGINS_AT_A_TIME = 500
/** Formulas and rollups build on one another; so many passes settle every chain that a Base allows. */
const COMPUTED_PASSES = 8
const COMPUTED = new Set(['formula', 'rollup'])
/** Why a page is not written and still has its row brought up to date: its cells are compared one by one. */
const ROW_STAYS: ReadonlySet<string> = new Set(['unchanged', 'changed-here', KEPT_BY_REVIEW])
const WITH_OPTIONS = new Set(['select', 'status', 'multi_select'])

/** What imports know of a Base, noted with where it came from. */
interface BaseNote {
  readonly pageExternalId: string
  /** By key in the source: the id of the property here, or '' for one that does not come. */
  properties: Record<string, string>
  /** By property key: by option key, the id of the option here. */
  options: Record<string, Record<string, string>>
  /** By view key: the id of the view here. */
  views: Record<string, string>
  /** What this wiki has no counterpart for, as the source describes it. */
  opaque: readonly SourceOpaque[]
  rows?: number
  templates?: number
  /** What the adapter noted, such as the ids in the source and the version of its API. */
  source?: Readonly<Record<string, unknown>>
  /** How the Base was when an import was done with it. A rollback takes it away only while it is so. */
  fingerprint?: string
}

interface RowNote {
  readonly base: string
  /** By property id: the hash of what an import last wrote there. */
  readonly cells: Readonly<Record<string, string>>
}

interface FoundBase {
  readonly externalId: string
  readonly schema: ImportedSchema
  readonly note: BaseNote
  readonly origin: ContentOriginRecord
  /** The item of this job, when the source gave the Base this time. */
  readonly item: MigrationItemRecord | undefined
}

const hashOf = (value: Json | undefined): string => sha256Hex(stableJson(value ?? null))
const isPerson = (value: unknown): value is SourcePerson =>
  typeof value === 'object' && value !== null && typeof (value as SourcePerson).key === 'string'

/**
 * The cells of a row that somebody has changed here since an import wrote them, by property id. Applying a
 * version that was chosen over this wiki's writes over them, apart from what it does to the text of the page.
 */
export const cellsChangedHere = async (
  { origins, target }: { readonly origins: Pick<ContentOriginRepository, 'find'>; readonly target: Pick<MigrationTarget, 'bases'> },
  source: string, pageExternalId: string, pageId: string,
): Promise<string[]> => {
  const [noted] = await origins.find([originIdOf(source, rowExternalId(pageExternalId))])
  if (noted?.kind !== 'row' || noted.targetId !== pageId) return []
  const row = (await target.bases.rows([pageId])).get(pageId)
  if (!row) return []
  return Object.entries(parseJson<RowNote>(noted.metadata).cells).filter(([id, hash]) => hashOf(row.values[id]) !== hash).map(([id]) => id)
}

/** Whether the source has other values for a row than the last import had, so that its cells are written again. */
export const isRowChangedInSource = async (
  origins: Pick<ContentOriginRepository, 'find'>, source: string, pageExternalId: string, pageId: string,
  values: Readonly<Record<string, unknown>>,
): Promise<boolean> => {
  const [noted] = await origins.find([originIdOf(source, rowExternalId(pageExternalId))])
  return noted?.kind === 'row' && noted.targetId === pageId && noted.sourceHash !== hashOf(values as unknown as Json)
}

/** A row that a job wrote, against how it is now. Null when the item wrote none. */
const writtenRowOf = async (bases: MigrationTarget['bases'], item: MigrationItemRecord) => {
  const staged = item.data ? parseJson<StagedPage>(item.data) : undefined
  const change = staged?.rowChange
  if (!staged || !change) return null
  const current = (await bases.rows([item.targetId])).get(item.targetId)
  const schema = current?.baseId === change.baseId ? await bases.schema(change.baseId) : null
  const relations = new Set(schema?.properties.flatMap(({ id, type }) => (type === 'relation' ? [id] : [])))
  const isAsWritten = (id: string): boolean => hashOf(current?.values[id]) === hashOf(change.after[id])
  const ids = [...new Set([...Object.keys(current?.values ?? {}), ...Object.keys(change.after)])]
  return { staged, change, current: schema ? current! : null, relations, isAsWritten, ids }
}

/** Why a Base that the job made stays when it holds `rows` rows that stay, or null when it can go. */
const whyBaseStays = (
  jobId: string, origin: ContentOriginRecord | undefined, schema: ImportedSchema, rows: number,
): { readonly reason: string; readonly message: string | null } | null => {
  if (origin && origin.jobId !== jobId) return { reason: 'imported-again', message: null }
  const fingerprint = origin && parseJson<BaseNote>(origin.metadata).fingerprint
  if (fingerprint && fingerprint !== fingerprintOf(schema)) return { reason: 'changed-here', message: null }
  return schema.extras > 0 || rows > 0 ? { reason: 'in-use', message: 'base' } : null
}

/**
 * What `rollBack` of a job would do with the rows and Bases that it made, without doing any of it:
 * the pages whose row or Base goes, the pages whose Base stays, and how many Bases go and stay.
 */
export const foreseeBaseRollBack = async (
  { jobs, origins, target }: Pick<ItemDeps, 'jobs' | 'origins' | 'target'>, job: { readonly id: string; readonly source: string | null },
) => {
  const bases = target.bases
  const source = job.source ?? ''
  /** One item at a time, with a turn for other requests between batches: the text of many pages is not held at once. */
  const each = async (filter: Parameters<typeof jobs.listItems>[1], visit: (item: MigrationItemRecord) => Promise<void>): Promise<void> => {
    for (let after = -1; ;) {
      const batch = await jobs.listItems(job.id, filter, { after, limit: 200 })
      for (const { id, position } of batch) {
        const item = await jobs.findItem(id)
        if (item) await visit(item)
        after = position
      }
      if (!batch.length) return
      await new Promise((resolve) => setImmediate(resolve))
    }
  }

  type Row = NonNullable<Awaited<ReturnType<typeof writtenRowOf>>>
  const written: Array<Omit<Row, 'staged' | 'current'> & { readonly targetId: string; readonly current: NonNullable<Row['current']> }> = []
  await each({ kind: 'page', states: ['applied', 'skipped'] }, async (item) => {
    const row = await writtenRowOf(bases, item)
    if (!row?.current) return
    // Only what a row is judged by.
    const { change, current, relations, isAsWritten, ids } = row
    written.push({ targetId: item.targetId, change, current, relations, isAsWritten, ids })
  })
  // Links that the job wrote are taken out first, so only the links of others keep a new row.
  const unlinked = new Map<string, number>()
  for (const { change, current, relations, isAsWritten, ids } of written) {
    if (change.added && !ids.every(isAsWritten)) continue
    for (const id of ids.filter((id) => relations.has(id) && isAsWritten(id))) {
      for (const linked of (current.values[id] ?? []) as readonly string[]) unlinked.set(linked, (unlinked.get(linked) ?? 0) + 1)
    }
  }
  const goingRows = new Set<string>()
  const rowsGoing = new Map<string, number>()
  for (const { targetId, change, current, relations, isAsWritten, ids } of written) {
    const isGoing = change.added && current.linkedFrom <= (unlinked.get(targetId) ?? 0)
      && ids.every((id) => isAsWritten(id) || (relations.has(id) && current.values[id] === undefined))
    if (!isGoing) continue
    goingRows.add(targetId)
    rowsGoing.set(change.baseId, (rowsGoing.get(change.baseId) ?? 0) + 1)
  }

  const going = new Map<string, { readonly pageId: string; readonly related: StagedBase['related'] }>()
  const stayingPages = new Set<string>()
  let kept = 0
  await each({ kind: 'base', states: ['writing', 'written', 'applied', 'withdrawing'] }, async (item) => {
    if (item.action !== 'create') return
    const schema = await bases.schema(item.targetId)
    if (!schema) return
    const [origin] = await origins.find([originIdOf(source, item.externalId)])
    if (whyBaseStays(job.id, origin, schema, await bases.rowCount(schema.id) - (rowsGoing.get(schema.id) ?? 0))) {
      kept += 1
      stayingPages.add(schema.pageId)
    } else going.set(schema.id, { pageId: schema.pageId, related: parseJson<StagedBase>(item.data).related })
  })
  for (let changed = true; changed;) {
    changed = false
    const ours = new Set([...going.values()].flatMap(({ related = [] }) => related.map(({ baseId, propertyId }) => `${baseId}/${propertyId}`)))
    for (const [baseId, { pageId }] of going) {
      const into = await bases.relationsInto(baseId)
      if (into.every((other) => going.has(other.baseId) || ours.has(`${other.baseId}/${other.propertyId}`))) continue
      going.delete(baseId)
      stayingPages.add(pageId)
      kept += 1
      changed = true
    }
  }
  return { goingRows, goingPages: new Set([...going.values()].map(({ pageId }) => pageId)), stayingPages, removed: going.size, kept }
}

const freeName = (wanted: string, taken: readonly { readonly name: string }[]): string => {
  const base = wanted.trim().slice(0, VALUE_LIMITS.propertyName) || 'Property'
  for (let number = 1; ; number += 1) {
    const name = number === 1 ? base : `${base.slice(0, VALUE_LIMITS.propertyName - 5)} ${number}`
    if (!taken.some((property) => property.name === name)) return name
  }
}

/** What a Base looked like when a job was done with it. */
const fingerprintOf = ({ name, description, kind, archived, locked, properties, views }: ImportedSchema): string =>
  sha256Hex(stableJson({ name, description, kind, archived, locked, properties, views }))

const issue = (code: string, message: string, position?: string): MigrationIssue =>
  ({ severity: 'lossy', code, message: message.slice(0, 1_000), ...(position === undefined ? {} : { position: position.slice(0, 300) }) })

/** What the cells of a row hold, as a decision about its page notes it. */
export const cellHashes = async (bases: Pick<BaseImports, 'rows'>, pageId: string): Promise<Record<string, string>> =>
  Object.fromEntries(Object.entries((await bases.rows([pageId])).get(pageId)?.values ?? {}).map(([id, value]) => [id, hashOf(value)]))

/**
 * What to write into cells: what the source says now, except where somebody has changed the cell since an
 * import wrote it. `known` are the hashes of what imports wrote. `current` is null for a new row. `takes`
 * names the cells that get what the source says whatever they hold. `undefined` leaves a cell as it is.
 */
const merge = (
  current: Readonly<Record<string, Json>> | null, known: Readonly<Record<string, string>>,
  incoming: Readonly<Record<string, Json | undefined>>, takes: (id: string) => boolean,
) => {
  const write: Record<string, Json | null> = {}
  const hashes: Record<string, string> = {}
  const changedHere: string[] = []
  for (const [id, next] of Object.entries(incoming)) {
    if (next === undefined) continue
    const now = current?.[id] ?? null
    const hash = hashOf(next)
    if (hashOf(now) === hash) {
      hashes[id] = hash
    } else if (!current || takes(id) || (known[id] === undefined ? now === null : hashOf(now) === known[id])) {
      write[id] = next
      hashes[id] = hash
    } else if (known[id] !== hash) {
      changedHere.push(id)
    }
  }
  return { write, hashes, changedHere }
}

export const createBaseWork = (run: JobRun, deps: ItemDeps, planner: Planner, principal: Principal) => {
  const { target, jobs, origins, content: people } = deps
  const bases = target.bases
  const work = createItemWork(run, deps)
  const source = run.job.source ?? ''
  const { conflicts, restrictedSpace } = parseJson<JobOptions>(run.job.options).target
  const replace = conflicts === 'replace'

  const originOf = async (externalId: string): Promise<ContentOriginRecord | undefined> =>
    (await origins.find([originIdOf(source, externalId)]))[0]
  const itemFor = async (externalId: string): Promise<MigrationItemRecord | undefined> =>
    await jobs.findItem(itemIdOf(run.job.id, externalId))

  const saveOrigin = async (
    externalId: string, kind: 'base' | 'row', targetId: string, sourceHash: string, metadata: BaseNote | RowNote, url: string | null = null,
  ): Promise<void> => await origins.save({
    id: originIdOf(source, externalId), source, externalId, kind, targetId, targetVersion: 0, sourceHash, appliedHash: '', url,
    metadata: JSON.stringify(metadata), jobId: run.job.id, importedAt: Date.now(),
  })

  /** The pages here of pages of the source, by their names there. */
  const pageIdsOf = async (externalIds: readonly string[]): Promise<Map<string, string>> => {
    const found = new Map<string, string>()
    for (let start = 0; start < externalIds.length; start += ORIGINS_AT_A_TIME) {
      const ids = externalIds.slice(start, start + ORIGINS_AT_A_TIME).map((externalId) => originIdOf(source, externalId))
      for (const origin of await origins.find(ids)) if (origin.kind === 'page') found.set(origin.externalId, origin.targetId)
    }
    return found
  }

  /** Adds remarks to an item, once each. */
  const remark = async (item: MigrationItemRecord, found: readonly MigrationIssue[]): Promise<MigrationItemRecord> => {
    if (!found.length) return item
    const issues = parseJson<MigrationIssue[]>(item.issues)
    const known = new Set(issues.map(({ code, position, message }) => `${code}\n${position}\n${message}`))
    for (const next of found) {
      const key = `${next.code}\n${next.position}\n${next.message}`
      if (issues.length >= MAX_ISSUES || known.has(key)) continue
      known.add(key)
      issues.push(next)
    }
    return await work.change(item, { issues: JSON.stringify(issues), issueCount: issues.length, fidelity: fidelityOf(issues) })
  }

  /** The page of this source that is in the wiki. */
  const pageOf = async (externalId: string): Promise<PageRecord | undefined> => {
    const origin = await originOf(externalId)
    const page = origin?.kind === 'page' ? await target.pageById(origin.targetId) : undefined
    return page?.lifecycle === 'active' ? page : undefined
  }

  /**
   * Whether what belongs to a page of the source may be put on this page of the wiki: everybody may see it
   * in the source, an administrator has said so, or the page keeps out whom the source keeps out.
   */
  const mayHold = async (item: MigrationItemRecord, page: PageRecord): Promise<boolean> => {
    const { restricted, includedByAdmin } = parseJson<StagedPage>(item.data || '{}')
    if (!restricted || includedByAdmin) return true
    // Without restrictions to set here and no space for restricted content, only an administrator includes such an item.
    if (!planner.mapsRestrictions && !restrictedSpace) return item.included
    if (await target.isPrivatePlace(page.path)) return true
    if (!planner.mapsRestrictions) return false
    const access = await planner.accessOf({ ...item, targetPath: page.path })
    return access.kind === 'restrict' && isCovered(await target.restrictionsHolding(page.path), access.views)
  }

  /** The Base of this source that can be written. Not one that is left out of this job. */
  const baseOf = async (externalId: string): Promise<FoundBase | undefined> => {
    const item = await itemFor(externalId)
    if (item && (item.kind !== 'base' || !item.included || item.state === 'failed')) return undefined
    const origin = await originOf(externalId)
    if (origin?.kind !== 'base') return undefined
    const schema = await bases.schema(origin.targetId)
    return schema && !schema.archived ? { externalId, schema, note: parseJson<BaseNote>(origin.metadata), origin, item } : undefined
  }

  /** Saves what has been noted of a Base so far. Its hash is only noted once all of it is done. */
  const note = async (base: FoundBase, sourceHash = base.origin.sourceHash): Promise<void> =>
    await saveOrigin(base.externalId, 'base', base.schema.id, sourceHash, base.note, base.origin.url)

  const added = async (item: MigrationItemRecord): Promise<void> => {
    const staged = parseJson<StagedBase>((await jobs.findItem(item.id))!.data)
    if (!staged.added) await work.change(item, { data: JSON.stringify({ ...staged, added: true }) })
  }

  const optionFor = (baseId: string, key: string, { key: optionKey, name, color, group }: NonNullable<SourceProperty['options']>[number]) => ({
    id: stableId(`${baseId}\n${key}\noption\n${optionKey}`), name: name.trim().slice(0, VALUE_LIMITS.optionName), color, group,
  })

  /** Options that the property does not have yet, joined with those of the same name. */
  const addOptions = (
    baseId: string, wanted: SourceProperty, options: SelectOption[], known: Record<string, string>, found: MigrationIssue[],
  ): SelectOption[] => {
    const next = [...options]
    for (const option of wanted.options ?? []) {
      if (Object.hasOwn(known, option.key)) continue
      const made = optionFor(baseId, wanted.key, option)
      const same = next.find(({ id, name }) => id === made.id || name === made.name)
      if (same) known[option.key] = same.id
      else if (!made.name || next.length >= MAX_OPTIONS) found.push(issue('base-options-cut', `An option of “${wanted.name}” does not come.`, wanted.name))
      else {
        next.push(made as SelectOption)
        known[option.key] = made.id
      }
    }
    return next
  }

  /** Changes the options of a property, checked and coloured as those that somebody adds here. */
  const saveOptions = async (baseId: string, property: BaseProperty, options: readonly SelectOption[]): Promise<void> => {
    const config = parseConfig(property, { ...property.config, options })
    if (!config.ok) throw new Error(config.error.message)
    await bases.setOptions(baseId, property.id, config.value.options!)
  }

  /** The plain properties that are not known yet, and new options of those that are. */
  const addPlain = async (base: FoundBase, staged: StagedBase): Promise<MigrationIssue[]> => {
    const { schema, note: known } = base
    const found: MigrationIssue[] = []
    const fresh: BaseProperty[] = []
    for (const wanted of staged.properties) {
      if (wanted.type === 'relation' || COMPUTED.has(wanted.type)) continue
      const id = known.properties[wanted.key] ?? stableId(`${schema.id}\nproperty\n${wanted.key}`)
      const existing = schema.properties.find((property) => property.id === id)
      if (existing) {
        known.properties[wanted.key] = id
        if (!WITH_OPTIONS.has(existing.type) || !wanted.options?.length || wanted.optionsFromRows) continue
        const ids = { ...known.options[wanted.key] }
        const options = addOptions(schema.id, wanted, [...optionsOf(existing)], ids, found)
        if (options.length > optionsOf(existing).length) {
          if (schema.locked) {
            found.push(issue('base-locked', 'The Base is locked here, so what the source added to it does not come.'))
            continue
          }
          await saveOptions(schema.id, existing, options)
        }
        known.options[wanted.key] = ids
        continue
      }
      // Known and gone: somebody has removed it here.
      if (wanted.key in known.properties) continue
      if (schema.locked) {
        found.push(issue('base-locked', 'The Base is locked here, so what the source added to it does not come.'))
        continue
      }
      const ids: Record<string, string> = {}
      const options = WITH_OPTIONS.has(wanted.type)
        ? addOptions(schema.id, wanted.optionsFromRows ? { ...wanted, options: [] } : wanted, [], ids, found) : undefined
      const draft = { id, name: freeName(wanted.name, [...schema.properties, ...fresh]), type: wanted.type }
      const config = parseConfig(draft, { options, numberFormat: wanted.numberFormat, currency: wanted.currency })
      if (!config.ok || schema.properties.length + fresh.length >= MAX_PROPERTIES) {
        found.push(issue('base-property-left-out', `The property “${wanted.name}” could not be made here.`, wanted.name))
        known.properties[wanted.key] = ''
        continue
      }
      fresh.push({ ...draft, config: config.value })
      known.properties[wanted.key] = id
      known.options[wanted.key] = ids
    }
    await bases.addProperties(schema.id, fresh)
    // Noted afterwards: an attempt that stops before this finds the properties by their ids.
    await note(base)
    if (fresh.length && base.item) await added(base.item)
    return found
  }

  /** Makes the Base, when it is new, with what needs nothing else. */
  const createBase = async (start: MigrationItemRecord): Promise<void> => {
    let item = start
    if (item.state === 'staged') {
      const changes = await planner.decideBase(item)
      if (changes.action === 'none') return void await work.change(item, { ...changes, state: changes.reason === 'invalid' ? 'failed' : 'skipped' })
      item = await work.change(item, { ...changes, state: 'writing' })
    }
    const staged = parseJson<StagedBase>(item.data)
    const holder = await itemFor(staged.pageExternalId)
    const leave = async (reason: string): Promise<void> => void await work.change(item, { state: 'skipped', action: 'none', reason })
    let schema = await bases.schema(item.targetId)
    // Gone although there was one, or this job has made it before: somebody has deleted it, and it stays so.
    if (!schema && (item.action !== 'create' || (await originOf(item.externalId))?.targetId === item.targetId)) {
      return await leave('target-deleted')
    }
    const home = schema ? await target.pageById(schema.pageId) : await pageOf(staged.pageExternalId)
    if (!home || home.lifecycle !== 'active') return await leave('base-page-missing')
    // Its properties and views are read by whoever reads its page.
    if (holder?.kind === 'page' && !await mayHold(holder, home)) return await leave('restricted')
    if (!schema) {
      await bases.create({
        id: item.targetId, pageId: home.id, name: item.title.slice(0, 200), actorId: principal.id,
        view: { id: stableId(`${item.targetId}\nview\n`), name: 'Table' },
      })
      // Noted at once: the Base is known by it, also when the next step fails.
      await saveOrigin(item.externalId, 'base', item.targetId, '',
        { pageExternalId: staged.pageExternalId, properties: {}, options: {}, views: {}, opaque: [] }, item.url)
      item = await work.change(item, { targetPath: home.path })
      schema = (await bases.schema(item.targetId))!
    }
    const origin = await originOf(item.externalId)
    const known: BaseNote = origin?.kind === 'base' && origin.targetId === schema.id
      ? parseJson<BaseNote>(origin.metadata)
      : { pageExternalId: staged.pageExternalId, properties: {}, options: {}, views: {}, opaque: [] }
    const metadata = staged.metadata
    Object.assign(known, {
      opaque: staged.opaque ?? [], ...(staged.rows === undefined ? {} : { rows: staged.rows }),
      ...(staged.templates === undefined ? {} : { templates: staged.templates }), ...(metadata ? { source: metadata } : {}),
    })
    const base: FoundBase = {
      externalId: item.externalId, schema, note: known, item,
      origin: { ...origin, sourceHash: '', url: item.url } as ContentOriginRecord,
    }
    await remark(item, await addPlain(base, staged))
  }

  /**
   * The relations of one Base. The two sides of a two-way relation are written together, by the side that
   * comes first in their names, so that both sides of a pair agree on who does it.
   */
  const addRelations = async (start: MigrationItemRecord): Promise<void> => {
    let item = start
    const staged = parseJson<StagedBase>(item.data)
    const found: MigrationIssue[] = []
    for (const wanted of staged.properties) {
      if (wanted.type !== 'relation' || !wanted.relation) continue
      const base = await baseOf(item.externalId)
      if (!base || wanted.key in base.note.properties) continue
      const other = await baseOf(wanted.relation.base)
      if (!other) {
        found.push(issue('relation-target-missing', `The database that “${wanted.name}” leads to is not imported.`, wanted.relation.base))
        continue
      }
      const inverseKey = wanted.relation.inverse
      const theirs = inverseKey === undefined || other.item?.state !== 'writing' || (other.externalId === item.externalId && inverseKey === wanted.key)
        ? undefined
        : parseJson<StagedBase>(other.item.data).properties.find(({ key, type }) => key === inverseKey && type === 'relation')
      if (theirs && `${other.externalId}\n${theirs.key}` < `${item.externalId}\n${wanted.key}`) continue
      if (base.schema.locked) {
        found.push(issue('base-locked', 'The Base is locked here, so what the source added to it does not come.'))
        continue
      }
      const home = await target.pageById(base.schema.pageId)
      const otherHome = await target.pageById(other.schema.pageId)
      const id = stableId(`${base.schema.id}\nproperty\n${wanted.key}`)
      if (!home || !otherHome || base.schema.properties.length >= MAX_PROPERTIES) continue
      // Its name is part of the other Base, which only those may learn whom that Base is for.
      const holder = other.item ? await itemFor(other.note.pageExternalId) : undefined
      const isTwoWay = Boolean(theirs) && !other.schema.locked && other.schema.properties.length < MAX_PROPERTIES - 1
        && !(theirs!.key in other.note.properties) && (!holder || await mayHold(holder, otherHome))
      const inverseId = isTwoWay ? stableId(`${other.schema.id}\nproperty\n${theirs!.key}`) : undefined
      const property: BaseProperty = {
        id, name: freeName(wanted.name, base.schema.properties), type: 'relation',
        config: { relation: { base: other.schema.id, ...(inverseId ? { inverse: inverseId } : {}) } },
      }
      const siblings = other.schema.id === base.schema.id ? [...other.schema.properties, property] : other.schema.properties
      const related = inverseId ? [{
        baseId: other.schema.id,
        property: { id: inverseId, name: freeName(theirs!.name, siblings), type: 'relation', config: { relation: { base: base.schema.id, inverseOf: id } } } as BaseProperty,
      }] : []
      if (theirs && !inverseId) found.push(issue('relation-one-way', `“${wanted.name}” comes without its other side.`, wanted.name))
      if (!base.schema.properties.some((existing) => existing.id === id)) await bases.addProperties(base.schema.id, [property], related)
      base.note.properties[wanted.key] = id
      // For a relation of a Base with itself both sides are in one note.
      if (theirs && other.schema.id === base.schema.id) base.note.properties[theirs.key] = inverseId ?? ''
      await note(base)
      if (theirs && other.schema.id !== base.schema.id) {
        const again = (await baseOf(other.externalId))!
        again.note.properties[theirs.key] = inverseId ?? ''
        await note(again)
      }
      await added(item)
      if (inverseId && other.item?.action !== 'create') {
        const data = parseJson<StagedBase>((await jobs.findItem(item.id))!.data)
        item = await work.change(item, { data: JSON.stringify({ ...data, related: [...data.related ?? [], { baseId: other.schema.id, propertyId: inverseId }] }) })
      }
    }
    await remark((await jobs.findItem(item.id))!, found)
  }

  /** The settings of a formula or rollup with the ids here, or why it cannot be had. */
  const computedConfig = async (base: FoundBase, wanted: SourceProperty, staged: StagedBase): Promise<object | null> => {
    if (wanted.type === 'formula') {
      return wanted.formula?.expression === undefined ? null : { formula: { expression: wanted.formula.expression } }
    }
    const rollup = wanted.rollup
    const through = rollup && staged.properties.find(({ key }) => key === rollup.relation)?.relation
    if (!rollup?.function || !through) return null
    const relation = base.note.properties[rollup.relation]
    const targetId = rollup.target === TITLE_PROPERTY.id ? TITLE_PROPERTY.id : (await baseOf(through.base))?.note.properties[rollup.target]
    return relation && targetId ? { rollup: { relation, target: targetId, function: rollup.function } } : null
  }

  const why = new Map<string, string>()

  /** True when a formula or rollup was added, so that others that build on it can be tried again. */
  const addComputed = async (item: MigrationItemRecord): Promise<boolean> => {
    const staged = parseJson<StagedBase>(item.data)
    let progressed = false
    for (const wanted of staged.properties) {
      if (!COMPUTED.has(wanted.type)) continue
      const base = await baseOf(item.externalId)
      if (!base || base.schema.locked || wanted.key in base.note.properties) continue
      const id = stableId(`${base.schema.id}\nproperty\n${wanted.key}`)
      if (!base.schema.properties.some((property) => property.id === id)) {
        const config = await computedConfig(base, wanted, staged)
        if (!config) continue
        const draft = { id, name: freeName(wanted.name, base.schema.properties), type: wanted.type }
        const result = await bases.addComputed(principal, base.schema.id, draft, config)
        if (!result.ok) {
          why.set(id, result.error.message)
          continue
        }
        await added(item)
      }
      base.note.properties[wanted.key] = id
      await note(base)
      progressed = true
    }
    return progressed
  }

  /** What cannot be computed here: a column with the text that the source showed, or nothing. */
  const replaceComputed = async (item: MigrationItemRecord): Promise<void> => {
    const staged = parseJson<StagedBase>(item.data)
    const found: MigrationIssue[] = []
    for (const wanted of staged.properties) {
      if (!COMPUTED.has(wanted.type)) continue
      const base = await baseOf(item.externalId)
      if (!base || wanted.key in base.note.properties) continue
      // A rollup through a relation that may still come is tried again by a later import.
      if (wanted.rollup && staged.properties.some(({ key, type }) => key === wanted.rollup!.relation && type === 'relation')
        && !(wanted.rollup.relation in base.note.properties)) continue
      if (base.schema.locked) {
        found.push(issue('base-locked', 'The Base is locked here, so what the source added to it does not come.'))
        continue
      }
      const id = stableId(`${base.schema.id}\nproperty\n${wanted.key}`)
      const reason = why.get(id)
      const because = reason ? ` (${reason})` : ''
      if (wanted.values && base.schema.properties.length < MAX_PROPERTIES) {
        if (!base.schema.properties.some((property) => property.id === id)) {
          await bases.addProperties(base.schema.id, [{ id, name: freeName(wanted.name, base.schema.properties), type: 'long_text', config: {} }])
          await added(item)
        }
        base.note.properties[wanted.key] = id
        found.push(issue('computed-as-text', `“${wanted.name}” cannot be computed here, so its column holds the text of the source${because}.`, wanted.name))
      } else {
        base.note.properties[wanted.key] = ''
        found.push(issue('computed-omitted', `“${wanted.name}” cannot be computed here and does not come${because}.`, wanted.name))
      }
      await note(base)
    }
    await remark((await jobs.findItem(item.id))!, found)
  }

  // --- Rows ---------------------------------------------------------------

  const accounts = new Map<string, string | null>()
  const accountOf = async (person: SourcePerson): Promise<string | null> => {
    const id = identityIdOf(source, person.key)
    let account = accounts.get(id)
    if (account === undefined) {
      const userId = (await people.findIdentities([id]))[0]?.userId ?? null
      account = userId && await target.isAccount(userId) ? userId : null
      accounts.set(id, account)
    }
    return account
  }

  /** The value of a cell here, `undefined` to leave the cell as it is, with what was lost. */
  const cellOf = async (
    property: BaseProperty, source: SourceProperty | undefined, value: SourceCell | null,
    options: Readonly<Record<string, string>>, found: MigrationIssue[], now: Json | undefined,
  ): Promise<Json | undefined> => {
    if (value === null) return null
    const lost = (code: string, message: string): void => void found.push(issue(code, message, property.name))
    let input: unknown = value
    if (property.type === 'select' || property.type === 'status' || property.type === 'multi_select') {
      const keys = (Array.isArray(value) ? value : [value]) as readonly string[]
      const ids = keys.flatMap((key) => {
        const id = Object.hasOwn(options, key) ? options[key]! : undefined
        return optionsOf(property).some((option) => option.id === id) ? [id!] : []
      })
      if (ids.length < keys.length) lost('cell-option-missing', `Cells of “${property.name}” have options that are not there.`)
      // Nothing that fits is not an empty cell: what is there stays.
      if (keys.length && !ids.length) return undefined
      input = property.type === 'multi_select' ? ids : ids[0] ?? null
    } else if (property.type === 'person') {
      const named = (Array.isArray(value) ? value : []).filter(isPerson)
      const ids = (await Promise.all(named.map(accountOf))).flatMap((id) => id ?? [])
      if (ids.length < named.length) lost('cell-person-unmapped', `People of “${property.name}” are connected to no account here.`)
      input = property.config.multiple === false ? ids.slice(0, 1) : ids
    } else if (property.type === 'file') {
      const wanted = (Array.isArray(value) ? value : []) as readonly string[]
      const ids: string[] = []
      for (const externalId of wanted) {
        const origin = await originOf(externalId)
        if (origin?.kind === 'asset' && await target.assetById(origin.targetId)) ids.push(origin.targetId)
      }
      input = ids
      // A file that is held back, was deleted here or failed takes none away that the cell has.
      if (ids.length < wanted.length) {
        lost('cell-file-missing', `Files of “${property.name}” did not come.`)
        if (Array.isArray(now)) input = [...new Set([...now as string[], ...ids])]
      }
    } else if (property.type === 'text' || property.type === 'long_text') {
      // What names pages or files says nothing as text.
      if (source?.type === 'relation' || source?.type === 'file') {
        lost('cell-invalid', `Cells of “${property.name}” do not fit its type and stay empty.`)
        return undefined
      }
      const names = new Map(source?.options?.map(({ key, name }) => [key, name]))
      const shown = (part: unknown): unknown => (typeof part === 'string' ? names.get(part) ?? part : part)
      input = typeof value === 'object'
        ? Array.isArray(value) ? value.map((part) => isPerson(part) ? part.name ?? '' : shown(part)).join(', ') : dateText(value as never)
        : String(shown(value))
    }
    const parsed = parseValue(property, input)
    if (parsed.ok) return parsed.value
    lost('cell-invalid', `Cells of “${property.name}” do not fit its type and stay empty.`)
    return undefined
  }

  /** What a row item works with, or nothing when its values are not to be written. */
  const rowOf = async (item: MigrationItemRecord) => {
    if (item.state === 'skipped' && !ROW_STAYS.has(item.reason ?? '')) return null
    const staged = item.data ? parseJson<StagedPage>(item.data) : undefined
    const row = staged?.row
    if (!staged || !row || staged.rowDone) return null
    const page = await pageOf(item.externalId)
    if (!page) return null
    const found: MigrationIssue[] = []
    const leave = async (code: string, message: string): Promise<null> => {
      await remark(item, [issue(code, message)])
      return null
    }
    const base = await baseOf(row.base)
    if (!base) return await leave('row-base-missing', 'Its database is not imported, so it is a page without values.')
    if (!await mayHold(item, page)) {
      return await leave('row-values-held', 'Its page is readable here by more people than in the source, so its values do not come.')
    }
    const current = (await bases.rows([page.id])).get(page.id) ?? null
    // What was noted for another page of the same source says nothing about this one.
    const noted = await originOf(rowExternalId(item.externalId))
    const origin = noted?.targetId === page.id ? noted : undefined
    // What the import has noted was written once. Also an attempt that runs again leaves such a row out.
    if (!current && origin) return await leave('row-removed-here', 'It was taken out of the Base here, and stays out.')
    if (current && current.baseId !== base.schema.id) return await leave('row-in-other-base', 'It is a row of another Base here.')
    const known = origin?.kind === 'row' ? parseJson<RowNote>(origin.metadata).cells : {}
    return { staged, row, page, base, current, origin, known, found }
  }

  type Row = NonNullable<Awaited<ReturnType<typeof rowOf>>>

  /**
   * Writes values that fit the Base, having noted them for a rollback. `incoming` names every cell that the
   * step has looked at, with `undefined` where it leaves one as it is.
   */
  const writeRow = async (item: MigrationItemRecord, { staged, page, base, current, origin, known, found }: Row,
    incoming: Readonly<Record<string, Json | undefined>>, done: boolean): Promise<void> => {
    const noted = staged.rowChange?.baseId === base.schema.id ? staged.rowChange : undefined
    // A later attempt of the job takes the cells that an earlier one dealt with as any later import would, so
    // that what was changed in between stays. So it does with a cell that no longer holds what it held before
    // the job wrote to it: that attempt may have stopped before it noted so.
    const dealt = new Set(staged.rowCells)
    for (const [id, value] of Object.entries(noted?.before ?? {})) if (hashOf(current?.values[id]) !== hashOf(value)) dealt.add(id)
    // Where somebody chose the source's version of the page, it is that of its cells as well: of those that
    // still hold what they held then.
    const chosen = parseJson<MigrationIssue[]>(item.issues).some(({ code }) => code === REPLACED_BY_REVIEW)
      ? staged.resolution?.cells ?? {} : undefined
    const takes = (id: string): boolean => !dealt.has(id)
      && (replace || (chosen !== undefined && hashOf(current?.values[id]) === (chosen[id] ?? hashOf(null))))
    const { write, hashes, changedHere } = merge(current?.values ?? null, known, incoming, takes)
    for (const id of changedHere) {
      const name = base.schema.properties.find((property) => property.id === id)?.name ?? id
      found.push(issue('cell-changed-here', `Cells of “${name}” were changed here and stay so.`, name))
    }
    const before = Object.fromEntries(Object.keys(write).map((id) => [id, current?.values[id] ?? null]))
    const change: RowChange = {
      baseId: base.schema.id,
      added: noted?.added ?? !current,
      before: { ...before, ...noted?.before },
      after: { ...noted?.after, ...write },
      origin: noted ? noted.origin : origin ?? null,
    }
    // What needs no writing is dealt with now, the rest once it is written.
    const rowCells = new Set([...staged.rowCells ?? [], ...Object.keys(incoming).filter((id) => !Object.hasOwn(write, id))])
    const noting = (): StagedPage => ({ ...staged, rowChange: change, rowCells: [...rowCells] })
    let changed = await work.change(item, { data: JSON.stringify(noting()) })
    const result = await bases.writeRow({ actorId: principal.id, baseId: base.schema.id, pageId: page.id, values: write })
    if (result === 'refused') {
      await remark(changed, [issue('row-refused', 'It cannot be a row of the Base here.')])
      return
    }
    await saveOrigin(rowExternalId(item.externalId), 'row', page.id, hashOf(staged.row!.values as unknown as Json),
      { base: base.schema.id, cells: { ...known, ...hashes } })
    for (const id of Object.keys(write)) rowCells.add(id)
    if (done || Object.keys(write).length) {
      changed = await work.change(changed, { data: JSON.stringify({ ...noting(), ...(done ? { rowDone: true } : {}) }) })
    }
    await remark(changed, found)
  }

  const described = new Map<string, ReadonlyMap<string, SourceProperty>>()
  /**
   * The properties of a Base as this job read them, by their keys. A later
   * import of an export may take a column for another kind than an earlier one.
   */
  const describedBy = (base: FoundBase): ReadonlyMap<string, SourceProperty> => {
    let found = described.get(base.externalId)
    if (!found) {
      const properties = base.item ? parseJson<StagedBase>(base.item.data).properties : []
      described.set(base.externalId, found = new Map(properties.map((property) => [property.key, property])))
    }
    return found
  }

  /**
   * Adds the options that the values of this row name, where they were read from
   * the values of rows: a row that does not come adds none.
   */
  const addRowOptions = async ({ base, page, row, found }: Row): Promise<FoundBase> => {
    let isNoted = false
    for (const [key, value] of Object.entries(row.values)) {
      const wanted = describedBy(base).get(key)
      const property = base.schema.properties.find((candidate) => candidate.id === base.note.properties[key])
      if (!wanted?.optionsFromRows || !property || !WITH_OPTIONS.has(property.type)) continue
      const option = wanted.options?.find((candidate) => candidate.key === value)
      const ids = { ...base.note.options[key] }
      if (!option || Object.hasOwn(ids, option.key) || !await bases.takes(base.schema.id, page.id)) continue
      const options = addOptions(base.schema.id, { ...wanted, options: [option] }, [...optionsOf(property)], ids, found)
      if (options.length > optionsOf(property).length) {
        if (base.schema.locked) {
          found.push(issue('base-locked', 'The Base is locked here, so what the source added to it does not come.'))
          continue
        }
        await saveOptions(base.schema.id, property, options)
      }
      base.note.options[key] = ids
      isNoted = true
    }
    if (!isNoted) return base
    const schema = (await bases.schema(base.schema.id))!
    // An option that comes after an import was done with the Base is no change that somebody made here.
    if (base.note.fingerprint === fingerprintOf(base.schema)) base.note.fingerprint = fingerprintOf(schema)
    // The Base stays that of the import that noted it, so that its rollback can still take it away.
    await origins.save({ ...base.origin, metadata: JSON.stringify(base.note) })
    if (base.item) await added(base.item)
    return { ...base, schema }
  }

  /** The cells of one row, without the links to other rows. */
  const fillCells = async (item: MigrationItemRecord): Promise<void> => {
    const read = await rowOf(item)
    if (!read) return
    const row = { ...read, base: await addRowOptions(read) }
    const { base, found } = row
    const incoming: Record<string, Json | undefined> = {}
    for (const [key, value] of Object.entries(row.row.values)) {
      const id = base.note.properties[key]
      const property = base.schema.properties.find((candidate) => candidate.id === id)
      if (!property || property.type === 'relation' || COMPUTED.has(property.type)) continue
      const now = row.current?.values[property.id]
      incoming[property.id] = await cellOf(property, describedBy(base).get(key), value, base.note.options[key] ?? {}, found, now)
    }
    await writeRow(item, row, incoming, false)
  }

  /** The links of one row, once all rows are there. */
  const linkRow = async (item: MigrationItemRecord): Promise<void> => {
    const row = await rowOf(item)
    // The first pass has noted what it wrote; a row that it left alone is left alone here, too.
    if (!row?.current || row.staged.rowChange?.baseId !== row.base.schema.id) return
    const { base, found } = row
    const incoming: Record<string, Json> = {}
    let missing = false
    for (const [key, value] of Object.entries(row.row.values)) {
      const id = base.note.properties[key]
      const property = base.schema.properties.find((candidate) => candidate.id === id)
      const relation = property?.config.relation
      if (!property || property.type !== 'relation' || !relation || relation.inverseOf) continue
      // Read as another kind this time, so it says nothing about the links that are there.
      if (value !== null && !Array.isArray(value)) continue
      const wanted = [...new Set((value ?? []) as readonly string[])]
      const targets = await pageIdsOf(wanted)
      const rows = await bases.basesOf([...targets.values()])
      // In the order of the source, so that the same links are kept each time when there are too many.
      const linked: string[] = []
      const unresolved: string[] = []
      for (const externalId of wanted) {
        const id = targets.get(externalId)
        if (id && rows.get(id) === relation.base) linked.push(id)
        else unresolved.push(externalId)
      }
      if (unresolved.length) {
        missing = true
        found.push(issue('relation-unresolved', `“${property.name}” names rows that are not imported: ${unresolved.slice(0, 20).join(', ')}${unresolved.length > 20 ? ` and ${unresolved.length - 20} more` : ''}`, property.name))
      }
      const limit = property.config.multiple === false ? 1 : MAX_LINKS
      if (linked.length > limit) found.push(issue('relation-cut', `“${property.name}” links more rows than a cell holds here.`, property.name))
      const ids = [...new Set(linked)].slice(0, limit).sort()
      incoming[property.id] = ids.length ? ids : null
    }
    // A row with a link that leads nowhere is looked at again when the job runs again.
    await writeRow(item, row, incoming, !missing)
  }

  // --- Views and the end of a Base ------------------------------------------

  /** A view of the source with the ids here. What does not exist here is left out, and said. */
  const mapView = async (base: FoundBase, config: Readonly<Record<string, unknown>>, lost: Set<string>): Promise<ViewConfig> => {
    const idOf = (key: unknown): string | undefined =>
      key === TITLE_PROPERTY.id ? TITLE_PROPERTY.id : typeof key === 'string' ? base.note.properties[key] || undefined : undefined
    const propertyOf = (id: string | undefined) => base.schema.properties.find((property) => property.id === id)
    const keyOf = (id: string): string => Object.entries(base.note.properties).find(([, known]) => known === id)?.[0] ?? id

    /** Null when a condition cannot be said here; then the whole filter is left out. */
    const filterOf = async (node: unknown): Promise<object | null> => {
      if (typeof node !== 'object' || node === null) return null
      const { and, or, property, operator, value } = node as Record<string, unknown>
      const parts = Array.isArray(and) ? and : Array.isArray(or) ? or : null
      if (parts) {
        const mapped = await Promise.all(parts.map(filterOf))
        return mapped.every((part) => part !== null) ? { [Array.isArray(and) ? 'and' : 'or']: mapped } : null
      }
      const id = idOf(property)
      if (!id) return null
      const found = propertyOf(id)
      if (value === undefined) return { property: id, operator }
      const each = Array.isArray(value) ? value : [value]
      let mapped: unknown[] = each
      if (found && WITH_OPTIONS.has(found.type)) {
        const options = base.note.options[keyOf(id)] ?? {}
        mapped = each.flatMap((key) => options[key as string] ?? [])
      } else if (found?.type === 'person') {
        mapped = (await Promise.all(each.map(async (key) => key === 'me' ? key : isPerson(key) ? await accountOf(key) : null))).flatMap((id_) => id_ ?? [])
      } else if (found?.type === 'relation') {
        mapped = (await Promise.all(each.map(async (externalId) => (await originOf(String(externalId)))?.targetId))).flatMap((id_) => id_ ?? [])
      }
      if (mapped.length !== each.length) return null
      return { property: id, operator, value: Array.isArray(value) ? mapped : mapped[0] }
    }

    const list = (key: string): unknown[] => Array.isArray(config[key]) ? config[key] as unknown[] : []
    const mappedList = <T>(key: string, of: (entry: unknown) => T | null): T[] => {
      const mapped = list(key).map(of)
      if (mapped.some((entry) => entry === null)) lost.add(key)
      return mapped.filter((entry): entry is Awaited<T> => entry !== null) as T[]
    }
    const named = (entry: unknown): Record<string, unknown> | null => {
      const id = idOf((entry as Record<string, unknown>).property)
      return id ? { ...entry as object, property: id } : null
    }
    const result: Record<string, unknown> = {}
    if (config.filter !== undefined) {
      const filter = await filterOf(config.filter)
      if (filter) result.filter = filter
      else lost.add('filter')
    }
    const sorts = mappedList('sorts', named)
    const columns = mappedList('columns', named)
    const groupBy = mappedList('groupBy', (entry) => idOf(entry) ?? null)
    if (sorts.length) result.sorts = sorts
    if (columns.length) result.columns = columns
    if (groupBy.length) result.groupBy = groupBy
    for (const key of ['date', 'endDate', 'cover'] as const) {
      if (config[key] === undefined) continue
      const id = idOf(config[key])
      if (id) result[key] = id
      else lost.add(key)
    }
    for (const key of ['chart', 'groupDates'] as const) if (config[key] !== undefined) result[key] = config[key]
    return result as ViewConfig
  }

  const finishBase = async (item: MigrationItemRecord): Promise<void> => {
    const staged = parseJson<StagedBase>(item.data)
    const found: MigrationIssue[] = []
    const base = await baseOf(item.externalId)
    if (!base) return void await work.change(item, { state: 'skipped', action: 'none', reason: 'target-deleted' })
    for (const view of staged.views ?? []) {
      if (view.key in base.note.views) continue
      if (base.schema.locked) {
        found.push(issue('base-locked', 'The Base is locked here, so what the source added to it does not come.'))
        continue
      }
      const lost = new Set(view.lost ?? [])
      const config = await mapView(base, view.config, lost)
      const kept = readViewConfig(config, base.schema.properties)
      for (const key of Object.keys(config) as (keyof ViewConfig)[]) {
        if (stableJson(config[key]) !== stableJson(kept[key])) lost.add(key)
      }
      if (lost.size) {
        found.push(issue('view-partial', `The view “${view.name}” comes without part of its settings: ${[...lost].join(', ')}`, view.name))
      }
      const id = stableId(`${base.schema.id}\nview\n${view.key}`)
      await bases.addView({ id, baseId: base.schema.id, name: view.name.trim().slice(0, 200) || view.type, type: view.type, config: kept, actorId: principal.id })
      base.note.views[view.key] = id
      await added(item)
    }
    // The table that a new Base starts with, when the source brings views of its own.
    if (item.action === 'create' && Object.keys(base.note.views).length) await bases.removeView(stableId(`${base.schema.id}\nview\n`))
    // Relations and computed properties were added after the others; a new Base gets the order of the source.
    if (item.action === 'create') {
      await bases.orderProperties(base.schema.id, staged.properties.flatMap(({ key }) => base.note.properties[key] || []))
    }
    const decided = staged.properties.every(({ key }) => key in base.note.properties)
    const schema = (await bases.schema(base.schema.id))!
    base.note.fingerprint = fingerprintOf(schema)
    await note(base, decided ? item.sourceHash : '')
    const rows = await bases.rowCount(schema.id)
    const home = await target.pageById(schema.pageId)
    // Read beside the count of the source, so that the two can be compared.
    found.push({ severity: 'info', code: 'base-rows-held', message: `The Base held ${rows} rows.` })
    await run.log('info', 'base-imported', `${item.externalId} → Base ${schema.id} on ${home?.path ?? ''}: ${schema.properties.length} properties, ${rows} rows of ${staged.rows ?? '?'} in the source.`)
    await bases.report(principal, schema.id, 'base.update', { source: 'migration', migrationId: run.job.id, rows })
    let done = await remark((await jobs.findItem(item.id))!, found)
    const data = parseJson<StagedBase>(done.data)
    const imported = { properties: base.note.properties, views: base.note.views, rows }
    done = await work.change(done, { data: JSON.stringify({ ...data, imported }), targetPath: home?.path ?? null })
    await work.change(done, { state: 'applied' })
  }

  // --- Rollback -------------------------------------------------------------

  /** A row that the job wrote, as it stands now, while it is still in the Base where the job put it. */
  const writtenRow = (item: MigrationItemRecord) => writtenRowOf(bases, item)

  /** First the links of all rows: a new row can only go when nothing that stays leads to it. */
  const unlinkRow = async (item: MigrationItemRecord): Promise<void> => {
    const row = await writtenRow(item)
    if (!row?.current) return
    const { change, relations, isAsWritten, ids } = row
    // A new row that somebody has changed stays as it is, with its links.
    if (change.added && !ids.every(isAsWritten)) return
    const values = Object.fromEntries(Object.keys(change.after).filter((id) => relations.has(id) && isAsWritten(id)).map((id) => [id, change.before[id] ?? null]))
    if (!Object.keys(values).length) return
    // A new row that stays is still the row of the source: what is taken back here was not taken out by
    // anyone, so a later import writes it again. Noted first, in case the server stops in between.
    if (change.added) await forgetCells(item, Object.keys(values))
    await bases.writeRow({ actorId: principal.id, baseId: change.baseId, pageId: item.targetId, values })
  }

  const forgetCells = async (item: MigrationItemRecord, ids: readonly string[]): Promise<void> => {
    const origin = await originOf(rowExternalId(item.externalId))
    if (origin?.kind !== 'row' || origin.targetId !== item.targetId) return
    const note = parseJson<RowNote>(origin.metadata)
    const cells = Object.fromEntries(Object.entries(note.cells).filter(([id]) => !ids.includes(id)))
    await origins.save({ ...origin, metadata: JSON.stringify({ ...note, cells }) })
  }

  const revertRow = async (item: MigrationItemRecord): Promise<void> => {
    const row = await writtenRow(item)
    if (!row) return
    const { staged, change, current, relations, isAsWritten, ids } = row
    const external = rowExternalId(item.externalId)
    let isKept = false
    if (current && change.added) {
      const isUntouched = current.linkedFrom === 0 && ids.every((id) => (relations.has(id) ? current.values[id] === undefined : isAsWritten(id)))
      if (isUntouched) {
        // The record first: a row that is gone while its record is there counts as taken out by somebody.
        await origins.remove(originIdOf(source, external))
        await bases.removeRow(item.targetId)
      } else isKept = true
    } else if (current) {
      const cells = Object.keys(change.after).filter((id) => !relations.has(id) && isAsWritten(id))
      const values = Object.fromEntries(cells.map((id) => [id, change.before[id] ?? null]))
      if (cells.length) await bases.writeRow({ actorId: principal.id, baseId: change.baseId, pageId: item.targetId, values })
      isKept = Object.keys(change.after).some((id) => !isAsWritten(id) && hashOf(current.values[id]) !== hashOf(change.before[id]))
    }
    if (isKept) await run.log('warning', 'row-kept', `Values of a row were changed here and stay: ${item.externalId}`)
    // A new row that stays is still the row of the source. So is one that somebody has taken out: it stays out.
    // Where the whole Base is gone, nobody took out this row, and it may come to a Base that is made anew.
    if (!current && !await bases.schema(change.baseId)) await origins.remove(originIdOf(source, external))
    else if (!change.added) {
      if (change.origin) await origins.save(change.origin)
      else if (current) await origins.remove(originIdOf(source, external))
    }
    const { rowChange: _change, rowDone: _done, rowCells: _cells, ...rest } = staged
    await work.change(item, { data: JSON.stringify(rest) })
  }

  const keep = (reason: string, message: string | null = null): MigrationItemChanges => ({ state: 'kept', reason, message })
  const withdrawn = (reason: string | null = null): MigrationItemChanges => ({ state: 'withdrawn', reason, message: null })

  /**
   * Takes away the Bases that the job made and that are still as it left them, without rows and without
   * a relation of a Base that stays. What the job added to older Bases stays.
   */
  const removeBases = async (): Promise<void> => {
    const made = new Map<string, MigrationItemRecord>()
    await work.each({ kind: 'base', states: ['staged', 'writing', 'written', 'applied', 'withdrawing'] }, async (item) => {
      if (item.state === 'staged') return void await work.change(item, withdrawn('not-written'))
      const staged = parseJson<StagedBase>(item.data)
      if (item.action !== 'create') {
        return void await work.change(item, staged.added ? keep('base-additions-kept', 'What was added to the Base stays.') : withdrawn())
      }
      const origin = await originOf(item.externalId)
      const schema = await bases.schema(item.targetId)
      if (!schema) {
        if (origin?.targetId === item.targetId) await origins.remove(origin.id)
        return void await work.change(item, withdrawn('already-gone'))
      }
      const why = whyBaseStays(run.job.id, origin, schema, await bases.rowCount(schema.id))
      if (why) return void await work.change(item, keep(why.reason, why.message))
      made.set(schema.id, item)
    }, () => keep('write-failed', 'The wiki could not take it back.'))

    const relatedOf = (item: MigrationItemRecord) => parseJson<StagedBase>(item.data).related ?? []
    for (let changed = true; changed;) {
      changed = false
      const ours = new Set([...made.values()].flatMap((item) => relatedOf(item).map(({ baseId, propertyId }) => `${baseId}/${propertyId}`)))
      for (const [baseId, item] of made) {
        const into = await bases.relationsInto(baseId)
        if (into.every((other) => made.has(other.baseId) || ours.has(`${other.baseId}/${other.propertyId}`))) continue
        made.delete(baseId)
        await work.change(item, keep('in-use', 'relation'))
        changed = true
      }
    }

    for (const [baseId, start] of made) {
      await run.pause()
      const item = await work.change(start, { state: 'withdrawing' })
      for (const other of relatedOf(item)) {
        const property = (await bases.schema(other.baseId))?.properties.find(({ id }) => id === other.propertyId)
        if (property?.config.relation?.base === baseId) await bases.removeProperty(other.baseId, other.propertyId)
      }
      await bases.report(principal, baseId, 'base.delete', { source: 'migration', migrationId: run.job.id })
      await bases.remove(baseId)
      await origins.remove(originIdOf(source, item.externalId))
      await work.change(item, withdrawn())
    }
  }

  const failed = (): MigrationItemChanges => ({ state: 'failed', reason: 'write-failed', message: 'The wiki could not store it.', retryable: true })
  /** A remark on an item whose step gave up. Its state stays, since its page or Base was written. */
  const alsoSaying = (item: MigrationItemRecord, code: string, message: string): MigrationItemChanges => {
    const issues = [...parseJson<MigrationIssue[]>(item.issues).filter((known) => known.code !== code), issue(code, message)].slice(-MAX_ISSUES)
    return { issues: JSON.stringify(issues), issueCount: issues.length, fidelity: fidelityOf(issues) }
  }
  const rowFailed = (item: MigrationItemRecord): MigrationItemChanges =>
    alsoSaying(item, 'row-write-failed', 'Its values could not be added to the Base.')
  const ofBases = async (step: (item: MigrationItemRecord) => Promise<unknown>): Promise<void> =>
    await work.each({ kind: 'base', states: ['writing'] }, async (item) => void await step(item), failed)
  const ofRows = async (step: (item: MigrationItemRecord) => Promise<void>): Promise<void> =>
    await work.each({ kind: 'page', states: ['applied', 'skipped'] }, step, rowFailed)

  return {
    async apply(): Promise<void> {
      await work.each({ kind: 'base', states: ['staged', 'writing', 'written'] }, createBase, failed)
      await ofBases(addRelations)
      for (let pass = 0; pass < COMPUTED_PASSES; pass += 1) {
        let progressed = false
        await ofBases(async (item) => { progressed = await addComputed(item) || progressed })
        if (!progressed) break
      }
      await ofBases(replaceComputed)
      // The pages are counted by now, so say what the job is busy with.
      if ((await jobs.listItems(run.job.id, { kind: 'base', states: ['writing'] }, { limit: 1 })).length) {
        await run.log('info', 'base-rows', 'Writing the values of the rows into the databases.')
      }
      await ofRows(fillCells)
      await ofRows(linkRow)
      await ofBases(finishBase)
    },

    /** Before the pages: a page with a Base or a row stays. */
    async rollBack(): Promise<void> {
      const rows = async (step: (item: MigrationItemRecord) => Promise<void>): Promise<void> =>
        await work.each({ kind: 'page' }, step, (item) => alsoSaying(item, 'row-left', 'What it added to the Base may be left.'))
      await rows(unlinkRow)
      await rows(revertRow)
      await removeBases()
    },
  }
}
