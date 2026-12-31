/**
 * Writes the staged items to the wiki.
 *
 * The server may stop at any moment. So every item notes what it is about to do
 * before it does it, and has the id of its page or file from the start. The next
 * attempt looks at the wiki to see how far the last one came, and goes on from
 * there.
 */
import { isPageStatus, normalizeLabels, parseJsonStringArray, type AppError, type Principal } from '@kawaii-wiki/core'
import type { ContentOriginRecord, MigrationItemChanges, MigrationItemRecord } from '../repositories/migrations.ts'
import type { PageRecord } from '../repositories/pages.ts'
import { isCovered, narrowed } from './access.ts'
import { createBaseWork } from './bases.ts'
import { sha256Hex } from './files.ts'
import { createImportedWork } from './imported.ts'
import { createItemWork, type ItemDeps } from './items.ts'
import { KEPT_BY_REVIEW, type PageContent, type PageDecision, type Planner } from './plan.ts'
import { createRestrictionWork } from './restrict.ts'
import type { JobRun } from './run.ts'
import { writeSpace } from './space-members.ts'
import { findSyncedPlaces } from './synced.ts'
import {
  fidelityOf, historyFileOf, parseJson, SHARED_COPY, type Acknowledged, type JobOptions, type NotedFile, type PreviousPage, type StagedAsset,
  type StagedPage,
} from './staged.ts'
import type { MigrationTarget } from './target.ts'

/** How often a page is planned again because someone was faster. */
const MAX_PLANS = 3
/** No page has this version: whoever wrote it, it was not this job. */
const UNKNOWN_VERSION = -1
const UNFINISHED = ['staged', 'writing', 'written'] as const

/** Noted before a page gets links whose targets came later, and gone afterwards. */
const LINKS_PENDING = { reason: 'links-pending', message: 'Links to items that came later may be missing on this page.' } as const

const failureOf = (error: AppError): MigrationItemChanges => ({
  state: 'failed',
  reason: error.kind === 'validation' ? 'invalid' : error.kind === 'forbidden' ? 'forbidden' : 'write-failed',
  message: error.message,
  retryable: error.kind !== 'validation',
})

/** `invalid` means that something is wrong with the item. The other reasons are choices. */
const leaveOut = (changes: MigrationItemChanges): MigrationItemChanges =>
  ({ ...changes, previous: null, state: changes.reason === 'invalid' ? 'failed' : 'skipped' })

const giveUp = (item: MigrationItemRecord): MigrationItemChanges =>
  item.state === 'written'
    ? { state: 'applied', reason: 'follow-up-failed', message: 'It was written, but a notification, a webhook or the Git mirror may be missing.' }
    : { state: 'failed', reason: 'write-failed', message: 'The wiki could not store it.', retryable: true }

const previousOf = (page: PageRecord, origin: ContentOriginRecord | null): PreviousPage => ({
  version: page.updatedAt,
  origin,
  page: {
    title: page.title,
    description: page.description,
    content: page.content,
    icon: page.icon,
    coverUrl: page.coverUrl,
    coverPosition: page.coverPosition,
    labels: normalizeLabels(parseJsonStringArray(page.labels)),
    status: isPageStatus(page.status) ? page.status : 'draft',
    ownerId: page.ownerId,
    reviewAt: page.reviewAt,
    publishAt: page.publishAt,
    locale: page.locale,
    navOrder: page.navOrder,
    pinned: page.pinned,
  },
})

const hasText = (page: PageRecord, { input }: PageContent): boolean => page.title === input.title && page.content === input.content

/** The page, if an attempt that noted `writing` got as far as writing it. */
export const findWrittenPage = async (
  target: Pick<MigrationTarget, 'pageById'>, item: MigrationItemRecord, content: PageContent,
): Promise<PageRecord | null> => {
  const page = await target.pageById(item.targetId)
  if (!page) return null
  // At another path it may be the page of someone else, which a rollback must not take for ours.
  if (item.action === 'create') return item.state === 'written' || page.path === item.targetPath ? page : null
  const untouched = page.updatedAt === parseJson<PreviousPage>(item.previous ?? '{}').version
  return !untouched && hasText(page, content) ? page : null
}

/** The version that this job gave the page, as far as that can still be told. */
export const writtenVersion = (item: MigrationItemRecord, page: PageRecord, content: PageContent): number => {
  if (item.action !== 'create') return hasText(page, content) ? page.updatedAt : UNKNOWN_VERSION
  // A new page has the dates of the source, so the version it began with is not the time it was made.
  return parseJson<StagedPage>(item.data).times?.updatedAt ?? page.createdAt
}

const SPACE_BATCH = 200

export const applyJob = async (run: JobRun, deps: ItemDeps, planner: Planner, principal: Principal): Promise<void> => {
  const { target } = deps
  const work = createItemWork(run, deps)
  const imported = createImportedWork(run, deps, planner)
  const restrictions = createRestrictionWork(run, deps)
  const { restrictedSpace } = parseJson<JobOptions>(run.job.options).target

  const findWritten = async (item: MigrationItemRecord): Promise<PageRecord | null> =>
    await findWrittenPage(target, item, await planner.contentOf(item))

  const writePage = async (
    item: MigrationItemRecord, changes: MigrationItemChanges, write: NonNullable<PageDecision['write']>,
  ): Promise<{ item: MigrationItemRecord; error: AppError | null }> => {
    const { input, existing } = write
    const previous = existing && previousOf(existing, await work.originOf(item))
    let writing = await work.change(item, { ...changes, state: 'writing', previous: previous && JSON.stringify(previous) })
    // Before the page: nothing tells anybody of a page that is open for a moment.
    writing = await restrictions.set(writing, write.restrictions, principal.id)
    const { path: _path, ...patch } = input
    const authorship = await imported.authorshipOf(writing, writing.targetId)
    const page = existing
      ? await target.updatePage(existing, patch, principal, authorship?.page.updatedAt)
      : await target.createPage(
        writing.targetId, { ...input, ownerId: authorship?.ownerId ?? input.ownerId }, principal, authorship?.page,
      )
    return page.ok ? { item: await work.change(writing, { state: 'written' }), error: null } : { item: writing, error: page.error }
  }

  /** Plans and writes a page. Afterwards it is `written`, `skipped` or `failed`. */
  const storePage = async (start: MigrationItemRecord): Promise<MigrationItemRecord> => {
    let item = start
    for (let plans = 1; ; plans += 1) {
      const { changes, write } = await planner.decidePage(item)
      if (!write) return await work.change(item, leaveOut(changes))
      const result = await writePage(item, changes, write)
      if (!result.error) return result.item
      if (result.error.kind !== 'conflict' || plans === MAX_PLANS) return await work.change(result.item, failureOf(result.error))
      item = await findWritten(result.item) ? result.item : { ...result.item, state: 'staged' }
      if (item.state === 'writing') return await work.change(item, { state: 'written' })
    }
  }

  /** An automation rule may have changed labels or the status by now. That still belongs to the import. */
  const noteFinalVersion = async (item: MigrationItemRecord, content: PageContent): Promise<void> => {
    const page = await target.pageById(item.targetId)
    if (page && hasText(page, content)) await work.saveOrigin(item, 'page', page.updatedAt, content.hash)
  }

  const finishPage = async (item: MigrationItemRecord, repeated: boolean): Promise<void> => {
    const content = await planner.contentOf(item)
    const page = await target.pageById(item.targetId)
    if (page) {
      const version = writtenVersion(item, page, content)
      await work.saveOrigin(item, 'page', version, content.hash)
      if (page.lifecycle === 'active') {
        const action = item.action === 'create' ? 'created' : 'updated'
        const eventId = work.eventId(item, 'apply')
        await target.announcePage({ action, path: page.path, page, jobId: run.job.id, eventId, repeated }, principal)
        const { reviews } = parseJson<StagedPage>(item.data)
        if (reviews?.length) await target.addReviews(page, reviews, principal)
      }
      if (page.updatedAt === version) await noteFinalVersion(item, content)
      if (page.lifecycle === 'active') await imported.add(item, page, principal, true)
    }
    await work.change(item, { state: 'applied' })
    if (parseJson<StagedPage>(item.data).revisions) await deps.files.removeFile(run.job.sourceKey, historyFileOf(item.id))
  }

  /**
   * The source may restrict a page more than before, also one whose text this job leaves alone or holds back.
   * Where the new restriction cannot be set as such, the page keeps only those whom it and the source let in.
   */
  const restrictImported = async (item: MigrationItemRecord): Promise<MigrationItemRecord> => {
    if (!planner.mapsRestrictions || !item.data || item.reason === 'excluded') return item
    const origin = await work.originOf(item)
    const page = origin && await target.pageById(origin.targetId)
    if (page?.lifecycle !== 'active') return item
    // Noted as the page of the item: a rollback does not count that one as being in the way of its own restriction.
    const here = { targetId: page.id, targetPath: page.path }
    const access = await planner.accessOf({ ...item, ...here })
    if (access.kind === 'restrict') return await restrictions.set(await work.change(item, here), access.steps, principal.id)
    // When the source does not say whom it lets in, there is nothing to narrow to.
    if (access.kind !== 'unmapped' || access.why === 'unknown' || parseJson<StagedPage>(item.data).includedByAdmin) return item
    const holding = await target.restrictionsHolding(page.path)
    // Nothing to close where only those whom the source lets in can come, or only administrators.
    if (isCovered(holding, access.views) || (!holding.length && await target.isPrivatePlace(page.path))) return item
    const wanted = { path: page.path, scope: 'subtree' as const, members: narrowed(holding, access.views) }
    const found = await work.change(item, here)
    return await restrictions.set(found, [{ itemId: found.id, wanted }], principal.id)
  }

  /** A page that is as the source has it can still lack the comments and versions that an import now reads. */
  const addToUnchanged = async (start: MigrationItemRecord): Promise<void> => {
    const item = await restrictImported(start)
    if (item.reason !== 'unchanged' || !item.data) return
    const staged = parseJson<StagedPage>(item.data)
    const { comments, revisions, brought } = staged
    const page = !brought && (comments?.length || revisions) ? await target.pageById(item.targetId) : undefined
    if (page?.lifecycle !== 'active') return
    await imported.add(item, page, principal, false)
    // A later attempt of the job would add again what somebody has deleted in the meantime.
    await work.change(item, { data: JSON.stringify({ ...staged, brought: true }) })
  }

  const applyPage = async (start: MigrationItemRecord): Promise<void> => {
    let item = start
    if (item.state === 'writing') {
      item = await work.change(item, await findWritten(item) ? { state: 'written' } : { state: 'staged', previous: null })
    }
    if (item.state === 'staged') item = await storePage(item)
    if (item.state === 'written') await finishPage(item, start.state === 'written')
  }

  /**
   * A file of a restricted page is stored only when its page is there, names it
   * and is restricted. Returns the page, or null when the file has to be held back.
   */
  const restrictedPageOf = async (item: MigrationItemRecord, holder: MigrationItemRecord): Promise<PageRecord | null> => {
    const page = await target.pageById(holder.targetId)
    if (page?.lifecycle !== 'active' || !item.targetPath || !page.content.includes(item.targetPath)) return null
    const access = await planner.accessOf({ ...holder, targetPath: page.path })
    return access.kind === 'restrict' && isCovered(await target.restrictionsHolding(page.path), access.views) ? page : null
  }

  /**
   * A restricted file that no restricted page of this job holds: without the space for restricted content, or
   * an administrator's word, nothing would keep anybody from it. Planning holds it back; this asks once more.
   */
  const isUnguarded = (item: MigrationItemRecord): boolean => {
    const { restricted, includedByAdmin } = parseJson<StagedAsset>(item.data)
    return planner.mapsRestrictions && Boolean(restricted) && !includedByAdmin && !restrictedSpace
  }

  /**
   * Files of restricted pages are decided before the pages, which link to them, and stored after them. So are
   * the new files of pages that somebody here has restricted: they go in only if their page shows them.
   */
  const applyOpenAsset = async (item: MigrationItemRecord): Promise<void> => {
    if (!await planner.restrictedHolderOf(item) && !await planner.restrictedHereOf(item)) return await applyAsset(item)
    if (item.state !== 'staged') return
    const changes = await planner.decideAsset(item)
    await work.change(item, changes.action === 'none' ? leaveOut(changes) : changes)
  }

  const applyAsset = async (start: MigrationItemRecord): Promise<void> => {
    let item = start
    // Nothing was stored yet, so where it goes is checked again: the space may have been opened since.
    if (item.state === 'writing' && !await target.assetById(item.targetId) && !await target.trashedAssetById(item.targetId)) {
      item = await work.change(item, { state: 'staged' })
    }
    if (item.state === 'staged') {
      const changes = await planner.decideAsset(item)
      item = await work.change(item, changes.action === 'none' ? leaveOut(changes) : { ...changes, state: 'writing' })
      if (item.state !== 'writing') return
    }
    let asset = await target.assetById(item.targetId)
    const holder = await planner.restrictedHolderOf(item)
    const here = holder ? null : await planner.restrictedHereOf(item)
    let restricted = holder && await restrictedPageOf(item, holder)
    if (here && item.targetPath && here.content.includes(item.targetPath)) restricted = here
    if (item.state === 'writing' && !asset) {
      if (holder || here ? !restricted : isUnguarded(item)) {
        return void await work.change(item, {
          state: 'skipped', action: 'none', reason: 'restricted',
          message: 'The page of this file is not restricted here with the file in it, so the file is held back.',
        })
      }
      // Noted first, so that the file is never there without its readers, and a rollback knows what kept it.
      if (restricted) {
        item = await work.change(item, { data: JSON.stringify({ ...parseJson<object>(item.data), heldByPage: true }) })
        await target.attachAsset(item.targetId, restricted.id)
      }
      const { filename, folder, mime } = parseJson<StagedAsset>(item.data)
      const bytes = await deps.files.getFile(run.job.sourceKey, item.id)
      if (!bytes) return void await work.change(item, { state: 'failed', reason: 'missing-file', message: 'The staged file is gone.' })
      const { sha256 } = parseJson<StagedAsset>(item.data).metadata ?? {}
      if (sha256 && sha256 !== sha256Hex(bytes)) {
        return void await work.change(item, { state: 'failed', reason: 'file-changed', message: 'The staged file is not the one that was read.' })
      }
      const storageName = item.targetPath ?? target.storageNameFor(item.targetId, filename, mime)
      const path = await planner.folderPathOf(item)
      const created = await target.createAsset({ id: item.targetId, filename, storageName, folder, path, mime, bytes }, principal)
      if (!created.ok) return void await work.change(item, failureOf(created.error))
      asset = created.value
    }
    if (item.state === 'writing') item = await work.change(item, { state: 'written' })
    if (item.state !== 'written') return
    if (restricted && asset) await target.attachAsset(asset.id, restricted.id)
    // An earlier version stays in the wiki, and a rollback has to know it again.
    const before = await work.originOf(item)
    if (before && before.targetId !== item.targetId) {
      item = await work.change(item, { previous: JSON.stringify({ origin: before } satisfies NotedFile) })
    }
    await work.saveOrigin(item, 'asset', asset?.createdAt ?? UNKNOWN_VERSION, item.sourceHash)
    if (asset) await target.announceAsset('uploaded', asset, run.job.id, work.eventId(item, 'apply'), principal)
    await work.change(item, { state: 'applied' })
    await deps.files.removeFile(run.job.sourceKey, item.id)
  }

  const noteCopy = async (item: MigrationItemRecord): Promise<void> => {
    if (item.reason !== 'duplicate') return
    const origin = await work.originOf(item)
    if (origin?.targetId === item.targetId) return
    const asset = await target.assetById(item.targetId)
    if (!asset) return
    // On the item first: a server that stops here would otherwise leave nothing to take it back by.
    await work.change(item, { previous: JSON.stringify({ origin } satisfies NotedFile) })
    await work.saveOrigin(item, 'asset', asset.createdAt, SHARED_COPY)
  }

  /**
   * An administrator chose to keep the page as it is here. That is noted for this version of the source,
   * so that the next run does not ask again. A rollback of the job forgets it.
   */
  const acknowledge = async (item: MigrationItemRecord): Promise<void> => {
    if (item.reason !== KEPT_BY_REVIEW) return
    const origin = await work.originOf(item)
    if (!origin || origin.sourceHash === item.sourceHash) return
    // Noted on the item first: a server that stops here would otherwise leave nothing to forget it by.
    await work.change(item, { previous: JSON.stringify({ acknowledged: origin.sourceHash } satisfies Acknowledged) })
    await deps.origins.save({ ...origin, sourceHash: item.sourceHash })
  }

  /**
   * Another attempt may have brought what a page could not link to when it was written. A page that shows
   * content of another one is also looked at again once all pages are written: that page may not be as planned.
   */
  const mendLinks = async (start: MigrationItemRecord): Promise<void> => {
    const showsOthers = Boolean(start.data) && findSyncedPlaces(parseJson<StagedPage>(start.data).content).length > 0
    if (!showsOthers && !start.issueCount) return
    const content = await planner.contentOf(start)
    if (!showsOthers && content.issues.length >= start.issueCount) return
    const origin = await work.originOf(start)
    const page = await target.pageById(start.targetId)
    if (!page || page.lifecycle !== 'active' || origin?.jobId !== run.job.id || origin.targetId !== page.id) return
    const { content: text, coverUrl = page.coverUrl } = content.input
    const isPending = start.reason === LINKS_PENDING.reason
    const isMended = isPending && page.content === text && page.coverUrl === coverUrl
    // Whoever has changed the page since then decides about its links, too.
    if (!isMended && page.updatedAt !== origin.targetVersion) return
    if (showsOthers && !isPending && page.content === text && page.coverUrl === coverUrl) return

    const item = await work.change(start, LINKS_PENDING)
    let mended = page
    if (!isMended) {
      const result = await target.updatePage(page, { content: text, coverUrl }, principal)
      if (!result.ok) return
      mended = result.value
    }
    await work.saveOrigin(item, 'page', mended.updatedAt, content.hash)
    await target.announcePage({
      action: 'updated', path: mended.path, page: mended, jobId: run.job.id, eventId: work.eventId(item, `links:${content.hash}`), repeated: isMended,
    }, principal)
    await noteFinalVersion(item, content)
    await work.change(item, {
      issues: JSON.stringify(content.issues), issueCount: content.issues.length, fidelity: fidelityOf(content.issues),
      ...(isPending ? { reason: null, message: null } : { reason: start.reason, message: start.message }),
    })
  }

  /**
   * The spaces that the job makes members-only, or whose members it changes, before anything goes into
   * them: a page or a file never stands in a space that is still open. Not counted as work on items,
   * which would start the count of attempts of the item that stopped the job anew.
   */
  const writeSpaces = async (): Promise<void> => {
    const written = new Set<string>()
    for (let after = -1; planner.mapsSpaces;) {
      const items = await deps.jobs.listItems(run.job.id, { kind: 'page' }, { after, limit: SPACE_BATCH })
      for (const { id, position, included } of items) {
        after = position
        if (!included) continue
        await run.pause()
        const item = await deps.jobs.findItem(id)
        const space = item?.data ? await planner.spaceOf(item) : null
        if (!space?.write || written.has(space.sourceKey)) continue
        written.add(space.sourceKey)
        if (!await writeSpace(deps, { id: run.job.id, source: run.job.source ?? '' }, principal.id, space)) {
          await run.log('warning', 'space-changed', `The space “${space.key}” was changed while the job was at it, so it was left as it is.`)
        }
      }
      if (!items.length) return
    }
  }

  await writeSpaces()
  await work.each({ kind: 'asset', states: UNFINISHED }, applyOpenAsset, giveUp)
  await work.each({ kind: 'page', states: UNFINISHED }, applyPage, giveUp)
  // What waited for its page.
  await work.each({ kind: 'asset', states: UNFINISHED }, applyAsset, giveUp)
  // A copy has no file of its own. It is noted all the same, so that what is deleted here stays deleted for every page.
  await work.each({ kind: 'asset', states: ['skipped'] }, noteCopy, () => ({
    message: 'It was not noted as a copy: if the file is deleted here, a later run can bring it back.',
  }))
  await work.each({ kind: 'page', states: ['applied'] }, mendLinks, () => LINKS_PENDING)
  await work.each({ kind: 'page', states: ['skipped'] }, async (item) => {
    await acknowledge(item)
    await addToUnchanged(item)
  }, () => ({ message: 'Its comments or earlier versions could not be added.' }))
  // Databases last: their rows are pages, and their cells may name files.
  await createBaseWork(run, deps, planner, principal).apply()
}
