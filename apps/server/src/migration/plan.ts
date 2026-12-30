/**
 * Decides what a job would do with each staged item: where it goes, whether it
 * adds, updates or leaves something alone, and where its links lead. Nothing is
 * written here, so this is the dry run; the apply phase asks again right before
 * it writes, because the wiki may have changed since.
 */
import { normalizePath, renderMarkdown, spaceKeyOf, validatePageInput, type PageInput } from '@kawaii-wiki/core'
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
import { anchoredReferencesIn, type MigrationReference, referencesIn, replaceReferences } from './references.ts'
import {
  boundToSpace,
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
/** For pages and files of a space in which an import cannot write. */
const SPACE_CLOSED = 'space-closed'
/** The plan leaves an item alone for one of these reasons, although a page or file for it is in the wiki. */
const PAGE_EXISTS = new Set(['unchanged', 'changed-here', 'path-taken', 'duplicate'])

/** What only some people may see and goes into the restricted space without being asked. */
export const STAGED_RESTRICTED = 'restricted-staging'
/** It would go there, but that space is not open to administrators alone. */
const SPACE_OPEN = 'restricted-space-open'
/** More than administrators may read where it would go: an earlier import put it there, or a public link opens it. */
const TARGET_OPEN = 'restricted-target-open'

/** Why a link to something of the source leads nowhere in the wiki. */
const UNRESOLVED = {
  'broken-link': 'The target of a link did not come with this import',
  'link-restricted': 'The target of a link is held back because only some people may see it in the source',
  'link-failed': 'The target of a link could not be imported',
  'link-excluded': 'The target of a link is left out of this import',
  'link-removed': 'The target of a link was imported earlier and is not in the wiki any more',
} as const
type Unresolved = keyof typeof UNRESOLVED
type Address = { readonly address: string } | { readonly why: Unresolved }
const LINK_CODES: ReadonlySet<string> = new Set([...Object.keys(UNRESOLVED), 'link-anchor'])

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
  /** The path whose space a file belongs to: that of the page that holds it, so that both have the same readers. */
  folderPathOf(item: MigrationItemRecord): Promise<string>
  /** Other texts of the source, such as comments and earlier versions, with their links resolved. */
  resolve(texts: readonly string[]): Promise<string[]>
}

export interface PlannerDeps {
  readonly jobs: Pick<MigrationRepository, 'findItem' | 'findItems' | 'isPathTaken' | 'listItems'>
  readonly origins: Pick<ContentOriginRepository, 'find'>
  readonly target: Pick<
    MigrationTarget,
    'pageById' | 'pageByPath' | 'isPageId' | 'hides' | 'accepts' | 'isPrivateSpace' | 'isPrivatePlace' | 'assetById' | 'trashedAssetById' | 'assetUrl' | 'storageNameFor'
  >
}

const leave = (reason: string, message: string | null = null): MigrationItemChanges => ({ action: 'none', reason, message })
const defined = <T extends object>(value: T): Partial<T> =>
  Object.fromEntries(Object.entries(value).filter(([, part]) => part !== undefined)) as Partial<T>

const shortened = (path: string, externalId: string): string =>
  path.length <= MAX_PATH ? path : `${path.slice(0, MAX_PATH - 9).replace(/[-/]+$/, '')}-${sha256Hex(externalId).slice(0, 8)}`

const SINCE_IMPORT: MigrationIssue = {
  severity: 'lossy', code: 'restricted-since-import',
  message: 'The source now shows this to some people only, but an earlier import made it readable here. Check who can open it.',
}

export const createPlanner = (
  { jobs, origins, target }: PlannerDeps,
  job: Pick<MigrationJobRecord, 'id' | 'source' | 'options'>,
): Planner => {
  const source = job.source ?? ''
  const { pathPrefix, conflicts, defaultStatus, restrictedSpace } = parseJson<JobOptions>(job.options).target
  const isStaging = (path: string): boolean => Boolean(restrictedSpace) && spaceKeyOf(path) === restrictedSpace
  /** Held back only because some people alone may see it, and nobody has said anything else about it. */
  const isUndecided = (item: MigrationItemRecord): boolean => !item.included && item.reason === 'restricted'
  const originOf = async (externalId: string): Promise<ContentOriginRecord | undefined> =>
    (await origins.find([originIdOf(source, externalId)]))[0]

  const freePath = async (item: MigrationItemRecord, wanted: string): Promise<string> => {
    const isFree = async (path: string) => !await jobs.isPathTaken(job.id, path, item.id)
    if (await isFree(wanted)) return wanted
    for (let number = 2; number <= NUMBERED_PATHS; number += 1) {
      if (await isFree(`${wanted}-${number}`)) return `${wanted}-${number}`
    }
    return `${wanted}-${sha256Hex(item.externalId).slice(0, 12)}`
  }

  /** Below the page that it stands below in the source, when that one is in this job, also if it got another path. */
  const wantedPath = async ({ title, externalId, data }: MigrationItemRecord): Promise<string> => {
    const { path, parent, restricted } = parseJson<StagedPage>(data)
    const [above] = parent ? await jobs.findItems([itemIdOf(job.id, parent.externalId)]) : []
    const isRestricted = Boolean(restrictedSpace && restricted)
    // What is restricted never goes below a page in the open, nor the other way round into the restricted space.
    if (parent && above?.kind === 'page' && above.targetPath && isStaging(above.targetPath) === isRestricted) {
      const rest = normalizePath(parent.rest)
      if (rest) return `${above.targetPath}/${rest}`
    }
    const wanted = normalizePath(path) || normalizePath(title) || `page-${sha256Hex(externalId).slice(0, 8)}`
    return [isRestricted ? restrictedSpace : '', pathPrefix, wanted].filter(Boolean).join('/')
  }

  const placePage = async (item: MigrationItemRecord): Promise<MigrationItemChanges> => {
    const origin = await originOf(item.externalId)
    const imported = origin && await target.pageById(origin.targetId)
    if (imported) return { targetId: imported.id, targetPath: imported.path }
    return { targetPath: await freePath(item, shortened(normalizePath(await wantedPath(item)), item.externalId)) }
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

  const unresolvedBecause = (item: MigrationItemSummary | undefined, origin: ContentOriginRecord | undefined): Unresolved => {
    if (item?.state === 'failed') return 'link-failed'
    if (item?.reason?.startsWith('restricted')) return 'link-restricted'
    if (item) return 'link-excluded'
    return origin ? 'link-removed' : 'broken-link'
  }

  const addressOf = async (
    reference: MigrationReference,
    item: MigrationItemSummary | undefined,
    origin: ContentOriginRecord | undefined,
  ): Promise<Address> => {
    if (item?.kind === reference.kind && item.targetPath && comesFromThisJob(item)) {
      return { address: reference.kind === 'page' ? `/${item.targetPath}` : target.assetUrl(item.targetPath) }
    }
    const why = { why: unresolvedBecause(item?.kind === reference.kind ? item : undefined, origin) }
    if (origin?.kind !== reference.kind) return why
    if (reference.kind === 'asset') {
      const asset = await target.assetById(origin.targetId)
      return asset ? { address: asset.url } : why
    }
    const page = await target.pageById(origin.targetId)
    return page?.lifecycle === 'active' && !await target.hides(page.path) ? { address: `/${page.path}` } : why
  }

  const addressesOf = async (references: readonly MigrationReference[]): Promise<Map<string, Address>> => {
    const ids = [...new Set(references.map(({ externalId }) => externalId))]
    const items = new Map((await jobs.findItems(ids.map((id) => itemIdOf(job.id, id)))).map((item) => [item.externalId, item]))
    const known = new Map((await origins.find(ids.map((id) => originIdOf(source, id)))).map((origin) => [origin.externalId, origin]))
    const addresses = new Map<string, Address>()
    for (const reference of references) {
      const { kind, externalId } = reference
      addresses.set(`${kind}:${externalId}`, await addressOf(reference, items.get(externalId), known.get(externalId)))
    }
    return addresses
  }

  /** The anchors of the headings of a page of this job, or null when it is not known. */
  const anchors = new Map<string, ReadonlySet<string> | null>()
  const anchorsOf = async (externalId: string): Promise<ReadonlySet<string> | null> => {
    if (!anchors.has(externalId)) {
      const item = await jobs.findItem(itemIdOf(job.id, externalId))
      anchors.set(externalId, item?.kind === 'page' && item.data
        ? new Set([...renderMarkdown(parseJson<StagedPage>(item.data).content).html.matchAll(/ id="([^"]+)"/g)].map(([, id = '']) => id))
        : null)
    }
    return anchors.get(externalId) ?? null
  }

  const resolved = (
    text: string, addresses: ReadonlyMap<string, Address>, onUnresolved: (reference: MigrationReference, why: Unresolved) => void,
  ): string => replaceReferences(text, (reference) => {
    const found = addresses.get(`${reference.kind}:${reference.externalId}`)
    if (found && 'address' in found) {
      // A link that is right as it stands keeps its spelling.
      return found.address === `/${reference.fallback}` ? reference.fallback : found.address + (reference.suffix ?? '')
    }
    onUnresolved(reference, found?.why ?? 'broken-link')
    return reference.fallback
  })

  const contentOf = async (item: MigrationItemRecord): Promise<PageContent> => {
    const {
      metadata: _metadata, reviews: _reviews, path: _path, restricted: _restricted, parent: _parent,
      provenance: _provenance, comments: _comments, times: _times, revisions: _revisions,
      chosenPath: _chosenPath, brought: _brought, ...page
    } = parseJson<StagedPage>(item.data)
    const references = referencesIn(`${page.content}\n${page.coverUrl ?? ''}`)
    const addresses = await addressesOf(references)
    const issues = parseJson<MigrationIssue[]>(item.issues).filter(({ code }) => !LINK_CODES.has(code))
    const remark = (code: string, message: string, { fallback }: MigrationReference): void => {
      const position = fallback.slice(0, 300)
      issues.push({ severity: 'lossy', code, position, message: `${message}: ${position}` })
    }
    for (const reference of anchoredReferencesIn(page.content)) {
      const found = addresses.get(`${reference.kind}:${reference.externalId}`)
      if (reference.kind !== 'page' || !found || !('address' in found)) continue
      const known = await anchorsOf(reference.externalId)
      if (known && !known.has(reference.anchor)) {
        remark('link-anchor', 'A link names a section that its target does not have', { ...reference, fallback: `${reference.fallback}#${reference.anchor}` })
      }
    }
    const resolve = (text: string): string => resolved(text, addresses, (reference, why) => remark(why, UNRESOLVED[why], reference))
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

  /** Whether an earlier import of the item stands where more than administrators may read. */
  const isImportedInTheOpen = async (item: MigrationItemRecord): Promise<boolean> => {
    const origin = await originOf(item.externalId)
    const page = origin && await target.pageById(origin.targetId)
    return Boolean(page) && !await target.isPrivatePlace(page!.path)
  }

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

  /** The page that holds the file, when it is in this job. */
  const holderOf = async ({ pageExternalId }: StagedAsset): Promise<MigrationItemRecord | null> => {
    const holder = pageExternalId ? await jobs.findItem(itemIdOf(job.id, pageExternalId)) : undefined
    return holder?.kind === 'page' ? holder : null
  }
  const folderPathFor = async (staged: StagedAsset): Promise<string> =>
    (await holderOf(staged))?.targetPath ?? ((restrictedSpace && staged.restricted ? restrictedSpace : pathPrefix) || '')

  /** The first file of this job with the same name and content, when one copy does for both. */
  const sameFile = async (item: MigrationItemRecord, staged: StagedAsset, holder: string): Promise<MigrationItemSummary | null> => {
    const [first] = await jobs.listItems(job.id, { kind: 'asset', sourceHash: item.sourceHash }, { limit: 1 })
    if (!first || first.id === item.id || !first.included || !comesFromThisJob(first)) return null
    const other = await jobs.findItem(first.id)
    if (!other) return null
    const others = parseJson<StagedAsset>(other.data)
    // Readers of one space must not get a file that is kept in another.
    return !others.restricted && others.folder === staged.folder && spaceKeyOf(await folderPathFor(others)) === spaceKeyOf(holder) ? first : null
  }

  return {
    contentOf,
    folderPathOf: async (item) => await folderPathFor(parseJson<StagedAsset>(item.data)),
    async resolve(texts) {
      const addresses = await addressesOf(texts.flatMap(referencesIn))
      return texts.map((text) => resolved(text, addresses, () => undefined))
    },
    place: (item) => (item.kind === 'page' ? placePage(item) : placeAsset(item)),

    async decidePage(item) {
      const staged = parseJson<StagedPage>(item.data)
      const { restricted } = staged
      const isBoundAt = (path: string | null): boolean => boundToSpace(restrictedSpace, restricted, staged, path)
      const toStaging = isUndecided(item) && isBoundAt(item.targetPath)
      // An earlier import may have left it where more than administrators read. Whatever happens to it now, say so.
      const warned = async (issues: readonly MigrationIssue[]): Promise<MigrationIssue[]> => {
        const others = issues.filter(({ code }) => code !== SINCE_IMPORT.code)
        return restricted && (restrictedSpace || !item.included) && await isImportedInTheOpen(item) ? [...others, SINCE_IMPORT] : others
      }
      if (!item.included && !toStaging) {
        const reason = item.reason === 'restricted' ? 'restricted' : 'excluded'
        const issues = await warned(parseJson<MigrationIssue[]>(item.issues))
        return { changes: { ...leave(reason), issues: JSON.stringify(issues), issueCount: issues.length }, write: null }
      }
      const content = await contentOf(item)
      const issues = await warned(content.issues)
      const remarks: MigrationItemChanges = {
        issues: JSON.stringify(issues), issueCount: issues.length, fidelity: fidelityOf(issues),
        // Nobody had to say so: the restricted space is for this.
        ...(toStaging ? { included: true } : {}),
      }
      const stay = (changes: MigrationItemChanges) => ({ changes: { ...remarks, ...changes }, write: null })
      const valid = validatePageInput(content.input)
      if (!valid.ok) return stay(leave('invalid', valid.error.message))
      if (restricted && isStaging(item.targetPath ?? '') && !await target.isPrivateSpace(restrictedSpace!)) return stay(leave(SPACE_OPEN))
      const known = await findPlace(item, content)
      const place = !isPage(known) || await target.accepts(known?.path ?? item.targetPath ?? '') ? known : leave(SPACE_CLOSED)
      if (!isPage(place)) return stay(place)
      // An earlier import, or somebody here, may have put the page where others read it, or linked to it.
      const spot = place?.path ?? item.targetPath ?? ''
      const isBound = isBoundAt(spot)
      if (isBound && !await target.isPrivatePlace(spot)) return stay({ ...leave(TARGET_OPEN), targetPath: spot })
      const goal: MigrationItemChanges = place
        ? { action: 'update', targetId: place.id, targetPath: place.path }
        : { action: 'create', targetId: await newPageId(item) }
      return {
        changes: { ...remarks, ...goal, reason: isBound ? STAGED_RESTRICTED : null, message: null },
        write: {
          existing: place,
          input: place ? content.input : { ...content.input, status: content.input.status ?? defaultStatus },
        },
      }
    },

    async decideAsset(item) {
      const staged = parseJson<StagedAsset>(item.data)
      const holderItem = await holderOf(staged)
      const holder = holderItem?.targetPath ?? null
      // A file goes where its page goes, also when an administrator has put that elsewhere.
      const isBound = boundToSpace(restrictedSpace, staged.restricted, parseJson<StagedPage>(holderItem?.data || '{}'), holder)
      const toStaging = isUndecided(item) && isBound
      if (!item.included && !toStaging) return leave(item.reason === 'restricted' ? 'restricted' : 'excluded')
      const included: MigrationItemChanges = toStaging ? { included: true } : {}
      const origin = await originOf(item.externalId)
      if (origin?.targetId === item.targetId && await target.assetById(item.targetId)) return { ...included, ...leave('unchanged') }
      if (isBound && !await target.isPrivateSpace(restrictedSpace!)) return { ...included, ...leave(SPACE_OPEN) }
      // Its page is where an earlier import put it, which more than administrators may read.
      if (isBound && holder && !isStaging(holder)) return { ...included, ...leave(TARGET_OPEN) }
      // Or a public link opens its page, and with it the files that the page shows.
      if (isBound && !await target.isPrivatePlace(holder ?? restrictedSpace!)) return { ...included, ...leave(TARGET_OPEN) }
      const place = holder ?? (isBound ? restrictedSpace! : pathPrefix || normalizePath(staged.folder))
      if (place && !await target.accepts(place)) return { ...included, ...leave(SPACE_CLOSED) }
      const first = staged.restricted ? null : await sameFile(item, staged, await folderPathFor(staged))
      if (first) return { ...leave('duplicate'), targetId: first.targetId, targetPath: first.targetPath }
      return { ...included, action: 'create', reason: isBound ? STAGED_RESTRICTED : null, message: null, ...await newAsset(item, origin) }
    },
  }
}
