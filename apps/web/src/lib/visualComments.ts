/** Finds the places of comments in the visual editor, whose elements carry no block ids. */
import { findWords, listBlocks, type ContentBlock } from '@kawaii-wiki/core'
import type { CommentPlace } from './api'
import { domRange, rawRange, readBlockText, selectedRaw, selectedWords, type BlockText } from './blockDom'
import type { CommentMark, EditorCommentMarks } from './editorComments'
import { defaultMarkdownFeatureSettings, rendererForMarkdownFeatures, type MarkdownFeatureSettings } from './markdownEnhance'
import { markSpan, placeInSource, sourceTextOf } from './sourceText'
import { editableDomToMarkdown } from './visualMarkdown'

const PARTS = '[data-md-block], h1, h2, h3, h4, h5, h6, li, p, table, pre, blockquote'

const blocksIn = (markdown: string, features: MarkdownFeatureSettings): ContentBlock[] =>
  listBlocks(rendererForMarkdownFeatures(features, true).renderMarkdown(markdown).html)

interface Part {
  readonly element: HTMLElement
  readonly text: BlockText
  /** The blocks in a part that the editor shows as Markdown, such as a list in a list. */
  readonly source: readonly ContentBlock[] | null
  /** What it is on the page. */
  readonly blocks: readonly (ContentBlock | undefined)[]
}

/** What the page says at this part, in the order of the page. */
const wordsOf = (element: HTMLElement, text: BlockText, source: readonly ContentBlock[] | null, features: MarkdownFeatureSettings): string[] => {
  if (source) return source.map((block) => block.text)
  // What a reference shows is the text of another page, which has its own comments.
  if (element.dataset.mdBlock === 'synced') return []
  if (element.dataset.mdBlock === 'callout' || element.dataset.mdBlock === 'embed') {
    const holder = document.createElement('div')
    holder.append(element.cloneNode(true))
    return blocksIn(editableDomToMarkdown(holder), features).map((block) => block.text)
  }
  const words = text.text || element.querySelector('img')?.alt.trim()
  return words ? [words] : []
}

/** Of blocks that say the same, the first part is the first block, the second part the second, and so on. */
const partsOf = (root: HTMLElement, blocks: readonly ContentBlock[], features: MarkdownFeatureSettings): Part[] => {
  const waiting = new Map<string, ContentBlock[]>()
  for (const block of blocks) waiting.set(block.text, [...waiting.get(block.text) ?? [], block])
  return [...root.querySelectorAll<HTMLElement>(PARTS)]
    .filter((element) => element.parentElement?.closest(PARTS) === (root.closest(PARTS) ?? null))
    .map((element) => {
      const text = readBlockText(element)
      const source = element.dataset.mdBlock === 'raw' ? blocksIn(text.raw, features) : null
      return { element, text, source, blocks: wordsOf(element, text, source, features).map((words) => waiting.get(words)?.shift()) }
    })
}

const rangeIn = ({ text, source, blocks }: Part, mark: CommentMark): Range | null => {
  const index = blocks.findIndex((block) => block?.id === mark.block.id)
  if (index < 0) return null
  if (source) {
    const span = markSpan(sourceTextOf(text.raw), { ...mark, block: source[index]! }, source)
    return span && rawRange(text, { start: span.from, end: span.to })
  }
  const found = mark.exact ? findWords(text.text, mark)?.range : null
  return domRange(text, found ?? { start: 0, end: text.text.length })
}

/** Where these comments are in the editor, without those that are not found there. */
export const markRanges = (
  root: HTMLElement,
  marks: readonly CommentMark[],
  blocks: readonly ContentBlock[],
  features: MarkdownFeatureSettings = defaultMarkdownFeatureSettings,
): Range[] => {
  if (!marks.length) return []
  const parts = partsOf(root, blocks, features)
  return marks.flatMap((mark) => {
    for (const part of parts) {
      const range = rangeIn(part, mark)
      if (range) return [range]
    }
    return []
  })
}

const placeIn = ({ text, source, blocks }: Part, selected: Range): CommentPlace | null => {
  if (!source) {
    const words = selected.collapsed ? null : selectedWords(text, selected)
    if (words) return { blockId: blocks[0]?.id ?? '', ...words }
    return blocks[0] && selected.collapsed ? { blockId: blocks[0].id } : null
  }
  const caret = text.pieces.find(({ node }) => node === selected.startContainer)
  const raw = selected.collapsed ? null : selectedRaw(text, selected)
  if (!raw && !selected.collapsed) return null
  const from = raw?.start ?? (caret ? caret.start + selected.startOffset : 0)
  const place = placeInSource(sourceTextOf(text.raw), { from, to: raw?.end ?? from }, source)
  const block = place && blocks[source.findIndex(({ id }) => id === place.blockId)]
  return place && (block || place.exact) ? { ...place, blockId: block?.id ?? '' } : null
}

export const placeInEditor = (
  root: HTMLElement,
  { blocks }: EditorCommentMarks,
  features: MarkdownFeatureSettings = defaultMarkdownFeatureSettings,
): CommentPlace | null => {
  const selection = document.getSelection()
  const range = selection?.rangeCount ? selection.getRangeAt(0) : null
  if (!range || !root.contains(range.commonAncestorContainer)) return null
  const touched = partsOf(root, blocks, features).filter(({ element }) => range.intersectsNode(element))
  for (const part of touched) {
    const place = placeIn(part, range)
    if (place) return place
  }
  return null
}
