/** Blocks and marks beyond plain Markdown. `docs/BLOCKS.md` describes their syntax. */
import type { MarkdownIt } from 'markdown-it'
import type { MarkdownDateTimeOptions } from '../calendar.ts'
import { installColumnsSyntax } from './columns.ts'
import { installDiagramSyntax } from './diagram.ts'
import { installInlineSyntax } from './inline.ts'
import { installSyncedSyntax } from './synced.ts'
import { installTableSyntax } from './table.ts'

export * from './colors.ts'
export * from './columns.ts'
export * from './diagram.ts'
export * from './embed.ts'
export * from './emoji.ts'
export * from './inline.ts'
export * from './notion.ts'
export * from './synced.ts'
export * from './table.ts'
export * from './tableEdit.ts'

export const installRichSyntax = (md: MarkdownIt, options: { readonly dateTime?: MarkdownDateTimeOptions } = {}): void => {
  installTableSyntax(md)
  installColumnsSyntax(md)
  installSyncedSyntax(md)
  installInlineSyntax(md, options.dateTime)
  installDiagramSyntax(md)
}
