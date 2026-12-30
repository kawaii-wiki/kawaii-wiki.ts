import { EditorState } from '@codemirror/state'
import { EditorView } from '@codemirror/view'
import { mount } from '@vue/test-utils'
import { afterEach, describe, expect, test } from 'vitest'
import { defineComponent, h } from 'vue'
import { useCodeMirrorRichBlocks } from './useCodeMirrorEditor'

const SKETCH = '![Idea](/assets/1-idea.excalidraw.png "kw:excalidraw v=1")'
const DRAWN = '![Idea](/assets/2-drawn.excalidraw.png "kw:excalidraw v=1")'
const TWICE = `## Before\n\n${SKETCH}\n\n## After\n\n${SKETCH}\n`

/** Opens the dialog for the sketch on whose line the cursor stands. */
const edit = (source: string, cursor: number) => {
  const view = new EditorView({ state: EditorState.create({ doc: source }), parent: document.body })
  let rich!: ReturnType<typeof useCodeMirrorRichBlocks>
  mount(defineComponent({
    setup() {
      rich = useCodeMirrorRichBlocks(() => view, {
        insertSnippet: (text) => view.dispatch(view.state.replaceSelection(text)),
        replaceSelection: () => {},
      })
      return () => h('div')
    },
  }))
  view.dispatch({ selection: { anchor: cursor } })
  void rich.actions.value.find(({ id }) => id === 'excalidraw')!.run()
  const request = rich.request.value as { apply: (markdown: string) => void }
  return { view, save: () => request.apply(DRAWN) }
}

describe('a diagram that is changed from the source', () => {
  afterEach(() => { document.body.innerHTML = '' })

  test('is the one at the cursor, also when another says the same', () => {
    const { view, save } = edit(TWICE, TWICE.lastIndexOf(SKETCH) + 3)
    save()
    expect(view.state.doc.toString()).toBe(`## Before\n\n${SKETCH}\n\n## After\n\n${DRAWN}\n`)
  })

  test('is followed while others write around it', () => {
    const { view, save } = edit(TWICE, TWICE.indexOf(SKETCH) + 3)
    view.dispatch({ changes: { from: 0, insert: `${SKETCH}\n\n` } })
    save()
    expect(view.state.doc.toString()).toBe(`${SKETCH}\n\n## Before\n\n${DRAWN}\n\n## After\n\n${SKETCH}\n`)
  })

  test('replaces no other one when it was taken away meanwhile', () => {
    const from = TWICE.indexOf(SKETCH)
    const { view, save } = edit(TWICE, from + 3)
    view.dispatch({ changes: { from, to: from + SKETCH.length }, selection: { anchor: 0 } })
    save()
    expect(view.state.doc.toString()).toBe(`${DRAWN}\n## Before\n\n\n\n## After\n\n${SKETCH}\n`)
  })
})
