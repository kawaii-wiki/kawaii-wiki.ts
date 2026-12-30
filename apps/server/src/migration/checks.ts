/**
 * What has to be looked at before a cut-over: what the source has against what
 * is or will be in the wiki, and everything that should stop a release. Looks
 * at one item at a time and writes nothing, so it can run as often as wanted,
 * before a job is applied, after it, and in the weeks after the cut-over.
 */
import { spaceKeyOf } from '@kawaii-wiki/core'
import type { ImportedContentRepository } from '../repositories/imported-content.ts'
import type {
  ContentOriginRepository, MigrationItemRecord, MigrationItemSummary, MigrationJobRecord, MigrationRepository,
} from '../repositories/migrations.ts'
import type { PageRecord } from '../repositories/pages.ts'
import { isCovered } from './access.ts'
import type { MigrationAdapter, MigrationInventory, MigrationIssue } from './adapter.ts'
import { createPlanner, KEPT_BY_REVIEW, RESTRICTION_MAPPED, STAGED_RESTRICTED } from './plan.ts'
import { identityIdOf, itemIdOf, originIdOf, parseJson, stableId, type JobOptions, type StagedAsset, type StagedPage } from './staged.ts'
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

export const CHECKS = {
  'page-failed': ['blocker', 'Pages that could not be imported.', 'インポートできなかったページ。'],
  'file-missing': ['blocker', 'Files that are missing: not imported, or not in the wiki as they came.', '欠けているファイル。インポートできなかったか、取り込んだ内容のままWikiにありません。'],
  'not-written': ['blocker', 'Items that the job has not written yet.', 'ジョブがまだ書き込んでいない項目。'],
  'broken-link': ['blocker', 'Pages with links that lead nowhere here.', 'このWikiのどこにもつながらないリンクがあるページ。'],
  'readable-by-more': ['blocker', 'Restricted in the source, and readable by more people here.', '移行元では閲覧が制限されていて、このWikiではより多くの人が読める項目。'],
  'space-readers-wider': ['blocker', 'Only some could view the space in the source, and nothing says who may read it here.', '移行元では一部の人だけがスペースを閲覧でき、このWikiでは読める人を決めていないスペース。'],
  'needs-review': ['blocker', 'Conflicts that wait for a decision.', '判断を待っている競合。'],
  conflict: ['warning', 'Left as this wiki has them, which is not what the source has.', '移行元と違う、このWikiの内容のままにした項目。'],
  'deleted-here': ['warning', 'Deleted here, and not brought back.', 'このWikiで削除したため、戻していない項目。'],
  'deleted-after-import': ['warning', 'Imported, and not in the wiki any more.', 'インポートしたあと、Wikiからなくなった項目。'],
  'gone-from-source': ['warning', 'Imported earlier and not given by the source this time. They stay here.', '以前にインポートして、今回は移行元が返さなかった項目。このWikiには残ります。'],
  'left-out': ['warning', 'Held back or excluded from the import.', '保留した項目と、対象から外した項目。'],
  'link-anchor': ['warning', 'Links to sections that are not there.', '存在しない節へのリンク。'],
  simplified: ['warning', 'Came in part only.', '一部だけを取り込んだ項目。'],
  unsupported: ['warning', 'Content that this wiki has no place for.', 'このWikiに対応する機能がない内容。'],
  'space-readers-check': ['warning', 'Spaces for members only: compare the members with those who could view them in the source.', 'メンバー限定のスペース。移行元で閲覧できた人とメンバーを見比べてください。'],
  'restriction-unverified': ['warning', 'Restricted here, but whether as in the source cannot be told.', 'このWikiでも制限されていますが、移行元と同じ制限かは確かめられません。'],
  'details-removed': ['warning', 'The staged content of the job was deleted, so not everything could be checked.', 'ジョブが読み込んだ内容は削除済みのため、確かめられない点があります。'],
  'kept-by-decision': ['info', 'An administrator chose to keep the page of this wiki.', '管理者がこのWikiのページを残すと決めた項目。'],
  'changed-after-import': ['info', 'Changed in this wiki since the import.', 'インポートしたあと、このWikiで変更した項目。'],
  'people-unconnected': ['info', 'People of the source who are connected to no account.', 'どのアカウントにも対応づけていない移行元のユーザー。'],
  'groups-unconnected': ['info', 'Groups of the source that are connected to no group here.', 'このWikiのグループに対応づけていない移行元のグループ。'],
} as const satisfies Record<string, Entry>

export type CheckCode = keyof typeof CHECKS

export interface CheckExample {
  readonly title: string
  readonly path: string | null
}

export interface MigrationCheck {
  /** A code of `CHECKS`, or `source-` and the code of a finding of the check of the source. */
  readonly code: string
  readonly severity: CheckSeverity
  readonly message: string
  readonly count: number
  /** Some of what it is about, as far as that is a page or a file. */
  readonly examples: readonly CheckExample[]
}

export type ExpectationKind = 'pages' | 'files' | 'bytes' | 'comments' | 'versions' | 'restrictions' | 'people' | 'groups'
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
  readonly delta: { readonly pages: MigrationDelta; readonly files: MigrationDelta; readonly deletedInSource: number }
  readonly findings: readonly MigrationCheck[]
}

export interface CheckDeps {
  readonly jobs: Pick<MigrationRepository, 'findItem' | 'findItems' | 'isPathTaken' | 'listItems'>
  readonly origins: Pick<ContentOriginRepository, 'find' | 'listBySource'>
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
}

export interface MigrationInspection {
  inspect(item: MigrationItemSummary): Promise<ItemInspection>
  /** After every item has been looked at. */
  finish(): Promise<MigrationChecks>
}

/** Pages of an earlier import that the source no longer gives, in the spaces that the job read. */
export const goneFromSource = async (
  { jobs, origins }: { readonly jobs: Pick<MigrationRepository, 'findItems'>; readonly origins: Pick<ContentOriginRepository, 'listBySource'> },
  job: Pick<MigrationJobRecord, 'id' | 'source'>,
): Promise<Array<{ externalId: string; url: string | null }>> => {
  const known = (await origins.listBySource(job.source ?? '', 'page'))
    .map((origin) => ({ ...origin, space: parseJson<{ spaceKey?: string }>(origin.metadata).spaceKey }))
  if (!known.some(({ space }) => space)) return []
  const found = new Set<string>()
  for (let at = 0; at < known.length; at += LOOKUPS) {
    const items = await jobs.findItems(known.slice(at, at + LOOKUPS).map(({ externalId }) => itemIdOf(job.id, externalId)))
    for (const { externalId } of items) found.add(externalId)
  }
  // Only spaces that this job reads say anything about their pages.
  const read = new Set(known.filter(({ externalId }) => found.has(externalId)).map(({ space }) => space))
  return known.filter(({ externalId, space }) => !found.has(externalId) && read.has(space))
    .map(({ externalId, url }) => ({ externalId, url }))
}

const LINK_CODES: ReadonlySet<string> = new Set(['broken-link', 'link-restricted', 'link-failed', 'link-excluded', 'link-removed'])
/** Remarks that say something else than that content was simplified. */
const NOT_SIMPLIFIED: ReadonlySet<string> = new Set([
  ...LINK_CODES, 'link-anchor', 'restricted-since-import', 'view-restriction-mapped', 'edit-restriction-mapped', 'space-readers-unmapped',
])
const RANK: Record<CheckSeverity, number> = { info: 0, warning: 1, blocker: 2 }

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
    versions: 0, readVersions: 0, presentVersions: 0, restricted: 0, guarded: 0,
  }
  const delta = {
    pages: { new: 0, changed: 0, unchanged: 0, deletedHere: 0 },
    files: { new: 0, changed: 0, unchanged: 0, deletedHere: 0 },
  }
  const types = new Map<string, { read: number; present: number }>()
  const spaces = new Set<string>()
  const people = new Set<string>()
  const groups = new Set<string>()
  const openSpaces = new Map<string, Promise<boolean>>()
  let hasCappedComments = false
  let isRemoved = false

  const countDelta = (kind: 'pages' | 'files', result: MigrationResult, reason: string | null): void => {
    if (result === 'created') delta[kind].new += 1
    else if (result === 'updated') delta[kind].changed += 1
    else if (result === 'unchanged') delta[kind].unchanged += 1
    else if (reason === 'target-deleted') delta[kind].deletedHere += 1
  }

  const collectPrincipals = ({ restrictions = [], spaceReaders = [], provenance, comments = [] }: StagedPage): void => {
    for (const person of [provenance?.author, provenance?.editor, provenance?.owner, ...comments.map(({ author }) => author)]) {
      if (person?.key) people.add(identityIdOf(source, person.key))
    }
    const named = [...restrictions.flatMap(({ view = [], edit = [] }) => [...view, ...edit]), ...spaceReaders]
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
    add('readable-by-more')
    return false
  }

  const inspectPage = async (
    item: MigrationItemSummary, record: MigrationItemRecord, data: StagedPage, issues: readonly MigrationIssue[],
    result: MigrationResult, add: (code: CheckCode) => void,
  ): Promise<void> => {
    const isWritten = !isResult || item.state === 'applied' || item.state === 'skipped'
    const isMine = isWritten && (result === 'created' || result === 'updated' || result === 'unchanged'
      || item.reason === 'changed-here' || item.reason === KEPT_BY_REVIEW)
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
    if (page) {
      const [origin] = await origins.find([originIdOf(source, item.externalId)])
      if (origin && origin.targetId === page.id && origin.targetVersion !== page.updatedAt) add('changed-after-import')
    }

    // A link that somebody has taken out of the page since is no broken link any more.
    const broken = issues.filter(({ code, position }) => LINK_CODES.has(code) && !(page && position && !page.content.includes(position)))
    if (broken.length) add('broken-link')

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
    if (issues.some(({ code }) => code === 'comments-capped')) hasCappedComments = true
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
        const there = page ?? (!isResult && item.action === 'none' ? await target.pageById(item.targetId) : undefined)
        if (await checkRestriction(item, record, there?.lifecycle === 'active' ? there : null, add)) total.guarded += 1
      } else {
        // What this job holds back may be here from an earlier import, as open as it was then.
        const [origin] = await origins.find([originIdOf(source, item.externalId)])
        const earlier = origin && await target.pageById(origin.targetId)
        if (earlier?.lifecycle === 'active') await checkRestriction(item, record, earlier, add)
      }
    }

    if (spaceReaders?.length && item.targetPath) {
      const key = spaceKeyOf(item.targetPath)
      let isOpen = openSpaces.get(key)
      if (!isOpen) openSpaces.set(key, isOpen = target.isOpenSpace(key))
      add(await isOpen ? 'space-readers-wider' : 'space-readers-check')
    }
  }

  /** Whether somebody can open a file whom no restriction and no space keeps out. */
  const isOpenFile = async ({ folder, storageName }: AssetView): Promise<boolean> => {
    if (await target.isPrivatePlace(folder)) return false
    // A file that pages show has their readers, and one that none shows has those of its folder.
    const paths = await target.accessPaths(storageName)
    const isOpenAt = async (path: string): Promise<boolean> =>
      !await target.isPrivatePlace(path) && !(await target.restrictionsHolding(path)).length
    return paths.length ? (await Promise.all(paths.map(isOpenAt))).includes(true) : true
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
      const earlier = origin && await target.assetById(origin.targetId)
      if (earlier && await isOpenFile(earlier)) add('readable-by-more')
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
    if (await isOpenFile(asset)) add('readable-by-more')
  }

  const inspect = async (item: MigrationItemSummary): Promise<ItemInspection> => {
    const codes = new Set<CheckCode>()
    const example: CheckExample = { title: item.title, path: item.kind === 'page' ? item.targetPath : null }
    const add = (code: CheckCode): void => {
      if (codes.has(code)) return
      codes.add(code)
      note(code, example)
    }
    const done = (record: MigrationItemRecord | null): ItemInspection => ({
      severity: [...codes].map((code) => CHECKS[code][0]).sort((a, b) => RANK[b] - RANK[a])[0] ?? null,
      codes: [...codes],
      record,
    })
    if (item.kind === 'other') {
      add('unsupported')
      return done(null)
    }

    const kind = item.kind === 'page' ? 'pages' : 'files'
    const result = resultOf(item)
    const issues = parseJson<MigrationIssue[]>(item.issues)
    total[kind] += 1
    countDelta(kind, result, item.reason)
    if (item.state === 'failed') add(item.kind === 'page' ? 'page-failed' : 'file-missing')
    else if (isResult && job.status !== 'active' && item.action !== 'none' && ['staged', 'writing', 'written'].includes(item.state)) add('not-written')
    if (result === 'conflicts') {
      if (item.reason === 'target-deleted') add('deleted-here')
      else if (item.reason === KEPT_BY_REVIEW) add('kept-by-decision')
      else add(chosen.conflicts === 'review' ? 'needs-review' : 'conflict')
    }
    if (result === 'leftOut') add('left-out')
    if (issues.some(({ code }) => code === 'link-anchor')) add('link-anchor')
    if (result !== 'leftOut' && result !== 'failed' && issues.some(({ severity, code }) => severity === 'lossy' && !NOT_SIMPLIFIED.has(code))) add('simplified')
    if (issues.some(({ severity }) => severity === 'unsupported')) add('unsupported')

    const record = await jobs.findItem(item.id) ?? null
    if (!record?.data) {
      isRemoved = true
      return done(record)
    }
    // What could not be read has no content to look at.
    if (item.state === 'failed' && !item.targetPath) return done(record)
    if (item.kind === 'page') {
      const data = parseJson<StagedPage>(record.data)
      if (typeof data.content === 'string') await inspectPage(item, record, data, issues, result, add)
    } else {
      const data = parseJson<StagedAsset>(record.data)
      if (data.filename) await inspectFile(item, record, data, result, add)
    }
    return done(record)
  }

  const connected = async <T>(ids: ReadonlySet<string>, find: (part: string[]) => Promise<T[]>, isConnected: (one: T) => boolean): Promise<number> => {
    const all = [...ids]
    let count = 0
    for (let at = 0; at < all.length; at += LOOKUPS) count += (await find(all.slice(at, at + LOOKUPS))).filter(isConnected).length
    return count
  }

  const expectationsOf = async (inventory: MigrationInventory | null): Promise<MigrationExpectation[]> => {
    const adapter = deps.adapters.find(({ id }) => id === job.adapter)
    const supports = (feature: string): boolean => adapter?.capabilities.some((one) => one.feature === feature && one.support !== 'none') ?? false
    const row = (
      of: ExpectationKind, expected: number | null, read: number | null, present: number | null,
      status: ExpectationStatus = statusOf(expected, present ?? 0),
    ): MigrationExpectation => ({ of, expected, read, present, status })
    /** For what is known only from the content of the items. */
    const detail = (of: ExpectationKind, expected: number, read: number | null, present: number, status?: ExpectationStatus) =>
      (isRemoved ? row(of, null, null, null, 'unknown') : row(of, expected, read, present, status))

    // The Markdown ZIP adapter counts the pages in too, so there only the files that it lists can be added up.
    const sizes = job.adapter === 'markdown-zip' ? total.bytes : inventory && (inventory.bytes > 0 || inventory.assets === 0) ? inventory.bytes : null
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
      row('bytes', sizes === null ? null : Math.max(sizes, total.bytes), total.bytes, total.presentBytes),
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
      const gone = await goneFromSource(deps, job)
      for (const { externalId, url } of gone) note('gone-from-source', { title: url ?? externalId, path: null })
      if (isRemoved) note('details-removed')
      const expectations = await expectationsOf(inventory)
      const findings: MigrationCheck[] = [
        ...[...found].map(([code, entry]) => ({ code, ...entry })),
        ...(inventory?.findings ?? []).flatMap(({ severity, code, message, count = 1 }): MigrationCheck[] => (severity === 'info' ? [] : [
          { code: `source-${code}`, severity, message, count, examples: [] },
        ])),
      ].sort((a, b) => RANK[b.severity] - RANK[a.severity] || a.code.localeCompare(b.code))
      const worst = findings[0]?.severity
      return {
        generatedAt: Date.now(),
        stage: isResult ? 'result' : 'plan',
        verdict: worst === 'blocker' ? 'blocked' : worst === 'warning' ? 'warnings' : 'clear',
        expectations,
        types: [...types].map(([type, counts]) => ({ type, ...counts })).sort((a, b) => a.type.localeCompare(b.type)),
        spaces: spaces.size,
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
