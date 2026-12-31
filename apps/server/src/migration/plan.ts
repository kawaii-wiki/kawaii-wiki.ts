/**
 * Decides what a job would do with each staged item: where it goes, whether it
 * adds, updates or leaves something alone, and where its links lead. Nothing is
 * written here, so this is the dry run; the apply phase asks again right before
 * it writes, because the wiki may have changed since.
 */
import { normalizePath, renderMarkdown, spaceKeyOf, validatePageInput, type PageInput, type SpaceMember } from '@kawaii-wiki/core'
import type { ImportedContentRepository } from '../repositories/imported-content.ts'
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
import { restrictionOfPage, viewsWithin, type PageAccess, type RestrictionStep, type Unmapped } from './access.ts'
import type { MigrationIssue, SourcePrincipal } from './adapter.ts'
import { sha256Hex } from './files.ts'
import {
  anchoredReferencesIn, linkWordsOf, type MigrationReference, referencesIn, replaceReferences,
} from './references.ts'
import {
  boundToSpace,
  fidelityOf,
  identityIdOf,
  itemIdOf,
  originIdOf,
  parseJson,
  stableJson,
  type JobOptions,
  SHARED_COPY,
  type StagedAsset,
  type StagedBase,
  type StagedPage,
} from './staged.ts'
import {
  blockIssue, createSpaceMembers, SPACE_BLOCK_CODES, SPACE_CODES, type SpaceBlock, type SpaceDecision,
} from './space-members.ts'
import { createSyncedPlaces, SYNCED_CODES } from './synced-places.ts'
import type { MigrationTarget } from './target.ts'

const MAX_PATH = 500
const NUMBERED_PATHS = 20
/** For pages and files of a space in which an import cannot write. */
const SPACE_CLOSED = 'space-closed'
/** The plan leaves an item alone for one of these reasons, although a page or file for it is in the wiki. */
const PAGE_EXISTS = new Set(['unchanged', 'changed-here', 'path-taken', 'duplicate', 'kept-by-review', 'already-here'])

/** What only some people may see, and is imported because the same restriction is set here. */
export const RESTRICTION_MAPPED = 'restriction-mapped'
/** What only some people may see and goes into the restricted space without being asked. */
export const STAGED_RESTRICTED = 'restricted-staging'
/** It would go there, but that space is not open to administrators alone. */
const SPACE_OPEN = 'restricted-space-open'
/** More than administrators may read where it would go: an earlier import put it there, or a public link opens it. */
const TARGET_OPEN = 'restricted-target-open'
/** An earlier import brought it, and somebody here has deleted it or taken it away since. It is not brought again. */
const TARGET_DELETED = 'target-deleted'
/** A file of a page that the job leaves as it is. */
const PAGE_LEFT = 'page-left'
const ALREADY_HERE = 'already-here'
/** An administrator has chosen to keep what is in the wiki. */
export const KEPT_BY_REVIEW = 'kept-by-review'
/** The conflicts that an administrator can decide either way. */
export const RESOLVABLE: ReadonlySet<string> = new Set(['changed-here', 'path-taken', KEPT_BY_REVIEW])
/** Says that the source's version replaces changes made here because somebody chose it. */
export const REPLACED_BY_REVIEW = 'replaced-by-review'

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
  /** To put in place before the page is written. */
  readonly restrictions: readonly RestrictionStep[]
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
  decideBase(item: MigrationItemRecord): Promise<MigrationItemChanges>
  /** The page as it would be written, with all links resolved. */
  /**
   * `isForecast`: what the page will say once the job is applied, for the checks of a preview, where a file that
   * waits for its page counts as there if the job writes that page with it. Nothing is written from this.
   */
  contentOf(item: MigrationItemRecord, isForecast?: boolean): Promise<PageContent>
  /** The path whose space a file belongs to: that of the page that holds it, so that both have the same readers. */
  folderPathOf(item: MigrationItemRecord): Promise<string>
  /** Other texts of the source that go with a page as it is written, such as comments and earlier versions, with their links resolved. */
  resolve(texts: readonly string[], page: PageRecord): Promise<string[]>
  /** Whether the job carries the restrictions of its source over. */
  readonly mapsRestrictions: boolean
  /** What the restrictions of the source make of a page of the job, at the path that it has. */
  accessOf(item: MigrationItemRecord): Promise<PageAccess>
  /**
   * The page of a file whose restriction is set here. The file is stored after
   * its page, so that it is never there without the readers of the page.
   */
  restrictedHolderOf(item: MigrationItemRecord): Promise<MigrationItemRecord | null>
  /**
   * The imported page of a file that the source shows to everybody and that somebody here has restricted
   * since. A new file of such a page is stored only when the page shows it, so that it has its readers.
   */
  restrictedHereOf(item: MigrationItemRecord): Promise<PageRecord | null>
  /** The page that the item of a page meets in the wiki: its own from an earlier import, or another at its path. */
  pageMetBy(item: MigrationItemRecord): Promise<PageRecord | null>
  /** Whether the job carries the space permissions of its source over. */
  readonly mapsSpaces: boolean
  /**
   * What an import writes before anything goes into the space of this page. Null when the job does not
   * carry space permissions over, or this page does not go into a space of its own.
   */
  spaceOf(item: MigrationItemRecord): Promise<SpaceDecision | null>
}

export interface PlannerDeps {
  readonly jobs: Pick<MigrationRepository, 'findItem' | 'findItems' | 'isPathTaken' | 'listItems'>
  readonly origins: Pick<ContentOriginRepository, 'find' | 'listByTargets'>
  readonly content: Pick<ImportedContentRepository, 'findIdentities' | 'findGroups'>
  readonly target: Pick<
    MigrationTarget,
    'pageById' | 'pageByPath' | 'isPageId' | 'hides' | 'accepts' | 'isPrivateSpace' | 'isPrivatePlace' | 'assetById' | 'trashedAssetById' | 'assetUrl' | 'storageNameFor'
    | 'isAccount' | 'isGroup' | 'restrictionsHolding' | 'bases' | 'isReadableByViewers' | 'spaces' | 'pageIdsIn' | 'isAdministrator'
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

const REPLACEMENT: MigrationIssue = {
  severity: 'info', code: REPLACED_BY_REVIEW, message: 'Somebody chose to replace the changes made here with the source\u2019s version.',
}

/** What planning says about restrictions; said anew each time, because connections change. */
const ACCESS_CODES: ReadonlySet<string> = new Set([
  'view-restriction-mapped', 'edit-restriction-mapped', 'edit-restriction-ignored', 'restriction-narrowed',
  'restriction-unknown', 'restriction-nobody', 'restriction-too-many', 'space-readers-unmapped',
  ...SPACE_CODES,
])
const NAMED = 20
const listed = (names: readonly string[]): string =>
  `${names.slice(0, NAMED).join(', ')}${names.length > NAMED ? ` and ${names.length - NAMED} more` : ''}`

const WHY_UNMAPPED: Readonly<Record<Unmapped, readonly [code: string, message: string]>> = {
  unknown: ['restriction-unknown', 'The source does not say who may view this, so the same restriction cannot be set here.'],
  nobody: ['restriction-nobody', 'Nobody whom the source lets view this is connected here. Connect the people and groups, and plan again.'],
  'too-many': ['restriction-too-many', 'The source names more people and groups than a restriction of this wiki can hold.'],
}

export const createPlanner = (
  { jobs, origins, content: people, target }: PlannerDeps,
  job: Pick<MigrationJobRecord, 'id' | 'source' | 'options'>,
  /** While applying, nothing goes into a space that has not been written first. */
  { spacesPrepared = false }: { readonly spacesPrepared?: boolean } = {},
): Planner => {
  const source = job.source ?? ''
  const {
    pathPrefix, conflicts, defaultStatus, restrictedSpace, mapRestrictions = false, mapSpacePermissions = false,
  } = parseJson<JobOptions>(job.options).target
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
  const wantedPath = async ({ title, externalId, data }: MigrationItemRecord, isRestricted: boolean): Promise<string> => {
    const { path, parent } = parseJson<StagedPage>(data)
    const [above] = parent ? await jobs.findItems([itemIdOf(job.id, parent.externalId)]) : []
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
    const placed = async (isRestricted: boolean): Promise<string> =>
      await freePath(item, shortened(normalizePath(await wantedPath(item, isRestricted)), item.externalId))
    const isRestricted = Boolean(restrictedSpace && parseJson<StagedPage>(item.data).restricted)
    // What can be restricted here needs no place apart.
    if (isRestricted && mapRestrictions) {
      const open = await placed(false)
      if ((await accessOf({ ...item, targetPath: open })).kind === 'restrict') return { targetPath: open }
    }
    return { targetPath: await placed(isRestricted) }
  }

  /** Whether the source restricts the file that others have no copy of their own of: the one whose record is not marked as a copy. */
  const isOwnerRestricted = async (targetId: string): Promise<boolean> => {
    const owner = (await origins.listByTargets([targetId])).find(({ kind, appliedHash }) => kind === 'asset' && appliedHash !== SHARED_COPY)
    const held = owner && await jobs.findItem(itemIdOf(job.id, owner.externalId))
    return Boolean(held && parseJson<StagedAsset>(held.data || '{}').restricted)
  }

  const placeAsset = async (item: MigrationItemRecord): Promise<MigrationItemChanges> => {
    const origin = await originOf(item.externalId)
    // A copy does not stay with a file when one of the two has become restricted.
    const isApart = origin?.appliedHash === SHARED_COPY
      && (parseJson<StagedAsset>(item.data).restricted || await isOwnerRestricted(origin.targetId))
    const imported = !isApart && origin?.sourceHash === item.sourceHash ? await target.assetById(origin.targetId) : null
    if (imported) return { targetId: imported.id, targetPath: imported.storageName }
    const { filename, mime } = parseJson<StagedAsset>(item.data)
    return { targetPath: target.storageNameFor(item.targetId, filename, mime) }
  }

  interface Connected {
    readonly members: readonly SpaceMember[]
    /** Whom the source names and no account or group here is, by name. */
    readonly missing: readonly string[]
  }

  /** Whom a restriction of the source lets in here. Those who are connected to nobody are left out. */
  const membersFor = async (principals: readonly SourcePrincipal[]): Promise<Connected> => {
    const idsOf = (kind: SourcePrincipal['kind']): string[] =>
      principals.flatMap((principal) => (principal.kind === kind ? identityIdOf(source, principal.key) : []))
    const accounts = new Map((await people.findIdentities(idsOf('user'))).map(({ id, userId }) => [id, userId]))
    const groups = new Map((await people.findGroups(idsOf('group'))).map(({ id, groupKey }) => [id, groupKey]))
    const members = new Map<string, SpaceMember>()
    const missing: string[] = []
    for (const { kind, key, name } of principals) {
      const id = identityIdOf(source, key)
      const subjectId = (kind === 'user' ? accounts : groups).get(id)
      const exists = subjectId ? await (kind === 'user' ? target.isAccount(subjectId) : target.isGroup(subjectId)) : false
      if (subjectId && exists) members.set(`${kind}:${subjectId}`, { subjectType: kind, subjectId, role: 'viewer' })
      else missing.push(name || key)
    }
    return { members: [...members.values()], missing }
  }

  /** The page of the job that a restriction above can stand at: one whose path `path` is below. */
  const holderAt = async (externalId: string, path: string): Promise<MigrationItemRecord | null> => {
    const holder = await jobs.findItem(itemIdOf(job.id, externalId))
    if (holder?.kind !== 'page' || !holder.data || holder.reason === 'excluded') return null
    if (!holder.targetPath || !path.startsWith(`${holder.targetPath}/`)) return null
    // Where another page is, the restriction would be that of the other page.
    const there = await target.pageByPath(holder.targetPath)
    return !there || there.id === holder.targetId || (await originOf(externalId))?.targetId === there.id ? holder : null
  }

  const accessOf = (item: MigrationItemRecord): Promise<PageAccess> => {
    // The same restriction above holds for many pages, so each is looked at once: a source can stack a hundred.
    const holders = new Map<string, Promise<PageAccess>>()
    const connections = new Map<string, Promise<Connected>>()
    const connected = (principals: readonly SourcePrincipal[]): Promise<Connected> => {
      const key = JSON.stringify(principals)
      let found = connections.get(key)
      if (!found) connections.set(key, found = membersFor(principals))
      return found
    }

    const of = async (page: MigrationItemRecord): Promise<PageAccess> => {
      const { restrictions, restricted } = parseJson<StagedPage>(page.data)
      const unknown: PageAccess = { kind: 'unmapped', why: 'unknown', views: [], missing: [] }
      if (!restrictions) return restricted ? unknown : { kind: 'open' }
      const path = page.targetPath ?? ''
      const missing = new Set<string>()
      const members = async (principals: readonly SourcePrincipal[]): Promise<readonly SpaceMember[]> => {
        const found = await connected(principals)
        for (const name of found.missing) missing.add(name)
        return found.members
      }
      const views: Array<readonly SpaceMember[]> = []
      /** Those that no restriction above keeps here, which this page has to carry itself. */
      const carried: Array<readonly SpaceMember[]> = []
      const steps = new Map<string, RestrictionStep>()
      for (const { externalId, view } of restrictions) {
        if (!view || externalId === page.externalId) continue
        const allowed = await members(view)
        views.push(allowed)
        // Its path is shorter than this one, so this ends.
        const holder = externalId ? await holderAt(externalId, path) : null
        let above: PageAccess | null = null
        if (holder) {
          let found = holders.get(holder.id)
          if (!found) holders.set(holder.id, found = of(holder))
          above = await found
        }
        const step = above?.kind === 'restrict' ? above.steps.find(({ itemId }) => itemId === holder?.id) : undefined
        if (above?.kind === 'restrict' && step?.wanted.scope === 'subtree' && viewsWithin(step.wanted.members, allowed)) {
          for (const stepAbove of above.steps) steps.set(stepAbove.itemId, stepAbove)
        } else carried.push(allowed)
      }
      const own = restrictions.filter(({ externalId }) => externalId === page.externalId)
      for (const { view } of own) {
        if (!view) continue
        const allowed = await members(view)
        views.push(allowed)
        carried.push(allowed)
      }
      const editors = own.find(({ edit }) => edit)?.edit
      const edit = editors ? await members(editors) : null
      // The source shows it to some people only, and does not say which.
      if (restricted && !views.length) return unknown
      const set = restrictionOfPage(carried, edit)
      if (set && 'why' in set) return { kind: 'unmapped', why: set.why, views, missing: [...missing] }
      if (set) steps.set(page.id, { itemId: page.id, wanted: { path, ...set } })
      return steps.size ? { kind: 'restrict', steps: [...steps.values()], views, missing: [...missing] } : { kind: 'open' }
    }

    return of(item)
  }

  /** What planning has to say about the restrictions of a page. */
  const accessIssues = async (staged: StagedPage, access: PageAccess | null): Promise<MigrationIssue[]> => {
    const lossy = (code: string, message: string): MigrationIssue => ({ severity: 'lossy', code, message })
    if (!access) {
      return staged.restrictions?.some(({ edit }) => edit)
        ? [lossy('edit-restriction-ignored', 'The source limits who may edit this page, and this import does not carry that over.')]
        : []
    }
    const found: MigrationIssue[] = []
    if (access.kind === 'unmapped') found.push(lossy(...WHY_UNMAPPED[access.why]))
    if (access.kind === 'restrict') {
      found.push(access.views.length
        ? lossy('view-restriction-mapped', 'Those whom only a view restriction of the source names can view it here, and not edit it.')
        : lossy('edit-restriction-mapped', 'Only those whom the source lets edit it can edit it here.'))
    }
    const missing = access.kind === 'open' ? [] : access.missing
    if (missing.length) {
      found.push(lossy('restriction-narrowed', `These are named by the source and connected to nobody here, so they are left out: ${listed(missing)}`))
    }
    if (staged.spaceReaders?.length && !mapSpacePermissions) {
      found.push(lossy('space-readers-unmapped',
        'Who may view a space is not carried over. Give the space of this wiki its members yourself. '
        + `In the source it was: ${listed(staged.spaceReaders.map(({ name, key }) => name || key))}`))
    }
    return found
  }

  const holderOf = async ({ pageExternalId }: StagedAsset): Promise<MigrationItemRecord | null> => {
    const holder = pageExternalId ? await jobs.findItem(itemIdOf(job.id, pageExternalId)) : undefined
    return holder?.kind === 'page' ? holder : null
  }

  /** The page of a file, when the file is restricted and the restriction of its page is set here. */
  const restrictedHolder = async (staged: StagedAsset, holder: MigrationItemRecord | null): Promise<MigrationItemRecord | null> => {
    // Without its text there is no page that could name the file.
    if (!mapRestrictions || !staged.restricted || !holder?.data || holder.reason === 'excluded') return null
    return parseJson<StagedPage>(holder.data).restricted && (await accessOf(holder)).kind === 'restrict' ? holder : null
  }

  const restrictedHolderOf = async (item: MigrationItemRecord): Promise<MigrationItemRecord | null> => {
    const staged = parseJson<StagedAsset>(item.data)
    return await restrictedHolder(staged, await holderOf(staged))
  }

  /** The page of a file that the source leaves open, when somebody here has restricted it. */
  const restrictedHereOf = async (item: MigrationItemRecord): Promise<PageRecord | null> => {
    const staged = parseJson<StagedAsset>(item.data)
    if (staged.restricted || !staged.pageExternalId) return null
    const origin = await originOf(staged.pageExternalId)
    const page = origin?.kind === 'page' ? await target.pageById(origin.targetId) : null
    return page?.lifecycle === 'active' && (await target.restrictionsHolding(page.path)).length ? page : null
  }

  /** Whether the job updates a page to a text that shows the file. */
  const isWrittenWith = async (page: MigrationItemRecord | null, externalId: string): Promise<boolean> => {
    if (page?.action !== 'update') return false
    const { content, coverUrl = '' } = parseJson<StagedPage>(page.data)
    return referencesIn(`${content}\n${coverUrl}`).some((reference) => reference.kind === 'asset' && reference.externalId === externalId)
  }

  /**
   * Whether a file is not stored yet and waits for its page, restricted here: it goes in only if that page
   * shows it. Whatever else names it must not do so in advance, or it names a file that may never be there.
   */
  const mayBeHeldBack = async (item: MigrationItemSummary, pageExternalId: string | undefined, isForecast: boolean): Promise<boolean> => {
    // A copy goes by a file that is, or will be, stored whatever its own page shows.
    if (item.reason === 'duplicate' || await target.assetById(item.targetId)) return false
    const file = await jobs.findItem(item.id)
    if (!file) return false
    const staged = parseJson<StagedAsset>(file.data)
    if (staged.pageExternalId === pageExternalId || !await restrictedHereOf(file)) return false
    return !isForecast || !await isWrittenWith(await holderOf(staged), item.externalId)
  }

  /**
   * Held back only until the plan reaches it: it goes into the space for restricted content.
   * A link to it must not be reported as cut because it stands later in the list.
   */
  const isAboutToBeStaged = ({ kind, included, reason, targetPath }: MigrationItemSummary): boolean =>
    !included && reason === 'restricted' && targetPath !== null
    && (kind === 'asset' ? Boolean(restrictedSpace) && !mapRestrictions : isStaging(targetPath))

  const comesFromThisJob = (item: MigrationItemSummary): boolean =>
    item.state === 'staged' || item.state === 'skipped'
      ? (item.included && (item.action !== 'none' || PAGE_EXISTS.has(item.reason ?? ''))) || isAboutToBeStaged(item)
      : item.state !== 'failed'

  const synced = createSyncedPlaces({ jobs, origins, target }, {
    jobId: job.id, source, conflicts,
    // A page that waits for its restriction to be set comes too, although the plan has not got to it.
    comes: async (item) => comesFromThisJob(item)
      || (mapRestrictions && isUndecided(item) && item.targetPath !== null && (await accessOf(item)).kind === 'restrict'),
  })

  const spaces = mapSpacePermissions ? createSpaceMembers({ jobs, origins, target }, { id: job.id, source }, membersFor) : null
  /** Nothing is said about the space of what goes where only administrators read. */
  const spaceFor = async (staged: StagedPage, path: string | null, isPrepared: boolean): Promise<SpaceDecision | null> =>
    (spaces && !(path && isStaging(path)) ? await spaces.of(staged, isPrepared) : null)
  /** Why something is held back for its space, unless an administrator has said to take it. */
  const heldFor = (space: SpaceDecision | null, path: string | null, isAsked: boolean | undefined): SpaceBlock | undefined =>
    (space && !isAsked ? space.why ?? (path && spaceKeyOf(path) !== space.key ? 'outside' : undefined) : undefined)

  const unresolvedBecause = (item: MigrationItemSummary | undefined, origin: ContentOriginRecord | undefined): Unresolved => {
    if (item?.state === 'failed') return 'link-failed'
    if (item?.reason === TARGET_DELETED) return 'link-removed'
    if (item?.reason?.startsWith('restricted')) return 'link-restricted'
    if (item) return 'link-excluded'
    return origin ? 'link-removed' : 'broken-link'
  }

  /** Whether what an earlier import brought is gone from the wiki, or out of use. */
  const isDeletedHere = async (origin: ContentOriginRecord): Promise<boolean> => {
    if (origin.kind === 'asset') return !await target.assetById(origin.targetId)
    return (await target.pageById(origin.targetId))?.lifecycle !== 'active'
  }

  const addressOf = async (
    reference: MigrationReference,
    item: MigrationItemSummary | undefined,
    origin: ContentOriginRecord | undefined,
    isComing: boolean,
    pageExternalId: string | undefined,
    isForecast: boolean,
  ): Promise<Address> => {
    // It will not be written again, whatever the plan said before it was deleted.
    if (origin?.kind === reference.kind && await isDeletedHere(origin)) return { why: 'link-removed' }
    if (item?.kind === reference.kind && item.targetPath && (isComing || comesFromThisJob(item))
      && (isComing || !(reference.kind === 'asset' && await mayBeHeldBack(item, pageExternalId, isForecast)))) {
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

  /**
   * `coming`: files that are planned after the page which shows them, and come with it.
   * `pageExternalId`: the page whose text has the references, when it is the text that the page gets.
   */
  const addressesOf = async (
    references: readonly MigrationReference[], coming: ReadonlySet<string> = new Set(), pageExternalId?: string, isForecast = false,
  ): Promise<Map<string, Address>> => {
    const ids = [...new Set(references.map(({ externalId }) => externalId))]
    const items = new Map((await jobs.findItems(ids.map((id) => itemIdOf(job.id, id)))).map((item) => [item.externalId, item]))
    const known = new Map((await origins.find(ids.map((id) => originIdOf(source, id)))).map((origin) => [origin.externalId, origin]))
    const addresses = new Map<string, Address>()
    for (const reference of references) {
      const { kind, externalId } = reference
      const found = items.get(externalId)
      const isComing = kind === 'asset' && coming.has(externalId) && found?.reason !== 'excluded'
      addresses.set(`${kind}:${externalId}`, await addressOf(reference, found, known.get(externalId), isComing, pageExternalId, isForecast))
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

  /**
   * Files that a page restricted here shows, and that are decided after it: their
   * page is restricted here too, so they are stored once that page is written.
   */
  const filesComing = async (staged: StagedPage, references: readonly MigrationReference[]): Promise<Set<string>> => {
    const coming = new Set<string>()
    if (!mapRestrictions || !staged.restricted) return coming
    const ids = references.flatMap(({ kind, externalId }) => (kind === 'asset' ? [itemIdOf(job.id, externalId)] : []))
    for (const found of await jobs.findItems(ids)) {
      if (found.reason === 'excluded') continue
      const file = await jobs.findItem(found.id)
      if (file?.data && await restrictedHolderOf(file)) coming.add(file.externalId)
    }
    return coming
  }

  const contentOf = async (item: MigrationItemRecord, isForecast = false): Promise<PageContent> => {
    const staged = parseJson<StagedPage>(item.data)
    const {
      metadata: _metadata, reviews: _reviews, path: _path, restricted: _restricted, parent: _parent,
      provenance: _provenance, comments: _comments, times: _times, revisions: _revisions,
      chosenPath: _chosenPath, brought: _brought, restrictions: _restrictions, spaceReaders: _spaceReaders, space: _space,
      includedByAdmin: _includedByAdmin, restrictionChange: _restrictionChange, resolution: _resolution, row: _row, rowDone: _rowDone,
      rowChange: _rowChange, rowCells: _rowCells, includedWhole: _includedWhole, ...page
    } = staged
    // What other pages of the source show becomes a reference first; the links that are left are resolved after.
    const placed = await synced.write(await synced.textOf(item, staged), item.externalId)
    const references = referencesIn(`${placed.content}\n${page.coverUrl ?? ''}`)
    const addresses = await addressesOf(references, await filesComing(staged, references), item.externalId, isForecast)
    const issues = parseJson<MigrationIssue[]>(item.issues).filter(({ code }) => !LINK_CODES.has(code) && !SYNCED_CODES.has(code))
    issues.push(...placed.issues)
    // Read once, when the first link needs a remark: a page can have thousands of them.
    let linkWords: ReadonlyMap<string, string> | undefined
    const remark = (code: string, message: string, reference: MigrationReference): void => {
      const position = reference.fallback.slice(0, 300)
      // Somebody reading this finds the link by its words. An address of the source may be that of the page itself.
      linkWords ??= linkWordsOf(page.content)
      const words = linkWords.get(`${reference.kind}:${reference.externalId}`)
      issues.push({ severity: 'lossy', code, position, message: `${message}: ${words ? `“${words.slice(0, 200)}”` : position}` })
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
      content: resolve(placed.content),
      ...(page.coverUrl === undefined ? {} : { coverUrl: resolve(page.coverUrl) }),
    }
    return { input: { ...input, path: item.targetPath ?? '' }, hash: sha256Hex(stableJson(defined(input))), issues }
  }

  /** Whether what an import wrote to the page differs from what it would write now in the place alone. */
  const isOnlyMoved = ({ input }: PageContent, page: PageRecord, { appliedHash }: ContentOriginRecord): boolean =>
    input.navOrder !== undefined && sha256Hex(stableJson(defined({ ...input, path: undefined, navOrder: page.navOrder }))) === appliedHash

  /** Whether the page shows a file, or a version of one, that no import has brought yet. */
  const bringsFiles = async (item: MigrationItemRecord, page: PageRecord): Promise<boolean> => {
    const { content: text, coverUrl = '' } = parseJson<StagedPage>(item.data)
    const shown = `${page.content}\n${page.coverUrl ?? ''}`
    const isNew = ({ targetPath }: MigrationItemSummary): boolean => targetPath !== null && !shown.includes(target.assetUrl(targetPath))
    const ids = referencesIn(`${text}\n${coverUrl}`).flatMap(({ kind, externalId }) => (kind === 'asset' ? [itemIdOf(job.id, externalId)] : []))
    for (const file of await jobs.findItems(ids)) {
      // A copy stands for another file, which may be new to this page.
      if (file.reason === 'duplicate' && isNew(file)) return true
      // A copy of another file, and one that is left as it is, have no action.
      if (file.action !== 'create' || !file.included || file.state === 'failed') continue
      // Files are written before pages: this one the job has brought just now.
      if (file.state !== 'staged') return true
      const own = await originOf(file.externalId)
      // What was deleted here does not come back with the page.
      if (own?.kind === 'asset' && await isDeletedHere(own)) continue
      // A copy that gets a file of its own.
      if (own?.appliedHash === SHARED_COPY && isNew(file)) return true
      // Until the files are decided, a copy goes by what was brought of the first file with its name and content.
      const [first] = await jobs.listItems(job.id, { kind: 'asset', sourceHash: file.sourceHash }, { limit: 1 })
      const known = [own, first && await originOf(first.externalId)]
      if (!known.some((origin) => origin?.sourceHash === file.sourceHash)) return true
    }
    return false
  }

  const resolutionOf = (item: MigrationItemRecord, page: PageRecord): 'source' | 'target' | null => {
    const { resolution } = parseJson<StagedPage>(item.data)
    return resolution?.version === page.updatedAt ? resolution.take : null
  }

  /** A conflict: the policy, or what an administrator said about this version of the page, decides. */
  const contested = (item: MigrationItemRecord, page: PageRecord, reason: string): PageRecord | MigrationItemChanges => {
    const take = resolutionOf(item, page)
    if (take === 'source' || (conflicts === 'replace' && take !== 'target')) return page
    return leave(take === 'target' ? KEPT_BY_REVIEW : reason)
  }

  /** The page this item goes to, or why it goes nowhere. Pages in a personal space are not found, so their owners keep them. */
  const findPlace = async (item: MigrationItemRecord, content: PageContent): Promise<PageRecord | null | MigrationItemChanges> => {
    const origin = await originOf(item.externalId)
    if (origin) {
      const imported = await target.pageById(origin.targetId)
      // What was deleted here stays deleted, however the source has changed it since.
      if (!imported) return leave(TARGET_DELETED)
      const at = { targetId: imported.id, targetPath: imported.path }
      const stay = (reason: string): MigrationItemChanges => ({ ...leave(reason), ...at })
      if (imported.lifecycle !== 'active') return stay(TARGET_DELETED)
      const isSameSource = origin.sourceHash === item.sourceHash
      if (imported.updatedAt === origin.targetVersion) {
        // Writing the page again would not bring back what it links to and was deleted here, unless it has a new file to show.
        const isAsBefore = origin.appliedHash === content.hash
          || (isSameSource && content.issues.some(({ code }) => code === 'link-removed') && !await bringsFiles(item, imported))
        return isAsBefore ? stay('unchanged') : imported
      }
      // Pages beside it that came or went move its place among them, which says nothing new about the page.
      if (isSameSource || isOnlyMoved(content, imported, origin)) return stay('unchanged')
      const place = contested(item, imported, 'changed-here')
      return isPage(place) ? place : { ...place, ...at }
    }
    const existing = await target.pageByPath(item.targetPath ?? '')
    if (!existing) return null
    if (existing.lifecycle !== 'active') return leave('path-in-trash')
    // The very file the page came from, chosen again among other files: there is nothing to decide.
    if (conflicts !== 'replace' && await cameFromSameFile(item, existing)) {
      return { ...leave(ALREADY_HERE), targetId: existing.id, targetPath: existing.path }
    }
    return contested(item, existing, 'path-taken')
  }

  /** Whether an earlier import, of another set of files, made the page from a file of the same bytes. */
  const cameFromSameFile = async (item: MigrationItemRecord, page: PageRecord): Promise<boolean> => {
    const { fileSha256 } = parseJson<StagedPage>(item.data).metadata ?? {}
    if (typeof fileSha256 !== 'string') return false
    return (await origins.listByTargets([page.id]))
      .some((origin) => origin.kind === 'page' && parseJson<{ fileSha256?: unknown }>(origin.metadata || '{}').fileSha256 === fileSha256)
  }

  const isPage = (place: PageRecord | null | MigrationItemChanges): place is PageRecord | null => place === null || 'path' in place

  /** Whether an earlier import of the item stands where more than administrators may read, and nothing restricts it. */
  const isImportedInTheOpen = async (item: MigrationItemRecord): Promise<boolean> => {
    const origin = await originOf(item.externalId)
    const page = origin && await target.pageById(origin.targetId)
    if (!page || await target.isPrivatePlace(page.path)) return false
    return !(await target.restrictionsHolding(page.path)).length || await target.isReadableByViewers(page.path)
  }

  /**
   * An earlier plan may have given the item the id of a page or file that is in
   * the wiki already. What the item adds then needs an id of its own: a rollback
   * deletes whatever has the id of the item.
   */
  const newPageId = async ({ targetId }: MigrationItemRecord): Promise<string> =>
    await target.isPageId(targetId) ? crypto.randomUUID() : targetId
  const newAsset = async (item: MigrationItemRecord, origin: ContentOriginRecord | undefined): Promise<MigrationItemChanges> => {
    // A file of a personal space is not found, but the origin still names it. An earlier plan of a copy
    // gave the item the id of the file that it was to do with, which may not be stored yet.
    const isTaken = item.reason === 'duplicate' || origin?.targetId === item.targetId
      || await target.assetById(item.targetId) || await target.trashedAssetById(item.targetId)
    if (!isTaken) return {}
    const { filename, mime } = parseJson<StagedAsset>(item.data)
    const targetId = crypto.randomUUID()
    return { targetId, targetPath: target.storageNameFor(targetId, filename, mime) }
  }

  /** The page that holds the file, when it is in this job. */
  const folderPathFor = async (staged: StagedAsset): Promise<string> =>
    (await holderOf(staged))?.targetPath ?? ((restrictedSpace && staged.restricted ? restrictedSpace : pathPrefix) || '')

  /** Whether the page of a file is one that an earlier import brought and that was deleted here. */
  const isHolderDeleted = async (holder: MigrationItemRecord | null): Promise<boolean> => {
    const origin = holder && await originOf(holder.externalId)
    return origin?.kind === 'page' && await isDeletedHere(origin)
  }

  /**
   * The first file of this job with the same name and content, when one copy does for both.
   * `TARGET_DELETED` when that copy was deleted here, which this one is not to bring back.
   */
  const sameFile = async (
    item: MigrationItemRecord, staged: StagedAsset, holder: string,
  ): Promise<Pick<MigrationItemSummary, 'targetId' | 'targetPath'> | typeof TARGET_DELETED | null> => {
    const [first] = await jobs.listItems(job.id, { kind: 'asset', sourceHash: item.sourceHash }, { limit: 1 })
    if (!first || first.id === item.id || !first.included || (!comesFromThisJob(first) && first.reason !== TARGET_DELETED)) return null
    const other = await jobs.findItem(first.id)
    if (!other) return null
    const others = parseJson<StagedAsset>(other.data)
    // Readers of one space must not get a file that is kept in another.
    if (others.restricted || others.folder !== staged.folder || spaceKeyOf(await folderPathFor(others)) !== spaceKeyOf(holder)) return null
    // A file that waits for its page, restricted here, may be held back: nothing may point at it in advance.
    if (first.state === 'staged' && first.action === 'create' && await restrictedHereOf(other)) return null
    if (first.reason !== TARGET_DELETED) return first
    // The page of the first copy may have been deleted here and the file not: then other pages still show it.
    const origin = await originOf(first.externalId)
    if (origin?.kind !== 'asset') return null
    const kept = await target.assetById(origin.targetId)
    if (!kept) return TARGET_DELETED
    return origin.sourceHash === item.sourceHash ? { targetId: kept.id, targetPath: kept.storageName } : null
  }

  /** A database follows its page: it is made only on a page that this source brings. */
  /**
   * Whether another import has made a table of this database on the page: a new
   * import that does not continue it would add a second one and split the rows.
   */
  const holdsTableOfAnotherImport = async (pageId: string, externalId: string): Promise<boolean> => {
    const ids = (await origins.listByTargets([pageId]))
      .filter((origin) => origin.kind === 'page' && origin.source !== source)
      .map((origin) => originIdOf(origin.source, externalId))
    for (const origin of await origins.find(ids)) {
      if (origin.kind === 'base' && (await target.bases.schema(origin.targetId))?.pageId === pageId) return true
    }
    return false
  }

  const decideBase = async (item: MigrationItemRecord): Promise<MigrationItemChanges> => {
    if (!item.included) return leave('excluded')
    const { pageExternalId } = parseJson<StagedBase>(item.data)
    const origin = await originOf(item.externalId)
    if (origin?.kind === 'base') {
      const found = await target.bases.schema(origin.targetId)
      const known = { targetId: origin.targetId }
      // Deleted here: it stays deleted. Archived: it stays as it is.
      if (!found) return { ...leave('target-deleted'), ...known }
      if (found.archived) return { ...leave('changed-here', 'The Base is archived here.'), ...known }
      if (origin.sourceHash === item.sourceHash) return { ...leave('unchanged'), ...known }
      return { action: 'update', reason: null, message: null, ...known }
    }
    const holder = await jobs.findItem(itemIdOf(job.id, pageExternalId))
    const there = holder?.kind === 'page' && holder.targetPath ? await target.pageByPath(holder.targetPath) : null
    if (there && await holdsTableOfAnotherImport(there.id, item.externalId)) return leave('base-already-here')
    // A page that was kept by decision may be one at the path that no import brought, which gets no Base.
    const isKept = holder?.reason === KEPT_BY_REVIEW && (await originOf(pageExternalId))?.targetId === holder.targetId
    const isComing = holder?.kind === 'page' && holder.state !== 'failed' && (holder.state === 'applied'
      || (holder.included && (holder.action !== 'none' || holder.reason === 'unchanged' || holder.reason === 'changed-here' || isKept)))
    if (!isComing) return leave(holder?.reason?.startsWith('restricted') ? 'restricted' : 'base-page-missing')
    const taken = await target.bases.schema(item.targetId)
    return { action: 'create', reason: null, message: null, targetPath: holder.targetPath, ...(taken ? { targetId: crypto.randomUUID() } : {}) }
  }

  return {
    contentOf,
    decideBase,
    mapsRestrictions: mapRestrictions,
    accessOf,
    mapsSpaces: mapSpacePermissions,
    spaceOf: (item) => spaceFor(parseJson<StagedPage>(item.data), item.targetPath, false),
    restrictedHolderOf: (item) => restrictedHolderOf(item),
    restrictedHereOf: (item) => restrictedHereOf(item),
    async pageMetBy(item) {
      const origin = await originOf(item.externalId)
      return (origin ? await target.pageById(origin.targetId) : await target.pageByPath(item.targetPath ?? '')) ?? null
    },
    folderPathOf: async (item) => await folderPathFor(parseJson<StagedAsset>(item.data)),
    async resolve(written, page) {
      const texts = await Promise.all(written.map(async (text) => (await synced.write(text, null)).content))
      const references = texts.flatMap(referencesIn)
      // A file that waits for this page is stored after these texts are written, and only if the page shows it.
      const ids = references.flatMap(({ kind, externalId }) => (kind === 'asset' ? [itemIdOf(job.id, externalId)] : []))
      const shown = (await jobs.findItems(ids)).filter(({ state, targetPath }) =>
        state === 'staged' && targetPath !== null && page.content.includes(target.assetUrl(targetPath)))
      const addresses = await addressesOf(references, new Set(shown.map(({ externalId }) => externalId)))
      return texts.map((text) => resolved(text, addresses, () => undefined))
    },
    // A Base has no place of its own: it is on its page.
    place: async (item) => {
      if (item.kind === 'base') return {}
      return await (item.kind === 'page' ? placePage(item) : placeAsset(item))
    },

    async decidePage(item) {
      const staged = parseJson<StagedPage>(item.data)
      const { restricted } = staged
      const access = mapRestrictions ? await accessOf(item) : null
      /** Only some people view it in the source, and the same is set here. */
      const isMapped = Boolean(restricted) && access?.kind === 'restrict'
      const isBoundAt = (path: string | null): boolean => !isMapped && boundToSpace(restrictedSpace, restricted, staged, path)
      const toStaging = isUndecided(item) && isBoundAt(item.targetPath)
      const toMapping = isUndecided(item) && isMapped
      const space = await spaceFor(staged, item.targetPath, spacesPrepared)
      const held = heldFor(space, item.targetPath, staged.includedByAdmin)
      /** An earlier plan held it back for its space alone, which takes it now. */
      const toSpace = isUndecided(item) && Boolean(space) && !held && !restricted
      // An earlier plan included it because its restriction could be set, and that no longer is so.
      const isLost = mapRestrictions && restricted && item.included && !isMapped && !staged.includedByAdmin && !isBoundAt(item.targetPath)
      // What is said about a space as a whole is said by its home page, or by every page where there is none.
      const isReporting = !staged.space?.home || staged.space.home === item.externalId
      const about = [
        ...await accessIssues(staged, access),
        ...(held ? [blockIssue(held, space!.key)] : isReporting && !space?.why ? space?.report ?? [] : []),
      ]
      // An earlier import may have left it where more than administrators read. Whatever happens to it now, say so.
      const warned = async (issues: readonly MigrationIssue[]): Promise<MigrationIssue[]> => {
        const others = issues.filter(({ code }) => code !== SINCE_IMPORT.code && code !== REPLACED_BY_REVIEW && !ACCESS_CODES.has(code))
        const isOpen = restricted && !(isMapped && item.reason !== 'excluded') && (restrictedSpace || mapRestrictions || !item.included)
        return [...others, ...about, ...(isOpen && await isImportedInTheOpen(item) ? [SINCE_IMPORT] : [])]
      }
      const isHeld = Boolean(held) && item.reason !== 'excluded'
      if (isLost || isHeld || (!item.included && !toStaging && !toMapping && !toSpace)) {
        const reason = isLost || isHeld || item.reason === 'restricted' ? 'restricted' : 'excluded'
        const issues = await warned(parseJson<MigrationIssue[]>(item.issues))
        return {
          changes: {
            ...leave(reason), issues: JSON.stringify(issues), issueCount: issues.length, fidelity: fidelityOf(issues),
            ...(isLost || isHeld ? { included: false } : {}),
          },
          write: null,
        }
      }
      const content = await contentOf(item)
      const issues = await warned(content.issues)
      const remarks: MigrationItemChanges = {
        issues: JSON.stringify(issues), issueCount: issues.length, fidelity: fidelityOf(issues),
        // Nobody had to say so: the restricted space, the restriction that is set, or the space, is for this.
        ...(toStaging || toMapping || toSpace ? { included: true } : {}),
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
      // For the path where it is written, which may not be the one that was planned.
      const there = access && spot !== item.targetPath ? await accessOf({ ...item, targetPath: spot }) : access
      if (isMapped && there?.kind !== 'restrict' && !staged.includedByAdmin) return stay({ ...leave('restricted'), included: false })
      // A page that somebody moved here out of the space of its source would be read by those of another.
      if (space && !staged.includedByAdmin && !isStaging(spot) && spaceKeyOf(spot) !== space.key) {
        const told = [...issues, blockIssue('outside', space.key)]
        return stay({ ...leave('restricted'), included: false, issues: JSON.stringify(told), issueCount: told.length, fidelity: fidelityOf(told) })
      }
      const goal: MigrationItemChanges = place
        ? { action: 'update', targetId: place.id, targetPath: place.path }
        : { action: 'create', targetId: await newPageId(item) }
      const written = place && resolutionOf(item, place) === 'source'
        ? { issues: JSON.stringify([...issues, REPLACEMENT]), issueCount: issues.length + 1 }
        : {}
      return {
        changes: { ...remarks, ...written, ...goal, reason: isMapped ? RESTRICTION_MAPPED : isBound ? STAGED_RESTRICTED : null, message: null },
        write: {
          existing: place,
          restrictions: there?.kind === 'restrict' ? there.steps : [],
          input: place ? content.input : { ...content.input, status: content.input.status ?? defaultStatus },
        },
      }
    },

    async decideAsset(item) {
      const staged = parseJson<StagedAsset>(item.data)
      const holderItem = await holderOf(staged)
      const holder = holderItem?.targetPath ?? null
      const isMapped = Boolean(await restrictedHolder(staged, holderItem))
      // A file goes where its page goes, also when an administrator has put that elsewhere.
      const isBound = !isMapped && boundToSpace(restrictedSpace, staged.restricted, parseJson<StagedPage>(holderItem?.data || '{}'), holder)
      const toStaging = isUndecided(item) && isBound
      const toMapping = isUndecided(item) && isMapped
      // A file goes by the space of its page, and by what an administrator said about that one.
      const holderData = parseJson<StagedPage>(holderItem?.data || '{}')
      const space = await spaceFor(holderData, holder, spacesPrepared)
      const held = heldFor(space, holder, staged.includedByAdmin || holderData.includedByAdmin)
      // What holds a file back is said with it, as it is with a page, and only for as long as it does.
      const before = parseJson<MigrationIssue[]>(item.issues)
      const block = held && item.reason !== 'excluded' ? blockIssue(held, space!.key) : null
      const told = [...before.filter(({ code }) => !SPACE_BLOCK_CODES.has(code)), ...(block ? [block] : [])]
      const said: MigrationItemChanges = block || told.length !== before.length
        ? { issues: JSON.stringify(told), issueCount: told.length, fidelity: fidelityOf(told) } : {}
      const decided = async (): Promise<MigrationItemChanges> => {
        if (block) return { ...leave('restricted', block.message), included: false }
        const toSpace = isUndecided(item) && Boolean(space) && !staged.restricted
        if (mapRestrictions && staged.restricted && item.included && !isMapped && !isBound && !staged.includedByAdmin) {
          return { ...leave('restricted'), included: false }
        }
        if (!item.included && !toStaging && !toMapping && !toSpace) return leave(item.reason === 'restricted' ? 'restricted' : 'excluded')
        const included: MigrationItemChanges = toStaging || toMapping || toSpace ? { included: true } : {}
        const origin = await originOf(item.externalId)
        // A file that was deleted here stays deleted, also in a newer version, and a deleted page gets no new files.
        if ((origin?.kind === 'asset' && await isDeletedHere(origin)) || await isHolderDeleted(holderItem)) {
          return { ...included, ...leave(TARGET_DELETED) }
        }
        if (origin?.targetId === item.targetId && await target.assetById(item.targetId)) return { ...included, ...leave('unchanged') }
        // A file that is part of its page does not come alone: nothing would show it.
        if (staged.withPage && holderItem?.action === 'none' && holderItem.reason !== 'unchanged') {
          // Where the page was left out by hand, or is here already, the file says the same of itself.
          const same = holderItem.reason === 'excluded' || holderItem.reason === ALREADY_HERE ? holderItem.reason : PAGE_LEFT
          return { ...included, ...leave(same) }
        }
        if (isBound && !await target.isPrivateSpace(restrictedSpace!)) return { ...included, ...leave(SPACE_OPEN) }
        // Its page is where an earlier import put it, which more than administrators may read.
        if (isBound && holder && !isStaging(holder)) return { ...included, ...leave(TARGET_OPEN) }
        // Or a public link opens its page, and with it the files that the page shows.
        if (isBound && !await target.isPrivatePlace(holder ?? restrictedSpace!)) return { ...included, ...leave(TARGET_OPEN) }
        const place = holder ?? (isBound ? restrictedSpace! : pathPrefix || normalizePath(staged.folder))
        if (place && !await target.accepts(place)) return { ...included, ...leave(SPACE_CLOSED) }
        const copy = staged.restricted ? null : await sameFile(item, staged, await folderPathFor(staged))
        if (copy === TARGET_DELETED) return leave(TARGET_DELETED)
        if (copy) return { ...leave('duplicate'), targetId: copy.targetId, targetPath: copy.targetPath }
        const reason = isMapped ? RESTRICTION_MAPPED : isBound ? STAGED_RESTRICTED : null
        return { ...included, action: 'create', reason, message: null, ...await newAsset(item, origin) }
      }
      return { ...said, ...await decided() }
    },
  }
}
