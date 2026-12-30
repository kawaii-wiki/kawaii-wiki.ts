/** Between the tables of the visual editor and the grid that is written as Markdown. */
import { gridFromSpans, isHeaderCell, isRichColor, type CellAlign, type TableCellInput, type TableGrid, type TablePosition } from '@kawaii-wiki/core'

const ALIGNS = new Set(['', 'left', 'center', 'right'])

/** The table as the editor shows it. `cellHtml` makes the content of a cell from its Markdown. */
export const tableHtml = (grid: TableGrid, cellHtml: (markdown: string) => string): string => {
  const header = [grid.headerRow ? 'row' : '', grid.headerColumn ? 'column' : ''].filter(Boolean).join(' ')
  const attributes = [
    'class="kw-table" data-md-block="table"',
    `data-header="${header}"`,
    grid.widths ? `data-widths="${grid.widths.join(',')}"` : '',
    grid.align.some(Boolean) ? `data-align="${grid.align.join(',')}"` : '',
  ].filter(Boolean).join(' ')
  const columns = grid.widths ? `<colgroup>${grid.widths.map((width) => `<col style="width:${width}%">`).join('')}</colgroup>` : ''
  const rows = (from: number, to: number): string =>
    Array.from({ length: to - from }, (_, index) => {
      const cells = grid.cells.filter((cell) => cell.row === from + index).map((cell) => {
        const head = isHeaderCell(grid, cell)
        const tag = head ? 'th' : 'td'
        const own = [
          head ? `scope="${grid.headerRow && cell.row === 0 ? 'col' : 'row'}"` : '',
          cell.colspan > 1 ? `colspan="${cell.colspan}"` : '',
          cell.rowspan > 1 ? `rowspan="${cell.rowspan}"` : '',
          cell.color ? `class="kw-cell-${cell.color}" data-color="${cell.color}"` : '',
          grid.align[cell.column] ? `style="text-align:${grid.align[cell.column]}"` : '',
        ].filter(Boolean).join(' ')
        // An empty cell needs a line for the cursor to stand on.
        return `<${tag}${own ? ` ${own}` : ''}>${cellHtml(cell.markdown) || '<br>'}</${tag}>`
      })
      return `<tr>${cells.join('')}</tr>`
    }).join('')
  const head = grid.headerRow ? 1 : 0
  return `<table ${attributes}>${columns}${head ? `<thead>${rows(0, 1)}</thead>` : ''}${grid.rows > head ? `<tbody>${rows(head, grid.rows)}</tbody>` : ''}</table>`
}

const rowsOf = (table: Element): Element[] =>
  [...table.querySelectorAll(':scope > thead > tr, :scope > tbody > tr, :scope > tr, :scope > tfoot > tr')]

const cellsOf = (row: Element): HTMLTableCellElement[] =>
  [...row.children].filter((child): child is HTMLTableCellElement => /^t[dh]$/i.test(child.tagName))

const span = (cell: Element, name: 'colspan' | 'rowspan'): number => Math.max(1, Number.parseInt(cell.getAttribute(name) ?? '1', 10) || 1)

export const readTableGrid = (table: Element, cellMarkdown: (cell: Element) => string): TableGrid => {
  const header = table.getAttribute('data-header')
  const widths = table.getAttribute('data-widths')?.split(',').map(Number) ?? null
  const align = (table.getAttribute('data-align')?.split(',') ?? []).map((value) => (ALIGNS.has(value) ? value : '') as CellAlign)
  const rows = rowsOf(table).map((row) => cellsOf(row).map((cell): TableCellInput => {
    const color = cell.getAttribute('data-color')
    return { markdown: cellMarkdown(cell), colspan: span(cell, 'colspan'), rowspan: span(cell, 'rowspan'), color: isRichColor(color) ? color : null }
  }))
  return gridFromSpans(rows, {
    headerRow: header === null || header.includes('row'),
    headerColumn: header?.includes('column') ?? false,
    widths,
    align,
  })
}

/** Where each cell element begins in the grid. */
export const cellPositions = (table: Element): Map<HTMLTableCellElement, TablePosition> => {
  const taken = new Set<string>()
  const positions = new Map<HTMLTableCellElement, TablePosition>()
  rowsOf(table).forEach((row, r) => {
    let c = 0
    for (const cell of cellsOf(row)) {
      while (taken.has(`${r},${c}`)) c += 1
      for (let dr = 0; dr < span(cell, 'rowspan'); dr += 1) {
        for (let dc = 0; dc < span(cell, 'colspan'); dc += 1) taken.add(`${r + dr},${c + dc}`)
      }
      positions.set(cell, { row: r, column: c })
      c += span(cell, 'colspan')
    }
  })
  return positions
}

/** The cell that covers a position, or the nearest one. */
export const cellElementAt = (table: Element, { row, column }: TablePosition): HTMLTableCellElement | null => {
  let near: HTMLTableCellElement | null = null
  for (const [cell, at] of cellPositions(table)) {
    if (at.row <= row && at.column <= column) near = cell
    if (row >= at.row && row < at.row + span(cell, 'rowspan') && column >= at.column && column < at.column + span(cell, 'colspan')) return cell
  }
  return near
}

/** The cell that holds a node, within this editor. */
export const cellOfNode = (root: Element, node: Node | null | undefined): HTMLTableCellElement | null => {
  const element = node instanceof Element ? node : node?.parentElement
  const cell = element?.closest<HTMLTableCellElement>('td, th') ?? null
  return cell && root.contains(cell) ? cell : null
}
