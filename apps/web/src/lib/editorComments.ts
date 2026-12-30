/** What the editors and the comments beside them tell each other. */
import type { ContentBlock } from '@kawaii-wiki/core'
import type { CommentPlace } from './api'

/** An open thread at its place in the text that is being edited. */
export interface CommentMark {
  readonly threadId: string
  readonly block: ContentBlock
  /** The words it is about, or '' for the whole block. */
  readonly exact: string
  readonly prefix: string
  readonly suffix: string
}

export interface EditorCommentMarks {
  /** The blocks of the text, with the lines of the Markdown they begin on. */
  readonly blocks: readonly ContentBlock[]
  readonly marks: readonly CommentMark[]
}

export const NO_MARKS: EditorCommentMarks = { blocks: [], marks: [] }

/** What an editor offers to the comments beside it. */
export interface CommentableEditor {
  /** Where a comment would go now: the selected words, or else the block with the cursor. */
  currentPlace(): CommentPlace | null
  showMark(mark: CommentMark): void
}

/** A source editor also says what is selected, for writing help. */
export interface AssistableEditor extends CommentableEditor {
  /** Null when nothing is selected. */
  selectedText(): { from: number; text: string } | null
}
