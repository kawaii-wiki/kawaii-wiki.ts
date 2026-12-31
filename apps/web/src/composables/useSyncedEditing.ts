/**
 * What the editors of one page know about its synced blocks: the page's id, and
 * how many pages show each block, of those that this person can open. The view
 * that edits a page provides it; an editor elsewhere has none.
 */
import { inject, provide, ref, watch, type InjectionKey, type Ref } from 'vue'
import { Api } from '@/lib/api'
import { syncedImpactLine } from '@/lib/syncedImpact'
import type { MessageKey } from '@/lib/i18n'

export interface SyncedEditing {
  /** The id of the saved page, or '' before the first save. */
  readonly pageId: () => string
  readonly counts: Readonly<Ref<ReadonlyMap<string, number>>>
  /** A sentence to add to the question before these blocks go, or '' when no page that can be opened shows one. */
  warning(blocks: readonly string[], key: MessageKey): Promise<string>
  /** The person has agreed that this block goes, so that it is not asked about again. */
  accept(block: string): void
  readonly accepted: ReadonlySet<string>
}

export const syncedEditingKey: InjectionKey<SyncedEditing> = Symbol('synced-editing')

export const useSyncedEditing = (): SyncedEditing | null => inject(syncedEditingKey, null)

interface Edited {
  readonly path: () => string
  readonly pageId: () => string
  /** The text as it was loaded or last saved. */
  readonly saved: () => string
}

export const provideSyncedEditing = ({ path, pageId, saved }: Edited): SyncedEditing => {
  const counts = ref<ReadonlyMap<string, number>>(new Map())
  const accepted = new Set<string>()
  let run = 0
  watch([path, saved], async () => {
    const current = run += 1
    accepted.clear()
    if (!path() || !saved().includes('kw:synced')) {
      counts.value = new Map()
      return
    }
    const found = await Api.syncedBlocks.ofPage(path()).catch(() => null)
    if (found && current === run) counts.value = new Map(found.blocks.map((block) => [block.id, block.shownOn.length]))
  })
  const editing: SyncedEditing = {
    pageId,
    counts,
    accepted,
    accept: (block) => accepted.add(block),
    warning: (blocks, key) => syncedImpactLine([path()], key, { blocks }),
  }
  provide(syncedEditingKey, editing)
  return editing
}
