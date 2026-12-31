/** The numbers of a job, and what they mean for it as a whole. */
import type { MigrationItemCount, MigrationItemKind, MigrationOutcome } from '../repositories/migrations.ts'

export interface MigrationTotals {
  /** In the source. */
  readonly total: number
  /** New here. Before the job is applied: would be new. The same holds for the other numbers. */
  readonly created: number
  readonly updated: number
  /** As it was imported before. */
  readonly unchanged: number
  /** Left alone because the wiki has something else there. */
  readonly conflicts: number
  /** Left out by a person, or held back because only some people may see it in the source. */
  readonly leftOut: number
  readonly failed: number
  /** Not decided or not written yet. */
  readonly open: number
  readonly withdrawn: number
  /** Left in the wiki by a rollback. */
  readonly kept: number
  /** Came, but not in full. */
  readonly lossy: number
  readonly bytes: number
}

export interface MigrationSummary {
  readonly pages: MigrationTotals
  readonly assets: MigrationTotals
  /** Databases that become Bases. */
  readonly bases: MigrationTotals
  /** Things that this wiki has no place for. */
  readonly unsupported: number
}

const CONFLICTS = new Set(['changed-here', 'path-taken', 'path-in-trash', 'target-deleted', 'kept-by-review'])
// `page-left`: a file of a page that is kept as it is stays out on purpose.
const LEFT_OUT = new Set(['restricted', 'excluded', 'page-left', 'restricted-space-open', 'restricted-target-open', 'base-page-missing', 'base-already-here'])
const PLACED = new Set(['applied', 'written', 'staged', 'writing'])

/** What happened to an item, or would happen to it. */
export type MigrationResult = Exclude<keyof MigrationTotals, 'total' | 'bytes' | 'lossy'>

export const resultOf = ({ state, action, reason }: Pick<MigrationItemCount, 'state' | 'action' | 'reason'>): MigrationResult => {
  if (state === 'withdrawn' || state === 'kept' || state === 'failed') return state
  if (action === 'none') {
    // A second copy of a file is not needed: links lead to the first one.
    if (reason === 'unchanged' || reason === 'duplicate' || reason === 'already-here') return 'unchanged'
    if (CONFLICTS.has(reason ?? '')) return 'conflicts'
    return LEFT_OUT.has(reason ?? '') ? 'leftOut' : 'failed'
  }
  if (state === 'withdrawing') return 'open'
  return action === 'create' ? 'created' : 'updated'
}

const totalsOf = (counts: readonly MigrationItemCount[], kind: MigrationItemKind): MigrationTotals => {
  const totals = {
    total: 0, created: 0, updated: 0, unchanged: 0, conflicts: 0, leftOut: 0, failed: 0, open: 0, withdrawn: 0, kept: 0, lossy: 0, bytes: 0,
  }
  for (const count of counts) {
    if (count.kind !== kind) continue
    totals.total += count.items
    totals.bytes += count.bytes
    totals[resultOf(count)] += count.items
    if (count.fidelity !== 'exact' && PLACED.has(count.state)) totals.lossy += count.items
  }
  return totals
}

export const summarize = (counts: readonly MigrationItemCount[]): MigrationSummary => ({
  pages: totalsOf(counts, 'page'),
  assets: totalsOf(counts, 'asset'),
  bases: totalsOf(counts, 'base'),
  unsupported: counts.filter(({ kind }) => kind === 'other').reduce((sum, { items }) => sum + items, 0),
})

/** `partial`: something did not come. `lossy`: everything came, but not everything in it. */
export const outcomeOf = ({ pages, assets, bases, unsupported }: MigrationSummary): MigrationOutcome => {
  const all = [pages, assets, bases]
  if (all.some(({ conflicts, leftOut, failed, open }) => conflicts + leftOut + failed + open > 0)) return 'partial'
  return unsupported > 0 || all.some(({ lossy }) => lossy > 0) ? 'lossy' : 'complete'
}

/** How many items a running phase still has to do, for the progress bar. */
export const remainingIn = (phase: 'apply' | 'rollback', counts: readonly MigrationItemCount[]): number => {
  const states = phase === 'apply' ? ['staged', 'writing', 'written'] : ['applied', 'staged', 'writing', 'written', 'withdrawing']
  return counts.filter(({ state }) => states.includes(state)).reduce((sum, { items }) => sum + items, 0)
}
