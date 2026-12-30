/**
 * Puts the restrictions of a job in place, before anything that they protect is
 * written, and notes them so that a rollback takes back what the job set and
 * nobody changed since. It only ever tightens what stands there.
 */
import { restrictionRecord } from '../repositories/page-restrictions.ts'
import type { MigrationItemRecord } from '../repositories/migrations.ts'
import { isTightEnough, sameRestrictions, tightened, type RestrictionChange, type RestrictionStep } from './access.ts'
import type { ItemDeps } from './items.ts'
import type { JobRun } from './run.ts'
import { parseJson, type StagedPage } from './staged.ts'

export interface RestrictionWork {
  /** Returns the item as it is noted now. */
  set(item: MigrationItemRecord, steps: readonly RestrictionStep[], actorId: string): Promise<MigrationItemRecord>
  /** To call when the pages and files of the job are taken back. What it cannot take back it leaves, and says why. */
  revert(item: MigrationItemRecord): Promise<void>
}

export const createRestrictionWork = (
  run: JobRun, { jobs, target, content }: Pick<ItemDeps, 'jobs' | 'target' | 'content'>,
): RestrictionWork => {
  /** Whether something that what the job set at the path of an item protects is still there. */
  const isProtecting = async (item: MigrationItemRecord, { path, records }: RestrictionChange): Promise<boolean> => {
    // The page stays.
    if (item.state === 'kept') return true
    // The version that the job wrote is in the history of the page now.
    if (item.action === 'update' && item.state === 'withdrawn' && item.reason === null && parseJson<StagedPage>(item.data).restricted) return true
    const scope = records.some((record) => record.scope === 'subtree') ? 'subtree' : 'page'
    // A page that the job only restricted, and did not write, is not in the way of its own restriction,
    // unless comments or versions that the job added are left on it.
    const untouched = item.state === 'skipped' ? item.targetId : undefined
    if (untouched && (await content.listByPage(untouched)).some(({ jobId }) => jobId === run.job.id)) return true
    return await target.isRestrictionInUse(path, scope, untouched)
  }

  return {
    async set(start, steps, actorId) {
      let item = start
      for (const { itemId, wanted } of steps) {
        const holder = itemId === item.id ? item : await jobs.findItem(itemId)
        if (!holder?.data) continue
        const staged = parseJson<StagedPage>(holder.data)
        const noted = staged.restrictionChange?.path === wanted.path ? staged.restrictionChange : undefined
        const standing = await target.restrictionsAt(wanted.path)
        const isSet = isTightEnough(standing, wanted)
        if (isSet && noted) continue
        const record = isSet ? null : restrictionRecord(tightened(standing, wanted), actorId, Date.now())
        const change: RestrictionChange = { path: wanted.path, records: record ? [record] : standing, previous: noted?.previous ?? standing }
        const data = JSON.stringify({ ...staged, restrictionChange: change })
        // Noted first: a restriction without this note could not be taken back.
        await run.changeItem(holder.id, { data })
        if (holder.id === item.id) item = { ...item, data }
        if (record) {
          await target.setRestrictions(wanted.path, [record])
          await run.log('info', 'restriction-set', `Restricted: ${wanted.path}`)
        }
      }
      return item
    },

    async revert(item) {
      const { restrictionChange: change, ...staged } = parseJson<StagedPage>(item.data)
      if (!change) return
      const { path, records, previous } = change
      const standing = await target.restrictionsAt(path)
      const forget = () => run.changeItem(item.id, { data: JSON.stringify(staged) })
      if (sameRestrictions(standing, previous)) return await forget()
      // A page that is deleted for good takes the restriction of its path along, with what stood there before.
      const isGone = !standing.length && item.action === 'create'
      if (!isGone && !sameRestrictions(standing, records)) {
        return await run.log('warning', 'restriction-changed', `The restriction was changed here, so it stays as it is: ${path}`)
      }
      if (await isProtecting(item, change)) {
        return await run.log('warning', 'restriction-kept', `The restriction stays, because what it protects is still there: ${path}`)
      }
      await target.setRestrictions(path, previous)
      await forget()
    },
  }
}
