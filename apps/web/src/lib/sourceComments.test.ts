import { EditorState } from '@codemirror/state'
import { EditorView } from '@codemirror/view'
import { afterEach, describe, expect, test, vi } from 'vitest'
import { anchorOn, blocksOf } from '@/test/comments'
import type { CommentMark, EditorCommentMarks } from './editorComments'
import { commentMarks, placeAtCursor, scrollToMark, showMarks } from './sourceComments'
import { markSpan } from './sourceText'

const PAGE = '---\ntags: x\n---\n# Deployment\n\nThe rollback takes **about ten** minutes.\n\n- Ask the operator\n- Tell [support](/support) too\n'

const markOn = (words: string, whole = false, threadId = 'c1'): CommentMark => {
  const { exact, prefix, suffix, blockId } = anchorOn(PAGE, words, whole)
  return { threadId, block: blocksOf(PAGE).find(({ id }) => id === blockId)!, exact, prefix, suffix }
}
const withMarks = (...marks: CommentMark[]): EditorCommentMarks => ({ blocks: blocksOf(PAGE), marks })

describe('comments in Markdown source', () => {
  let view: EditorView | null = null
  afterEach(() => view?.destroy())
  const open = (openThread = vi.fn()): EditorView => {
    view = new EditorView({ parent: document.body, state: EditorState.create({ doc: PAGE, extensions: [commentMarks(openThread)] }) })
    return view
  }
  const spanText = (mark: CommentMark): string | null => {
    const { doc } = EditorState.create({ doc: PAGE })
    const span = markSpan(doc, mark, blocksOf(PAGE))
    return span && doc.sliceString(span.from, span.to)
  }

  test('are found below the front matter, by their words or by the first line of their block', () => {
    expect(spanText(markOn('Deployment'))).toBe('Deployment')
    expect(spanText(markOn('Ask the operator', true))).toBe('- Ask the operator')
    expect(spanText(markOn('about ten minutes'))).toBe('about ten** minutes')
    expect(spanText(markOn('Tell support too'))).toBe('Tell [support](/support) too')
    expect(spanText({ ...markOn('Ask the operator'), exact: 'words from elsewhere' })).toBe('- Ask the operator')
  })

  test('are marked with their number beside the line, and move along with typing', () => {
    const editor = open()
    showMarks(editor, withMarks(markOn('operator'), markOn('Ask the', false, 'c2')))
    expect([...editor.dom.querySelectorAll('.cm-comment-count')].map(({ textContent }) => textContent)).toEqual(['2'])
    editor.dispatch({ changes: { from: PAGE.indexOf('Ask'), insert: 'Please ' } })
    expect([...editor.dom.querySelectorAll('.cm-comment-words')].map(({ textContent }) => textContent).join('')).toBe('Ask theoperator')
  })

  test('are where the cursor is taken to', () => {
    const editor = open()
    const mark = markOn('operator')
    scrollToMark(editor, mark, withMarks(mark))
    expect(editor.state.selection.main.head).toBe(PAGE.indexOf('operator'))
  })

  test('are written about the selected words, or about the block with the cursor', () => {
    const at = (from: number, to = from) => placeAtCursor(EditorState.create({ doc: PAGE, selection: { anchor: from, head: to } }), withMarks())
    const start = PAGE.indexOf('rollback')
    expect(at(start, start + 'rollback takes **about ten**'.length)).toMatchObject({ exact: 'rollback takes about ten', prefix: 'The ', suffix: ' minutes.' })
    const { blockId } = anchorOn(PAGE, 'support', true)
    expect(at(PAGE.indexOf('too'))).toEqual({ blockId })
    expect(at(0)).toBeNull()
  })

  test('are about the words that are selected, not about the same words before them', () => {
    const page = 'Clear **the cache**, then [the cache](/cache) of the proxy, and last the cache.\n\n- Restart it\n- Restart it\n'
    const blocks = blocksOf(page)
    const [text] = blocks
    const place = (from: number, to: number) =>
      placeAtCursor(EditorState.create({ doc: page, selection: { anchor: from, head: to } }), { blocks, marks: [] })!
    for (let index = 0, from = page.indexOf('the cache'), onPage = -1; from >= 0; index += 1, from = page.indexOf('the cache', from + 1)) {
      onPage = text!.text.indexOf('the cache', onPage + 1)
      // Also with a space beside the words, and with the markup around them.
      for (const [start, end] of [[from, from + 9], [from - 1, from + 9], [from, from + 10]] as const) {
        const { exact, prefix, suffix, blockId } = place(start, end)
        expect([blockId, exact!.replace(/\W+$/, ''), prefix]).toEqual([text!.id, 'the cache', text!.text.slice(0, onPage)])
        const { doc } = EditorState.create({ doc: page })
        expect(markSpan(doc, { block: text!, exact: 'the cache', prefix: prefix!, suffix: suffix! }, blocks)).toEqual({ from, to: from + 9 })
      }
    }
    const last = page.lastIndexOf('Restart')
    expect(place(last, last + 7)).toMatchObject({ blockId: blocks[2]!.id, exact: 'Restart' })
    expect(place(last, last)).toEqual({ blockId: blocks[2]!.id })
  })
})
