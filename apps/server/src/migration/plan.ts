/**
 * Decides what a job would do with each staged item: where it goes, whether it
 * adds, updates or leaves something alone, and where its links lead. Nothing is
 * written here, so this is the dry run; the apply phase asks again right before
 * it writes, because the wiki may have changed since.
 */
import { normalizePath, validatePageInput, type PageInput } from '@kawaii-wiki/core'
import type {
  ContentOriginRecord,
  ContentOriginRepository,
  MigrationItemChanges,
  MigrationItemRecord,
  MigrationItemSummary,
  MigrationJobRecord,
  MigrationRepository,
} from '../repositories/migrations.ts'
import type { PageRecord } from '../repositories/pages.ts'
import type { MigrationIssue } from './adapter.ts'
import { sha256Hex } from './files.ts'
import { referencesIn, replaceReferences, type MigrationReference } from './references.ts'
import {
  fidelityOf,
  itemIdOf,
  originIdOf,
  parseJson,
  stableJson,
  type JobOptions,
  type StagedAsset,
  type StagedPage,
} from './staged.ts'
import type { MigrationTarget } from './target.ts'

const MAX_PATH = 500
const NUMBERED_PATHS = 20
const BROKEN_LINK = 'broken-link'
/** For pages and files of a space in which an import cannot write. */
const SPACE_CLOSED = 'space-closed'
/** The plan leaves an item alone for one of these reasons, although a page of this name is in the wiki. */
const PAGE_EXISTS = new Set(['unchanged', 'changed-here', 'path-taken'])

export interface PlannedPage {
  readonly input: PageInput
  /** The page to update, or null for a new one. */
  readonly existing: PageRecord | null
}

export interface PageContent {
  readonly input: PageInput
  readonly hash: string
  readonly issues: readonly MigrationIssue[]
}

export interface PageDecision {
  readonly changes: MigrationItemChanges
  /** What to write, or null to leave the wiki alone. */
  readonly write: PlannedPage | null
}

export interface Planner {
  /** Gives the item an address of its own, before links to it are resolved. */
  place(item: MigrationItemRecord): Promise<MigrationItemChanges>
  decidePage(item: MigrationItemRecord): Promise<PageDecision>
  decideAsset(item: MigrationItemRecord): Promise<MigrationItemChanges>
  /** The page as it would be written, with all links resolved. */
  contentOf(item: MigrationItemRecord): Promise<PageContent>
}

export interface PlannerDeps {
  readonly jobs: Pick<MigrationRepository, 'findItems' | 'isPathTaken'>
  readonly origins: Pick<ContentOriginRepository, 'find'>
  readonly target: Pick<
    MigrationTarget, 'pageById' | 'pageByPath' | 'isPageId' | 'hides' | 'accepts' | 'assetById' | 'trashedAssetById' | 'assetUrl' | 'storageNameFor'
  >
}

const leave = (reason: string, message: string | null = null): MigrationItemChanges => ({ action: 'none', reason, message })
const defined = <T extends object>(value: T): Partial<T> =>
  Object.fromEntries(Object.entries(value).filter(([, part]) => part !== undefined)) as Partial<T>

const shortened = (path: string, externalId: string): string =>
  path.length <= MAX_PATH ? path : `${path.slice(0, MAX_PATH - 9).replace(/[-/]+$/, '')}-${sha256Hex(externalId).slice(0, 8)}`

export const createPlanner = (
  { jobs, origins, target }: PlannerDeps,
  job: Pick<MigrationJobRecord, 'id' | 'source' | 'options'>,
): Planner => {
  const source = job.source ?? ''
  const { pathPrefix, conflicts, defaultStatus } = parseJson<JobOptions>(job.options).target
  const originOf = async (externalId: string): Promise<ContentOriginRecord | undefined> =>
    (await origins.find([originIdOf(source, externalId)]))[0]

  const freePath = async (item: MigrationItemRecord, wanted: string): Promise<string> => {
    const isFree = async (path: string) => !await jobs.isPathTaken(job.id, path, item.position)
    if (await isFree(wanted)) return wanted
    for (let number = 2; number <= NUMBERED_PATHS; number += 1) {
      if (await isFree(`${wanted}-${number}`)) return `${wanted}-${number}`
    }
    return `${wanted}-${sha256Hex(item.externalId).slice(0, 12)}`
  }

  const placePage = async (item: MigrationItemRecord): Promise<MigrationItemChanges> => {
    const origin = await originOf(item.externalId)
    const imported = origin && await target.pageById(origin.targetId)
    if (imported) return { targetId: imported.id, targetPath: imported.path }
    const { path } = parseJson<StagedPage>(item.data)
    const wanted = normalizePath(path) || normalizePath(item.title) || `page-${sha256Hex(item.externalId).slice(0, 8)}`
    return { targetPath: await freePath(item, shortened(normalizePath(`${pathPrefix}/${wanted}`), item.externalId)) }
  }

  const placeAsset = async (item: MigrationItemRecord): Promise<MigrationItemChanges> => {
    const origin = await originOf(item.externalId)
    const imported = origin?.sourceHash === item.sourceHash ? await target.assetById(origin.targetId) : null
    if (imported) return { targetId: imported.id, targetPath: imported.storageName }
    const { filename, mime } = parseJson<StagedAsset>(item.data)
    return { targetPath: target.storageNameFor(item.targetId, filename, mime) }
  }

  const comesFromThisJob = (item: MigrationItemSummary): boolean =>
    item.state === 'staged' || item.state === 'skipped'
      ? item.included && (item.action !== 'none' || PAGE_EXISTS.has(item.reason ?? ''))
      : item.state !== 'failed'

  const addressOf = async (
    reference: MigrationReference,
    item: MigrationItemSummary | undefined,
    origin: ContentOriginRecord | undefined,
  ): Promise<string | null> => {
    if (item?.kind === reference.kind && item.targetPath && comesFromThisJob(item)) {
      return reference.kind === 'page' ? `/${item.targetPath}` : target.assetUrl(item.targetPath)
    }
    if (origin?.kind !== reference.kind) return null
    if (reference.kind === 'asset') return (await target.assetById(origin.targetId))?.url ?? null
    const page = await target.pageById(origin.targetId)
    return page?.lifecycle === 'active' && !await target.hides(page.path) ? `/${page.path}` : null
  }

  const addressesOf = async (references: readonly MigrationReference[]): Promise<Map<string, string | null>> => {
    const ids = [...new Set(references.map(({ externalId }) => externalId))]
    const items = new Map((await jobs.findItems(ids.map((id) => itemIdOf(job.id, id)))).map((item) => [item.externalId, item]))
    const known = new Map((await origins.find(ids.map((id) => originIdOf(source, id)))).map((origin) => [origin.externalId, origin]))
    const addresses = new Map<string, string | null>()
    for (const reference of references) {
      const { kind, externalId } = reference
      addresses.set(`${kind}:${externalId}`, await addressOf(reference, items.get(externalId), known.get(externalId)))
    }
    return addresses
  }

  const contentOf = async (item: MigrationItemRecord): Promise<PageContent> => {
    const { metadata: _metadata, reviews: _reviews, path: _path, ...page } = parseJson<StagedPage>(item.data)
    const references = referencesIn(`${page.content}\n${page.coverUrl ?? ''}`)
    const addresses = await addressesOf(references)
    const issues = parseJson<MigrationIssue[]>(item.issues).filter(({ code }) => code !== BROKEN_LINK)
    const resolve = (text: string): string => replaceReferences(text, (reference) => {
      const address = addresses.get(`${reference.kind}:${reference.externalId}`)
      // A link that is right as it stands keeps its spelling.
      if (address === `/${reference.fallback}`) return reference.fallback
      if (address) return address + (reference.suffix ?? '')
      issues.push({
        severity: 'lossy', code: BROKEN_LINK, position: reference.fallback.slice(0, 300),
        message: `The target of a link did not come with this import: ${reference.fallback.slice(0, 300)}`,
      })
      return reference.fallback
    })
    const input = {
      ...page,
      title: item.title,
      content: resolve(page.content),
      ...(page.coverUrl === undefined ? {} : { coverUrl: resolve(page.coverUrl) }),
    }
    return { input: { ...input, path: item.targetPath ?? '' }, hash: sha256Hex(stableJson(defined(input))), issues }
  }

  /** The page this item goes to, or why it goes nowhere. Pages in a personal space are not found, so their owners keep them. */
  const findPlace = async (item: MigrationItemRecord, content: PageContent): Promise<PageRecord | null | MigrationItemChanges> => {
    const origin = await originOf(item.externalId)
    const imported = origin && await target.pageById(origin.targetId)
    if (origin && imported) {
      const stay = (reason: string): MigrationItemChanges => ({ ...leave(reason), targetId: imported.id, targetPath: imported.path })
      if (imported.lifecycle !== 'active') return stay('target-deleted')
      if (imported.updatedAt === origin.targetVersion) return origin.appliedHash === content.hash ? stay('unchanged') : imported
      if (origin.sourceHash === item.sourceHash) return stay('unchanged')
      return conflicts === 'replace' ? imported : stay('changed-here')
    }
    const existing = await target.pageByPath(item.targetPath ?? '')
    if (!existing) return null
    if (existing.lifecycle !== 'active') return leave('path-in-trash')
    return conflicts === 'replace' ? existing : leave('path-taken')
  }

  const isPage = (place: PageRecord | null | MigrationItemChanges): place is PageRecord | null => place === null || 'path' in place

  /**
   * An earlier plan may have given the item the id of a page or file that is in
   * the wiki already. What the item adds then needs an id of its own: a rollback
   * deletes whatever has the id of the item.
   */
  const newPageId = async ({ targetId }: MigrationItemRecord): Promise<string> =>
    await target.isPageId(targetId) ? crypto.randomUUID() : targetId
  const newAsset = async (item: MigrationItemRecord, origin: ContentOriginRecord | undefined): Promise<MigrationItemChanges> => {
    // A file of a personal space is not found, but the origin still names it.
    const isTaken = origin?.targetId === item.targetId
      || await target.assetById(item.targetId) || await target.trashedAssetById(item.targetId)
    if (!isTaken) return {}
    const { filename, mime } = parseJson<StagedAsset>(item.data)
    const targetId = crypto.randomUUID()
    return { targetId, targetPath: target.storageNameFor(targetId, filename, mime) }
  }

  return {
    contentOf,
    place: (item) => (item.kind === 'page' ? placePage(item) : placeAsset(item)),

    async decidePage(item) {
      if (!item.included) return { changes: leave(item.reason === 'restricted' ? 'restricted' : 'excluded'), write: null }
      const content = await contentOf(item)
      const remarks: MigrationItemChanges = {
        issues: JSON.stringify(content.issues), issueCount: content.issues.length, fidelity: fidelityOf(content.issues),
      }
      const valid = validatePageInput(content.input)
      if (!valid.ok) return { changes: { ...remarks, ...leave('invalid', valid.error.message) }, write: null }
      const found = await findPlace(item, content)
      const place = !isPage(found) || await target.accepts(found?.path ?? item.targetPath ?? '') ? found : leave(SPACE_CLOSED)
      if (!isPage(place)) return { changes: { ...remarks, ...place }, write: null }
      const goal: MigrationItemChanges = place
        ? { action: 'update', targetId: place.id, targetPath: place.path }
        : { action: 'create', targetId: await newPageId(item) }
      return {
        changes: { ...remarks, ...goal, reason: null, message: null },
        write: {
          existing: place,
          input: place ? content.input : { ...content.input, status: content.input.status ?? defaultStatus },
        },
      }
    },

    async decideAsset(item) {
      if (!item.included) return leave(item.reason === 'restricted' ? 'restricted' : 'excluded')
      const origin = await originOf(item.externalId)
      if (origin?.targetId === item.targetId && await target.assetById(item.targetId)) return leave('unchanged')
      const place = pathPrefix || normalizePath(parseJson<StagedAsset>(item.data).folder)
      if (place && !await target.accepts(place)) return leave(SPACE_CLOSED)
      return { action: 'create', reason: null, message: null, ...await newAsset(item, origin) }
    },
  }
}
