import { EditorState } from '@codemirror/state'
import { EditorView, runScopeHandlers } from '@codemirror/view'
import { basicSetup } from 'codemirror'
import { describe, expect, test } from 'vitest'
import * as Y from 'yjs'
import { collabExtensions } from './collabExtensions'

describe('shared editing', () => {
  test('undoing a selection does not take back what others typed', () => {
    const [mine, theirs] = [new Y.Doc(), new Y.Doc()]
    const view = new EditorView({
      parent: document.body,
      state: EditorState.create({ extensions: [basicSetup, collabExtensions(mine.getText('content'), null)] }),
    })
    view.dispatch({ changes: { from: 0, insert: 'mine' }, userEvent: 'input' })
    Y.applyUpdate(theirs, Y.encodeStateAsUpdate(mine))
    theirs.getText('content').insert(0, 'theirs ')
    Y.applyUpdate(mine, Y.encodeStateAsUpdate(theirs), 'server')

    for (let times = 0; times < 3; times++) {
      runScopeHandlers(view, new KeyboardEvent('keydown', { key: 'u', ctrlKey: true }), 'editor')
    }
    expect(view.state.doc.toString()).toContain('theirs ')
    expect(mine.getText('content').toString()).toContain('theirs ')
    view.destroy()
  })

  test('undo takes back what this person typed, not what others typed', () => {
    const [mine, theirs] = [new Y.Doc(), new Y.Doc()]
    const view = new EditorView({
      parent: document.body,
      // `basicSetup` brings the editor's own history, as in the wiki.
      state: EditorState.create({ extensions: [basicSetup, collabExtensions(mine.getText('content'), null)] }),
    })
    view.dispatch({ changes: { from: 0, insert: 'mine' }, userEvent: 'input' })
    Y.applyUpdate(theirs, Y.encodeStateAsUpdate(mine))
    theirs.getText('content').insert(0, 'theirs ')
    // As from the server: the provider is the origin of what arrives.
    Y.applyUpdate(mine, Y.encodeStateAsUpdate(theirs), 'server')
    expect(view.state.doc.toString()).toBe('theirs mine')

    runScopeHandlers(view, new KeyboardEvent('keydown', { key: 'z', ctrlKey: true }), 'editor')
    expect(view.state.doc.toString()).toBe('theirs ')
    expect(mine.getText('content').toString()).toBe('theirs ')
    view.destroy()
  })
})
