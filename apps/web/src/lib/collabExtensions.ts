import { Prec, type Extension } from '@codemirror/state'
import { keymap } from '@codemirror/view'
import { yCollab, yUndoManagerKeymap } from 'y-codemirror.next'
import type * as Y from 'yjs'

/**
 * Shared editing. It comes before the editor's own history, whose undo would
 * also take back what others typed: here undo takes back only what this person did.
 */
export const collabExtensions = (text: Y.Text, awareness: unknown): Extension =>
  Prec.high([yCollab(text, awareness), keymap.of(yUndoManagerKeymap)])
