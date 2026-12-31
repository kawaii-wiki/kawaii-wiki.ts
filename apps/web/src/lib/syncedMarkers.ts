/** What the Markdown editors show beside the blocks that a page offers: how many pages show each. */
import { RangeSetBuilder, StateEffect, StateField, type Extension, type Text } from '@codemirror/state'
import { Decoration, EditorView, WidgetType, type DecorationSet } from '@codemirror/view'

type Counts = ReadonlyMap<string, number>

export const setShownCounts = StateEffect.define<Counts>()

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
