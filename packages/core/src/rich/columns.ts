/**
 * Columns side by side. The comments that mark them are hidden by other readers
 * of Markdown, which then show the parts one after the other, as this wiki does
 * on a narrow screen:
 *
 *     <!-- kw:columns v=1 widths=2,1 -->
 *
 *     Left
 *
 *     <!-- kw:column -->
 *
 *     Right
 *
 *     <!-- /kw:columns -->
 */
import type { MarkdownIt } from 'markdown-it'

export const COLUMNS_SYNTAX_VERSION = 1
export const MIN_COLUMNS = 2
export const MAX_COLUMNS = 5
export const MAX_COLUMN_WEIGHT = 9

const OPEN = /^<!--\s*kw:columns\s+v=1(?:\s+widths=([\d,]+))?\s*-->\s*$/
const NEXT = /^<!--\s*kw:column\s*-->\s*$/
const CLOSE = /^<!--\s*\/kw:columns\s*-->\s*$/
const FENCE = /^(`{3,}|~{3,})(.*)$/

export interface ColumnsSource {
  /** How wide each column is next to the others. */
  readonly widths: number[]
  /** The line after the closing comment. */
  readonly end: number
  /** The first line and the line after the last of each column. */
  readonly parts: ReadonlyArray<readonly [number, number]>
  /** Whether what was written for the widths is what `widths` says, so that writing them again loses nothing. */
  readonly widthsFit: boolean
}

/** The widths as written, or all columns equal when they do not fit the columns. */
export const columnWidths = (written: string | undefined, count: number): number[] => {
  const widths = written?.split(',').map(Number) ?? []
  const valid = widths.length === count && widths.every((width) => Number.isInteger(width) && width >= 1 && width <= MAX_COLUMN_WEIGHT)
  return valid ? widths : Array.from({ length: count }, () => 1)
}

/**
 * The columns that begin on this line, or null when the line begins none: when
 * they are not closed, hold other columns, or are fewer than two or more than five.
 * `lineOf` gives a line without its indentation, or null where the block that
 * the columns stand in ends.
 */
export const readColumns = (lineOf: (line: number) => string | null, start: number, limit: number): ColumnsSource | null => {
  const open = OPEN.exec(lineOf(start) ?? '')
  if (!open) return null
  const marks = [start]
  let fence = ''
  for (let line = start + 1; line < limit; line += 1) {
    const text = lineOf(line)
    if (text === null) return null
    const found = FENCE.exec(text)
    if (fence) {
      // A fence ends with at least as many of its own marks and nothing else.
      if (found && found[1]!.startsWith(fence) && !found[2]!.trim()) fence = ''
    } else if (found && !(found[1]![0] === '`' && found[2]!.includes('`'))) fence = found[1]!
    else if (OPEN.test(text)) return null
    else if (NEXT.test(text)) marks.push(line)
    else if (CLOSE.test(text)) {
      if (marks.length < MIN_COLUMNS || marks.length > MAX_COLUMNS) return null
      const widths = columnWidths(open[1], marks.length)
      return {
        widths,
        widthsFit: open[1] === undefined || widths.join(',') === open[1].split(',').map(Number).join(','),
        end: line + 1,
        parts: marks.map((mark, index) => [mark + 1, marks[index + 1] ?? line] as const),
      }
    }
  }
  return null
}

export interface ColumnInput {
  readonly markdown: string
  readonly width?: number
}

/**
 * The canonical Markdown of columns. Columns of any number are accepted: those
 * beyond the fifth are added to the fifth, and one column alone is just its text.
 */
export const columnsMarkdown = (columns: readonly ColumnInput[]): string => {
  const kept = columns.slice(0, MAX_COLUMNS).map((column) => ({ ...column, markdown: column.markdown.trim() }))
  if (columns.length > MAX_COLUMNS) {
    kept[MAX_COLUMNS - 1]!.markdown = columns.slice(MAX_COLUMNS - 1).map((column) => column.markdown.trim()).filter(Boolean).join('\n\n')
  }
  if (kept.length < MIN_COLUMNS) return kept[0]?.markdown ?? ''
  // Any unit of width is brought to small whole numbers, the widest as at most nine.
  const given = kept.map((column) => (column.width && column.width > 0 ? column.width : 1))
  const scale = Math.max(...given) > MAX_COLUMN_WEIGHT || Math.min(...given) < 1 ? MAX_COLUMN_WEIGHT / Math.max(...given) : 1
  const widths = given.map((width) => Math.max(1, Math.round(width * scale)))
  const written = widths.every((width) => width === widths[0]) ? '' : ` widths=${widths.join(',')}`
  return [
    `<!-- kw:columns v=${COLUMNS_SYNTAX_VERSION}${written} -->`,
    ...kept.flatMap((column, index) => [...(index ? ['<!-- kw:column -->'] : []), column.markdown]).filter(Boolean),
    '<!-- /kw:columns -->',
  ].join('\n\n')
}

export const installColumnsSyntax = (md: MarkdownIt): void => {
  md.block.ruler.before('table', 'kw_columns', (state, startLine, endLine, silent) => {
    if (state.env?.kwInColumns || state.sCount[startLine]! - state.blkIndent >= 4) return false
    const lineOf = (line: number): string | null => {
      const from = state.bMarks[line]! + state.tShift[line]!
      const to = state.eMarks[line]!
      if (from >= to) return ''
      if (state.sCount[line]! < state.blkIndent) return null
      // Four spaces make code, in which nothing closes anything.
      return state.sCount[line]! - state.blkIndent >= 4 ? '    ' : state.src.slice(from, to)
    }
    const columns = readColumns(lineOf, startLine, endLine)
    if (!columns) return false
    if (silent) return true

    const lineMax = state.lineMax
    const env = (state.env ??= {}) as { kwInColumns?: boolean }
    env.kwInColumns = true
    const open = state.push('kw_columns_open', 'div', 1)
    open.attrSet('class', 'kw-columns')
    open.map = [startLine, columns.end]
    columns.parts.forEach(([from, to], index) => {
      const column = state.push('kw_column_open', 'div', 1)
      column.attrSet('class', 'kw-column')
      column.attrSet('style', `--kw-width:${columns.widths[index]}`)
      state.lineMax = to
      state.md.block.tokenize(state, from, to)
      state.push('kw_column_close', 'div', -1)
    })
    state.push('kw_columns_close', 'div', -1)
    env.kwInColumns = false
    state.lineMax = lineMax
    state.line = columns.end
    return true
  }, { alt: ['paragraph', 'reference', 'blockquote', 'list'] })
}
