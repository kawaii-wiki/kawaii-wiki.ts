/** Between the words on a page and the Markdown they are written in. */
import { findWords, plainTextOf, type ContentBlock } from '@kawaii-wiki/core'
import type { CommentPlace } from './api'
import type { CommentMark } from './editorComments'

const CONTEXT_LENGTH = 60

export interface Span {
  readonly from: number
  readonly to: number
}

/** The part of CodeMirror's `Text` that is needed here. Lines count from 1. */
export interface SourceText {
  readonly lines: number
  readonly length: number
  line(number: number): Span & { readonly number: number }
  lineAt(position: number): Span & { readonly number: number }
  sliceString(from: number, to?: number): string
}

export const sourceTextOf = (source: string): SourceText => {
  const starts = [0, ...[...source.matchAll(/\n/g)].map(({ index }) => index + 1)]
  const line = (number: number) => ({ number, from: starts[number - 1]!, to: (starts[number] ?? source.length + 1) - 1 })
  return {
    lines: starts.length,
    length: source.length,
    line,
    lineAt: (position) => line(starts.findLastIndex((start) => start <= position) + 1),
    sliceString: (from, to) => source.slice(from, to),
  }
}

/** From the first line of a block to where the next one begins. */
const blockSpan = (doc: SourceText, block: ContentBlock, blocks: readonly ContentBlock[]): Span | null => {
  if (block.line === null || block.line >= doc.lines) return null
  const next = blocks.find(({ line }) => line !== null && line > block.line!)?.line ?? doc.lines
  return { from: doc.line(block.line + 1).from, to: doc.line(Math.min(next, doc.lines)).to }
}

interface Letters {
  readonly text: string
  /** Where each character stands in the original. */
  readonly origins: readonly number[]
}

/** Emphasis, code and links, which are in the source but not on the page. */
const MARKUP = /\]\([^()\s]*\)|[*_~`[\]\\]/g
const withoutMarkup = (original: string): Letters => {
  let text = ''
  const origins: number[] = []
  let from = 0
  const keep = (to: number): void => {
    text += original.slice(from, to)
    for (let index = from; index < to; index += 1) origins.push(index)
  }
  for (const match of original.matchAll(MARKUP)) {
    keep(match.index)
    from = match.index + match[0].length
  }
  keep(original.length)
  return { text, origins }
}

/** The text in single spaces and without markup. */
const lettersOf = (source: string): Letters => {
  const plain = plainTextOf(source)
  const { text, origins } = withoutMarkup(plain.text)
  return { text, origins: origins.map((origin) => plain.origins[origin]!) }
}

type Words = Pick<CommentMark, 'exact' | 'prefix' | 'suffix'>

/** Finds words that were read on the page in the source, and the other way round. */
const findLetters = ({ text, origins }: Letters, words: Words): Span | null => {
  const [exact, prefix, suffix] = [words.exact, words.prefix, words.suffix].map((part) => withoutMarkup(part).text)
  const range = exact ? findWords(text, { exact, prefix: prefix!, suffix: suffix! })?.range : null
  return range ? { from: origins[range.start]!, to: origins[range.end - 1]! + 1 } : null
}

/** The words in the source, or the first line of the block when they are not found there. */
export const markSpan = (doc: SourceText, mark: Omit<CommentMark, 'threadId'>, blocks: readonly ContentBlock[]): Span | null => {
  const span = blockSpan(doc, mark.block, blocks)
  if (!span) return null
  const found = findLetters(lettersOf(doc.sliceString(span.from, span.to)), mark)
  return found
    ? { from: span.from + found.from, to: span.from + found.to }
    : { from: span.from, to: doc.lineAt(span.from).to }
}

/** The selected words as they read on the page. Words that appear again in their block are told apart by all that is around them. */
export const placeInSource = (doc: SourceText, { from, to }: Span, blocks: readonly ContentBlock[]): CommentPlace | null => {
  const line = doc.lineAt(from).number - 1
  const block = blocks.filter((candidate) => candidate.line !== null && candidate.line <= line).at(-1)
  const span = block && blockSpan(doc, block, blocks)
  if (!span) return null
  // Spaces beside the selection part words, so they are part of what is around it.
  const [before, exact, after] = [[span.from, from], [from, Math.min(to, span.to)], [to, span.to]]
    .map(([start, end]) => doc.sliceString(start!, Math.max(start!, end!)).replace(/\s+/g, ' '))
  const words = { exact: exact!.trim(), prefix: before! + (/^\s/.test(exact!) ? ' ' : ''), suffix: (/\s$/.test(exact!) ? ' ' : '') + after! }
  const selected = findLetters(withoutMarkup(block.text), words)
  if (!selected) return { blockId: block.id }
  return {
    blockId: block.id,
    exact: block.text.slice(selected.from, selected.to),
    prefix: block.text.slice(Math.max(0, selected.from - CONTEXT_LENGTH), selected.from),
    suffix: block.text.slice(selected.to, selected.to + CONTEXT_LENGTH),
  }
}
