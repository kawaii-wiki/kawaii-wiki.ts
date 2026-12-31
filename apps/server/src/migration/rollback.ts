/**
 * Takes back what a job wrote, and only that. A page that people have changed,
 * commented on or linked to since then stays, and the report says so.
 */
import { isPersonalPath, type AppError, type Principal } from '@kawaii-wiki/core'
import type { ContentOriginRecord, MigrationItemChanges, MigrationItemRecord, MigrationJobRecord } from '../repositories/migrations.ts'
import type { PageRecord } from '../repositories/pages.ts'
import { findWrittenPage, writtenVersion } from './apply.ts'
import { createBaseWork, foreseeBaseRollBack } from './bases.ts'
import { commentsAddedBy, createImportedWork } from './imported.ts'
import { createItemWork, type ItemDeps } from './items.ts'
import { KEPT_BY_REVIEW, type Planner } from './plan.ts'
import { createRestrictionWork } from './restrict.ts'
import type { JobRun } from './run.ts'
import { rollBackSpaces } from './space-members.ts'
import { originIdOf, parseJson, SHARED_COPY, type Acknowledged, type NotedFile, type PreviousPage, type StagedAsset } from './staged.ts'

const TO_WITHDRAW = ['applied', 'written', 'writing', 'withdrawing', 'staged'] as const

const keep = (reason: string, message: string | null = null): MigrationItemChanges => ({ state: 'kept', reason, message })
const keepAfter = (error: AppError): MigrationItemChanges =>
  error.kind === 'conflict' ? keep('changed-here') : keep(error.kind === 'forbidden' ? 'forbidden' : 'write-failed', error.message)
const giveUp = (): MigrationItemChanges => keep('write-failed', 'The wiki could not take it back.')
const WITHDRAWN: MigrationItemChanges = { state: 'withdrawn', reason: null, message: null }
const NEVER_WRITTEN: MigrationItemChanges = { ...WITHDRAWN, reason: 'not-written' }

/** Null when the page is as the job left it, otherwise why it stays. A later job puts the version right when it is rolled back. */
const whyPageKept = (jobId: string, page: PageRecord, origin: ContentOriginRecord | null): MigrationItemChanges | null => {
  if (page.lifecycle !== 'active') return keep('in-trash')
  if (origin?.targetId !== page.id || origin.targetVersion !== page.updatedAt) return keep('changed-here')
  return origin.jobId === jobId ? null : keep('imported-again')
}

/** What of a new page is used by somebody, and keeps it. */
const usesKeeping = async (
  { jobs, content, target }: Pick<ItemDeps, 'jobs' | 'content' | 'target'>, jobId: string, page: PageRecord,
): Promise<string[]> => {
  const found = await jobs.usesOfPage(page.id, page.path)
  // Comments that came with the import go with their page. One that somebody wrote or changed keeps it.
  const areImported = found.includes('comment') && (await commentsAddedBy({ content, target }, jobId, page.id)).isAll
  return found.filter((use) => use !== 'comment' || !areImported)
}

export type RollBackKeepReason = 'changed-here' | 'in-use' | 'in-trash' | 'imported-again'

/** What taking a job back would do, as far as it can be told without doing it. */
export interface RollBackForecast {
  readonly pages: { readonly removed: number; readonly restored: number }
  /** Restored pages that are drafts again after that, so that fewer people can read them. */
  readonly unpublished: { readonly count: number; readonly examples: ReadonlyArray<{ readonly title: string; readonly path: string }> }
  /** Pages that stay as they are now, and why, with some of them. */
  readonly kept: ReadonlyArray<{
    readonly reason: RollBackKeepReason
    readonly count: number
    readonly examples: ReadonlyArray<{ readonly title: string; readonly path: string }>
  }>
  /** Files that go to the trash unless a page that stays still shows them. */
  readonly files: number
  readonly databases: { readonly removed: number; readonly kept: number }
}

const EXAMPLES = 5
const BATCH = 200

export const forecastRollBack = async (
  deps: Pick<ItemDeps, 'jobs' | 'origins' | 'content' | 'target'>, job: MigrationJobRecord,
): Promise<RollBackForecast> => {
  const { jobs, origins, target } = deps
  const source = job.source ?? ''
  const bases = await foreseeBaseRollBack(deps, job)
  const pages = { removed: 0, restored: 0 }
  const unpublished = { count: 0, examples: [] as Array<{ title: string; path: string }> }
  let files = 0
  const kept = new Map<RollBackKeepReason, { count: number; examples: Array<{ title: string; path: string }> }>()
  const note = (reason: string, page: PageRecord): void => {
    const entry = kept.get(reason as RollBackKeepReason) ?? { count: 0, examples: [] }
    entry.count += 1
    if (entry.examples.length < EXAMPLES) entry.examples.push({ title: page.title, path: page.path })
    kept.set(reason as RollBackKeepReason, entry)
  }

  const forecastPage = async (item: MigrationItemRecord): Promise<void> => {
    const page = await target.pageById(item.targetId)
    if (!page) return
    const [origin = null] = await origins.find([originIdOf(source, item.externalId)])
    if (item.action !== 'create') {
      const why = item.previous ? whyPageKept(job.id, page, origin) : keep('changed-here')
      if (why) return note(why.reason!, page)
      pages.restored += 1
      if (page.status !== 'draft' && parseJson<PreviousPage>(item.previous!).page.status === 'draft') {
        unpublished.count += 1
        if (unpublished.examples.length < EXAMPLES) unpublished.examples.push({ title: page.title, path: page.path })
      }
      return
    }
    let uses = await usesKeeping(deps, job.id, page)
    if (uses.includes('base')) {
      // Its own row and Base go first, and then do not keep it.
      const isRow = (await target.bases.rows([page.id])).has(page.id)
      const stays = bases.stayingPages.has(page.id) || (isRow ? !bases.goingRows.has(page.id) : !bases.goingPages.has(page.id))
      if (!stays) uses = uses.filter((use) => use !== 'base')
    }
    const why = whyPageKept(job.id, page, origin) ?? (uses.length ? keep('in-use') : null)
    if (why) note(why.reason!, page)
    else pages.removed += 1
  }

  for (let after = -1; ;) {
    const items = await jobs.listItems(job.id, { states: ['applied', 'written', 'writing', 'withdrawing'] }, { after, limit: BATCH })
    for (const { id, kind, position } of items) {
      after = position
      if (kind === 'asset') files += 1
      if (kind !== 'page') continue
      const item = await jobs.findItem(id)
      if (item) await forecastPage(item)
    }
    if (!items.length) break
    // A large job takes seconds, and the server answers others meanwhile.
    await new Promise((resolve) => setImmediate(resolve))
  }
  return {
    pages,
    unpublished,
    kept: [...kept].map(([reason, entry]) => ({ reason, ...entry })),
    files,
    databases: { removed: bases.removed, kept: bases.kept },
  }
}

export const rollBackJob = async (run: JobRun, deps: ItemDeps, planner: Planner, principal: Principal): Promise<void> => {
  const { target, jobs, origins } = deps
  const work = createItemWork(run, deps)
  const imported = createImportedWork(run, deps, planner)
  const restrictions = createRestrictionWork(run, deps)

  const whyKept = async (item: MigrationItemRecord, page: PageRecord): Promise<MigrationItemChanges | null> =>
    whyPageKept(run.job.id, page, page.lifecycle === 'active' ? await work.originOf(item) : null)

  /** Whether a rollback has taken back what a record of a file says, as far as that can still be told. */
  const isTakenBack = async ({ jobId, targetId, appliedHash }: ContentOriginRecord): Promise<boolean> => {
    const noted = jobId ? await jobs.findJob(jobId) : null
    if (noted?.phase === 'rollback') return true
    if (await target.assetById(targetId) || (await origins.listByTargets([targetId])).length) return false
    // The file is gone and no other record names it. A copy was noted by another job than the one that brought
    // the file, and a job that is not listed any more cannot be asked.
    return appliedHash === SHARED_COPY || !noted
  }

  /** Puts back what was known of a file before the job, unless that has been taken back since. */
  const restoreFile = async (item: MigrationItemRecord): Promise<void> => {
    const { origin } = parseJson<Partial<NotedFile>>(item.previous ?? '{}')
    if (origin && !await isTakenBack(origin)) await origins.save(origin)
    else await work.removeOrigin(item)
  }

  /** What copies noted of a file that is taken back, so that importing the source again can bring it. */
  const forgetCopies = async (targetId: string): Promise<void> => {
    for (const { id, kind } of await origins.listByTargets([targetId])) if (kind === 'asset') await origins.remove(id)
  }

  /**
   * What is not in the wiki any more is forgotten as well, so that importing the source again can bring it.
   * While this job's note of it stands, later runs take it for deleted here and leave it so.
   */
  const withdrawGone = async (item: MigrationItemRecord, previous: PreviousPage | null = null): Promise<void> => {
    const origin = await work.originOf(item)
    if (origin?.jobId === run.job.id && origin.targetId === item.targetId) {
      if (item.kind === 'asset') await restoreFile(item)
      else if (previous?.origin) await origins.save(previous.origin)
      else await work.removeOrigin(item)
      if (item.kind === 'asset') await forgetCopies(item.targetId)
    }
    await work.change(item, { ...WITHDRAWN, reason: 'already-gone' })
  }

  const announce = (action: 'updated' | 'deleted', item: MigrationItemRecord, page: PageRecord | null, repeated: boolean): Promise<void> =>
    target.announcePage({
      action, page, path: page?.path ?? item.targetPath ?? '', jobId: run.job.id, eventId: work.eventId(item, 'rollback'), repeated,
    }, principal)

  const withdrawNewPage = async (start: MigrationItemRecord): Promise<void> => {
    const repeated = start.state === 'withdrawing'
    const page = await target.pageById(start.targetId)
    // Someone else has deleted it for good, unless this job was just about to.
    if (!page && !repeated) return await withdrawGone(start)
    if (page) {
      const uses = await usesKeeping(deps, run.job.id, page)
      const kept = await whyKept(start, page) ?? (uses.length ? keep('in-use', uses.join(', ')) : null)
      if (kept) return void await work.change(start, kept)
    }
    const item = await work.change(start, { state: 'withdrawing' })
    if (page) {
      const deleted = await target.deletePage(page, principal)
      if (!deleted.ok) return void await work.change(item, keepAfter(deleted.error))
    }
    await work.removeOrigin(item)
    await announce('deleted', item, page ?? null, !page)
    await work.change(item, WITHDRAWN)
  }

  const hasText = (page: PageRecord, { page: previous }: PreviousPage): boolean =>
    page.title === previous.title && page.content === previous.content

  const restorePage = async (start: MigrationItemRecord): Promise<void> => {
    const previous = parseJson<PreviousPage>(start.previous ?? 'null') as PreviousPage | null
    const page = await target.pageById(start.targetId)
    if (!page) return await withdrawGone(start, previous)
    if (!previous) return void await work.change(start, keep('changed-here'))
    const kept = await whyKept(start, page)
    const isRestored = kept !== null && start.state === 'withdrawing' && hasText(page, previous)
    if (kept && !isRestored) return void await work.change(start, kept)

    const item = await work.change(start, { state: 'withdrawing' })
    let restored = page
    if (!isRestored) {
      const result = await target.updatePage(page, previous.page, principal)
      if (!result.ok) return void await work.change(item, keepAfter(result.error))
      restored = result.value
    }
    // Earlier imports, from this or another source, know the page again as they knew it before this job.
    if (previous.origin) await origins.save(previous.origin)
    else await work.removeOrigin(item)
    const known = (await origins.listByTargets([page.id])).filter(({ targetVersion }) => targetVersion === previous.version)
    const noteVersion = async (targetVersion: number): Promise<void> => {
      for (const origin of known) await origins.save({ ...origin, targetVersion })
    }
    await noteVersion(restored.updatedAt)
    await announce('updated', item, restored, isRestored)
    const after = await target.pageById(item.targetId)
    if (after && hasText(after, previous)) await noteVersion(after.updatedAt)
    await imported.takeBack(page.id, principal)
    await work.change(item, WITHDRAWN)
  }

  const withdrawPage = async (item: MigrationItemRecord): Promise<void> => {
    if (item.state === 'staged') return void await work.change(item, NEVER_WRITTEN)
    // The server stopped in the middle of writing this page, so what is known about it may be incomplete.
    if ((item.state === 'writing' || item.state === 'written') && (await work.originOf(item))?.jobId !== run.job.id) {
      const content = await planner.contentOf(item)
      const page = await findWrittenPage(target, item, content)
      if (!page) return void await work.change(item, NEVER_WRITTEN)
      await work.saveOrigin(item, 'page', writtenVersion(item, page, content), content.hash)
    }
    await (item.action === 'create' ? withdrawNewPage(item) : restorePage(item))
  }

  const withdrawAsset = async (start: MigrationItemRecord): Promise<void> => {
    if (start.state === 'staged') return void await work.change(start, NEVER_WRITTEN)
    const repeated = start.state === 'withdrawing'
    const asset = await target.assetById(start.targetId)
    if (!asset && !repeated) {
      return start.state === 'writing' ? void await work.change(start, NEVER_WRITTEN) : await withdrawGone(start)
    }
    if (asset) {
      const { filename, folder, heldByPage } = parseJson<StagedAsset>(start.data)
      const isChanged = asset.filename !== filename || !await target.isInFolder(asset, folder)
      const isShown = await target.isAssetUsed(asset)
      const isMentioned = !isShown && await jobs.isFileMentioned(asset.id)
      // A file that the restriction of its page kept from others loses that with the page. A mention restricts
      // nothing, so where no page shows it and others could then open it, it is trashed, whatever was done to it.
      const isExposed = Boolean(heldByPage) && !isShown && !isPersonalPath(asset.folder) && !await target.isPrivatePlace(asset.folder)
      if (isChanged && !isExposed) return void await work.change(start, keep('changed-here'))
      if (isShown || (isMentioned && !isExposed)) return void await work.change(start, keep('in-use'))
      if (isExposed && (isChanged || isMentioned)) {
        await run.log('warning', 'restricted-file-trashed', `Renamed, moved or mentioned here, but nothing would restrict it without its page, so it went to the trash: ${asset.filename}`)
      }
    }
    const item = await work.change(start, { state: 'withdrawing' })
    if (asset) {
      const trashed = await target.trashAsset(asset.id, principal)
      if (!trashed.ok) return void await work.change(item, keepAfter(trashed.error))
    }
    // A later job may have brought a newer version since: what is known of that one stays.
    if ((await work.originOf(item))?.targetId === item.targetId) await restoreFile(item)
    await forgetCopies(item.targetId)
    const gone = asset ?? await target.trashedAssetById(item.targetId)
    if (gone) await target.announceAsset('deleted', gone, run.job.id, work.eventId(item, 'rollback'), principal)
    await work.change(item, WITHDRAWN)
  }

  /** What a decision to keep a page had noted is forgotten, so that a later run asks again. */
  const forgetDecision = async (item: MigrationItemRecord): Promise<void> => {
    if (item.reason !== KEPT_BY_REVIEW) return
    const { acknowledged } = parseJson<Partial<Acknowledged>>(item.previous ?? '{}')
    const origin = await work.originOf(item)
    if (acknowledged !== undefined && origin?.sourceHash === item.sourceHash) await origins.save({ ...origin, sourceHash: acknowledged })
  }

  /** What the job noted of a copy gives way to what was known before. */
  const forgetCopy = async (item: MigrationItemRecord): Promise<void> => {
    if (item.reason === 'duplicate' && (await work.originOf(item))?.jobId === run.job.id) await restoreFile(item)
  }

  /** Comments and versions that the job added to pages which were as the source has them. */
  const takeBackFromUnchanged = async (item: MigrationItemRecord): Promise<void> => {
    if (item.reason === 'unchanged' && await target.pageById(item.targetId)) await imported.takeBack(item.targetId, principal)
  }

  // Rows and Bases before their pages, which stay while they are either.
  await createBaseWork(run, deps, planner, principal).rollBack()
  // Then pages: a file is only taken back when no page uses it any more.
  await work.each({ kind: 'page', states: TO_WITHDRAW }, withdrawPage, giveUp)
  await work.each({ kind: 'page', states: ['skipped'] }, async (item) => {
    await forgetDecision(item)
    await takeBackFromUnchanged(item)
  }, () => ({ message: 'Comments or versions that it added may be left.' }))
  // Before files are taken back: what forgets their copies would forget what was known of them before, too.
  await work.each({ kind: 'asset', states: ['skipped'] }, forgetCopy, () => ({ message: 'What it noted of this copy may be left.' }))
  await work.each({ kind: 'asset', states: TO_WITHDRAW }, withdrawAsset, giveUp)
  // Restrictions last: what they protect has to be gone first.
  await work.each(
    { kind: 'page' }, async (item) => { if (item.data) await restrictions.revert(item) },
    () => ({ message: 'The restriction that it set may be left.' }),
  )
  // And spaces: one stays closed while anything is in it.
  const stay = await rollBackSpaces(deps, { id: run.job.id, source: run.job.source ?? '' }, principal.id)
  if (stay.length) await run.log('info', 'space-stays-closed', `These spaces stay for members only, because something is in them: ${stay.join(', ')}`)
}
