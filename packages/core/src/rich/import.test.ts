/** What importers make of the blocks of other systems, compared with files that show the result. */
import { describe, expect, test } from 'bun:test'
import { renderMarkdown } from '../markdown.ts'
import { columnsMarkdown, type ColumnInput } from './columns.ts'
import { diagramMarkdown, type DiagramKind } from './diagram.ts'
import { embedMarkdown, type EmbedInput } from './embed.ts'
import { dateMarkdown, statusMarkdown, type Status } from './inline.ts'
import { notionBlockMarkdown, notionRichText, type NotionBlock, type NotionRichText } from './notion.ts'
import { tableMarkdown, type TableInput } from './table.ts'
import constructs from './fixtures/import-constructs.json'
import notionBlocks from './fixtures/notion-blocks.json'

const golden = (name: string): Promise<string> => Bun.file(new URL(`./fixtures/${name}`, import.meta.url)).text()

const paragraphs = (blocks: readonly NotionBlock[]): string =>
  blocks.map((block) => notionRichText((block.paragraph as { rich_text: NotionRichText[] }).rich_text).markdown).join('\n\n')

const build = (construct: { build: string; input: unknown }): string => {
  const { input } = construct
  switch (construct.build) {
    case 'table': return tableMarkdown(input as TableInput).markdown
    case 'status': return statusMarkdown(input as Status)
    case 'date': return dateMarkdown(input as string)
    case 'columns': return columnsMarkdown(input as ColumnInput[])
    case 'diagram': return diagramMarkdown(input as { kind: DiagramKind; url: string; title: string })
    case 'embed': return embedMarkdown(input as EmbedInput)
    default: throw new Error(construct.build)
  }
}

describe('import mapping', () => {
  test('builds the blocks of Confluence constructs as the golden file shows them', async () => {
    const built = constructs.map((construct) => `<!-- ${construct.from} -->\n\n${build(construct)}\n`).join('\n')
    expect(built).toBe(await golden('import-constructs.md'))
    const rendered = renderMarkdown(built).html
    for (const mark of ['class="kw-table"', 'rowspan="2"', 'kw-status-yellow', 'class="kw-date"', 'class="kw-columns"', 'data-kw-diagram="drawio"', 'data-kw-frame="https://www.loom.com/embed/']) {
      expect(rendered).toContain(mark)
    }
  })

  test('maps Notion blocks as the golden file shows them, and reports what is lost', async () => {
    const results = (notionBlocks as NotionBlock[]).map((block) => notionBlockMarkdown(block, { children: paragraphs })!)
    expect(`${results.map(({ markdown }) => markdown).join('\n\n')}\n`).toBe(await golden('notion-blocks.md'))
    expect(results.flatMap(({ issues }) => issues.map(({ severity, code }) => `${severity} ${code}`))).toEqual([
      'lossy date-time-dropped', 'lossy underline-dropped', 'lossy text-color-dropped', 'lossy embed-address',
    ])
    const rendered = renderMarkdown(await golden('notion-blocks.md')).html
    expect(rendered).not.toContain('<iframe')
    expect(rendered).not.toContain('href="javascript:')
    expect(rendered).toContain('<th scope="row"><strong>Release</strong></th>')
    expect(rendered).toContain('class="kw-cell-yellow"')
  })

  test('leaves other blocks to the importer', () => {
    expect(notionBlockMarkdown({ type: 'paragraph', paragraph: {} }, { children: paragraphs })).toBeNull()
    expect(notionBlockMarkdown({ type: 'video', video: { type: 'file' } }, { children: paragraphs })).toBeNull()
  })
})
