/**
 * How blocks of the Notion API become the blocks of this wiki. Only the blocks
 * that have a syntax of their own here: an importer reads the rest itself and
 * passes `children` for what stands inside these.
 */
import { columnsMarkdown } from './columns.ts'
import { isRichColor, type RichColor } from './colors.ts'
import { embedMarkdown } from './embed.ts'
import { dateMarkdown } from './inline.ts'
import { tableMarkdown, type TableCellInput } from './table.ts'

export interface NotionRichText {
  readonly type: string
  readonly plain_text: string
  readonly href?: string | null
  readonly annotations?: {
    readonly bold?: boolean
    readonly italic?: boolean
    readonly strikethrough?: boolean
    readonly underline?: boolean
    readonly code?: boolean
    readonly color?: string
  }
  readonly mention?: { readonly type: string; readonly date?: { readonly start: string; readonly end?: string | null } | null }
  readonly equation?: { readonly expression: string }
}

export interface NotionBlock {
  readonly type: string
  readonly children?: readonly NotionBlock[]
  readonly [key: string]: unknown
}

/** Fits the report of an import job. */
export interface NotionIssue {
  readonly severity: 'info' | 'lossy' | 'unsupported'
  readonly code: string
  readonly message: string
}

export interface NotionMarkdown {
  readonly markdown: string
  readonly issues: readonly NotionIssue[]
}

const BACKGROUNDS: Readonly<Record<string, RichColor>> = { brown: 'yellow', orange: 'yellow', pink: 'red' }

const backgroundOf = (text: NotionRichText): RichColor | null => {
  const name = /^(\w+)_background$/.exec(text.annotations?.color ?? '')?.[1]
  return name ? BACKGROUNDS[name] ?? (isRichColor(name) ? name : null) : null
}

const escapeMarkdown = (value: string): string => value.replace(/[\\`*_[\]<>]|~(?=~)/g, '\\$&')

const issue = (severity: NotionIssue['severity'], code: string, message: string): NotionIssue => ({ severity, code, message })

const textMarkdown = (text: NotionRichText, issues: NotionIssue[]): string => {
  if (text.type === 'equation' && text.equation) return `$${text.equation.expression}$`
  if (text.type === 'mention' && text.mention?.type === 'date' && text.mention.date) {
    const { start, end } = text.mention.date
    if (start.length > 10) issues.push(issue('lossy', 'date-time-dropped', 'A date keeps its day; the time of day is left out'))
    return [start, end].flatMap((value) => (value ? [dateMarkdown(value)] : [])).join(' – ')
  }
  const annotations = text.annotations ?? {}
  if (annotations.underline) issues.push(issue('lossy', 'underline-dropped', 'Underlining is not kept'))
  if (annotations.color && annotations.color !== 'default') issues.push(issue('lossy', 'text-color-dropped', 'Colours of text are not kept'))
  const raw = text.plain_text
  // Marks have to stand against the words, not against the spaces around them.
  const words = raw.trim()
  const [before, after] = [raw.slice(0, raw.length - raw.trimStart().length), raw.slice(raw.trimEnd().length)]
  if (!words) return raw
  let marked = annotations.code ? `\`${words.replace(/`/g, "'")}\`` : escapeMarkdown(words)
  if (annotations.strikethrough) marked = `~~${marked}~~`
  if (annotations.italic) marked = `*${marked}*`
  if (annotations.bold) marked = `**${marked}**`
  if (text.href) marked = `[${marked}](${text.href.replace(/[\s()]/g, encodeURIComponent)})`
  return `${before}${marked}${after}`
}

export const notionRichText = (richText: readonly NotionRichText[] = []): NotionMarkdown => {
  const issues: NotionIssue[] = []
  return { markdown: richText.map((text) => textMarkdown(text, issues)).join(''), issues }
}

const dedupe = (issues: readonly NotionIssue[]): NotionIssue[] => [...new Map(issues.map((entry) => [entry.code, entry])).values()]

const dataOf = <T>(block: NotionBlock): T => (block[block.type] ?? {}) as T

const tableOf = (block: NotionBlock): NotionMarkdown => {
  const settings = dataOf<{ has_column_header?: boolean; has_row_header?: boolean }>(block)
  const issues: NotionIssue[] = []
  const rows = (block.children ?? []).map((row, r): TableCellInput[] =>
    (dataOf<{ cells?: NotionRichText[][] }>(row).cells ?? []).map((cell, c) => {
      const colors = new Set(cell.map(backgroundOf))
      const color = colors.size === 1 ? [...colors][0]! : null
      // The background becomes the colour of the cell, so it is not lost.
      const text = notionRichText(cell.map((part) => (color ? { ...part, annotations: { ...part.annotations, color: 'default' } } : part)))
      issues.push(...text.issues)
      // Notion names the row of headings `has_column_header`, and the column of them `has_row_header`.
      return { markdown: text.markdown, color, header: Boolean((settings.has_column_header && r === 0) || (settings.has_row_header && c === 0)) }
    }))
  const built = tableMarkdown({ rows })
  return { markdown: built.markdown, issues: dedupe(issues) }
}

const COLUMN_COMMENT = /^<!--\s*\/?kw:columns?\b[^\n]*-->\n?/gm

const columnsOf = (block: NotionBlock, context: NotionContext): NotionMarkdown => {
  const issues: NotionIssue[] = []
  const columns = (block.children ?? []).map((column) => {
    let markdown = context.children(column.children ?? [])
    if (COLUMN_COMMENT.test(markdown)) {
      markdown = markdown.replace(COLUMN_COMMENT, '').replace(/\n{3,}/g, '\n\n')
      issues.push(issue('lossy', 'columns-nested', 'Columns inside columns are shown one after the other'))
    }
    return { markdown, width: dataOf<{ width_ratio?: number }>(column).width_ratio }
  })
  if (columns.length > 5) issues.push(issue('lossy', 'columns-too-many', 'More than five columns are joined into the fifth'))
  return { markdown: columnsMarkdown(columns), issues: dedupe(issues) }
}

const cardOf = (url: string, caption: readonly NotionRichText[] | undefined, frame: boolean): NotionMarkdown => {
  const markdown = embedMarkdown({ url, title: caption?.map((part) => part.plain_text).join(''), frame })
  return markdown
    ? { markdown, issues: [] }
    : { markdown: escapeMarkdown(url), issues: [issue('lossy', 'embed-address', 'An address that is not on the web is kept as text')] }
}

export interface NotionContext {
  /** The Markdown of blocks that stand inside one of these. */
  readonly children: (blocks: readonly NotionBlock[]) => string
}

/** The Markdown of a block that has a syntax of its own here, or null for every other block. */
export const notionBlockMarkdown = (block: NotionBlock, context: NotionContext): NotionMarkdown | null => {
  const data = dataOf<{ url?: string; caption?: NotionRichText[]; type?: string; external?: { url?: string } }>(block)
  switch (block.type) {
    case 'table': return tableOf(block)
    case 'column_list': return columnsOf(block, context)
    case 'bookmark':
    case 'link_preview': return cardOf(data.url ?? '', data.caption, false)
    case 'embed': return cardOf(data.url ?? '', data.caption, true)
    // A video that Notion holds is a file, which the importer uploads.
    case 'video': return data.external?.url ? cardOf(data.external.url, data.caption, true) : null
    default: return null
  }
}
