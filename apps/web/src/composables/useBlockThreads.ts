import { computed, type ComputedRef, type Ref } from 'vue'
import { findAnchor, findWords, type ContentBlock } from '@kawaii-wiki/core'
import type { CommentPlace } from '@/lib/api'
import { blockElement, domRange, readBlockText } from '@/lib/blockDom'
import { isPlaced, type Thread } from '@/lib/commentThreads'

export interface BlockThreads {
  /** All threads by the id of the block they are on. */
  readonly byBlock: ComputedRef<ReadonlyMap<string, readonly Thread[]>>
  /** How many of them are open, for blocks that have open ones. */
  readonly counts: ComputedRef<ReadonlyMap<string, number>>
  blockOf(thread: Thread): string | null
}

/** Finds the threads on a text that may be a little newer or older than the one the server placed them on. */
export const useBlockThreads = (
  threads: Readonly<Ref<readonly Thread[]>>,
  blocks: Readonly<Ref<readonly ContentBlock[]>>,
): BlockThreads => {
  const placed = computed(() => {
    const ids = new Set(blocks.value.map(({ id }) => id))
    return new Map(threads.value.filter(isPlaced).flatMap((thread): Array<[string, string]> => {
      const anchor = thread.root.anchor!
      const id = ids.has(anchor.blockId) ? anchor.blockId : findAnchor(anchor, blocks.value)?.block.id
      return id ? [[thread.root.id, id]] : []
    }))
  })
  const blockOf = ({ root }: Thread): string | null => placed.value.get(root.id) ?? null
  const byBlock = computed(() => {
    const found = new Map<string, Thread[]>()
    for (const thread of threads.value) {
      const id = blockOf(thread)
      if (id) found.set(id, [...found.get(id) ?? [], thread])
    }
    return found
  })
  const counts = computed(() => new Map([...byBlock.value].flatMap(([id, all]): Array<[string, number]> => {
    const open = all.filter(({ root }) => !root.resolvedAt).length
    return open ? [[id, open]] : []
  })))
  return { byBlock, counts, blockOf }
}

/** The words of these places on the screen. */
export const placeRanges = (content: ParentNode, places: readonly CommentPlace[]): Range[] =>
  places.flatMap(({ blockId, exact, prefix = '', suffix = '' }) => {
    const element = exact ? blockElement(content, blockId) : null
    if (!element || !exact) return []
    const block = readBlockText(element)
    const words = findWords(block.text, { exact, prefix, suffix })
    return (words && domRange(block, words.range)) ?? []
  })
