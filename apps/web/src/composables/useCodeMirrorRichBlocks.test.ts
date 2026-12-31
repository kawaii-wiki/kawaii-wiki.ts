import { EditorState, StateEffect } from '@codemirror/state'
import { EditorView } from '@codemirror/view'
import { flushPromises, mount } from '@vue/test-utils'
import { afterEach, describe, expect, test, vi } from 'vitest'
import { defineComponent, h } from 'vue'
import { useCodeMirrorRichBlocks } from './useCodeMirrorEditor'
import { useDialogs } from './useDialogs'
import { useToast } from './useToast'
import { Api } from '@/lib/api'

const SKETCH = '![Idea](/assets/1-idea.excalidraw.png "kw:excalidraw v=1")'
const DRAWN = '![Idea](/assets/2-drawn.excalidraw.png "kw:excalidraw v=1")'
const TWICE = `## Before\n\n${SKETCH}\n\n## After\n\n${SKETCH}\n`

const views: EditorView[] = []
const editorWith = (source: string): EditorView => {
  const view = new EditorView({ state: EditorState.create({ doc: source }), parent: document.body })
  views.push(view)
  return view
}

// A view that stays alive measures later, when the page of the test is gone.
afterEach(() => {
  for (const view of views.splice(0)) view.destroy()
  document.body.innerHTML = ''
  vi.restoreAllMocks()
})

/** Opens the dialog for the sketch on whose line the cursor stands. */
const edit = (source: string, cursor: number) => {
  const view = editorWith(source)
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

describe('synced blocks from the source', () => {
  const open = (source: string, cursor: number) => {
    const view = editorWith(source)
    let rich!: ReturnType<typeof useCodeMirrorRichBlocks>
    mount(defineComponent({
      setup() {
        rich = useCodeMirrorRichBlocks(() => view, { insertSnippet: () => {}, replaceSelection: () => {} })
        return () => h('div')
      },
    }))
    view.dispatch({ effects: StateEffect.appendConfig.of(rich.syncedExtensions()) })
    view.dispatch({ selection: { anchor: cursor } })
    const offered = (): string[] => rich.actions.value.map(({ id }) => id).filter((id) => id.startsWith('synced'))
    return { view, offered, run: async (action: string) => { await rich.actions.value.find(({ id }) => id === action)!.run() } }
  }

  test('offers to end only what the cursor stands in, under the name of what that does', () => {
    const source = 'Before\n\n<!-- kw:synced v=1 id=abcd1234 -->\n\nShared\n\n<!-- /kw:synced -->\n\n```synced\npage: p\nblock: efgh5678\n```\n'
    const { view, offered } = open(source, 2)
    expect(offered()).toEqual(['synced', 'synced-insert'])
    view.dispatch({ selection: { anchor: source.indexOf('Shared') } })
    expect(offered()).toEqual(['synced', 'synced-insert', 'synced-stop'])
    view.dispatch({ selection: { anchor: source.indexOf('page: p') } })
    expect(offered()).toEqual(['synced', 'synced-insert', 'synced-write-out'])
  })

  test('offers the paragraph at the cursor to other pages', async () => {
    const { view, run } = open('One\n\nTwo\n', 6)
    await run('synced')
    expect(view.state.doc.toString()).toMatch(/^One\n\n<!-- kw:synced v=1 id=[A-Za-z0-9_-]+ -->\n\nTwo\n\n<!-- \/kw:synced -->\n$/)
  })

  test('says so when what is selected is part of a synced block already', async () => {
    const source = 'Before\n\n<!-- kw:synced v=1 id=abcd1234 -->\n\nShared\n\n<!-- /kw:synced -->\n'
    const { view, run } = open(source, source.indexOf('Shared'))
    const { messages } = useToast()
    await run('synced')
    expect(messages.value.at(-1)!.message).toBe('This is already a synced block.')
    view.dispatch({ selection: { anchor: 0, head: source.indexOf('Shared') } })
    await run('synced')
    expect(messages.value.at(-1)!.message).toContain('The selection cannot be made a synced block.')
    expect(view.state.doc.toString()).toBe(source)
  })

  test('writes out a reference only after it was confirmed', async () => {
    const source = '```synced\npage: 0b1f3c1a-2f3e-4f7b-9d1a-5a3f9c2b7e11\nblock: abcd1234\n```\n'
    vi.spyOn(Api.syncedBlocks, 'resolve').mockResolvedValue([{
      page: '0b1f3c1a-2f3e-4f7b-9d1a-5a3f9c2b7e11', block: 'abcd1234', state: 'shown', html: '', markdown: 'Written out', revision: 'r1',
      source: { path: 'docs/source', title: 'Source', canEdit: false },
    }])
    const { active, settle } = useDialogs()
    const { view, run } = open(source, 3)

    const refused = run('synced-write-out')
    await flushPromises()
    settle(false)
    await refused
    expect(view.state.doc.toString()).toBe(source)

    const agreed = run('synced-write-out')
    await flushPromises()
    expect(JSON.stringify(active.value)).toContain('Source')
    settle(true)
    await agreed
    expect(view.state.doc.toString()).toBe('Written out\n')
  })
})
