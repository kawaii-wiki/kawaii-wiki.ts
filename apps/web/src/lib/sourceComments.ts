/** Shows in Markdown source which lines and words have comments. */
import { RangeSet, StateEffect, StateField, type EditorState, type Extension, type Text } from '@codemirror/state'
import { Decoration, EditorView, gutter, GutterMarker, type DecorationSet } from '@codemirror/view'
import type { CommentPlace } from './api'
import type { CommentMark, EditorCommentMarks } from './editorComments'
import { t } from './i18n'
import { markSpan, placeInSource } from './sourceText'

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

export const selectedText = (view: EditorView | null): { from: number; text: string } | null => {
  const range = view?.state.selection.main
  return view && range && !range.empty ? { from: range.from, text: view.state.sliceDoc(range.from, range.to) } : null
}

export const placeAtCursor = (state: EditorState, { blocks }: EditorCommentMarks): CommentPlace | null =>
  placeInSource(state.doc, state.selection.main, blocks)
