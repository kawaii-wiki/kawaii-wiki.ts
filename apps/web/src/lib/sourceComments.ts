/** Shows in Markdown source which lines and words have comments. */
import { findWords, plainTextOf, type ContentBlock } from '@kawaii-wiki/core'
import { RangeSet, StateEffect, StateField, type EditorState, type Extension, type Text } from '@codemirror/state'
import { Decoration, EditorView, gutter, GutterMarker, type DecorationSet } from '@codemirror/view'
import type { CommentPlace } from './api'
import type { CommentMark, EditorCommentMarks } from './editorComments'
import { t } from './i18n'

const CONTEXT_LENGTH = 60

interface Span {
  readonly from: number
  readonly to: number
}

/** From the first line of a block to where the next one begins. */
const blockSpan = (doc: Text, block: ContentBlock, blocks: readonly ContentBlock[]): Span | null => {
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

/** Finds words that were read on the page in the source, and the other way round. */
const findLetters = (original: string, words: Pick<CommentMark, 'exact' | 'prefix' | 'suffix'>): Span | null => {
  const { text, origins } = withoutMarkup(original)
  const [exact, prefix, suffix] = [words.exact, words.prefix, words.suffix].map((part) => withoutMarkup(part).text)
  const range = exact ? findWords(text, { exact, prefix: prefix!, suffix: suffix! })?.range : null
  return range ? { from: origins[range.start]!, to: origins[range.end - 1]! + 1 } : null
}

/** The words in the source, or the first line of the block when they are not found there. */
export const markSpan = (doc: Text, mark: CommentMark, blocks: readonly ContentBlock[]): Span | null => {
  const span = blockSpan(doc, mark.block, blocks)
  if (!span) return null
  const { text, origins } = plainTextOf(doc.sliceString(span.from, span.to))
  const found = findLetters(text, mark)
  return found
    ? { from: span.from + origins[found.from]!, to: span.from + origins[found.to - 1]! + 1 }
    : { from: span.from, to: doc.lineAt(span.from).to }
}

class CountMarker extends GutterMarker {
  constructor(readonly threads: readonly string[]) { super() }
  override eq(other: CountMarker): boolean { return this.threads.join() === other.threads.join() }
  override toDOM(): Node {
    const element = document.createElement('span')
    element.className = 'cm-comment-count'
    element.textContent = String(this.threads.length)
    element.title = t('commentsOnBlock')
    return element
  }
}

interface ShownMarks {
  readonly words: DecorationSet
  readonly counts: RangeSet<CountMarker>
}

const setMarks = StateEffect.define<EditorCommentMarks>()
const wordDecoration = Decoration.mark({ class: 'cm-comment-words' })

const shownMarks = (doc: Text, { blocks, marks }: EditorCommentMarks): ShownMarks => {
  const spans = marks.flatMap((mark) => {
    const span = markSpan(doc, mark, blocks)
    return span ? [{ mark, ...span }] : []
  })
  const threadsAt = new Map<number, string[]>()
  for (const { mark, from } of spans) {
    const line = doc.lineAt(from).from
    threadsAt.set(line, [...threadsAt.get(line) ?? [], mark.threadId])
  }
  return {
    words: Decoration.set(spans.filter(({ from, to }) => to > from).map(({ from, to }) => wordDecoration.range(from, to)), true),
    counts: RangeSet.of([...threadsAt].map(([from, threads]) => new CountMarker(threads).range(from)), true),
  }
}

const marksField = StateField.define<ShownMarks>({
  create: () => ({ words: Decoration.none, counts: RangeSet.empty }),
  update(value, transaction) {
    const effect = transaction.effects.find((candidate) => candidate.is(setMarks))
    if (effect) return shownMarks(transaction.newDoc, effect.value as EditorCommentMarks)
    // Until the text is read again, the marks move along with it.
    return transaction.docChanged
      ? { words: value.words.map(transaction.changes), counts: value.counts.map(transaction.changes) }
      : value
  },
  provide: (field) => EditorView.decorations.from(field, ({ words }) => words),
})

const theme = EditorView.baseTheme({
  '.cm-comment-words': { textDecoration: 'underline 2px', textUnderlineOffset: '3px', backgroundColor: 'rgb(255 255 255 / 0.1)' },
  '.cm-comment-gutter': { width: '1.75em' },
  '.cm-comment-count': {
    display: 'inline-block', minWidth: '1.5em', borderRadius: '3px', border: '1px solid currentColor',
    textAlign: 'center', lineHeight: '1.3', cursor: 'pointer', color: '#e5e7eb',
  },
})

export const commentMarks = (open: (threadId: string) => void): Extension => [
  marksField,
  gutter({
    class: 'cm-comment-gutter',
    markers: (view) => view.state.field(marksField).counts,
    domEventHandlers: {
      mousedown(view, line) {
        let threadId: string | undefined
        view.state.field(marksField).counts.between(line.from, line.from, (_from, _to, marker) => { threadId = marker.threads[0] })
        if (threadId) open(threadId)
        return Boolean(threadId)
      },
    },
  }),
  theme,
]

export const showMarks = (view: EditorView | null, marks: EditorCommentMarks): void => {
  view?.dispatch({ effects: setMarks.of(marks) })
}

export const scrollToMark = (view: EditorView | null, mark: CommentMark, { blocks }: EditorCommentMarks): void => {
  const span = view && markSpan(view.state.doc, mark, blocks)
  if (!view || !span) return
  view.dispatch({ selection: { anchor: span.from }, effects: EditorView.scrollIntoView(span.from, { y: 'center' }) })
  view.focus()
}

export const placeAtCursor = (state: EditorState, { blocks }: EditorCommentMarks): CommentPlace | null => {
  const { from, to } = state.selection.main
  const line = state.doc.lineAt(from).number - 1
  const block = blocks.filter((candidate) => candidate.line !== null && candidate.line <= line).at(-1)
  if (!block) return null
  const selected = findLetters(block.text, { exact: plainTextOf(state.sliceDoc(from, to)).text, prefix: '', suffix: '' })
  if (!selected) return { blockId: block.id }
  return {
    blockId: block.id,
    exact: block.text.slice(selected.from, selected.to),
    prefix: block.text.slice(Math.max(0, selected.from - CONTEXT_LENGTH), selected.from),
    suffix: block.text.slice(selected.to, selected.to + CONTEXT_LENGTH),
  }
}
