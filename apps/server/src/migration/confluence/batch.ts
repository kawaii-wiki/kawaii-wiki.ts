/** Groups what an adapter reads into batches that are not too large to lose when the server stops. */
import type { MigrationBatch, MigrationItem } from '../adapter.ts'

const BATCH_ITEMS = 40
const BATCH_PAGES = 10
const BATCH_BYTES = 4 * 1024 * 1024

export interface Entry {
  /** The page with its files, or one other thing. */
  items(): MigrationItem[]
  /** Size of its text. */
  readonly size: number
  /** Where reading goes on after it. */
  readonly cursor: string
}

export async function* inBatches(entries: AsyncIterable<Entry>, signal: AbortSignal): AsyncGenerator<MigrationBatch> {
  let items: MigrationItem[] = []
  let pages = 0
  let bytes = 0
  let cursor = ''
  for await (const entry of entries) {
    signal.throwIfAborted()
    const added = entry.items()
    // A page stays with its files, so a batch ends before it would grow past what is comfortable.
    if (items.length && items.length + added.length > 200) {
      yield { items, cursor }
      items = []
      pages = 0
      bytes = 0
    }
    items.push(...added)
    pages += 1
    bytes += entry.size
    cursor = entry.cursor
    if (items.length >= BATCH_ITEMS || pages >= BATCH_PAGES || bytes >= BATCH_BYTES) {
      yield { items, cursor }
      items = []
      pages = 0
      bytes = 0
    }
  }
  if (items.length) yield { items, cursor }
}
