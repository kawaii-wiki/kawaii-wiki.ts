import { EditorState, Prec, Transaction, type Extension } from '@codemirror/state'
import { keymap } from '@codemirror/view'
import { yCollab, ySyncAnnotation, yUndoManagerKeymap } from 'y-codemirror.next'
import type * as Y from 'yjs'

/**
 * What others typed stays out of the editor's own history. That history also
 * serves "undo selection" (Mod-u), which would take their text back out.
 */
const othersOutOfHistory = EditorState.transactionExtender.of((transaction) =>
  transaction.annotation(ySyncAnnotation) ? { annotations: Transaction.addToHistory.of(false) } : null)

/**
 * Shared editing. It comes before the editor's own history, whose undo would
 * also take back what others typed: here undo takes back only what this person did.
 */
export const collabExtensions = (text: Y.Text, awareness: unknown): Extension =>
  Prec.high([yCollab(text, awareness), keymap.of(yUndoManagerKeymap), othersOutOfHistory])
