/**
 * What has to be looked at before a cut-over: what the source has against what
 * is or will be in the wiki, and everything that should stop a release. Looks
 * at one item at a time and writes nothing, so it can run as often as wanted,
 * before a job is applied, after it, and in the weeks after the cut-over.
 */
import { spaceKeyOf, type SpaceMember, type SpaceRole, type SpaceSubjectType } from '@kawaii-wiki/core'
import type { ImportedContentRepository } from '../repositories/imported-content.ts'
import type {
  ContentOriginRepository, MigrationItemRecord, MigrationItemSummary, MigrationJobRecord, MigrationRepository,
} from '../repositories/migrations.ts'
import type { PageRecord } from '../repositories/pages.ts'
import { findSyncedPlaces } from './synced.ts'
import { SYNCED_CODES } from './synced-places.ts'
import { isCovered } from './access.ts'
import { cellsChangedHere, isRowChangedInSource } from './bases.ts'
import type { MigrationAdapter, MigrationInventory, MigrationIssue } from './adapter.ts'
import { createPlanner, KEPT_BY_REVIEW, REPLACED_BY_REVIEW, RESTRICTION_MAPPED, STAGED_RESTRICTED } from './plan.ts'
import {
  identityIdOf, itemIdOf, originIdOf, parseJson, peopleInCells, SHARED_COPY, stableId, type JobOptions, type StagedAsset, type StagedPage,
} from './staged.ts'
import { SPACE_BLOCK_CODES, SPACE_CODES, type SpaceDecision } from './space-members.ts'
import { resultOf, type MigrationResult } from './summary.ts'
import type { MigrationTarget } from './target.ts'
import type { AssetView } from '../services/assets.ts'

const BATCH = 200
const LOOKUPS = 500
const EXAMPLES = 20

/** A `blocker` should stop the cut-over until somebody has seen to it. */
export type CheckSeverity = 'blocker' | 'warning' | 'info'
export type CheckLanguage = 'en' | 'ja'

type Entry = readonly [severity: CheckSeverity, en: string, ja: string]

/** In the order in which they are listed: the worst first, and among those of one severity the first one here. */
export const CHECKS = {
  // Most checks read the staged content: without it, finding nothing says nothing.
  'details-removed': [
    'blocker', 'The staged content of the job was deleted, so what should stop the release cannot be checked. To check it, import the source again and look at the checks of that import.',
    'ジョブが読み込んだ内容は削除済みのため、公開を止める問題がないかを確かめられません。確かめるには、移行元をもう一度インポートして、そのインポートの確認結果を見てください。',
  ],
  'readable-by-more': ['blocker', 'Restricted in the source, and readable by more people here.', '移行元では閲覧が制限されていて、このWikiではより多くの人が読める項目。'],
  'restriction-pending': ['blocker', 'Readable by more people than in the source until this job is applied, which restricts them.', 'このジョブを実行するまで、移行元より多くの人が読める項目。実行すると制限が付きます。'],
  'space-readers-wider': ['blocker', 'Only some could view the space in the source, and here it is open. Make a space of this key for members only, or restrict its top page and those below it.', '移行元では一部の人だけがスペースを閲覧できましたが、このWikiでは開いています。このキーのスペースをメンバーのみで作るか、先頭のページ以下に閲覧制限を付けてください。'],
  'reading-incomplete': ['blocker', 'The source was not read to the end, so nothing is known about the rest.', 'インポート元を最後まで読んでいません。読んでいない分は確認できていません。'],
  'file-missing': ['blocker', 'Files that are missing: not imported, or not in the wiki as they came.', '欠けているファイル。インポートできなかったか、取り込んだ内容のままWikiにありません。'],
  'page-failed': ['blocker', 'Pages that could not be imported.', 'インポートできなかったページ。'],
  'database-failed': ['blocker', 'Databases that could not be imported.', 'インポートできなかったデータベース。'],
  'not-written': ['blocker', 'Items that the job has not written yet.', 'ジョブがまだ書き込んでいない項目。'],
  'broken-link': ['blocker', 'Pages with links that lead nowhere. Open the page and put them right.', 'どこにもつながらないリンクがあるページ。ページを開いて直してください。'],
  'needs-review': [
    'blocker', 'Conflicts that wait for a decision. Decide them in the preview, or in that of a newer import that continues this one.',
    '判断を待っている競合。予行で決めます。実行したあとは、このインポートを更新する新しいインポートの予行で決めます。',
  ],
  drafts: ['warning', 'Pages that are drafts: only those who can edit them can read them.', '下書きのページ。編集できる人しか読めません。'],
  'overwrites-changed': ['warning', 'Changes made in this wiki that applying replaces with the version of the source.', '実行すると、このWikiで直した内容が移行元の内容に置き換わるページ。データベースの行は、直したセルも置き換わります。'],
  conflict: ['warning', 'Left as this wiki has them, which is not what the source has.', '移行元と違う、このWikiの内容のままにした項目。'],
  'deleted-here': ['warning', 'Deleted here, and not brought back.', 'このWikiで削除したため、戻していない項目。'],
  'deleted-after-import': ['warning', 'Imported, and not in the wiki any more.', 'インポートしたあと、Wikiからなくなった項目。'],
  'gone-from-source': ['warning', 'Imported earlier and not given by the source this time. They stay here.', '以前にインポートして、今回は移行元が返さなかった項目。このWikiには残ります。'],
  'restricted-left-out': ['warning', 'Not imported, because only some people could read them in the source.', '移行元では一部の人しか読めないため、取り込まない項目。'],
  'left-out': ['warning', 'Held back or excluded from the import.', '保留した項目と、対象から外した項目。'],
  'space-left-out': ['warning', 'Not imported, because their space cannot be given exactly to those who could view it in the source.', '移行元と同じ人だけが読めるスペースにできないため、取り込まない項目。'],
  'link-anchor': ['warning', 'Links to sections that are not there.', '存在しない節へのリンク。'],
  'original-not-attached': ['warning', 'The file itself is not attached to these pages: keep your copy of it.', '元のファイルを添付しないページ。元のファイルは手元に残してください。'],
  simplified: ['warning', 'Came in part only.', '一部だけを取り込んだ項目。'],
  unsupported: ['warning', 'Content that this wiki has no place for.', 'このWikiに対応する機能がない内容。'],
  'space-members-missing': ['warning', 'Spaces that some whom the source let in are not members of. They are named in the list of spaces above.', '移行元で開けた相手の一部が、メンバーになっていないスペース。上のスペースの一覧に名前があります。'],
  'space-members-extra': ['warning', 'Spaces with members who match nobody the source let in. They are named in the list of spaces above.', '移行元の相手に当たらないメンバーがいるスペース。上のスペースの一覧に名前があります。'],
  'space-readers-check': ['warning', 'Spaces for members only: compare the members with those who could view them in the source.', 'メンバー限定のスペース。移行元で閲覧できた人とメンバーを見比べてください。'],
  'restriction-unverified': ['warning', 'Restricted here, but whether as in the source cannot be told.', 'このWikiでも制限されていますが、移行元と同じ制限かは確かめられません。'],
  'same-title': ['warning', 'Pages that have the same title, and cannot be told apart in a list.', '同じタイトルのページ。一覧で区別できません。'],
  'kept-by-decision': ['info', 'An administrator chose to keep the page of this wiki.', '管理者がこのWikiのページを残すと決めた項目。'],
  'changed-after-import': ['info', 'Changed in this wiki since the import.', 'インポートしたあと、このWikiで変更した項目。'],
  'synced-places': ['info', 'Pages that show content written on another page: an edit there shows here as well.', '別のページに書いた内容を表示するページ。元のページを直すと、ここも変わります。'],
  'people-unconnected': ['info', 'People of the source who are connected to no account.', 'どのアカウントにも対応づけていない移行元のユーザー。'],
  'groups-unconnected': ['info', 'Groups of the source that are connected to no group here.', 'このWikiのグループに対応づけていない移行元のグループ。'],
} as const satisfies Record<string, Entry>

export type CheckCode = keyof typeof CHECKS

export interface CheckExample {
  readonly title: string
  readonly path: string | null
  /** The item of the job, to open what it would write. */
  readonly itemId?: string
  /** There is a page at the path now. */
  readonly isInWiki?: boolean
  /** What in particular it is about. */
  readonly issues?: readonly MigrationIssue[]
  /** How many more remarks the item has than `issues` names. */
  readonly more?: number
  /** The words of the links of the page that lead nowhere. */
  readonly links?: readonly string[]
}

/** What an example says beyond its name. */
type CheckDetail = Pick<CheckExample, 'issues' | 'links' | 'more'>
const DETAILS = 3
/** The first remarks, and how many are not said. */
const detailed = (issues: readonly MigrationIssue[]): CheckDetail =>
  ({ issues: issues.slice(0, DETAILS), ...(issues.length > DETAILS ? { more: issues.length - DETAILS } : {}) })

export interface MigrationCheck {
  /** A code of `CHECKS`, or `source-` and the code of a finding of the check of the source. */
  readonly code: string
  readonly severity: CheckSeverity
  readonly message: string
  readonly count: number
  /** Some of what it is about, as far as that is a page or a file. */
  readonly examples: readonly CheckExample[]
}

export type ExpectationKind = 'pages' | 'files' | 'bytes' | 'databases' | 'comments' | 'versions' | 'restrictions' | 'people' | 'groups'
export type ExpectationStatus = 'matched' | 'short' | 'unknown' | 'not-imported'

/** How much of one kind of thing the source has, and how much of it is here. Never a share of a whole. */
export interface MigrationExpectation {
  readonly of: ExpectationKind
  /** How much the source says that it has, as far as the account can see. Null when it does not say. */
  readonly expected: number | null
  readonly read: number | null
  /** How much is in the wiki, or will be once the plan is applied. */
  readonly present: number | null
  readonly status: ExpectationStatus
}

export interface MigrationDelta {
  readonly new: number
  readonly changed: number
  readonly unchanged: number
  readonly deletedHere: number
}

export interface SpaceAccessMember {
  readonly type: SpaceSubjectType
  readonly name: string | null
  readonly role: SpaceRole
}

/** Who will be able to open a space of the source here, or can, when space permissions are carried over. */
export interface SpaceAccess {
  readonly key: string
  readonly name: string
  /** The pages of it that the job brings, and those that it holds back for the space. */
  readonly pages: number
  readonly held: number
  /** `members`: those listed. `open`: pages of it go where no space is closed. `none`: nothing of it comes. */
  readonly readers: 'members' | 'open' | 'none'
  /**
   * Its members: after the job is applied, or as they are once it has been. Without the group of
   * administrators of the wiki, who can open every team space anyway.
   */
  readonly members: readonly SpaceAccessMember[]
  /** For a space that is there and whose members applying the job changes: those that it has until then. */
  readonly current?: readonly SpaceAccessMember[]
  /** Those whom the source let in who are not members of it: not connected, or not added to it. */
  readonly missing: ReadonlyArray<{ readonly name: string; readonly isConnected: boolean; readonly role?: SpaceRole }>
  /** Applying the job writes to the space that is there: its members, or what a later import compares them with. */
  readonly isToWrite: boolean
  /** The source let everybody who was signed in there view it, and here not everybody can. */
  readonly isForAllLeftOut: boolean
  /** Members of it whom the source did not let in. */
  readonly extra: ReadonlyArray<{ readonly type: SpaceSubjectType; readonly name: string | null }>
  /** Pages of it that only some of its members can read. */
  readonly restricted: number
  /** Pages of other spaces that show content of this one, which not everybody here can open. */
  readonly shownElsewhere: number
  /** There is a space of this key now. */
  readonly exists: boolean
  /** Why nothing more goes into it is among the remarks. */
  readonly isHeld: boolean
  /** What is not as the source had it. */
  readonly remarks: readonly MigrationIssue[]
}

export interface MigrationChecks {
  readonly generatedAt: number
  /** `plan`: nothing is written yet. */
  readonly stage: 'plan' | 'result'
  /** `clear` means that no check found anything, not that everything of the source is here. */
  readonly verdict: 'blocked' | 'warnings' | 'clear'
  readonly expectations: readonly MigrationExpectation[]
  /** Kinds of content of the source, such as blog posts. */
  readonly types: ReadonlyArray<{ readonly type: string; readonly read: number; readonly present: number }>
  readonly spaces: number
  /** Only when space permissions are carried over, and by key. */
  readonly spaceAccess?: readonly SpaceAccess[]
  /** Drafts that this import brought and nobody has touched since, which publishing would open to the readers of their place. */
  readonly publishable: number
  /**
   * Such drafts that have been changed here since. One of them may have been taken back to draft on purpose, so they
   * are published only when asked for, by somebody who has been shown their names: the first of them.
   */
  readonly changedDrafts: { readonly count: number; readonly pages: ReadonlyArray<{ readonly title: string; readonly path: string }> }
  /**
   * By the id of a database in the source: the rows whose values are written again, or have been.
   * Their pages may be unchanged, so the counts of pages do not say this.
   */
  readonly changedRows: Readonly<Record<string, number>>
  /** Some of those rows, to open. */
  readonly changedRowPages: Readonly<Record<string, ReadonlyArray<{ readonly title: string; readonly path: string }>>>
  readonly delta: { readonly pages: MigrationDelta; readonly files: MigrationDelta; readonly deletedInSource: number }
  readonly findings: readonly MigrationCheck[]
}

export interface CheckDeps {
  readonly jobs: Pick<MigrationRepository, 'findItem' | 'findItems' | 'findJob' | 'isPathTaken' | 'listItems'>
  readonly origins: Pick<ContentOriginRepository, 'find' | 'listBySource' | 'listByTargets'>
  readonly content: Pick<ImportedContentRepository, 'findIdentities' | 'findGroups' | 'listByPage'>
  readonly target: MigrationTarget
  readonly adapters: readonly Pick<MigrationAdapter, 'id' | 'capabilities' | 'fields'>[]
}

export interface ItemInspection {
  /** The worst that was found about the item, or null. */
  readonly severity: CheckSeverity | null
  readonly codes: readonly string[]
  /** The item with its staged content, for the report. */
  readonly record: MigrationItemRecord | null
  /**
   * The page of the item, when it is a draft that can be published: brought by this import, not changed here since,
   * not a draft in the source, and not one that more people could read here than there.
   */
  readonly publishable?: PageRecord
  /** Such a page that has been changed here since the import. */
  readonly changedDraft?: PageRecord
}

export interface MigrationInspection {
  inspect(item: MigrationItemSummary): Promise<ItemInspection>
  /** After every item has been looked at. */
  finish(): Promise<MigrationChecks>
}

/** Pages of an earlier import that the source no longer gives, in the spaces that the job read. */
export const goneFromSource = async (
  { jobs, origins }: {
    readonly jobs: Pick<MigrationRepository, 'findItems' | 'findJob'>
    readonly origins: Pick<ContentOriginRepository, 'listBySource'>
  },
  job: Pick<MigrationJobRecord, 'id' | 'source' | 'createdAt'>,
): Promise<Array<{ externalId: string; url: string | null; targetId: string }>> => {
  const all = (await origins.listBySource(job.source ?? '', 'page'))
    .map((origin) => ({ ...origin, space: parseJson<{ spaceKey?: string }>(origin.metadata).spaceKey }))
  if (!all.some(({ space }) => space)) return []
  // What a later import brought says nothing about what this one was given.
  const later = new Set<string>()
  for (const id of new Set(all.map(({ jobId }) => jobId))) {
    if (id && id !== job.id && ((await jobs.findJob(id))?.createdAt ?? 0) > job.createdAt) later.add(id)
  }
  // An origin without a job is older than any job here: it came with a restored site.
  const known = all.filter(({ jobId }) => !jobId || !later.has(jobId))
  const found = new Set<string>()
  for (let at = 0; at < known.length; at += LOOKUPS) {
    const items = await jobs.findItems(known.slice(at, at + LOOKUPS).map(({ externalId }) => itemIdOf(job.id, externalId)))
    for (const { externalId } of items) found.add(externalId)
  }
  // Only spaces that this job reads say anything about their pages.
  const read = new Set(known.filter(({ externalId }) => found.has(externalId)).map(({ space }) => space))
  return known.filter(({ externalId, space }) => !found.has(externalId) && read.has(space))
    .map(({ externalId, url, targetId }) => ({ externalId, url, targetId }))
}

/** Remarks of the plan about a link whose target is not there. */
const PLANNED_LINK_CODES: ReadonlySet<string> = new Set(['broken-link', 'link-restricted', 'link-failed', 'link-excluded', 'link-removed'])
/** With `link-broken`, which a converter notes for a link that had no target in the source. It is text in the page. */
const LINK_CODES: ReadonlySet<string> = new Set([...PLANNED_LINK_CODES, 'link-broken'])
/** Remarks that say something else than that content was simplified. */
const NOT_SIMPLIFIED: ReadonlySet<string> = new Set([
  ...LINK_CODES, 'link-anchor', 'restricted-since-import', 'view-restriction-mapped', 'edit-restriction-mapped', 'space-readers-unmapped',
  ...SPACE_CODES, 'cell-changed-here',
  // Has a finding of its own.
  'original-withheld', 'original-too-large',
])
const RANK: Record<CheckSeverity, number> = { info: 0, warning: 1, blocker: 2 }
/** What makes publishing a page open it to people whom the source did not let see it, or may. */
/** How many changed drafts are named to whoever is asked about publishing them. */
const NAMED_DRAFTS = 100
/** A page that an import left as a draft, and whether somebody has changed it here since. */
type Draft = { readonly page: PageRecord; readonly isEdited: boolean }
const EXPOSING: readonly CheckCode[] = ['readable-by-more', 'restriction-pending', 'space-readers-wider', 'restriction-unverified']

const ORDER: readonly string[] = Object.keys(CHECKS)
/** Where a finding is listed among those of its severity. What the check of the source found comes last. */
const placeOf = (code: string): number => (ORDER.includes(code) ? ORDER.indexOf(code) : ORDER.length)
const statusOf = (expected: number | null, present: number): ExpectationStatus =>
  expected === null ? 'unknown' : present >= expected ? 'matched' : 'short'

export const createInspection = (
  deps: CheckDeps, job: MigrationJobRecord, { hashFiles = false }: { readonly hashFiles?: boolean } = {},
): MigrationInspection => {
  const { jobs, origins, content, target } = deps
  const source = job.source ?? ''
  const { target: chosen, source: options } = parseJson<JobOptions>(job.options)
  const planner = createPlanner({ jobs, origins, content, target }, job)
  const isResult = job.phase === 'apply' || job.phase === 'rollback'

  const found = new Map<string, { severity: CheckSeverity; message: string; count: number; examples: CheckExample[] }>()
  const note = (code: CheckCode, example?: CheckExample, count = 1): void => {
    const [severity, message] = CHECKS[code]
    const entry = found.get(code) ?? { severity, message, count: 0, examples: [] }
    entry.count += count
    if (example && entry.examples.length < EXAMPLES) entry.examples.push(example)
    found.set(code, entry)
  }

  const total = {
    pages: 0, presentPages: 0, files: 0, presentFiles: 0, bytes: 0, presentBytes: 0, comments: 0, readComments: 0, presentComments: 0,
    versions: 0, readVersions: 0, presentVersions: 0, restricted: 0, guarded: 0, databases: 0, presentDatabases: 0,
  }
  const delta = {
    pages: { new: 0, changed: 0, unchanged: 0, deletedHere: 0 },
    files: { new: 0, changed: 0, unchanged: 0, deletedHere: 0 },
  }
  const types = new Map<string, { read: number; present: number }>()
  const spaces = new Set<string>()
  /** Of Word and PDF files, the pages by their title, which often comes from a form that was copied. */
  const titled = new Map<string, CheckExample[]>()
  const people = new Set<string>()
  const groups = new Set<string>()
  const openSpaces = new Map<string, Promise<boolean>>()
  const isOpenSpace = (key: string): Promise<boolean> => {
    let isOpen = openSpaces.get(key)
    if (!isOpen) openSpaces.set(key, isOpen = target.isOpenSpace(key))
    return isOpen
  }
  /** By the key of a space in the source: one page of it, to ask the plan about, and how many come or wait. */
  const sourceSpaces = new Map<string, { record: MigrationItemRecord; pages: number; held: number; restricted: number }>()
  /** By the external id of a page, the space that it is in, and the pages of which others show content. */
  const spaceOfPage = new Map<string, string>()
  const shown: Array<{ from: string; pages: readonly string[] }> = []
  const spaceDecisions = new Map<string, Promise<SpaceDecision | null>>()
  const spaceDecisionOf = (sourceKey: string, record: MigrationItemRecord): Promise<SpaceDecision | null> => {
    let decision = spaceDecisions.get(sourceKey)
    if (!decision) spaceDecisions.set(sourceKey, decision = planner.spaceOf(record))
    return decision
  }
  let hasCappedComments = false
  let isRemoved = false
  // What is changed from here on is not in what this inspection names.
  const startedAt = Date.now()
  let publishable = 0
  const changedDrafts = { count: 0, pages: [] as Array<{ title: string; path: string }> }
  const changedRows = new Map<string, number>()
  const changedRowPages = new Map<string, Array<{ title: string; path: string }>>()

  const countDelta = (kind: 'pages' | 'files', result: MigrationResult, reason: string | null): void => {
    if (result === 'created') delta[kind].new += 1
    else if (result === 'updated') delta[kind].changed += 1
    else if (result === 'unchanged') delta[kind].unchanged += 1
    else if (reason === 'target-deleted') delta[kind].deletedHere += 1
  }

  const collectPrincipals = ({ restrictions = [], spaceReaders = [], space, provenance, comments = [], row }: StagedPage): void => {
    for (const person of [provenance?.author, provenance?.editor, provenance?.owner, ...comments.map(({ author }) => author), ...peopleInCells(row?.values)]) {
      if (person?.key) people.add(identityIdOf(source, person.key))
    }
    const named = [...restrictions.flatMap(({ view = [], edit = [] }) => [...view, ...edit]), ...spaceReaders, ...space?.rights?.grants ?? []]
    for (const { kind, key } of named) if (key) (kind === 'user' ? people : groups).add(identityIdOf(source, key))
  }

  /** Whether a restricted page is, or will be, out of reach of those whom the source did not let see it. */
  const checkRestriction = async (
    item: MigrationItemSummary, record: MigrationItemRecord, page: PageRecord | null, add: (code: CheckCode) => void,
  ): Promise<boolean> => {
    if (!page) {
      // In the plan: written by it, or left where it is.
      if (item.action === 'none') {
        if (!parseJson<MigrationIssue[]>(item.issues).some(({ code }) => code === 'restricted-since-import')) return true
      } else if (item.reason === RESTRICTION_MAPPED || item.reason === STAGED_RESTRICTED || await target.isPrivatePlace(item.targetPath ?? '')) {
        return true
      }
      add('readable-by-more')
      return false
    }
    if (await target.isPrivatePlace(page.path)) return true
    const holding = await target.restrictionsHolding(page.path)
    const access = chosen.mapRestrictions ? await planner.accessOf({ ...record, targetPath: page.path }) : null
    if (access?.kind === 'restrict') {
      if (holding.length && isCovered(holding, access.views)) return true
    } else if (holding.length && !await target.isReadableByViewers(page.path)) {
      add('restriction-unverified')
      return true
    }
    // Applying the plan restricts what an earlier import put here, also where it does not write the page.
    if (!isResult && access?.kind === 'restrict' && record.reason !== 'excluded') {
      add('restriction-pending')
      return true
    }
    add('readable-by-more')
    return false
  }

  /**
   * The remarks of a page. Those of the preview about links were made page by page, when what comes after
   * had not been decided yet, so they are made again now that everything is.
   */
  const remarksOf = async (item: MigrationItemSummary, record: MigrationItemRecord, issues: readonly MigrationIssue[]) =>
    (!isResult && item.action !== 'none' && issues.some(({ code }) => PLANNED_LINK_CODES.has(code) || code === 'link-anchor')
      ? (await planner.contentOf(record, true)).issues
      : issues)

  /** Resolves to the page when it is a draft that this import brought and the source does not call one. */
  const inspectPage = async (
    item: MigrationItemSummary, record: MigrationItemRecord, data: StagedPage, remarks: readonly MigrationIssue[],
    result: MigrationResult, add: (code: CheckCode, about?: CheckDetail) => void,
  ): Promise<Draft | undefined> => {
    const isWritten = !isResult || item.state === 'applied' || item.state === 'skipped'
    // A page that was kept may be one that no import brought, at a path that the source wanted.
    const isKept = item.reason === KEPT_BY_REVIEW
      && (await origins.find([originIdOf(source, item.externalId)]))[0]?.targetId === item.targetId
    const isMine = isWritten && (result === 'created' || result === 'updated' || result === 'unchanged'
      || item.reason === 'changed-here' || isKept)
    /** The job adds comments and versions to it, or has. */
    const isBrought = isWritten && (result === 'created' || result === 'updated' || result === 'unchanged')
    let page: PageRecord | null = null
    if (isResult && isMine) {
      const there = await target.pageById(item.targetId)
      if (there?.lifecycle === 'active') page = there
      else add('deleted-after-import')
    }
    const isPresent = isResult ? Boolean(page) : isMine
    if (isPresent) total.presentPages += 1

    /** The page as it is in the wiki now. In the plan, that of what the job leaves alone. */
    const left = !isResult && item.action === 'none' ? await target.pageById(item.targetId) : undefined
    const there = page ?? (left?.lifecycle === 'active' ? left : null)
    const [origin] = there ? await origins.find([originIdOf(source, item.externalId)]) : []
    const isEdited = Boolean(there && origin?.targetId === there.id && origin.targetVersion !== there.updatedAt)
    if (page && isEdited) add('changed-after-import')

    const broken = remarks.filter(({ code, position }) => {
      if (!LINK_CODES.has(code)) return false
      // Such a link is text in the page: somebody who has edited the page since has seen to it.
      if (code === 'link-broken') return !isEdited
      // A link that somebody has taken out of the page is no broken link any more.
      return !(there && position && !there.content.includes(position))
    })
    // A page that is not here, and will not be, has no links to see to.
    const isHere = Boolean(there) || (!isResult && item.action !== 'none')
    if (isHere && remarks.some(({ code }) => code === 'link-anchor')) add('link-anchor')
    if (isHere && broken.length) {
      // By the words of the link where the remark has them, and else by where it went.
      add('broken-link', { links: broken.slice(0, DETAILS).map(({ message, position = '' }) => /“(.*)”$/s.exec(message)?.[1] ?? position).filter(Boolean) })
    }

    if (isPresent) {
      const existing = there ?? (!isResult && item.action === 'update' ? await target.pageById(item.targetId) : undefined)
      // A new page gets the status that the source or the job says; one that is updated keeps its own.
      if ((existing?.status ?? data.status ?? chosen.defaultStatus) === 'draft') add('drafts')
      // Applying puts the version of the source over what somebody has written here.
      if (!isResult && item.action === 'update' && existing) {
        const [known] = await origins.find([originIdOf(source, item.externalId)])
        if (known?.targetId !== existing.id || known.targetVersion !== existing.updatedAt) add('overwrites-changed')
      }
      // The values of a row are written apart from the text of its page, also where the source left that alone.
      if (!isResult && data.row && existing
        && (chosen.conflicts === 'replace' || remarks.some(({ code }) => code === REPLACED_BY_REVIEW))
        && (await cellsChangedHere(deps, source, item.externalId, existing.id)).length) add('overwrites-changed')
      if (data.row && (isResult ? data.rowChange && !data.rowChange.added && Object.keys(data.rowChange.after).length
        : existing && await isRowChangedInSource(origins, source, item.externalId, existing.id, data.row.values))) {
        changedRows.set(data.row.base, (changedRows.get(data.row.base) ?? 0) + 1)
        const named = changedRowPages.get(data.row.base) ?? []
        if (existing && named.length < EXAMPLES) changedRowPages.set(data.row.base, [...named, { title: existing.title, path: existing.path }])
      }
    }

    const { metadata = {}, spaceReaders, provenance } = data
    if (typeof metadata.type === 'string') {
      const entry = types.get(metadata.type) ?? { read: 0, present: 0 }
      types.set(metadata.type, { read: entry.read + 1, present: entry.present + (isPresent ? 1 : 0) })
    }
    if (typeof metadata.spaceKey === 'string') spaces.add(metadata.spaceKey)
    collectPrincipals(data)

    const number = (value: unknown): number => (typeof value === 'number' && value > 0 ? value : 0)
    const comments = data.comments ?? []
    total.readComments += comments.length
    total.comments += Math.max(number(metadata.footerComments) + number(metadata.inlineComments), number(metadata.comments), comments.length)
    if (remarks.some(({ code }) => code === 'comments-capped')) hasCappedComments = true
    if (isPresent && isBrought && comments.length) {
      if (!page) total.presentComments += comments.length
      else {
        const there = new Set((await target.commentsOf(page.id)).map(({ id }) => id))
        total.presentComments += comments.filter(({ key }) => there.has(stableId(originIdOf(source, `comment:${key}`)))).length
      }
    }

    const current = number(provenance?.version ?? metadata.version)
    const read = data.revisions ?? 0
    total.readVersions += read
    total.versions += Math.max(current - 1, read, 0)
    if (isPresent && isBrought && read) {
      if (!page) total.presentVersions += read
      else {
        const noted = new Set((await content.listByPage(page.id)).flatMap(({ kind, refId }) => (kind === 'revision' ? [refId] : [])))
        for (let version = 1; version < current; version += 1) {
          if (noted.has(stableId(`${page.id}\nversion ${version}`))) total.presentVersions += 1
        }
      }
    }

    if (data.restricted) {
      total.restricted += 1
      if (isPresent) {
        // In the plan, what the job leaves alone is in the wiki already, and is looked at as it is.
        if (await checkRestriction(item, record, there, add)) total.guarded += 1
      } else {
        // What this job holds back may be here from an earlier import, as open as it was then.
        const [before] = await origins.find([originIdOf(source, item.externalId)])
        const earlier = before && await target.pageById(before.targetId)
        if (earlier?.lifecycle === 'active') await checkRestriction(item, record, earlier, add)
      }
    }

    if (planner.mapsSpaces && data.space) {
      // A space that takes its pages is closed before anything goes into it, so only what goes elsewhere is wider.
      const decision = await spaceDecisionOf(data.space.key, record)
      const at = there?.path ?? item.targetPath
      if (decision && isHere && at && !decision.isForEverybody && (decision.why || spaceKeyOf(at) !== decision.key)
        && await isOpenSpace(spaceKeyOf(at))) add('space-readers-wider')
    } else if (spaceReaders?.length && item.targetPath) {
      const code = await isOpenSpace(spaceKeyOf(item.targetPath)) ? 'space-readers-wider' : 'space-readers-check'
      add(code)
    }
    return page?.status === 'draft' && data.status !== 'draft' && origin?.targetId === page.id ? { page, isEdited } : undefined
  }

  /** The page of a file, when applying the plan restricts it. */
  const pathRestrictedByApplying = async ({ pageExternalId }: StagedAsset): Promise<string | null> => {
    if (isResult || !chosen.mapRestrictions || !pageExternalId) return null
    const holder = await jobs.findItem(itemIdOf(job.id, pageExternalId))
    const [origin] = holder ? await origins.find([originIdOf(source, pageExternalId)]) : []
    const page = origin && await target.pageById(origin.targetId)
    if (!holder?.data || !page || holder.reason === 'excluded') return null
    return (await planner.accessOf({ ...holder, targetPath: page.path })).kind === 'restrict' ? page.path : null
  }

  /** Whether somebody can open a file whom no restriction and no space keeps out. */
  const isOpenFile = async ({ folder, storageName }: AssetView, closing: string | null = null): Promise<boolean> => {
    if (await target.isPrivatePlace(folder)) return false
    // A file that pages show has their readers, and one that none shows has those of its folder.
    const paths = await target.accessPaths(storageName)
    const isOpenAt = async (path: string): Promise<boolean> =>
      path !== closing && !await target.isPrivatePlace(path) && !(await target.restrictionsHolding(path)).length
    return paths.length ? (await Promise.all(paths.map(isOpenAt))).includes(true) : true
  }

  /** A file that others can open than in the source, now or also after the plan is applied. */
  const noteOpenFile = async (asset: AssetView, data: StagedAsset, add: (code: CheckCode) => void): Promise<void> => {
    if (!await isOpenFile(asset)) return
    add(await isOpenFile(asset, await pathRestrictedByApplying(data)) ? 'readable-by-more' : 'restriction-pending')
  }

  const inspectFile = async (
    item: MigrationItemSummary, record: MigrationItemRecord, data: StagedAsset, result: MigrationResult, add: (code: CheckCode) => void,
  ): Promise<void> => {
    const isWritten = !isResult || item.state === 'applied' || item.state === 'skipped'
    const isMine = isWritten && (result === 'created' || result === 'updated' || result === 'unchanged')
    total.bytes += item.size
    let isPresent = isMine
    const asset = isMine && (isResult || item.action === 'none') ? await target.assetById(item.targetId) : null
    if (isResult && isMine) {
      const { sha256 } = data.metadata ?? {}
      isPresent = asset !== null && asset.size === item.size
        && !(hashFiles && sha256 && await target.assetSha256(asset) !== sha256)
      if (!isPresent) add('file-missing')
    }
    if (!isPresent) {
      if (!data.restricted) return
      const [origin] = await origins.find([originIdOf(source, item.externalId)])
      // The record of a copy says that nothing was brought for it.
      const earlier = origin && origin.appliedHash !== SHARED_COPY && await target.assetById(origin.targetId)
      if (earlier) await noteOpenFile(earlier, data, add)
      return
    }
    total.presentFiles += 1
    total.presentBytes += item.size
    if (!data.restricted) return
    if (!asset) {
      // Without the word of an administrator, it goes only where it is restricted.
      if (data.includedByAdmin && !await target.isPrivatePlace(await planner.folderPathOf(record))) add('readable-by-more')
      return
    }
    await noteOpenFile(asset, data, add)
  }

  /** A database has no readers of its own: they are those of its page, which is looked at as a page. */
  const inspectDatabase = async (item: MigrationItemSummary, result: MigrationResult, add: (code: CheckCode) => void): Promise<void> => {
    const isWritten = !isResult || item.state === 'applied' || item.state === 'skipped'
    let isPresent = isWritten && (result === 'created' || result === 'updated' || result === 'unchanged' || item.reason === 'changed-here')
    if (isResult && isPresent) {
      const schema = await target.bases.schema(item.targetId)
      isPresent = Boolean(schema) && (await target.pageById(schema!.pageId))?.lifecycle === 'active'
      if (!isPresent) add('deleted-after-import')
    }
    if (isPresent) total.presentDatabases += 1
  }

  const inspect = async (item: MigrationItemSummary): Promise<ItemInspection> => {
    const codes = new Set<CheckCode>()
    // A database is found by the path of its page.
    const example: CheckExample = { title: item.title, path: item.kind === 'page' || item.kind === 'base' ? item.targetPath : null, itemId: item.id }
    const add = (code: CheckCode, about: CheckDetail = {}): void => {
      if (codes.has(code)) return
      codes.add(code)
      note(code, { ...example, ...about })
    }
    const done = (record: MigrationItemRecord | null, draft?: Draft): ItemInspection => {
      const open = draft && !EXPOSING.some((code) => codes.has(code)) ? draft : undefined
      if (open?.isEdited) {
        changedDrafts.count += 1
        if (changedDrafts.pages.length < NAMED_DRAFTS) changedDrafts.pages.push({ title: open.page.title, path: open.page.path })
      } else if (open) publishable += 1
      return {
        severity: [...codes].map((code) => CHECKS[code][0]).sort((a, b) => RANK[b] - RANK[a])[0] ?? null,
        codes: [...codes],
        record,
        ...(!open ? {} : open.isEdited ? { changedDraft: open.page } : { publishable: open.page }),
      }
    }
    if (item.kind === 'other') {
      add('unsupported', item.reason ? { issues: [{ severity: 'unsupported', code: item.reason, message: item.message ?? '' }] } : {})
      return done(null)
    }

    const result = resultOf(item)
    const issues = parseJson<MigrationIssue[]>(item.issues)
    if (item.kind === 'base') total.databases += 1
    else {
      const kind = item.kind === 'page' ? 'pages' : 'files'
      total[kind] += 1
      if (item.kind === 'page' && job.adapter === 'documents' && result !== 'leftOut' && result !== 'failed' && item.state !== 'failed') {
        const key = item.title.trim().toLowerCase()
        const same = titled.get(key)
        if (same) same.push(example)
        else titled.set(key, [example])
      }
      countDelta(kind, result, item.reason)
    }
    if (item.state === 'failed') {
      add(item.kind === 'page' ? 'page-failed' : item.kind === 'base' ? 'database-failed' : 'file-missing',
        item.reason ? { issues: [{ severity: 'lossy', code: item.reason, message: item.message ?? '' }] } : detailed(issues))
    }
    else if (isResult && job.status !== 'active' && item.action !== 'none' && ['staged', 'writing', 'written'].includes(item.state)) add('not-written')
    if (issues.some(({ code }) => code === 'original-withheld' || code === 'original-too-large')) add('original-not-attached')
    if (result === 'conflicts') {
      if (item.reason === 'target-deleted') add('deleted-here')
      else if (item.reason === KEPT_BY_REVIEW) add('kept-by-decision')
      // Only a page can be decided, so only a page waits.
      else add(chosen.conflicts === 'review' && item.kind === 'page' ? 'needs-review' : 'conflict')
    }
    // A cell that was changed here stays, and cannot be decided apart from its page.
    if (issues.some(({ code }) => code === 'cell-changed-here')) add('conflict')
    if (result === 'leftOut') {
      const blocks = issues.filter(({ code }) => SPACE_BLOCK_CODES.has(code))
      if (item.reason !== 'restricted') add('left-out')
      // Why is said once for each space, in the list of spaces.
      else if (blocks.length) add('space-left-out')
      else add('restricted-left-out')
    }
    const simplified = issues.filter(({ severity, code }) => severity === 'lossy' && !NOT_SIMPLIFIED.has(code))
    if (result !== 'leftOut' && result !== 'failed' && simplified.length) add('simplified', detailed(simplified))
    const unsupported = issues.filter(({ severity }) => severity === 'unsupported')
    if (unsupported.length) add('unsupported', detailed(unsupported))

    const record = await jobs.findItem(item.id) ?? null
    if (!record?.data) {
      if (issues.some(({ code }) => code === 'link-anchor')) add('link-anchor')
      if (issues.some(({ code }) => LINK_CODES.has(code))) add('broken-link')
      isRemoved = true
      return done(record)
    }
    // What could not be read has no content to look at.
    if (item.state === 'failed' && !item.targetPath) return done(record)
    let draft: Draft | undefined
    if (item.kind === 'base') await inspectDatabase(item, result, add)
    else if (item.kind === 'page') {
      const data = parseJson<StagedPage>(record.data)
      const places = typeof data.content === 'string' ? findSyncedPlaces(data.content).map(({ page }) => page) : []
      const isComing = result !== 'leftOut' && result !== 'failed'
      // A place that could not be brought as one has its own remark.
      if (isComing && places.length && !issues.some(({ code }) => SYNCED_CODES.has(code))) add('synced-places')
      if (planner.mapsSpaces && data.space) {
        const counted = sourceSpaces.get(data.space.key) ?? { record, pages: 0, held: 0, restricted: 0 }
        sourceSpaces.set(data.space.key, counted)
        spaceOfPage.set(item.externalId, data.space.key)
        if (item.reason === 'restricted' && issues.some(({ code }) => SPACE_BLOCK_CODES.has(code))) counted.held += 1
        else if (isComing) {
          counted.pages += 1
          if (item.reason === RESTRICTION_MAPPED) counted.restricted += 1
          if (places.length) shown.push({ from: data.space.key, pages: places })
        }
      }
      if (typeof data.content === 'string') {
        const remarks = await remarksOf(item, record, issues)
        draft = await inspectPage(item, record, data, remarks, result, add)
      }
    } else {
      const data = parseJson<StagedAsset>(record.data)
      if (data.filename) await inspectFile(item, record, data, result, add)
    }
    return done(record, draft)
  }

  const connected = async <T>(ids: ReadonlySet<string>, find: (part: string[]) => Promise<T[]>, isConnected: (one: T) => boolean): Promise<number> => {
    const all = [...ids]
    let count = 0
    for (let at = 0; at < all.length; at += LOOKUPS) count += (await find(all.slice(at, at + LOOKUPS))).filter(isConnected).length
    return count
  }

  const spaceAccess = async (): Promise<SpaceAccess[]> => {
    type Member = NonNullable<SpaceDecision['write']>['base'][number]
    type Subject = Pick<SpaceMember, 'subjectType' | 'subjectId'>
    const subjectOf = ({ subjectType, subjectId }: Subject): string => `${subjectType}:${subjectId ?? ''}`
    /** Administrators of the wiki can open every team space, listed or not. */
    const listed = (members: readonly Member[]): Member[] => members.filter((member) => subjectOf(member) !== 'group:admins')
    const notAdministrators = async <T extends Subject>(members: readonly T[]): Promise<T[]> => {
      const found: T[] = []
      for (const member of members) if (!await target.isAdministrator(member)) found.push(member)
      return found
    }
    const elsewhere = new Map<string, number>()
    for (const { from, pages } of shown) {
      for (const to of new Set(pages.map((page) => spaceOfPage.get(page)))) {
        if (to !== undefined && to !== from) elsewhere.set(to, (elsewhere.get(to) ?? 0) + 1)
      }
    }
    const found: Array<Omit<SpaceAccess, 'members' | 'current' | 'missing' | 'extra'> & {
      members: readonly Member[]; current: readonly Member[] | undefined
      absent: readonly Member[]; unconnected: readonly string[]; others: readonly Subject[]
    }> = []
    for (const [sourceKey, { record, pages, held, restricted }] of sourceSpaces) {
      const decision = pages || held ? await spaceDecisionOf(sourceKey, record) : null
      if (!decision) continue
      const { space } = await target.spaces.look(decision.key)
      // Before the space is written, the members that it is to get, and afterwards those that it has.
      const planned = !decision.why && (!isResult || !space) ? decision.write?.members : undefined
      const members = pages ? planned ?? (space?.isClosed ? space.members : undefined) : undefined
      const present = new Set((members ?? []).map(subjectOf))
      const isForAll = present.has('everyone:')
      const codes = new Set(decision.report.map(({ code }) => code))
      // A source that does not say whom it let in leaves nothing to compare with.
      const isKnown = !codes.has('space-members-unknown')
      // For a space that takes nothing, everybody of the source is somebody to make a member by hand.
      const absent = isKnown && !isForAll && (members || !pages)
        ? await notAdministrators(decision.meant.filter((member) => !present.has(subjectOf(member)))) : []
      const unconnected = isKnown && !isForAll && (members || !pages) ? decision.unconnected : []
      const meant = new Set(decision.meant.map(subjectOf))
      const others = !members ? decision.extra ?? []
        : isKnown && !decision.isForEverybody ? await notAdministrators(listed(members).filter((member) => !meant.has(subjectOf(member)))) : []
      found.push({
        key: decision.key,
        name: decision.name ?? decision.key,
        pages,
        held,
        restricted,
        shownElsewhere: members && !isForAll ? elsewhere.get(sourceKey) ?? 0 : 0,
        exists: Boolean(space),
        isHeld: Boolean(decision.why),
        isToWrite: !isResult && !decision.why && Boolean(space && decision.write),
        isForAllLeftOut: isKnown && decision.isForEverybody && !isForAll && (Boolean(members) || !pages),
        readers: !pages ? 'none' : members ? 'members' : 'open',
        members: listed(members ?? []),
        current: planned && space && pages ? listed(space.members) : undefined,
        absent,
        unconnected,
        others,
        // What the columns say already is left out, and what the members have since made untrue.
        remarks: decision.report.filter(({ code }) => !(
          code === 'space-members' || code === 'space-members-none' || code === 'space-members-left-out'
          || (code === 'space-members-narrowed' && (absent.length || codes.has('space-members-existing')))
          // Who of the source a member is cannot be told while somebody of it is connected to nobody.
          || (code === 'space-other-members' && others.length && unconnected.length)
          || (code === 'space-members-anonymous' && isForAll)
          || (code === 'space-members-signed-in' && (isForAll || codes.has('space-members-anonymous'))))),
      })
    }
    // Asked for in one go: a site has many spaces, and mostly the same people and groups in them.
    const names = await target.memberNames(found.flatMap(({ members, current = [], absent, others }) => [...members, ...current, ...absent, ...others]))
    let at = 0
    const named = (): string | null => names[at++]!
    const shownAs = ({ subjectType, role }: Member): SpaceAccessMember => ({ type: subjectType, name: named(), role })
    return found.map(({ members, current, absent, unconnected, others, ...space }) => {
      const after = members.map(shownAs)
      const before = current?.map(shownAs)
      return {
        ...space,
        members: after,
        ...(before ? { current: before } : {}),
        missing: [
          ...absent.map(({ role }) => ({ name: named() ?? '', isConnected: true, role })),
          ...unconnected.map((name) => ({ name, isConnected: false })),
        ],
        extra: others.map(({ subjectType }) => ({ type: subjectType, name: named() })),
      }
    }).sort((a, b) => a.key.localeCompare(b.key))
  }

  const expectationsOf = async (inventory: MigrationInventory | null): Promise<MigrationExpectation[]> => {
    const adapter = deps.adapters.find(({ id }) => id === job.adapter)
    const supports = (feature: string): boolean => adapter?.capabilities.some((one) => one.feature === feature && one.support !== 'none') ?? false
    const row = (
      of: ExpectationKind, expected: number | null, read: number | null, present: number | null,
      status: ExpectationStatus = statusOf(expected, present ?? 0),
    ): MigrationExpectation => (isRemoved
      // Without the content of the items, nobody has looked at what is here.
      ? { of, expected, read, present: null, status: 'unknown' }
      : { of, expected, read, present, status })
    /** For what is known only from the content of the items. */
    const detail = (of: ExpectationKind, expected: number, read: number | null, present: number, status?: ExpectationStatus) =>
      (isRemoved ? row(of, null, null, null) : row(of, expected, read, present, status))

    // Sizes of files are added up from their content.
    const bytes = isRemoved ? null : total.bytes
    // The Markdown ZIP adapter counts the pages in too, so there only the files that it lists can be added up.
    // Of Word and PDF files the pictures come out and some originals stay behind, so their sizes say nothing.
    const listed = job.adapter !== 'documents' && inventory && (inventory.bytes > 0 || inventory.assets === 0) ? inventory.bytes : null
    const sizes = job.adapter === 'markdown-zip' ? bytes : listed
    const hasHistory = supports('history') && !(adapter?.fields.some(({ name }) => name === 'history') && options.history !== true)
    const isUnknownAccess = !supports('restrictions') || inventory?.findings.some(({ code }) => code === 'restrictions-unknown')
    const peopleCount = await connected(people, (ids) => content.findIdentities(ids), ({ userId }) => userId !== null)
    const groupCount = await connected(groups, (ids) => content.findGroups(ids), ({ groupKey }) => groupKey !== null)
    if (people.size > peopleCount) note('people-unconnected', undefined, people.size - peopleCount)
    if (groups.size > groupCount) note('groups-unconnected', undefined, groups.size - groupCount)
    return [
      // What was there when the source was checked, or has come since.
      row('pages', inventory ? Math.max(inventory.pages, total.pages) : null, total.pages, total.presentPages),
      row('files', inventory ? Math.max(inventory.assets, total.files) : null, total.files, total.presentFiles),
      row('bytes', sizes === null ? null : Math.max(sizes, total.bytes), bytes, total.presentBytes),
      // Only where the source has databases.
      ...(total.databases || inventory?.bases
        ? [row('databases', inventory ? Math.max(inventory.bases ?? 0, total.databases) : null, total.databases, total.presentDatabases)]
        : []),
      detail('comments', total.comments, total.readComments, total.presentComments,
        !supports('comments') ? 'not-imported' : hasCappedComments ? 'unknown' : undefined),
      detail('versions', total.versions, total.readVersions, total.presentVersions, hasHistory ? undefined : 'not-imported'),
      detail('restrictions', total.restricted, total.restricted, total.guarded, isUnknownAccess ? 'unknown' : undefined),
      detail('people', people.size, null, peopleCount),
      detail('groups', groups.size, null, groupCount),
    ]
  }

  return {
    inspect,
    async finish() {
      const inventory = job.inventory === null ? null : parseJson<MigrationInventory>(job.inventory)
      // While the source is being read, or when that stopped, what was not read says nothing.
      const isRead = isResult || (job.phase === 'stage' && job.status === 'waiting')
      const gone = isRead ? await goneFromSource(deps, job) : []
      for (const { externalId, url, targetId } of gone) {
        // By the name that it has here, where it is still here.
        const page = (found.get('gone-from-source')?.examples.length ?? 0) < EXAMPLES ? await target.pageById(targetId) : undefined
        note('gone-from-source', { title: page?.title ?? url ?? externalId, path: page?.path ?? null })
      }
      for (const same of titled.values()) if (same.length > 1) for (const example of same) note('same-title', example)
      if (!isRead) note('reading-incomplete')
      if (isRemoved) note('details-removed')
      const expectations = await expectationsOf(inventory)
      const access = planner.mapsSpaces ? await spaceAccess() : undefined
      for (const { key, name, readers, missing, extra, isForAllLeftOut } of access ?? []) {
        if (readers !== 'members') continue
        if (missing.length || isForAllLeftOut) note('space-members-missing', { title: name, path: key })
        if (extra.length) note('space-members-extra', { title: name, path: key })
      }
      // Which of the examples can be opened: in a preview, not every path has a page yet.
      for (const entry of found.values()) {
        entry.examples = await Promise.all(entry.examples.map(async (example) =>
          (example.path ? { ...example, isInWiki: Boolean(await target.pageByPath(example.path)) } : example)))
      }
      const findings: MigrationCheck[] = [
        ...[...found].map(([code, entry]) => ({ code, ...entry })),
        // What the source says about space permissions is answered by carrying them over.
        ...(inventory?.findings ?? []).flatMap(({ severity, code, message, count = 1 }): MigrationCheck[] => (
          severity === 'info' || (planner.mapsSpaces && code === 'space-permissions')
            ? [] : [{ code: `source-${code}`, severity, message, count, examples: [] }])),
      ].sort((a, b) => RANK[b.severity] - RANK[a.severity] || placeOf(a.code) - placeOf(b.code))
      const worst = findings[0]?.severity
      return {
        generatedAt: startedAt,
        stage: isResult ? 'result' : 'plan',
        verdict: worst === 'blocker' ? 'blocked' : worst === 'warning' ? 'warnings' : 'clear',
        expectations,
        types: [...types].map(([type, counts]) => ({ type, ...counts })).sort((a, b) => a.type.localeCompare(b.type)),
        spaces: spaces.size,
        ...(access ? { spaceAccess: access } : {}),
        publishable,
        changedDrafts,
        changedRows: Object.fromEntries(changedRows),
        changedRowPages: Object.fromEntries(changedRowPages),
        delta: { ...delta, deletedInSource: gone.length },
        findings,
      }
    },
  }
}

/** Looks at every item of a job. Yields between batches, so that an answer can show that it is alive. */
export async function* inspectAll(
  jobs: Pick<MigrationRepository, 'listItems'>, jobId: string, inspection: MigrationInspection,
): AsyncGenerator<Array<{ item: MigrationItemSummary; found: ItemInspection }>> {
  for (let after = -1; ;) {
    const items = await jobs.listItems(jobId, {}, { after, limit: BATCH })
    const batch: Array<{ item: MigrationItemSummary; found: ItemInspection }> = []
    for (const item of items) batch.push({ item, found: await inspection.inspect(item) })
    yield batch
    const last = items.at(-1)
    if (!last) return
    after = last.position
  }
}
