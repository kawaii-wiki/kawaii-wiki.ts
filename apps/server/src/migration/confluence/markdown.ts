/**
 * Writes the Markdown of a page. Text of the source can never become Markdown,
 * a link or HTML here, and the same input always gives the same output.
 */
import {
  columnsMarkdown, dateMarkdown, MAX_COLUMNS, MAX_TABLE_COLUMNS, statusMarkdown, SYNCED_FENCE, syncedSourceMarkdown, tableMarkdown,
} from '@kawaii-wiki/core'
import { MigrationSourceError } from '../errors.ts'
import { syncedMarker } from '../synced.ts'
import { type Block, type Cell, type Inline, type ListItem, paragraph } from './ir.ts'

/** What could only be written more simply than it was. */
export type Simplification =
  'table-cells-merged' | 'table-header-cells' | 'table-cell-flattened' | 'layout-flattened' | 'too-deep' | 'tabs-flattened' | 'include-linked'

type Note = (simplification: Simplification) => void

interface Writing {
  readonly note: Note
  /** The text of a page may not grow beyond this many characters. */
  readonly limit: number
  /** In how many lists, quotes and boxes the writer is. */
  depth: number
  /** The writer is inside a block that other places show, or in what stands for one: no block can stand there. */
  isInBlock: boolean
  /** The ids of the blocks that the page offers so far: of two with one id, only the first can be named. */
  readonly blocks: Set<string>
}

/** Each level indents or prefixes every line inside it, so deeper content stays at the level it reached. */
const MAX_NESTING = 16
/** A few merged cells can ask for millions of empty ones. */
const MAX_CELLS = 50_000

/** Fences that the wiki shows as something of its own. Code of a page does not turn into them. */
export const RESERVED_FENCES: ReadonlySet<string> = new Set([
  'base', 'callout', 'embed', 'event', 'hero', 'infobox', 'links', 'mermaid', 'pages', 'popular', 'profile', 'recent',
  'social', 'synced', 'tabs', 'twitch', 'youtube', 'youtube-latest',
])

const assertFits = (written: string | number, writing: Writing): void => {
  if ((typeof written === 'number' ? written : written.length) > writing.limit) {
    throw new MigrationSourceError('too-large', 'The text of the page is too large.')
  }
}

/** Only the platform writes placeholders for links; text of a source must not look like one. */
const PLACEHOLDER_LOOKALIKE = /kwref:/g

/** Marks a placeholder that the converter wrote itself. No text of the source keeps a zero byte. */
const OWN = '\u0000'
const own = (address: string): string => (address.startsWith('kwref:') ? `${OWN}${address}` : address)

/** Databases refuse the zero byte, and taking it out later could make a placeholder of what surrounds it. */
const withoutZeros = (value: string): string => value.replaceAll('\u0000', '')

const escapeText = (value: string): string =>
  withoutZeros(value)
    .replace(/[\\`*_[\]<>~$]/g, '\\$&')
    .replace(/&(?=#?\w{1,32};)/g, '\\&')
    .replace(PLACEHOLDER_LOOKALIKE, 'kwref\\:')

/** Where a line would start a heading, a list or a rule. */
const escapeLineStart = (line: string): string =>
  line.trimStart().replace(/^([#+=|-]|:(?=::))/, '\\$1').replace(/^(\d{1,9})([.)])(?=\s|$)/, '$1\\$2')
    // The mark of a footnote before a colon would read as the note itself.
    .replace(/^(\[\^\d+\]):/, '$1\\:')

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
const literal = (value: string): string => withoutZeros(value).replace(PLACEHOLDER_LOOKALIKE, 'kwref\u2060:')

/** A line break with the space around it becomes one space. Looks at each run of space once. */
const oneSpaceForBreaks = (value: string): string => value.replace(/\s+/g, (space) => (space.includes('\n') ? ' ' : space))

/**
 * TeX cannot be escaped, and whatever draws no formulas, such as the search for
 * mentions, reads it as Markdown. A space keeps a link, a mention, an address in
 * angle brackets or a label from forming; TeX ignores it in a formula. A
 * backtick or three tildes would start code, and with it a macro of the wiki.
 */
const tex = (value: string): string =>
  literal(value)
    // In TeX `\lq` is the quote that a backtick writes. `` \` `` is the grave accent, of
    // text as of formulas once the letter carries it: `\grave` is for formulas only.
    .replace(/(?<!\\)(\\*)`([ \t]*(?:\{\\?[ij]\}|\\[ij](?![A-Za-z])|\{[A-Za-z]\}|[A-Za-z]))?/g, (_match: string, slashes: string, next = '') => {
      if (slashes.length % 2 === 0) return `${slashes}\\lq ${next}`
      const letter = next.replace(/[^A-Za-z]/g, '')
      return `${slashes.slice(1)}${letter ? `${letter}\u0300`.normalize('NFC') : '\\grave '}`
    })
    .replace(/~{3,}/g, (tildes: string) => Array.from(tildes).join(' '))
    // A dollar sign of the formula itself would end it early.
    .replace(/(?<!\\)(\\*)\$/g, (dollar: string, slashes: string) => (slashes.length % 2 ? dollar : `${slashes}\\$`))
    .replace(/\](?=[([:])/g, '] ')
    .replace(/\[(?=\[)/g, '[ ')
    .replace(/<(?=[A-Za-z!/?])/g, '< ')
    .replace(/:(?=(?:status|date)\[)/g, ': ')

const inlineTex = (value: string): string => {
  const content = tex(value.replace(/\s+/g, ' ').trim())
  if (!content) return ''
  // A backslash at the end would escape the mark that closes the formula.
  const trailing = content.length - content.replace(/(?<!\\)\\+$/, '').length
  return `$${content}${trailing % 2 ? '{}' : ''}$`
}

const blockTex = (value: string): string => {
  const content = tex(value.replaceAll('$$', ' ')).replace(/\n(?:[ \t]*\n)+/g, '\n').trim()
  return content ? `$$\n${content}\n$$` : ''
}

const plainOf = (inlines: readonly Inline[]): string =>
  inlines.map((inline) => {
    if (inline.t === 'text' || inline.t === 'status' || inline.t === 'date' || inline.t === 'math') return inline.v
    if (inline.t === 'note') return ''
    return inline.t === 'break' ? ' ' : inline.t === 'image' ? inline.alt : plainOf(inline.c)
  }).join('')

const codeSpan = (value: string): string => {
  const content = literal(oneSpaceForBreaks(value))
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
  // In parts, so that joining two marks does not copy all that was written before them.
  const parts: string[] = []
  // Nothing is added for nothing, so that the last part says how the text ends.
  const add = (part: string): void => { if (part) parts.push(part) }
  for (const inline of inlines) {
    if (inline.t === 'text') add(escapeText(inline.v))
    else if (inline.t === 'break') add('\\\n')
    else if (inline.t === 'note') add(`[^${inline.n}]`)
    else if (inline.t === 'status') add(statusMarkdown({ text: literal(inline.v), color: inline.color }))
    else if (inline.t === 'date') add(dateMarkdown(inline.v) || escapeText(inline.v))
    else if (inline.t === 'math') {
      // Two formulas side by side would read as one.
      const written = inlineTex(inline.v)
      add(written && (parts.at(-1) ?? '').endsWith('$') ? ` ${written}` : written)
    }
    else if (inline.t === 'image') add(`![${escapeText(inline.alt).replace(/\s+/g, ' ')}](${own(inline.src)})`)
    else if (inline.t === 'link') {
      // A link cannot contain another one.
      if (isInLink) add(inlinesOf(inline.c, true))
      else {
        const label = inlinesOf(inline.c, true).replace(/\\\n/g, ' ').trim()
        add(`[${label || escapeText(inline.href.startsWith('kwref:') ? 'link' : inline.href)}](${own(inline.href)})`)
      }
    } else if (inline.m === 'code') add(codeSpan(plainOf(inline.c)))
    else {
      const inner = inlinesOf(inline.c, isInLink)
      // `**a****b**` is not two bold words, so neighbours of the same mark become one.
      const marker = MARKERS[inline.m]
      const wrapped = wrap(marker, inner)
      const last = parts.at(-1) ?? ''
      if (wrapped.startsWith(marker) && last.endsWith(marker) && !last.endsWith(`\\${marker}`)) {
        parts[parts.length - 1] = last.slice(0, -marker.length)
        add(wrapped.slice(marker.length))
      } else add(wrapped)
    }
  }
  return parts.join('')
}

const trimBreaks = (value: string): string => {
  let start = 0
  let end = value.length
  while (value.startsWith('\\\n', start)) start += 2
  while (end - 2 >= start && value.startsWith('\\\n', end - 2)) end -= 2
  return value.slice(start, end)
}

/** Without breaks and spaces at the ends of the paragraph. */
const paragraphOf = (inlines: readonly Inline[]): string =>
  trimBreaks(inlinesOf(inlines)
    .split('\\\n')
    .map(escapeLineStart)
    .map((line) => line.trimEnd())
    .join('\\\n'))

const lineOf = (inlines: readonly Inline[]): string => oneSpaceForBreaks(inlinesOf(inlines).replace(/\\\n/g, ' ')).trim()

const indent = (value: string, width: number): string =>
  value.split('\n').map((line) => (line ? ' '.repeat(width) + line : line)).join('\n')

const fenceFor = (content: string): string => '`'.repeat(Math.max(3, longestRun(content, '`') + 1))

const fenced = (info: string, content: string): string => {
  const fence = fenceFor(content)
  return `${fence}${info}\n${content}${content && !content.endsWith('\n') ? '\n' : ''}${fence}`
}

const oneLine = (value: string): string => literal(value.replace(/\s+/g, ' ').trim())

const nested = (blocks: readonly Block[], writing: Writing, separator?: string): string => {
  writing.depth += 1
  const written = blocksOf(blocks, writing, separator)
  writing.depth -= 1
  return written
}

/** Behind the box of a task, the first line is text: nothing that needs a line of its own can begin there. */
const asTaskText = (blocks: readonly Block[]): readonly Block[] => {
  const [first, ...rest] = blocks
  if (first?.t === 'synced') return [paragraph(first.fallback), ...rest]
  return first?.t === 'synced-source' ? [...first.c, ...rest] : blocks
}

const listOf = (items: readonly ListItem[], ordered: boolean, start: number, bullet: string, writing: Writing): string =>
  items.map(({ done, blocks }, index) => {
    const marker = ordered ? `${start + index}. ` : `${bullet} `
    const task = done === undefined ? '' : `[${done ? 'x' : ' '}] `
    const body = nested(done === undefined ? blocks : asTaskText(blocks), writing, '\n')
    return `${marker}${task}${indent(body, marker.length).slice(marker.length)}`.trimEnd()
  }).join('\n')

/**
 * The cells at their places, and each with the span that is kept of it. A grid
 * alone, for a table too large to merge, has a merged cell once and empty ones.
 */
const gridOf = (rows: ReadonlyArray<readonly Cell[]>): { grid: Array<Array<Cell | null>>; placed: Cell[][] } => {
  const grid: Array<Array<Cell | null>> = rows.map(() => [])
  const placed: Cell[][] = rows.map(() => [])
  let taken = 0
  rows.forEach((cells, row) => {
    let column = 0
    for (const cell of cells) {
      while (grid[row]![column] !== undefined) column += 1
      let width = Math.max(1, Math.min(cell.colspan, 100))
      let height = Math.max(1, Math.min(cell.rowspan, rows.length - row))
      // A table that claims more cells than a real one has keeps each cell once.
      if (taken + width * height > MAX_CELLS) width = height = 1
      taken += width * height
      placed[row]!.push({ ...cell, colspan: width, rowspan: height })
      for (let down = 0; down < height; down += 1) {
        for (let across = 0; across < width; across += 1) grid[row + down]![column + across] = down || across ? null : cell
      }
      column += width
    }
  })
  return { grid, placed }
}

const cellOf = (cell: Cell | null | undefined, note: Note): string => {
  if (!cell) return ''
  // A cell holds one line: what another page shows becomes the link there.
  const blocks = cell.blocks.flatMap((block): readonly Block[] => {
    if (block.t === 'synced') note('include-linked')
    return block.t === 'synced' ? [paragraph(block.fallback)] : block.t === 'synced-source' ? block.c : [block]
  })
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
    // A pipe inside a formula would end the cell.
    if (block.t === 'formula') return inlineTex(block.v.replaceAll('|', '\\vert '))
    if (block.t === 'diagram') return codeSpan(block.v.trim())
    if (block.t === 'tabs') {
      return block.tabs.map((tab) => `${escapeText(tab.title)}: ${cellOf({ header: false, colspan: 1, rowspan: 1, blocks: tab.c }, note)}`).join(' / ')
    }
    return ''
  })
  return parts.filter(Boolean).join(' ')
}

const tableOf = (rows: ReadonlyArray<readonly Cell[]>, writing: Writing): string => {
  const { grid, placed } = gridOf(rows)
  const width = grid.reduce((widest, row) => Math.max(widest, row.length), 1)
  let size = 0
  const written = (cell: Cell | null | undefined): string => {
    const markdown = cellOf(cell, writing.note)
    size += markdown.length + 3
    assertFits(size, writing)
    return markdown
  }
  if (width * grid.length <= MAX_CELLS && width <= MAX_TABLE_COLUMNS) {
    const built = tableMarkdown({
      rows: placed.map((cells) => cells.map((cell) => ({
        markdown: written(cell), colspan: cell.colspan, rowspan: cell.rowspan, header: cell.header, color: cell.color ?? null,
      }))),
    })
    if (built.lost.includes('header-rowspan')) writing.note('table-cells-merged')
    if (built.lost.includes('header-cells')) writing.note('table-header-cells')
    assertFits(built.markdown, writing)
    return built.markdown
  }
  // Too large to fill up, or wider than cells have names: rows keep the cells that they have, under an
  // empty head, and nothing is merged.
  if (placed.some((cells) => cells.some(({ colspan, rowspan }) => colspan > 1 || rowspan > 1))) writing.note('table-cells-merged')
  const line = (cells: readonly string[]): string => `| ${cells.join(' | ')} |`
  // A pipe would end the cell, also inside code.
  const cellsOf = (row: ReadonlyArray<Cell | null>): string[] =>
    Array.from({ length: Math.max(1, row.length) }, (_, column) => written(row[column]).replace(/\|/g, '\\|'))
  const header = Array.from({ length: width }, () => '')
  return [line(header), line(header.map(() => '---')), ...grid.map((row) => line(cellsOf(row)))].join('\n')
}

/**
 * The tabs of the wiki divide their text at every line that reads as a heading,
 * also inside code. Tabs that hold such a line follow one another instead.
 */
const tabsOf = (tabs: ReadonlyArray<{ readonly title: string; readonly c: readonly Block[] }>, writing: Writing): string => {
  // The wiki reads a tab title as Markdown.
  const written = tabs.map(({ title, c }, index) => ({ title: escapeText(oneLine(title)) || `${index + 1}`, body: nested(c, writing) }))
  if (!written.length) return ''
  if (writing.depth < MAX_NESTING && !written.some(({ body }) => /^#{1,6}\s/m.test(body))) {
    return fenced('tabs', written.map(({ title, body }) => `## ${title}${body ? `\n\n${body}` : ''}`).join('\n\n'))
  }
  writing.note('tabs-flattened')
  return written.map(({ title, body }) => [`**${title}**`, body].filter(Boolean).join('\n\n')).join('\n\n')
}

const blockOf = (block: Block, bullet: string, writing: Writing): string => {
  const isDeep = writing.depth >= MAX_NESTING
  if (isDeep && (block.t === 'list' || block.t === 'quote' || block.t === 'callout')) writing.note('too-deep')
  switch (block.t) {
    case 'paragraph': return paragraphOf(block.c)
    case 'heading': {
      const words = lineOf(block.c).replace(/(\s)#+$/, '$1\\#')
      return words ? `${'#'.repeat(Math.max(1, Math.min(block.level, 6)))} ${words}` : ''
    }
    case 'list':
      return isDeep
        ? blocksOf(block.items.flatMap((item) => item.blocks), writing)
        : listOf(block.items, block.ordered, block.start, bullet, writing)
    case 'table': return block.rows.length ? tableOf(block.rows, writing) : ''
    case 'code': {
      const language = block.language.replace(/[^\w+#.-]/g, '')
      return fenced(RESERVED_FENCES.has(language.toLowerCase()) ? '' : language, literal(block.text))
    }
    case 'quote':
      return isDeep
        ? blocksOf(block.c, writing)
        : nested(block.c, writing).split('\n').map((line) => (line ? `> ${line}` : '>')).join('\n')
    case 'callout': {
      const title = block.title ? oneLine(block.title) : ''
      if (isDeep) return [title ? escapeText(title) : '', blocksOf(block.c, writing)].filter(Boolean).join('\n\n')
      const body = nested(block.c, writing)
      return fenced('callout', [`type: ${block.type}`, ...(title ? [`title: ${title}`] : []), ...(body ? ['', body] : [])].join('\n'))
    }
    case 'columns': {
      // Columns of the wiki stand in the page itself, not in a list, a box or other columns.
      if (writing.depth > 0) {
        if (block.columns.length > 1) writing.note('layout-flattened')
        return block.columns.map((column) => blocksOf(column, writing)).filter(Boolean).join('\n\n')
      }
      if (block.columns.length > MAX_COLUMNS) writing.note('layout-flattened')
      return columnsMarkdown(block.columns.map((column, index) => ({ markdown: nested(column, writing), width: block.widths?.[index] })))
    }
    case 'embed':
      return fenced('embed', [
        `url: ${block.url}`, ...(block.title ? [`title: ${oneLine(block.title)}`] : []), ...(block.frame ? ['display: frame'] : []),
      ].join('\n'))
    case 'formula': return blockTex(block.v)
    case 'diagram': return block.v.trim() ? fenced('mermaid', literal(block.v)) : ''
    case 'tabs': return tabsOf(block.tabs, writing)
    case 'recent': return fenced('recent', `limit: ${block.limit}`)
    case 'rule': return '***'
    case 'synced-source': {
      // A block cannot stand inside another one, and of two with one id the second is never shown.
      if (writing.isInBlock || writing.blocks.has(block.id)) return blocksOf(block.c, writing)
      writing.blocks.add(block.id)
      writing.isInBlock = true
      const body = blocksOf(block.c, writing)
      writing.isInBlock = false
      return body.trim() ? syncedSourceMarkdown(block.id, body) : ''
    }
    case 'synced': return fenced(SYNCED_FENCE, `${own(syncedMarker(block.page, block.block))}\n${paragraphOf(block.fallback)}`)
  }
}

const blocksOf = (blocks: readonly Block[], writing: Writing, separator = '\n\n'): string => {
  let out = ''
  let previous: Block | undefined
  let bullet = '-'
  for (const block of blocks) {
    // Two lists in a row would otherwise be read as one.
    bullet = block.t === 'list' && previous?.t === 'list' ? (bullet === '-' ? '*' : '-') : '-'
    const written = blockOf(block, bullet, writing)
    if (!written) continue
    // Only a nested list may follow its item without an empty line.
    const gap = !out ? '' : separator === '\n' && block.t === 'list' ? '\n' : '\n\n'
    out += gap + written
    assertFits(out, writing)
    previous = block
  }
  return out
}

/** Throws `MigrationSourceError` when the text would become longer than `limit`. */
export const writeMarkdown = (blocks: readonly Block[], note: Note = () => {}, limit = Number.POSITIVE_INFINITY): string =>
  blocksOf(blocks, { note, limit, depth: 0, isInBlock: false, blocks: new Set() })
    // Words of the source that look like a placeholder only once their pieces stand together never become one.
    .replace(/(\u0000?)kwref:/g, (_match, mine: string) => (mine ? 'kwref:' : 'kwref\u2060:'))
