/**
 * What the Markdown editors show and keep around the blocks that a page offers:
 * how many pages show each, and in a shared session, whose text is saved as it
 * is typed, a question before a change of one's own takes a shown block away.
 */
import { Annotation, EditorState, RangeSetBuilder, StateEffect, StateField, type Extension, type Text, type Transaction } from '@codemirror/state'
import { Decoration, EditorView, WidgetType, type DecorationSet } from '@codemirror/view'
import { offeredTexts } from './syncedImpact'

type Counts = ReadonlyMap<string, number>

export const setShownCounts = StateEffect.define<Counts>()
/** Marks a change that takes a shown block away and has been agreed to. */
export const agreedRemoval = Annotation.define<boolean>()

const OPENING = /^<!-- kw:synced v=1 id=([\w-]+) -->[ \t]*$/

class CountWidget extends WidgetType {
  constructor(private readonly text: string) {
    super()
  }

  override eq(other: CountWidget): boolean {
    return other.text === this.text
  }

  override toDOM(): HTMLElement {
    const element = document.createElement('span')
    element.className = 'kw-synced-count'
    element.textContent = this.text
    return element
  }
}

const marks = (doc: Text, counts: Counts, label: (count: number) => string): DecorationSet => {
  if (![...counts.values()].some(Boolean)) return Decoration.none
  const builder = new RangeSetBuilder<Decoration>()
  for (let number = 1; number <= doc.lines; number += 1) {
    const line = doc.line(number)
    const count = counts.get(OPENING.exec(line.text)?.[1] ?? '')
    if (count) builder.add(line.to, line.to, Decoration.widget({ widget: new CountWidget(label(count)), side: 1 }))
  }
  return builder.finish()
}

/** Says beside the first line of a block how many pages show it. */
export const shownCountMarks = (initial: () => Counts, label: (count: number) => string): Extension =>
  StateField.define<{ readonly counts: Counts; readonly marks: DecorationSet }>({
    create: (state) => ({ counts: initial(), marks: marks(state.doc, initial(), label) }),
    update(value, transaction) {
      let { counts } = value
      for (const effect of transaction.effects) if (effect.is(setShownCounts)) counts = effect.value
      if (counts === value.counts && !transaction.docChanged) return value
      return { counts, marks: marks(transaction.state.doc, counts, label) }
    },
    provide: (field) => EditorView.decorations.from(field, (value) => value.marks),
  })

interface Guard {
  readonly counts: () => Counts
  /** Whether a change was made here, and not by somebody else in the session. */
  readonly isOwn: (transaction: Transaction) => boolean
  /** The change is held back until this has asked about the blocks that it takes away. */
  readonly ask: (blocks: string[], transaction: Transaction) => void
}

export const guardShownBlocks = ({ counts, isOwn, ask }: Guard): Extension => {
  const read = new WeakMap<Text, ReadonlyMap<string, string>>()
  const textsIn = (doc: Text): ReadonlyMap<string, string> => {
    let texts = read.get(doc)
    if (!texts) read.set(doc, texts = offeredTexts(doc.toString()))
    return texts
  }
  return EditorState.transactionFilter.of((transaction) => {
    if (!transaction.docChanged || !isOwn(transaction) || transaction.annotation(agreedRemoval)) return transaction
    const shown = [...counts()].filter(([, count]) => count).map(([id]) => id)
    if (!shown.length) return transaction
    const before = textsIn(transaction.startState.doc)
    const after = textsIn(transaction.newDoc)
    const gone = shown.filter((id) => before.get(id) && !after.get(id))
    if (!gone.length) return transaction
    ask(gone, transaction)
    return []
  })
}
