/** Changes to the blocks of the visual editor: where new ones go, and what its tools do. */
import {
  cellAt,
  deleteColumn,
  deleteRow,
  insertColumn,
  insertRow,
  MAX_COLUMN_WEIGHT,
  MAX_COLUMNS,
  mergeCells,
  resizeColumn,
  setCellColor,
  setHeaders,
  splitCell,
  type RichColor,
  type TableGrid,
  type TablePosition,
} from '@kawaii-wiki/core'
import type { MarkdownFeatureSettings } from './markdownEnhance'
import { inlineDomToMarkdown, inlineEditableHtml } from './visualMarkdown'
import { cellElementAt, cellPositions, readTableGrid, tableHtml } from './visualTable'

/** The frames of the blocks that a text offers to other places. */
const FRAME = '[data-md-synced]'
/** What says something without any text, and is selected or not as one thing. */
const WHOLE = 'img, hr, video, audio, iframe, input, [contenteditable="false"]'
/** Elements that hold blocks. */
const CONTAINERS = '.kw-column, [data-callout-body]'
/** Blocks that are written as a fence. The fence of a callout would end where theirs begins. */
const FENCED = '[data-md-block="synced"], [data-md-block="embed"], [data-md-block="callout"], pre'

export const elementOf = (node: Node | null | undefined): Element | null =>
  node instanceof Element ? node : node?.parentElement ?? null

/** The element within the editor that holds a node and matches, or null. */
export const closestIn = <T extends Element = HTMLElement>(root: Element, node: Node | null | undefined, selector: string): T | null => {
  const found = elementOf(node)?.closest<T>(selector) ?? null
  return found && found !== root && root.contains(found) ? found : null
}

export const placeCaret = (node: Node, atEnd = false): void => {
  const selection = window.getSelection()
  if (!selection) return
  const range = document.createRange()
  range.selectNodeContents(node)
  range.collapse(!atEnd)
  selection.removeAllRanges()
  selection.addRange(range)
}

const endOf = (element: Node): [Node, number] => {
  let node = element
  while (node.lastChild && !(node.lastChild instanceof Element && node.lastChild.matches(`br, ${WHOLE}`))) node = node.lastChild
  return [node, node instanceof Text ? node.length : node.childNodes.length]
}

/**
 * A browser that deletes or types over a selection which runs from a block to the
 * start of what follows pulls that line into the block. Nothing of the line is
 * selected, so the selection ends where the block does.
 */
export const endAtFrame = (root: HTMLElement, selection: Selection): void => {
  const range = selection.getRangeAt(0)
  const frame = closestIn(root, range.startContainer, FRAME)
  if (!frame || frame.contains(range.endContainer)) return
  const beyond = range.cloneRange()
  beyond.setStartAfter(frame)
  if (beyond.toString().trim() || beyond.cloneContents().querySelector(WHOLE)) return
  selection.setBaseAndExtent(range.startContainer, range.startOffset, ...endOf(frame))
}

/**
 * The frames whose whole content a selection takes, with more than the inside of
 * the frame. What such a frame holds after a deletion was never part of its block.
 */
export const framesTakenBy = (root: HTMLElement, range: Range): HTMLElement[] =>
  [...root.querySelectorAll<HTMLElement>(FRAME)].filter((frame) => {
    if (!range.intersectsNode(frame) || (frame.contains(range.startContainer) && frame.contains(range.endContainer))) return false
    const all = document.createRange()
    all.selectNodeContents(frame)
    const part = range.cloneRange()
    if (part.compareBoundaryPoints(Range.START_TO_START, all) < 0) part.setStart(all.startContainer, all.startOffset)
    if (part.compareBoundaryPoints(Range.END_TO_END, all) > 0) part.setEnd(all.endContainer, all.endOffset)
    const taken = part.cloneContents()
    return taken.textContent === frame.textContent && taken.querySelectorAll(WHOLE).length === frame.querySelectorAll(WHOLE).length
  })

const emptyParagraph = (): HTMLParagraphElement => {
  const paragraph = document.createElement('p')
  paragraph.append(document.createElement('br'))
  return paragraph
}

const isEmptyParagraph = (element: Element): boolean =>
  element.tagName === 'P' && !element.textContent?.replace(/\u200b/g, '').trim() && !element.querySelector('img, time, .kw-status, a')

/** The block, or the loose text, that holds a place, and the element that holds blocks like it. */
const blockAt = (root: HTMLElement, range: Range | null): { container: Element; block: ChildNode | null } => {
  const element = range && elementOf(range.startContainer)
  if (!range || !element || !root.contains(element)) return { container: root, block: null }
  const container = closestIn(root, element, CONTAINERS) ?? root
  if (range.startContainer === container) {
    return { container, block: container.childNodes[Math.max(0, range.startOffset - 1)] ?? null }
  }
  let block: Node = range.startContainer
  while (block.parentNode && block.parentNode !== container) block = block.parentNode
  return { container, block: block as ChildNode }
}

/**
 * Puts blocks after the one with the cursor, never inside it, and returns the
 * first. A line to go on writing in follows them. What a callout cannot hold
 * goes after the callout.
 */
export const insertBlocks = (root: HTMLElement, range: Range | null, html: string): Element | null => {
  const template = document.createElement('template')
  template.innerHTML = html
  const added = [...template.content.children]
  if (!added.length) return null
  let { container, block } = blockAt(root, range)
  const callout = closestIn(root, container, '[data-md-block="callout"]')
  if (callout && added.some((element) => element.matches(FENCED) || element.querySelector(FENCED))) {
    container = callout.parentElement!
    block = callout
  }
  if (block instanceof Element && isEmptyParagraph(block)) block.replaceWith(...added)
  else if (block) block.after(...added)
  else container.append(...added)
  const last = added.at(-1)!
  if (last.tagName !== 'P' && last.nextElementSibling?.tagName !== 'P') last.after(emptyParagraph())
  return added[0]!
}

/** Where the cursor goes in a new block: its first place to write, or the line after it. */
export const enterBlock = (block: Element): void => {
  const inside = block.matches('table') ? block.querySelector('th, td') : block.querySelector('.kw-column > *')
  if (inside) placeCaret(inside)
  else if (block.tagName === 'P') placeCaret(block, true)
  else if (block.nextElementSibling) placeCaret(block.nextElementSibling)
}

/** Takes a block away and leaves the cursor where it was. */
export const removeBlock = (block: Element): void => {
  let next = block.nextElementSibling ?? block.previousElementSibling
  if (!next) {
    next = emptyParagraph()
    block.after(next)
  }
  block.remove()
  placeCaret(next)
}

// ----- tables -----

export type TableAction =
  | 'row-above' | 'row-below' | 'row-delete'
  | 'column-left' | 'column-right' | 'column-delete'
  | 'merge' | 'merge-right' | 'merge-down' | 'split'
  | 'header-row' | 'header-column'
  | 'wider' | 'narrower' | 'auto-width'
  | 'color' | 'delete'

const changedGrid = (
  grid: TableGrid,
  action: TableAction,
  at: TablePosition,
  selected: readonly TablePosition[],
  color: RichColor | null,
): { grid: TableGrid; at: TablePosition } | null => {
  const cell = cellAt(grid, at.row, at.column)
  if (!cell) return null
  const to = (next: TableGrid | null, position: TablePosition = at): { grid: TableGrid; at: TablePosition } | null =>
    next && { grid: next, at: { row: Math.min(position.row, next.rows - 1), column: Math.min(position.column, next.columns - 1) } }
  switch (action) {
    case 'row-above': return to(insertRow(grid, at.row), { row: at.row + 1, column: at.column })
    case 'row-below': return to(insertRow(grid, cell.row + cell.rowspan))
    case 'row-delete': return to(deleteRow(grid, at.row))
    case 'column-left': return to(insertColumn(grid, at.column), { row: at.row, column: at.column + 1 })
    case 'column-right': return to(insertColumn(grid, cell.column + cell.colspan))
    case 'column-delete': return to(deleteColumn(grid, at.column))
    case 'merge': {
      const rows = selected.map(({ row }) => row)
      const columns = selected.map(({ column }) => column)
      const from = { row: Math.min(...rows), column: Math.min(...columns) }
      return to(mergeCells(grid, from, { row: Math.max(...rows), column: Math.max(...columns) }), from)
    }
    case 'merge-right': return to(mergeCells(grid, cell, { row: cell.row, column: cell.column + cell.colspan }), cell)
    case 'merge-down': return to(mergeCells(grid, cell, { row: cell.row + cell.rowspan, column: cell.column }), cell)
    case 'split': return to(splitCell(grid, at), cell)
    case 'header-row': return to(setHeaders(grid, { row: !grid.headerRow }))
    case 'header-column': return to(setHeaders(grid, { column: !grid.headerColumn }))
    case 'wider': return to(resizeColumn(grid, at.column, 10))
    case 'narrower': return to(resizeColumn(grid, at.column, -10))
    case 'auto-width': return to({ ...grid, widths: null })
    case 'color': return to(setCellColor(grid, selected, color))
    case 'delete': return null
  }
}

export interface TableChange {
  readonly table: HTMLTableElement
  readonly cell: HTMLTableCellElement
  /** Where the cursor is now, from 1. */
  readonly row: number
  readonly column: number
}

/**
 * Changes a table of the editor and draws it anew. `cells` are the selected
 * ones, the one with the cursor first. Null when it cannot be done.
 */
export const changeTable = (
  table: HTMLTableElement,
  action: Exclude<TableAction, 'delete'>,
  cells: readonly HTMLTableCellElement[],
  features: MarkdownFeatureSettings,
  color: RichColor | null = null,
): TableChange | null => {
  const positions = cellPositions(table)
  const selected = cells.flatMap((cell) => positions.get(cell) ?? [])
  if (!selected.length) return null
  const result = changedGrid(readTableGrid(table, inlineDomToMarkdown), action, selected[0]!, selected, color)
  if (!result) return null
  const template = document.createElement('template')
  template.innerHTML = tableHtml(result.grid, (markdown) => inlineEditableHtml(markdown, features))
  const next = template.content.querySelector('table')!
  table.replaceWith(next)
  const cell = cellElementAt(next, result.at)!
  return { table: next, cell, row: result.at.row + 1, column: result.at.column + 1 }
}

/** The cell before or after this one, in reading order. */
export const neighbourCell = (table: Element, cell: HTMLTableCellElement, step: 1 | -1): HTMLTableCellElement | null => {
  const cells = [...cellPositions(table).keys()]
  return cells[cells.indexOf(cell) + step] ?? null
}

export const cellBelow = (table: Element, cell: HTMLTableCellElement): HTMLTableCellElement | null => {
  const at = cellPositions(table).get(cell)
  const next = at && cellElementAt(table, { row: at.row + cell.rowSpan, column: at.column })
  return next && next !== cell ? next : null
}

// ----- columns -----

export type ColumnAction = 'add' | 'remove' | 'wider' | 'narrower' | 'unwrap'

const columnsIn = (container: Element): HTMLElement[] =>
  [...container.children].filter((child): child is HTMLElement => child.classList.contains('kw-column'))

const setWidth = (column: HTMLElement, width: number): void => {
  column.dataset.width = String(width)
  column.style.setProperty('--kw-width', String(width))
}

const newColumn = (): HTMLElement => {
  const column = document.createElement('div')
  column.className = 'kw-column'
  column.append(emptyParagraph())
  setWidth(column, 1)
  return column
}

/** Takes the columns away and keeps what they hold, one after the other. */
const unwrap = (container: Element): Element => {
  const blocks = columnsIn(container).flatMap((column) => [...column.children]).filter((block) => !isEmptyParagraph(block))
  const kept = blocks.length ? blocks : [emptyParagraph()]
  container.replaceWith(...kept)
  return kept[0]!
}

/** Changes the columns around one of them. Returns where the cursor goes, or null when it cannot be done. */
export const changeColumns = (column: HTMLElement, action: ColumnAction): Element | null => {
  const container = column.parentElement
  if (!container) return null
  const columns = columnsIn(container)
  const width = Number(column.dataset.width) || 1
  if (action === 'unwrap') return unwrap(container)
  if (action === 'add') {
    if (columns.length >= MAX_COLUMNS) return null
    const added = newColumn()
    column.after(added)
    return added.firstElementChild
  }
  if (action === 'remove') {
    const index = columns.indexOf(column)
    const other = columns[index - 1] ?? columns[index + 1]
    if (!other) return null
    const moved = [...column.children].filter((block) => !isEmptyParagraph(block))
    if (index > 0) other.append(...moved)
    else other.prepend(...moved)
    column.remove()
    return columns.length === 2 ? unwrap(container) : other.firstElementChild
  }
  const next = width + (action === 'wider' ? 1 : -1)
  if (next < 1 || next > MAX_COLUMN_WEIGHT) return null
  setWidth(column, next)
  return column.firstElementChild
}
