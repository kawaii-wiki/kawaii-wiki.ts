/** The changes that the visual editor makes to a table. Each returns a new grid, or null when it cannot be made. */
import type { RichColor } from './colors.ts'
import { cellAt, MIN_COLUMN_WIDTH, normalizeWidths, type CellAlign, type GridCell, type TableGrid } from './table.ts'

export interface TablePosition {
  readonly row: number
  readonly column: number
}

const sorted = (cells: readonly GridCell[]): GridCell[] => [...cells].sort((a, b) => a.row - b.row || a.column - b.column)

const emptyCell = (row: number, column: number): GridCell => ({ row, column, rowspan: 1, colspan: 1, markdown: '', color: null })

/** Fills the places without a cell, and keeps header cells out of the body. */
const complete = (grid: TableGrid): TableGrid => {
  const cells = grid.cells.map((cell) => (grid.headerRow && cell.row === 0 && cell.rowspan > 1 ? { ...cell, rowspan: 1 } : cell))
  const taken = new Set<string>()
  for (const cell of cells) {
    for (let r = cell.row; r < cell.row + cell.rowspan; r += 1) {
      for (let c = cell.column; c < cell.column + cell.colspan; c += 1) taken.add(`${r},${c}`)
    }
  }
  for (let r = 0; r < grid.rows; r += 1) {
    for (let c = 0; c < grid.columns; c += 1) if (!taken.has(`${r},${c}`)) cells.push(emptyCell(r, c))
  }
  return { ...grid, cells: sorted(cells) }
}

export const insertRow = (grid: TableGrid, at: number): TableGrid => {
  const row = Math.min(Math.max(at, 0), grid.rows)
  return complete({
    ...grid,
    rows: grid.rows + 1,
    cells: grid.cells.map((cell) => {
      if (cell.row >= row) return { ...cell, row: cell.row + 1 }
      return cell.row + cell.rowspan > row ? { ...cell, rowspan: cell.rowspan + 1 } : cell
    }),
  })
}

export const deleteRow = (grid: TableGrid, at: number): TableGrid | null => {
  if (grid.rows <= 1 || at < 0 || at >= grid.rows) return null
  return complete({
    ...grid,
    rows: grid.rows - 1,
    cells: grid.cells.flatMap((cell): GridCell[] => {
      if (cell.row === at) return cell.rowspan > 1 ? [{ ...cell, rowspan: cell.rowspan - 1 }] : []
      if (cell.row > at) return [{ ...cell, row: cell.row - 1 }]
      return [cell.row + cell.rowspan > at ? { ...cell, rowspan: cell.rowspan - 1 } : cell]
    }),
  })
}

export const insertColumn = (grid: TableGrid, at: number): TableGrid => {
  const column = Math.min(Math.max(at, 0), grid.columns)
  const widths = grid.widths ? [...grid.widths] : null
  widths?.splice(column, 0, 100 / (grid.columns + 1))
  const align = [...grid.align]
  align.splice(column, 0, '' as CellAlign)
  return complete({
    ...grid,
    columns: grid.columns + 1,
    widths: widths && normalizeWidths(widths),
    align,
    cells: grid.cells.map((cell) => {
      if (cell.column >= column) return { ...cell, column: cell.column + 1 }
      return cell.column + cell.colspan > column ? { ...cell, colspan: cell.colspan + 1 } : cell
    }),
  })
}

export const deleteColumn = (grid: TableGrid, at: number): TableGrid | null => {
  if (grid.columns <= 1 || at < 0 || at >= grid.columns) return null
  const widths = grid.widths?.filter((_, column) => column !== at) ?? null
  return complete({
    ...grid,
    columns: grid.columns - 1,
    widths: widths && normalizeWidths(widths),
    align: grid.align.filter((_, column) => column !== at),
    cells: grid.cells.flatMap((cell): GridCell[] => {
      if (cell.column === at) return cell.colspan > 1 ? [{ ...cell, colspan: cell.colspan - 1 }] : []
      if (cell.column > at) return [{ ...cell, column: cell.column - 1 }]
      return [cell.column + cell.colspan > at ? { ...cell, colspan: cell.colspan - 1 } : cell]
    }),
  })
}

const overlaps = (cell: GridCell, top: number, left: number, bottom: number, right: number): boolean =>
  cell.row <= bottom && cell.row + cell.rowspan - 1 >= top && cell.column <= right && cell.column + cell.colspan - 1 >= left

/** One cell from all cells that the rectangle between the two places touches. */
export const mergeCells = (grid: TableGrid, from: TablePosition, to: TablePosition): TableGrid | null => {
  if (![from, to].every(({ row, column }) => row >= 0 && row < grid.rows && column >= 0 && column < grid.columns)) return null
  let [top, bottom] = [Math.min(from.row, to.row), Math.max(from.row, to.row)]
  let [left, right] = [Math.min(from.column, to.column), Math.max(from.column, to.column)]
  let inside: GridCell[] = []
  // A cell that is partly inside makes the rectangle larger.
  for (let changed = true; changed;) {
    inside = grid.cells.filter((cell) => overlaps(cell, top, left, bottom, right))
    const next = [
      Math.min(top, ...inside.map((cell) => cell.row)),
      Math.max(bottom, ...inside.map((cell) => cell.row + cell.rowspan - 1)),
      Math.min(left, ...inside.map((cell) => cell.column)),
      Math.max(right, ...inside.map((cell) => cell.column + cell.colspan - 1)),
    ] as const
    changed = next[0] !== top || next[1] !== bottom || next[2] !== left || next[3] !== right
    ;[top, bottom, left, right] = next
  }
  if (inside.length < 2 || (grid.headerRow && top === 0 && bottom > 0)) return null
  const merged: GridCell = {
    row: top,
    column: left,
    rowspan: bottom - top + 1,
    colspan: right - left + 1,
    markdown: sorted(inside).map((cell) => cell.markdown.trim()).filter(Boolean).join(' '),
    color: sorted(inside).find((cell) => cell.color)?.color ?? null,
  }
  return { ...grid, cells: sorted([...grid.cells.filter((cell) => !inside.includes(cell)), merged]) }
}

export const splitCell = (grid: TableGrid, at: TablePosition): TableGrid | null => {
  const cell = cellAt(grid, at.row, at.column)
  if (!cell || (cell.rowspan === 1 && cell.colspan === 1)) return null
  return complete({ ...grid, cells: grid.cells.map((other) => (other === cell ? { ...cell, rowspan: 1, colspan: 1 } : other)) })
}

export const setHeaders = (grid: TableGrid, headers: { readonly row?: boolean; readonly column?: boolean }): TableGrid =>
  complete({ ...grid, headerRow: headers.row ?? grid.headerRow, headerColumn: headers.column ?? grid.headerColumn })

export const setCellColor = (grid: TableGrid, places: readonly TablePosition[], color: RichColor | null): TableGrid => {
  const chosen = new Set(places.map(({ row, column }) => cellAt(grid, row, column)))
  return { ...grid, cells: grid.cells.map((cell) => (chosen.has(cell) ? { ...cell, color } : cell)) }
}

/** Makes a column wider or narrower by some percent, at the cost of the column beside it. */
export const resizeColumn = (grid: TableGrid, column: number, delta: number): TableGrid | null => {
  if (grid.columns < 2 || column < 0 || column >= grid.columns) return null
  const current = grid.widths ?? normalizeWidths(Array.from({ length: grid.columns }, () => 1))
  if (!current) return null
  const widths = [...current]
  const beside = column + 1 < grid.columns ? column + 1 : column - 1
  const change = Math.max(MIN_COLUMN_WIDTH - widths[column]!, Math.min(Math.round(delta), widths[beside]! - MIN_COLUMN_WIDTH))
  if (!change) return null
  widths[column]! += change
  widths[beside]! -= change
  // A column that is already narrower than the narrowest may not take all of its neighbour.
  return widths[column]! >= 1 && widths[beside]! >= 1 ? { ...grid, widths } : null
}
