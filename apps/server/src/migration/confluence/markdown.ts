/**
 * Writes the Markdown of a page. Text of the source can never become Markdown,
 * a link or HTML here, and the same input always gives the same output.
 */
import type { Block, Cell, Inline, ListItem } from './ir.ts'

/** What could only be written more simply than it was. */
export type Simplification = 'table-cells-merged' | 'table-cell-flattened' | 'layout-flattened'

type Note = (simplification: Simplification) => void

/** Only the platform writes placeholders for links; text of a source must not look like one. */
const PLACEHOLDER_LOOKALIKE = /kwref:/g

const escapeText = (value: string): string =>
  value
    .replace(/[\\`*_[\]<>~$]/g, '\\$&')
    .replace(/&(?=#?\w{1,32};)/g, '\\&')
    .replace(PLACEHOLDER_LOOKALIKE, 'kwref\\:')

/** Where a line would start a heading, a list or a rule. */
const escapeLineStart = (line: string): string =>
  line.trimStart().replace(/^([#+=|-]|:(?=::))/, '\\$1').replace(/^(\d{1,9})([.)])(?=\s|$)/, '$1\\$2')

const longestRun = (value: string, char: string): number => {
  let longest = 0
  let run = 0
  for (const next of value) {
    run = next === char ? run + 1 : 0
    if (run > longest) longest = run
  }
  return longest
}

/** Code cannot be escaped, so the lookalike gets an invisible joiner. */
const literal = (value: string): string => value.replace(PLACEHOLDER_LOOKALIKE, 'kwref\u2060:')

const plainOf = (inlines: readonly Inline[]): string =>
  inlines.map((inline) => (inline.t === 'text' ? inline.v : inline.t === 'break' ? ' ' : inline.t === 'image' ? inline.alt : plainOf(inline.c))).join('')

const codeSpan = (value: string): string => {
  const content = literal(value.replace(/\s*\n\s*/g, ' '))
  if (!content) return ''
  const fence = '`'.repeat(longestRun(content, '`') + 1)
  const pad = /^[` ]|[` ]$/.test(content) ? ' ' : ''
  return `${fence}${pad}${content}${pad}${fence}`
}

/** Markers must touch the words, so spaces go outside of them. */
const wrap = (marker: string, inner: string): string => {
  const core = inner.trim()
  if (!core) return inner
  const before = inner.slice(0, inner.length - inner.trimStart().length)
  const after = inner.slice(inner.trimEnd().length)
  return `${before}${marker}${core}${marker}${after}`
}

const MARKERS = { strong: '**', em: '*', strike: '~~' } as const

const inlinesOf = (inlines: readonly Inline[], isInLink = false): string => {
  let out = ''
  for (const inline of inlines) {
    if (inline.t === 'text') out += escapeText(inline.v)
    else if (inline.t === 'break') out += '\\\n'
    else if (inline.t === 'image') out += `![${escapeText(inline.alt).replace(/\s+/g, ' ')}](${inline.src})`
    else if (inline.t === 'link') {
      // A link cannot contain another one.
      if (isInLink) out += inlinesOf(inline.c, true)
      else {
        const label = inlinesOf(inline.c, true).replace(/\\\n/g, ' ').trim()
        out += `[${label || escapeText(inline.href.startsWith('kwref:') ? 'link' : inline.href)}](${inline.href})`
      }
    } else if (inline.m === 'code') out += codeSpan(plainOf(inline.c))
    else {
      const inner = inlinesOf(inline.c, isInLink)
      // `**a****b**` is not two bold words, so neighbours of the same mark become one.
      const marker = MARKERS[inline.m]
      const wrapped = wrap(marker, inner)
      if (wrapped.startsWith(marker) && out.endsWith(marker) && !out.endsWith(`\\${marker}`)) {
        out = out.slice(0, -marker.length) + wrapped.slice(marker.length)
      } else out += wrapped
    }
  }
  return out
}

/** Without breaks and spaces at the ends of the paragraph. */
const paragraphOf = (inlines: readonly Inline[]): string =>
  inlinesOf(inlines)
    .split('\\\n')
    .map(escapeLineStart)
    .map((line) => line.replace(/\s+$/, ''))
    .join('\\\n')
    .replace(/^(\\\n)+|(\\\n)+$/g, '')

const lineOf = (inlines: readonly Inline[]): string => inlinesOf(inlines).replace(/\\\n/g, ' ').replace(/\s*\n\s*/g, ' ').trim()

const indent = (value: string, width: number): string =>
  value.split('\n').map((line) => (line ? ' '.repeat(width) + line : line)).join('\n')

const fenceFor = (content: string): string => '`'.repeat(Math.max(3, longestRun(content, '`') + 1))

const fenced = (info: string, content: string): string => {
  const fence = fenceFor(content)
  return `${fence}${info}\n${content}${content && !content.endsWith('\n') ? '\n' : ''}${fence}`
}

const oneLine = (value: string): string => literal(value.replace(/\s+/g, ' ').trim())

const listOf = (items: readonly ListItem[], ordered: boolean, start: number, bullet: string, note: Note): string =>
  items.map(({ done, blocks }, index) => {
    const marker = ordered ? `${start + index}. ` : `${bullet} `
    const task = done === undefined ? '' : `[${done ? 'x' : ' '}] `
    const body = blocksOf(blocks, note, '\n')
    return `${marker}${task}${indent(body, marker.length).slice(marker.length)}`.trimEnd()
  }).join('\n')

/** Merged cells become their first cell and empty ones. */
const gridOf = (rows: ReadonlyArray<readonly Cell[]>, note: Note): Array<Array<Cell | null>> => {
  const grid: Array<Array<Cell | null>> = rows.map(() => [])
  rows.forEach((cells, row) => {
    let column = 0
    for (const cell of cells) {
      while (grid[row]![column] !== undefined) column += 1
      const width = Math.max(1, Math.min(cell.colspan, 100))
      const height = Math.max(1, Math.min(cell.rowspan, rows.length - row))
      if (width > 1 || height > 1) note('table-cells-merged')
      for (let down = 0; down < height; down += 1) {
        for (let across = 0; across < width; across += 1) grid[row + down]![column + across] = down || across ? null : cell
      }
      column += width
    }
  })
  return grid
}

const cellOf = (cell: Cell | null | undefined, note: Note): string => {
  if (!cell) return ''
  const { blocks } = cell
  if (blocks.length > 1 || blocks.some((block) => block.t !== 'paragraph') || blocks.some((block) => block.t === 'paragraph' && block.c.some(({ t }) => t === 'break'))) {
    note('table-cell-flattened')
  }
  const parts = blocks.map((block): string => {
    if (block.t === 'paragraph' || block.t === 'heading') return lineOf(block.c)
    if (block.t === 'code') return codeSpan(block.text.trim())
    if (block.t === 'list') {
      return block.items.map(({ done, blocks: inner }) =>
        `${done === undefined ? '•' : done ? '☑' : '☐'} ${cellOf({ header: false, colspan: 1, rowspan: 1, blocks: inner }, note)}`).join(' ')
    }
    if (block.t === 'table') return block.rows.flatMap((row) => row.map((inner) => cellOf(inner, note))).filter(Boolean).join(' / ')
    if (block.t === 'columns') return block.columns.map((column) => cellOf({ header: false, colspan: 1, rowspan: 1, blocks: column }, note)).join(' / ')
    if (block.t === 'quote' || block.t === 'callout') {
      const title = block.t === 'callout' && block.title ? `${escapeText(block.title)}: ` : ''
      return title + cellOf({ header: false, colspan: 1, rowspan: 1, blocks: block.c }, note)
    }
    if (block.t === 'embed') return `[${escapeText(block.title || block.url)}](${block.url})`
    return ''
  })
  // A pipe would end the cell, also inside code.
  return parts.filter(Boolean).join(' ').replace(/(?<!\\)((?:\\\\)*)\|/g, '$1\\|')
}

const tableOf = (rows: ReadonlyArray<readonly Cell[]>, note: Note): string => {
  const grid = gridOf(rows, note)
  const width = Math.max(1, ...grid.map((row) => row.length))
  const line = (cells: readonly string[]): string => `| ${cells.join(' | ')} |`
  const texts = grid.map((row) => Array.from({ length: width }, (_, column) => cellOf(row[column], note)))
  const hasHeader = rows[0]?.length !== 0 && (rows[0]?.every((cell) => cell.header) ?? false)
  const header = hasHeader ? texts[0]! : Array.from({ length: width }, () => '')
  const body = hasHeader ? texts.slice(1) : texts
  return [line(header), line(header.map(() => '---')), ...body.map(line)].join('\n')
}

const blockOf = (block: Block, bullet: string, note: Note): string => {
  switch (block.t) {
    case 'paragraph': return paragraphOf(block.c)
    case 'heading': {
      const words = lineOf(block.c).replace(/(\s)#+$/, '$1\\#')
      return words ? `${'#'.repeat(Math.max(1, Math.min(block.level, 6)))} ${words}` : ''
    }
    case 'list': return listOf(block.items, block.ordered, block.start, bullet, note)
    case 'table': return block.rows.length ? tableOf(block.rows, note) : ''
    case 'code': return fenced(block.language.replace(/[^\w+#.-]/g, ''), literal(block.text))
    case 'quote': return blocksOf(block.c, note).split('\n').map((line) => (line ? `> ${line}` : '>')).join('\n')
    case 'callout': {
      const body = blocksOf(block.c, note)
      const title = block.title ? oneLine(block.title) : ''
      return fenced('callout', [`type: ${block.type}`, ...(title ? [`title: ${title}`] : []), ...(body ? ['', body] : [])].join('\n'))
    }
    case 'columns':
      if (block.columns.length > 1) note('layout-flattened')
      return block.columns.map((column) => blocksOf(column, note)).filter(Boolean).join('\n\n')
    case 'embed': return fenced('embed', [`url: ${block.url}`, ...(block.title ? [`title: ${oneLine(block.title)}`] : [])].join('\n'))
    case 'recent': return fenced('recent', `limit: ${block.limit}`)
    case 'rule': return '***'
  }
}

const blocksOf = (blocks: readonly Block[], note: Note, separator = '\n\n'): string => {
  let out = ''
  let previous: Block | undefined
  let bullet = '-'
  for (const block of blocks) {
    // Two lists in a row would otherwise be read as one.
    bullet = block.t === 'list' && previous?.t === 'list' ? (bullet === '-' ? '*' : '-') : '-'
    const written = blockOf(block, bullet, note)
    if (!written) continue
    // Only a nested list may follow its item without an empty line.
    const gap = !out ? '' : separator === '\n' && block.t === 'list' ? '\n' : '\n\n'
    out += gap + written
    previous = block
  }
  return out
}

export const writeMarkdown = (blocks: readonly Block[], note: Note = () => {}): string => blocksOf(blocks, note)
