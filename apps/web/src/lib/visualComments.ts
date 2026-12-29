/** Finds the places of comments in the visual editor, whose elements carry no block ids. */
import { findWords, type ContentBlock } from '@kawaii-wiki/core'
import type { CommentPlace } from './api'
import { domRange, readBlockText, selectedWords } from './blockDom'
import type { CommentMark, EditorCommentMarks } from './editorComments'

const PARTS = 'h1, h2, h3, h4, h5, h6, li, p, table, pre'

/** From the innermost, so that a paragraph in a callout is found before what is around it. */
const partsOf = (root: HTMLElement): HTMLElement[] =>
  [...root.querySelectorAll<HTMLElement>(PARTS)].filter((element) => !element.querySelector(PARTS))

export const markRange = (root: HTMLElement, mark: CommentMark): Range | null => {
  const words = { exact: mark.exact || mark.block.text, prefix: mark.prefix, suffix: mark.suffix }
  const parts = partsOf(root).map(readBlockText)
  // Blocks that the editor keeps as source contain more than the one that is looked for.
  for (const part of [...parts.filter(({ text }) => text === mark.block.text), ...parts]) {
    const found = findWords(part.text, words)
    const range = found && domRange(part, found.range)
    if (range) return range
  }
  return null
}

export const placeInEditor = (root: HTMLElement, { blocks }: EditorCommentMarks): CommentPlace | null => {
  const selection = document.getSelection()
  const range = selection?.rangeCount ? selection.getRangeAt(0) : null
  if (!range || !root.contains(range.commonAncestorContainer)) return null
  const part = partsOf(root).find((element) => range.intersectsNode(element))
  if (!part) return null
  const text = readBlockText(part)
  const block: ContentBlock | undefined = blocks.find((candidate) => candidate.text === text.text)
  const words = range.collapsed ? null : selectedWords(text, range)
  if (words) return { blockId: block?.id ?? '', ...words }
  return block ? { blockId: block.id } : null
}
