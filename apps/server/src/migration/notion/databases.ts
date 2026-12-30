/**
 * What stands on the page that a database becomes: its description. The
 * database itself becomes a Base on that page, which the page shows below its
 * text, and each row a page below it.
 */
import type { Block, Inline } from '../confluence/ir.ts'
import { paragraphOf } from './model.ts'

export const databaseBlocks = (description: readonly Inline[]): Block[] => (description.length ? [paragraphOf(description)] : [])
