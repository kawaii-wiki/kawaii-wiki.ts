/**
 * What the Markdown editors do with synced blocks. Each change is as small as it
 * can be, so that it goes well together with what others type at the same time.
 */
import {
  extractSyncedContent,
  syncedSourceMarkdown,
  writeOutSynced,
  type SyncedSourceBlock,
  type SyncedUse,
} from '@kawaii-wiki/core'

export interface TextChange {
  readonly from: number
  readonly to: number
  readonly insert: string
}

/** The one stretch in which two texts differ. */
export const changeBetween = (before: string, after: string): TextChange => {
  let from = 0
  const most = Math.min(before.length, after.length)
  while (from < most && before[from] === after[from]) from += 1
  let same = 0
  while (same < most - from && before[before.length - 1 - same] === after[after.length - 1 - same]) same += 1
  return { from, to: before.length - same, insert: after.slice(from, after.length - same) }
}

const lineNumberAt = (text: string, position: number): number => text.slice(0, position).split('\n').length - 1
const isBlank = (line: string | undefined): boolean => !line?.trim()
const within = ([start, end]: readonly [number, number], line: number): boolean => line >= start && line < end

/** Whether this text is one reference and nothing else, as copied from its source page. */
export const isReferenceText = (text: string): boolean => {
  const { uses } = extractSyncedContent(text)
  return uses.length === 1 && uses[0]!.lines[0] === 0 && uses[0]!.lines[1] === text.split('\n').length
}

/** What the cursor stands in: a reference to a block, or a block that this page offers. */
export type SyncedHere =
  | { readonly kind: 'reference'; readonly use: SyncedUse }
  | { readonly kind: 'source'; readonly block: SyncedSourceBlock }

export const syncedAt = (doc: string, position: number): SyncedHere | null => {
  const line = lineNumberAt(doc, position)
  const { blocks, uses } = extractSyncedContent(doc)
  const use = uses.find((found) => within(found.lines, line))
  if (use) return { kind: 'reference', use }
  const block = blocks.find((found) => within(found.lines, line))
  return block ? { kind: 'source', block } : null
}

/**
 * The selected lines, or the paragraph of the cursor, as a block that other
 * pages can show. Null where that cannot be: inside another such block, or
 * where the lines are only part of a fence or a table.
 */
export const offerBlock = (doc: string, from: number, to: number, fallback: string, id: string): TextChange | null => {
  const lines = doc.split('\n')
  let start = lineNumberAt(doc, from)
  // A selection that ends at the start of a line does not take that line along.
  let end = lineNumberAt(doc, to > from && doc[to - 1] === '\n' ? to - 1 : to) + 1
  if (from === to && !isBlank(lines[start])) {
    while (start > 0 && !isBlank(lines[start - 1])) start -= 1
    while (end < lines.length && !isBlank(lines[end])) end += 1
  }
  const text = lines.slice(start, end).join('\n').trimEnd().replace(/^\s*\n/, '') || fallback
  if (extractSyncedContent(doc).blocks.some((block) => start < block.lines[1] && end > block.lines[0])) return null
  const block = syncedSourceMarkdown(id, text)
  const before = lines.slice(0, start)
  const after = lines.slice(end)
  if (before.length && !isBlank(before.at(-1))) before.push('')
  if (after.length && !isBlank(after[0])) after.unshift('')
  const next = [...before, block, ...after].join('\n')
  // Only when the text still reads as before, with these lines as the block.
  const found = extractSyncedContent(next).blocks.find((candidate) => candidate.id === id)
  return found?.markdown === text.replace(/\r/g, '') ? changeBetween(doc, next) : null
}

/** The block is no longer offered. Its text stays where it is. */
export const withdrawBlock = (doc: string, block: SyncedSourceBlock): TextChange => {
  const lines = doc.split('\n')
  const [open, close] = [block.lines[0], block.lines[1] - 1]
  const drop = new Set([open, close])
  // Of the two blank lines around a comment, one is enough.
  if (isBlank(lines[open + 1]) && (open === 0 || isBlank(lines[open - 1]))) drop.add(open + 1)
  if (isBlank(lines[close - 1]) && (close === lines.length - 1 || isBlank(lines[close + 1]))) drop.add(close - 1)
  return changeBetween(doc, lines.filter((_, index) => !drop.has(index)).join('\n'))
}

/** This one reference replaced by the text of its block. */
export const writeOutHere = (doc: string, use: SyncedUse, markdown: string): TextChange =>
  changeBetween(doc, writeOutSynced(doc, (found) => found.lines[0] === use.lines[0] ? markdown : null))
