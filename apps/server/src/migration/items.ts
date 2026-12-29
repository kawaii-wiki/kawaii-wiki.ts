/** What applying and rolling back have in common: one item after the other, each with a note of what is being done. */
import type {
  ContentOriginRecord,
  ContentOriginRepository,
  MigrationItemChanges,
  MigrationItemKind,
  MigrationItemRecord,
  MigrationItemState,
  MigrationRepository,
} from '../repositories/migrations.ts'
import { sha256Hex, type MigrationFiles } from './files.ts'
import type { JobRun } from './run.ts'
import { metadataOf, originIdOf } from './staged.ts'
import type { MigrationTarget } from './target.ts'

/** Attempts at one item before the job goes on without it. */
const ITEM_ATTEMPTS = 3
const BATCH = 50

export interface ItemDeps {
  readonly jobs: MigrationRepository
  readonly origins: ContentOriginRepository
  readonly files: MigrationFiles
  readonly target: MigrationTarget
}

export interface ItemWork {
  /**
   * Works on all items of these states in the order of the source. When an item
   * makes the job fail again and again, `giveUp` marks it and the job goes on.
   */
  each(
    kind: MigrationItemKind,
    states: readonly MigrationItemState[],
    work: (item: MigrationItemRecord) => Promise<void>,
    giveUp: (item: MigrationItemRecord) => MigrationItemChanges,
  ): Promise<void>
  change(item: MigrationItemRecord, changes: MigrationItemChanges): Promise<MigrationItemRecord>
  originOf(item: MigrationItemRecord): Promise<ContentOriginRecord | null>
  /** `targetVersion` is how the page is right after the import. */
  saveOrigin(item: MigrationItemRecord, kind: 'page' | 'asset', targetVersion: number, appliedHash: string): Promise<void>
  removeOrigin(item: MigrationItemRecord): Promise<void>
  /** The same for every attempt, so that a webhook gets the event once. */
  eventId(item: MigrationItemRecord, phase: 'apply' | 'rollback'): string
}

export const createItemWork = (run: JobRun, { jobs, origins }: ItemDeps): ItemWork => {
  const source = run.job.source ?? ''
  const change = async (item: MigrationItemRecord, changes: MigrationItemChanges): Promise<MigrationItemRecord> => {
    await run.changeItem(item.id, changes)
    return { ...item, ...changes }
  }
  const patiently = async (item: MigrationItemRecord, work: () => Promise<void>, giveUp: () => MigrationItemChanges): Promise<void> => {
    try {
      await work()
    } catch (error) {
      if (run.signal.aborted || run.attempts() < ITEM_ATTEMPTS) throw error
      await run.log('error', 'item-failed', `${item.externalId}: ${error instanceof Error ? error.message.slice(0, 300) : 'unknown error'}`)
      await change(item, giveUp())
    }
    if (run.attempts() > 0) await run.advance({})
  }
  return {
    change,
    async each(kind, states, work, giveUp) {
      for (let after = -1; ;) {
        const items = await jobs.listItems(run.job.id, { kind, states }, { after, limit: BATCH })
        for (const { id, position } of items) {
          await run.pause()
          const item = await jobs.findItem(id)
          if (item) {
            await patiently(item, () => work(item), () => giveUp(item))
          }
          after = position
        }
        if (!items.length) return
      }
    },
    originOf: async (item) => (await origins.find([originIdOf(source, item.externalId)]))[0] ?? null,
    saveOrigin: (item, kind, targetVersion, appliedHash) => origins.save({
      id: originIdOf(source, item.externalId),
      source,
      externalId: item.externalId,
      kind,
      targetId: item.targetId,
      targetVersion,
      sourceHash: item.sourceHash,
      appliedHash,
      url: item.url,
      metadata: JSON.stringify(metadataOf(item.data)),
      jobId: run.job.id,
      importedAt: Date.now(),
    }),
    removeOrigin: (item) => origins.remove(originIdOf(source, item.externalId)),
    eventId: (item, phase) => `migration:${sha256Hex(`${item.id}:${phase}`)}`,
  }
}
