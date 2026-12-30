/**
 * Tables with merged cells, header columns, column widths and cell colours.
 *
 * The stored form stays a pipe table that every Markdown reader shows. What a
 * pipe table cannot say stands in a comment right above it, which other readers
 * hide:
 *
 *     <!-- kw:table v=1 widths=40,30,30 header=row,column bg=B2:yellow -->
 *     | Name  | Q1 | Q2 |
 *     | ---   | --- | --- |
 *     | Alice | <  | 7 |
 *     | ^     | 5  | 8 |
 *
 * In such a table a cell that is just `<` is part of the cell on its left, and
 * one that is just `^` part of the cell above it. A table without the comment
 * means what it always meant.
 */
import type { MarkdownIt } from 'markdown-it'
import { isRichColor, type RichColor } from './colors.ts'

export const TABLE_SYNTAX_VERSION = 1
export const MAX_TABLE_COLUMNS = 26 * 27
export const MIN_COLUMN_WIDTH = 3

export type CellAlign = '' | 'left' | 'center' | 'right'

export interface GridCell {
  /** Where the cell begins, from 0. */
  readonly row: number
  readonly column: number
  readonly rowspan: number
  readonly colspan: number
  /** Inline Markdown, with `|` as itself. */
  readonly markdown: string
  readonly color: RichColor | null
}

export interface TableGrid {
  readonly rows: number
  readonly columns: number
  /** The cells that begin somewhere, in reading order. */
  readonly cells: readonly GridCell[]
  readonly headerRow: boolean
  readonly headerColumn: boolean
  /** Percent of the width for each column, or null to size them by their content. */
  readonly widths: readonly number[] | null
  /** How the text stands in each column. */
  readonly align: readonly CellAlign[]
}

export interface TableSettings {
  readonly headerRow: boolean
  readonly headerColumn: boolean
  readonly widths: readonly number[] | null
  /** Colours by `row,column`, from 0. */
  readonly colors: ReadonlyMap<string, RichColor>
}

const DEFAULT_SETTINGS: TableSettings = { headerRow: true, headerColumn: false, widths: null, colors: new Map() }

const DIRECTIVE = /^<!--\s*kw:table\s+v=1((?:\s+[a-z]+=[A-Za-z0-9,:]*)*)\s*-->$/
const HEADERS = new Set(['row', 'column', 'row,column', 'column,row', 'none'])

const columnName = (column: number): string => {
  let name = ''
  for (let rest = column + 1; rest > 0; rest = Math.floor((rest - 1) / 26)) {
    name = String.fromCharCode(65 + ((rest - 1) % 26)) + name
  }
  return name
}

const columnNumber = (name: string): number =>
  [...name].reduce((number, letter) => number * 26 + letter.charCodeAt(0) - 64, 0) - 1

/**
 * What the comment above a table says, or null when the line is not such a
 * comment, or holds a setting or a value that is not known: then it is text.
 */
export const parseTableDirective = (line: string): TableSettings | null => {
  const match = DIRECTIVE.exec(line.trim())
  if (!match) return null
  const fields = new Map<string, string>()
  for (const field of match[1]!.trim().split(/\s+/).filter(Boolean)) {
    const [key, value = ''] = field.split('=', 2) as [string, string?]
    if (!['widths', 'header', 'bg'].includes(key) || fields.has(key)) return null
    fields.set(key, value)
  }
  const header = fields.get('header') ?? 'row'
  if (!HEADERS.has(header)) return null
  const widths = fields.get('widths')?.split(',').map(Number) ?? null
  if (widths && !widths.every((width) => Number.isInteger(width) && width >= 1 && width <= 100)) return null
  const colors = new Map<string, RichColor>()
  for (const entry of fields.get('bg')?.split(',') ?? []) {
    const found = /^([A-Z]{1,2})([1-9]\d{0,3}):([a-z]+)$/.exec(entry)
    if (!found || !isRichColor(found[3])) return null
    colors.set(`${Number(found[2]) - 1},${columnNumber(found[1]!)}`, found[3])
  }
  return {
    headerRow: header.split(',').includes('row'),
    headerColumn: header.split(',').includes('column'),
    widths,
    colors,
  }
}

/** The cells of one line of a pipe table, split as markdown-it splits them. */
export const splitTableRow = (line: string): string[] => {
  const trimmed = line.trim()
  const cells: string[] = []
  let current = ''
  for (let index = 0; index < trimmed.length; index += 1) {
    const character = trimmed[index]!
    if (character === '\\' && trimmed[index + 1] === '|') {
      current += '|'
      index += 1
    } else if (character === '|') {
      cells.push(current)
      current = ''
    } else current += character
  }
  cells.push(current)
  if (cells[0] === '') cells.shift()
  if (cells.at(-1) === '') cells.pop()
  return cells.map((cell) => cell.trim())
}

export const isTableDelimiterRow = (line: string): boolean => {
  const cells = splitTableRow(line)
  return line.includes('-') && cells.length > 0 && cells.every((cell) => /^:?-+:?$/.test(cell))
}

export const alignOfDelimiter = (cell: string): CellAlign => {
  const [left, right] = [cell.startsWith(':'), cell.endsWith(':')]
  if (left && right) return 'center'
  return right ? 'right' : left ? 'left' : ''
}

/**
 * Finds which cell each position belongs to. A region that is not a rectangle is
 * not a cell: its markers stay as text, so that nothing is lost.
 */
const ownersOf = (rows: readonly (readonly string[])[], columns: number, headerRow: boolean): number[][] => {
  const owners: number[][] = []
  rows.forEach((row, r) => {
    owners.push([])
    for (let c = 0; c < columns; c += 1) {
      const content = row[c] ?? ''
      // Nothing reaches from the header into the body: HTML cannot say that.
      const above = r > 0 && !(headerRow && r === 1) ? owners[r - 1]![c] : undefined
      owners[r]!.push(content === '<' && c > 0 ? owners[r]![c - 1]! : content === '^' && above !== undefined ? above : r * columns + c)
    }
  })
  const regions = new Map<number, Array<[number, number]>>()
  owners.forEach((row, r) => row.forEach((owner, c) => {
    const region = regions.get(owner)
    if (region) region.push([r, c])
    else regions.set(owner, [[r, c]])
  }))
  for (const [owner, positions] of regions) {
    const [top, left] = [Math.floor(owner / columns), owner % columns]
    let [bottom, right, inside] = [top, left, true]
    for (const [r, c] of positions) {
      bottom = Math.max(bottom, r)
      right = Math.max(right, c)
      inside &&= r >= top && c >= left
    }
    if (inside && positions.length === (bottom - top + 1) * (right - left + 1)) continue
    for (const [r, c] of positions) owners[r]![c] = r * columns + c
  }
  return owners
}

/** The grid of a table from the source of its cells, row by row, and what the comment above it says. */
export const gridFromRows = (
  rows: readonly (readonly string[])[],
  align: readonly CellAlign[],
  settings: TableSettings | null,
): TableGrid => {
  const columns = align.length
  const applied = settings ?? DEFAULT_SETTINGS
  const owners = settings
    ? ownersOf(rows, columns, applied.headerRow)
    : rows.map((_, r) => Array.from({ length: columns }, (__, c) => r * columns + c))
  const spans = new Map<number, { rows: number; columns: number }>()
  owners.forEach((row, r) => row.forEach((owner, c) => {
    const span = spans.get(owner) ?? { rows: 1, columns: 1 }
    spans.set(owner, {
      rows: Math.max(span.rows, r - Math.floor(owner / columns) + 1),
      columns: Math.max(span.columns, c - (owner % columns) + 1),
    })
  }))
  const cells = owners.flatMap((row, r) => row.flatMap((owner, c): GridCell[] => {
    if (owner !== r * columns + c) return []
    const span = spans.get(owner)!
    return [{ row: r, column: c, rowspan: span.rows, colspan: span.columns, markdown: rows[r]![c] ?? '', color: applied.colors.get(`${r},${c}`) ?? null }]
  }))
  return {
    rows: rows.length,
    columns,
    cells,
    headerRow: applied.headerRow,
    headerColumn: applied.headerColumn,
    widths: applied.widths?.length === columns ? applied.widths : null,
    align,
  }
}

/** Whether the table can keep all that its comment says: a column for each width, and a cell where each colour stands. */
export const tableSettingsFit = (grid: TableGrid, settings: TableSettings): boolean => {
  if (settings.widths && settings.widths.length !== grid.columns) return false
  const begins = new Set(grid.cells.map((cell) => `${cell.row},${cell.column}`))
  return [...settings.colors.keys()].every((place) => begins.has(place))
}

export const isHeaderCell = (grid: Pick<TableGrid, 'headerRow' | 'headerColumn'>, cell: Pick<GridCell, 'row' | 'column'>): boolean =>
  (grid.headerRow && cell.row === 0) || (grid.headerColumn && cell.column === 0)

export const cellAt = (grid: TableGrid, row: number, column: number): GridCell | undefined =>
  grid.cells.find((cell) => row >= cell.row && row < cell.row + cell.rowspan && column >= cell.column && column < cell.column + cell.colspan)

/**
 * Widths as whole percents that add up to 100. Null when a column would be
 * narrower than one percent, as among more than a hundred of them: the comment
 * cannot say that, and the columns are then sized by what they hold.
 */
export const normalizeWidths = (widths: readonly number[]): number[] | null => {
  const total = widths.reduce((sum, width) => sum + Math.max(width, MIN_COLUMN_WIDTH), 0)
  const exact = widths.map((width) => (Math.max(width, MIN_COLUMN_WIDTH) / total) * 100)
  const whole = exact.map(Math.floor)
  const rest = 100 - whole.reduce((sum, width) => sum + width, 0)
  const byRemainder = exact.map((width, index) => [width - whole[index]!, index] as const).sort((a, b) => b[0] - a[0] || a[1] - b[1])
  for (const [, index] of byRemainder.slice(0, rest)) whole[index]! += 1
  return whole.every((width) => width >= 1) ? whole : null
}

const needsDirective = (grid: TableGrid): boolean =>
  !grid.headerRow || grid.headerColumn || Boolean(grid.widths)
  || grid.cells.some((cell) => cell.color || cell.rowspan > 1 || cell.colspan > 1)

const directiveOf = (grid: TableGrid): string => {
  const header = [grid.headerRow ? 'row' : '', grid.headerColumn ? 'column' : ''].filter(Boolean).join(',') || 'none'
  const colors = grid.cells.flatMap((cell) => (cell.color ? [`${columnName(cell.column)}${cell.row + 1}:${cell.color}`] : []))
  return [
    `<!-- kw:table v=${TABLE_SYNTAX_VERSION}`,
    grid.widths ? `widths=${grid.widths.join(',')}` : '',
    header === 'row' ? '' : `header=${header}`,
    colors.length ? `bg=${colors.join(',')}` : '',
    '-->',
  ].filter(Boolean).join(' ')
}

/** A cell is one line of its row, and a `|` in it must not end it. */
const cellSource = (markdown: string, marked: boolean): string => {
  const text = markdown.replace(/\s*\r?\n\s*/g, ' ').trim().replace(/\|/g, '\\|')
  return marked && (text === '<' || text === '^') ? `\\${text}` : text
}

const DELIMITERS: Readonly<Record<CellAlign, string>> = { '': '---', left: ':---', center: ':---:', right: '---:' }

/** The canonical Markdown of a table. A plain table stays a plain pipe table. */
export const serializeTableGrid = (grid: TableGrid): string => {
  if (!grid.rows || !grid.columns) return ''
  const marked = needsDirective(grid)
  const lines = Array.from({ length: grid.rows }, () => Array.from<string>({ length: grid.columns }).fill(''))
  for (const cell of grid.cells) {
    for (let r = cell.row; r < cell.row + cell.rowspan; r += 1) {
      for (let c = cell.column; c < cell.column + cell.colspan; c += 1) {
        lines[r]![c] = r === cell.row && c === cell.column ? cellSource(cell.markdown, marked) : r === cell.row ? '<' : '^'
      }
    }
  }
  const row = (cells: readonly string[]): string => `| ${cells.join(' | ')} |`
  const delimiter = row(Array.from({ length: grid.columns }, (_, c) => DELIMITERS[grid.align[c] ?? '']))
  return [
    ...(marked ? [directiveOf(grid)] : []),
    row(lines[0]!),
    delimiter,
    ...lines.slice(1).map(row),
  ].join('\n')
}

// ----- building a table from plain data, for importers -----

export interface TableCellInput {
  readonly markdown: string
  readonly colspan?: number
  readonly rowspan?: number
  readonly header?: boolean
  readonly color?: RichColor | null
  readonly align?: CellAlign
}

export interface TableInput {
  /** Each row lists the cells that begin in it, as in HTML. */
  readonly rows: readonly (readonly TableCellInput[])[]
  /** One number per column, in any unit. */
  readonly widths?: readonly number[] | null
}

/** What a pipe table with its comment cannot keep of the input. */
export type TableLoss = 'header-cells' | 'header-rowspan' | 'column-align' | 'columns'

export interface BuiltTable {
  readonly markdown: string
  readonly lost: readonly TableLoss[]
}

const span = (value: number | undefined): number => (Number.isInteger(value) && value! > 1 ? Math.min(value!, 1000) : 1)

const FILLER: TableCellInput = { markdown: '' }

/** Places the cells as an HTML table places them. */
const layOut = (rows: TableInput['rows']): { cells: Array<GridCell & { input: TableCellInput }>; columns: number; cut: boolean } => {
  const taken = new Set<string>()
  let cut = false
  const cells: Array<GridCell & { input: TableCellInput }> = []
  let columns = 0
  rows.forEach((row, r) => {
    let c = 0
    for (const input of row) {
      while (taken.has(`${r},${c}`)) c += 1
      // A column beyond the last has no letter.
      if (c >= MAX_TABLE_COLUMNS) {
        cut = true
        break
      }
      const colspan = Math.min(span(input.colspan), MAX_TABLE_COLUMNS - c)
      if (colspan < span(input.colspan)) cut = true
      const rowspan = Math.min(span(input.rowspan), rows.length - r)
      for (let dr = 0; dr < rowspan; dr += 1) for (let dc = 0; dc < colspan; dc += 1) taken.add(`${r + dr},${c + dc}`)
      cells.push({ row: r, column: c, rowspan, colspan, markdown: input.markdown, color: input.color ?? null, input })
      c += colspan
      columns = Math.max(columns, c)
    }
  })
  // Places without a cell are empty cells.
  for (let r = 0; r < rows.length; r += 1) {
    for (let c = 0; c < columns; c += 1) {
      if (!taken.has(`${r},${c}`)) cells.push({ row: r, column: c, rowspan: 1, colspan: 1, markdown: '', color: null, input: FILLER })
    }
  }
  return { cells: cells.sort((a, b) => a.row - b.row || a.column - b.column), columns, cut }
}

const withoutInput = ({ row, column, rowspan, colspan, markdown, color }: GridCell): GridCell =>
  ({ row, column, rowspan, colspan, markdown, color })

export type GridOptions = Pick<TableGrid, 'headerRow' | 'headerColumn' | 'widths' | 'align'>

/** The grid of cells that are listed row by row with their spans, as in an HTML table. */
export const gridFromSpans = (rows: TableInput['rows'], options: GridOptions): TableGrid => {
  const { cells, columns } = layOut(rows)
  return {
    rows: rows.length,
    columns,
    cells: cells.map(withoutInput),
    headerRow: options.headerRow,
    headerColumn: options.headerColumn,
    widths: options.widths?.length === columns ? options.widths : null,
    align: Array.from({ length: columns }, (__, column) => options.align[column] ?? ''),
  }
}

export const tableMarkdown = ({ rows, widths }: TableInput): BuiltTable => {
  const { cells, columns, cut } = layOut(rows)
  const lost = new Set<TableLoss>(cut ? ['columns'] : [])
  // The cells that fill up short rows say nothing about what is a heading.
  const firstRow = cells.filter((cell) => cell.row === 0 && cell.input !== FILLER)
  const headerRow = firstRow.length > 0 && firstRow.every((cell) => cell.input.header)
  const firstColumn = cells.filter((cell) => cell.column === 0 && cell.input !== FILLER)
  const headerColumn = rows.length > 1 && firstColumn.length > 1 && firstColumn.every((cell) => cell.input.header)
  if (cells.some((cell) => cell.input.header && !isHeaderCell({ headerRow, headerColumn }, cell))) lost.add('header-cells')
  const placed = cells.flatMap((cell): GridCell[] => {
    const grid = withoutInput(cell)
    if (!headerRow || cell.row > 0 || cell.rowspan === 1) return [grid]
    lost.add('header-rowspan')
    return [
      { ...grid, rowspan: 1 },
      ...Array.from({ length: cell.rowspan - 1 }, (__, index) => ({ ...grid, row: cell.row + index + 1, rowspan: 1, markdown: '' })),
    ]
  }).sort((a, b) => a.row - b.row || a.column - b.column)
  const align = Array.from({ length: columns }, (_, column): CellAlign => {
    const own = new Set(cells.filter((cell) => cell.column === column && cell.colspan === 1).map((cell) => cell.input.align ?? ''))
    if (own.size > 1) lost.add('column-align')
    return own.size === 1 ? [...own][0]! : ''
  })
  const markdown = serializeTableGrid({
    rows: rows.length,
    columns,
    cells: placed,
    headerRow,
    headerColumn,
    widths: widths?.length === columns && widths.every((width) => width > 0) ? normalizeWidths(widths) : null,
    align,
  })
  return { markdown, lost: [...lost] }
}

// ----- rendering -----

type Token = ReturnType<MarkdownIt['parse']>[number]

interface SourceCell {
  readonly inline: Token
  readonly align: string | null
}

/** Applies the comment above each table to the tokens that markdown-it made of the table. */
export const installTableSyntax = (md: MarkdownIt): void => {
  md.core.ruler.after('block', 'kw_table', (state) => {
    const tokens = state.tokens
    // The tokens as they are after this, so that no table moves or searches those of the others.
    const kept: Token[] = []
    let changed = false
    for (let index = 0; index < tokens.length; index += 1) {
      const open = tokens[index]!
      const [inline, close, table] = [tokens[index + 1], tokens[index + 2], tokens[index + 3]]
      const settings = open.type === 'paragraph_open' && inline?.type === 'inline' && close?.type === 'paragraph_close' && table?.type === 'table_open'
        ? parseTableDirective(inline.content)
        : null
      let end = index + 4
      while (settings && end < tokens.length && !(tokens[end]!.type === 'table_close' && tokens[end]!.level === table!.level)) end += 1
      if (!settings || end >= tokens.length) {
        kept.push(open)
        continue
      }
      const rows: SourceCell[][] = []
      for (let at = index + 4; at < end; at += 1) {
        const token = tokens[at]!
        if (token.type === 'tr_open') rows.push([])
        else if (token.type === 'th_open' || token.type === 'td_open') rows.at(-1)!.push({ inline: tokens[at + 1]!, align: token.attrGet('style') as string | null })
      }
      const align = rows[0]!.map((cell) => (cell.align?.replace('text-align:', '') ?? '') as CellAlign)
      const grid = gridFromRows(rows.map((row) => row.map((cell) => cell.inline.content)), align, settings)

      const level = table!.level
      const make = (type: string, tag: string, nesting: -1 | 0 | 1, depth: number): Token => {
        const token = new state.Token(type, tag, nesting)
        token.level = level + depth
        token.block = true
        return token
      }
      // The comment belongs to the table, also for the line of the source that the block begins on.
      if (open.map && table!.map) table!.map = [open.map[0], table!.map[1]]
      table!.attrSet('class', 'kw-table')
      kept.push(table!)
      if (grid.widths) {
        const columns = make('kw_colgroup', 'colgroup', 0, 1)
        columns.meta = { widths: grid.widths }
        kept.push(columns)
      }
      const inRow = Array.from({ length: grid.rows }, (): GridCell[] => [])
      for (const cell of grid.cells) inRow[cell.row]!.push(cell)
      const section = (name: 'thead' | 'tbody', from: number, to: number): void => {
        if (from >= to) return
        kept.push(make(`${name}_open`, name, 1, 1))
        for (let r = from; r < to; r += 1) {
          kept.push(make('tr_open', 'tr', 1, 2))
          for (const cell of inRow[r]!) {
            const header = isHeaderCell(grid, cell)
            const tag = header ? 'th' : 'td'
            const cellOpen = make(`${tag}_open`, tag, 1, 3)
            if (header) cellOpen.attrSet('scope', grid.headerRow && r === 0 ? (cell.colspan > 1 ? 'colgroup' : 'col') : cell.rowspan > 1 ? 'rowgroup' : 'row')
            if (cell.colspan > 1) cellOpen.attrSet('colspan', String(cell.colspan))
            if (cell.rowspan > 1) cellOpen.attrSet('rowspan', String(cell.rowspan))
            if (cell.color) cellOpen.attrSet('class', `kw-cell-${cell.color}`)
            if (align[cell.column]) cellOpen.attrSet('style', `text-align:${align[cell.column]}`)
            const content = rows[r]![cell.column]!.inline
            content.level = level + 4
            kept.push(cellOpen, content, make(`${tag}_close`, tag, -1, 3))
          }
          kept.push(make('tr_close', 'tr', -1, 2))
        }
        kept.push(make(`${name}_close`, name, -1, 1))
      }
      const head = grid.headerRow ? 1 : 0
      section('thead', 0, head)
      section('tbody', head, grid.rows)
      kept.push(tokens[end]!)
      index = end
      changed = true
    }
    if (changed) state.tokens = kept
  })
  md.renderer.rules.kw_colgroup = (tokens, index): string =>
    `<colgroup>${(tokens[index]!.meta!.widths as number[]).map((width) => `<col style="width:${Number(width)}%">`).join('')}</colgroup>\n`
}
