/**
 * What stands on the page that a database becomes: its description. The
 * database itself becomes a Base on that page, and each row a page below it.
 */
import type { Block, Inline } from '../confluence/ir.ts'
import { paragraphOf, textOf } from './model.ts'

export const databaseBlocks = (description: readonly Inline[]): Block[] => [
  ...(description.length ? [paragraphOf(description)] : []),
  paragraphOf([textOf('This was a database in Notion. Its rows are the pages below this one.')]),
]
