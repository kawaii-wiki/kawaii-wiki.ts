/** Between the blocks that comments are about and their elements on the screen. */
import { BLOCK_ID_ATTRIBUTE, isInterfaceText, plainTextOf, separatesWords, type TextRange } from '@kawaii-wiki/core'
import type { CommentPlace } from './api'

const CONTEXT_LENGTH = 60

interface TextPiece {
  readonly node: Text
  /** Where its first character stands in `raw`. */
  readonly start: number
}

export interface BlockText {
  /** Written like the text of the same block on the server. */
  readonly text: string
  /** The text in the elements as it is. */
  readonly raw: string
  /** Where each character of `text` stands in `raw`. */
  readonly origins: readonly number[]
  readonly pieces: readonly TextPiece[]
}

export const blockElements = (root: ParentNode): HTMLElement[] =>
  [...root.querySelectorAll<HTMLElement>(`[${BLOCK_ID_ATTRIBUTE}]`)]

export const blockIdOf = (element: Element): string => element.getAttribute(BLOCK_ID_ATTRIBUTE) ?? ''

export const blockElement = (root: ParentNode, id: string): HTMLElement | null =>
  blockElements(root).find((element) => blockIdOf(element) === id) ?? null

/**
 * A Base in the text draws its rows here, and a synced block the text of another page.
 * Each reader sees others of them, so they are not the text of the page.
 */
const LIVE_CONTENT = ['data-wiki-base', 'data-kw-synced-page']

export const readBlockText = (block: Element): BlockText => {
  let raw = ''
  const pieces: TextPiece[] = []
  const read = (parent: Element): void => {
    if (LIVE_CONTENT.some((name) => parent.hasAttribute(name))) return
    for (const node of parent.childNodes) {
      if (node.nodeType === Node.TEXT_NODE) {
        pieces.push({ node: node as Text, start: raw.length })
        raw += (node as Text).data
      } else if (node instanceof Element) {
        const name = node.localName
        const parted = separatesWords(name)
        if (parted) raw += '\n'
        // A list in a list item has blocks of its own.
        if (!node.hasAttribute(BLOCK_ID_ATTRIBUTE) && !isInterfaceText(name, node.getAttribute('class') ?? '')) read(node)
        if (parted) raw += '\n'
      }
    }
  }
  read(block)
  return { ...plainTextOf(raw), raw, pieces }
}

const pieceAt = (pieces: readonly TextPiece[], raw: number): TextPiece | undefined =>
  pieces.findLast(({ start, node }) => start <= raw && raw < start + node.data.length)

/** The range of these characters of `raw`, or null when they are not on the screen as text. */
export const rawRange = ({ pieces }: BlockText, { start, end }: TextRange): Range | null => {
  const [from, to] = [pieceAt(pieces, start), pieceAt(pieces, end - 1)]
  if (!from || !to || end <= start) return null
  const range = document.createRange()
  range.setStart(from.node, start - from.start)
  range.setEnd(to.node, end - to.start)
  return range
}

/** The range of these characters of the block's text. */
export const domRange = (block: BlockText, { start, end }: TextRange): Range | null => {
  const [first, last] = [block.origins[start], block.origins[end - 1]]
  return first === undefined || last === undefined || end <= start ? null : rawRange(block, { start: first, end: last + 1 })
}

/** The part of `raw` that is selected. */
export const selectedRaw = ({ pieces }: BlockText, selected: Range): TextRange | null => {
  let [first, last] = [Infinity, -1]
  for (const { node, start } of pieces) {
    if (!selected.intersectsNode(node)) continue
    const from = node === selected.startContainer ? selected.startOffset : 0
    const to = node === selected.endContainer ? selected.endOffset : node.data.length
    if (to <= from) continue
    first = Math.min(first, start + from)
    last = Math.max(last, start + to)
  }
  return last < 0 ? null : { start: first, end: last }
}

/** The part of the block's text that is selected. */
const selectedText = (block: BlockText, selected: Range): TextRange | null => {
  const raw = selectedRaw(block, selected)
  if (!raw) return null
  const letters = block.origins.slice(0, -1)
  const start = letters.findIndex((origin) => origin >= raw.start)
  const end = letters.findLastIndex((origin) => origin < raw.end) + 1
  return start >= 0 && end > start ? { start, end } : null
}

/** The selected words of a block with what stands around them, or null when none are selected. */
export const selectedWords = (block: BlockText, selected: Range): Required<Omit<CommentPlace, 'blockId'>> | null => {
  const range = selectedText(block, selected)
  const exact = range ? block.text.slice(range.start, range.end).trim() : ''
  if (!range || !exact) return null
  const start = block.text.indexOf(exact, range.start)
  const end = start + exact.length
  return {
    exact,
    prefix: block.text.slice(Math.max(0, start - CONTEXT_LENGTH), start),
    suffix: block.text.slice(end, end + CONTEXT_LENGTH),
  }
}

/** A comment is about words in one block. Of a longer selection, that is the first one. */
export const selectedPlace = (root: HTMLElement, selected: Range): CommentPlace | null => {
  if (selected.collapsed || !root.contains(selected.commonAncestorContainer)) return null
  for (const element of blockElements(root)) {
    const words = selected.intersectsNode(element) ? selectedWords(readBlockText(element), selected) : null
    if (words) return { blockId: blockIdOf(element), ...words }
  }
  return null
}
