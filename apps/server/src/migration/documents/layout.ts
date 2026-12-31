/**
 * Guesses the structure of a PDF from where its words and pictures stand. A PDF
 * says nothing about paragraphs, headings, lists or tables, so what comes out
 * here is a reading of the layout, not of the document.
 */
import type { Block, Cell, Inline } from '../confluence/ir.ts'
import { inlinesFrom, plainText, type Entry, type Issues, type Piece } from './model.ts'
import { gridsOf, struckOf, type Grid, type Rule } from './rules.ts'

/** A run of words as the file places them. `x` and `y` are from the top left, `y` the baseline. */
export interface Span {
  readonly x: number
  readonly y: number
  readonly width: number
  readonly size: number
  readonly text: string
  readonly bold: boolean
  readonly italic: boolean
  readonly mono: boolean
  readonly link: string | null
  readonly struck?: boolean
}

export interface Picture {
  readonly x: number
  /** The top edge. */
  readonly y: number
  readonly width: number
  readonly height: number
  readonly address: string
}

export interface LayoutPage {
  readonly width: number
  readonly height: number
  readonly spans: readonly Span[]
  readonly pictures: readonly Picture[]
  /** The straight lines drawn on the page. */
  readonly rules?: readonly Rule[]
}

export interface Layout {
  readonly title: string | null
  readonly entries: readonly Entry[]
  /** Where each entry stands: its page, counted from 1, and its height on it. */
  readonly places: ReadonlyArray<{ readonly page: number; readonly y: number }>
}

/** Text that stands together on one line. */
interface Segment {
  readonly x: number
  readonly right: number
  readonly y: number
  readonly size: number
  readonly spans: readonly Span[]
  /** A picture, which stands by itself. */
  readonly block?: Block
  /** A ruled table, which does too. */
  readonly table?: RuledTable
}

/** The cells of a ruled table with their words, which a table that goes on over a page still adds to. */
interface RuledTable {
  readonly columns: readonly number[]
  readonly rows: Array<Array<{ readonly column: number; readonly colspan: number; readonly rowspan: number; spans: Span[] }>>
}

const standsAlone = (segment: Segment): boolean => segment.block !== undefined || segment.table !== undefined

interface Line {
  readonly page: number
  readonly segments: readonly Segment[]
  readonly x: number
  readonly right: number
  readonly y: number
  readonly size: number
  /** The edges of the column that the line stands in. */
  readonly left: number
  readonly edge: number
}

/** Lines in reading order: a region of one column, or a picture. */
type Flow = readonly Line[]

export const CJK = /[\u2e80-\u30ff\u3400-\u9fff\uf900-\ufaff\uff00-\uff60\uffe0-\uffe6\uac00-\ud7af]/u
const BULLET = /^\s*([•‣◦▪▫■●○‧·・*\-–—](?=\s)|[•‣◦▪▫■●○・])\s*/u
const NUMBERED = /^\s*(?:(\d{1,3})[.)](?=\s)|[（(](\d{1,3})[）)]|([a-zA-Z])[.)](?=\s))\s*/u
const BOX = /^\s*([☐□☑☒])\s*/u
const PAGE_NUMBER = /^[-–—\s]*(?:(?:page|p\.)\s*)?\d{1,4}(?:\s*(?:\/|of)\s*\d{1,4})?(?:\s*ページ)?[-–—\s]*$/iu
const MAX_COLUMN_DEPTH = 3
const MAX_HEADING = 120
const BASELINE_TOLERANCE = 3

const median = (values: readonly number[]): number => {
  if (!values.length) return 0
  const sorted = [...values].sort((a, b) => a - b)
  return sorted[Math.floor(sorted.length / 2)]!
}

const spaced = (before: string, after: string): boolean =>
  !/\s$/.test(before) && !/^\s/.test(after) && !(CJK.test(before.slice(-1)) && CJK.test(after.slice(0, 1)))

const wordsOf = (spans: readonly Span[]): string => {
  let words = ''
  let right = 0
  for (const span of spans) {
    if (words && span.x - right > span.size * 0.15 && spaced(words, span.text)) words += ' '
    words += span.text
    right = span.x + span.width
  }
  return words
}

const textOfLine = (line: Line): string => line.segments.map(({ spans }) => wordsOf(spans)).join(' ').trim()

const isBold = (line: Line): boolean => line.segments.every(({ spans }) => spans.every((span) => span.bold || !span.text.trim()))
const isMono = (line: Line): boolean => line.segments.length > 0 && line.segments.every(({ spans }) => spans.every((span) => span.mono || !span.text.trim()))

/** Words on one baseline, split where the gap is wider than any space between words. */
const segmentsOf = (spans: readonly Span[]): Segment[] => {
  const rows: Array<{ y: number; size: number; spans: Span[] }> = []
  for (const span of [...spans].sort((a, b) => a.y - b.y || a.x - b.x)) {
    const row = rows.at(-1)
    if (row && span.y - row.y <= Math.max(BASELINE_TOLERANCE, Math.min(row.size, span.size) * 0.45)) {
      row.spans.push(span)
      row.size = Math.max(row.size, span.size)
    } else rows.push({ y: span.y, size: span.size, spans: [span] })
  }
  return rows.flatMap((row) => {
    const segments: Segment[] = []
    let current: Span[] = []
    let right = 0
    const close = (): void => {
      if (!current.some(({ text }) => text.trim())) return
      const size = median(current.filter(({ text }) => text.trim()).map((span) => span.size))
      segments.push({ x: current[0]!.x, right, y: row.y, size, spans: current })
    }
    for (const span of row.spans.sort((a, b) => a.x - b.x)) {
      if (current.length && span.x - right > Math.max(12, span.size * 1.2)) {
        close()
        current = []
      }
      current.push(span)
      right = Math.max(right, span.x + span.width)
    }
    close()
    return segments
  })
}

const normalized = (words: string): string => words.toLowerCase().replace(/\d+/g, '#').replace(/\s+/g, ' ').trim()

/**
 * Takes out page numbers, and says once what repeats at the top or bottom of the pages: a head where it first
 * stands, a foot where it last does. A mark such as “confidential” must not get lost.
 */
const withoutMargins = (pages: ReadonlyArray<readonly Segment[]>, sizes: readonly LayoutPage[], issues: Issues): Segment[][] => {
  const isMargin = (segment: Segment, page: LayoutPage): boolean => segment.y < page.height * 0.09 || segment.y > page.height * 0.91
  const seen = new Map<string, number>()
  pages.forEach((segments, index) => {
    const own = new Set(segments.filter((segment) => isMargin(segment, sizes[index]!)).map((segment) => normalized(wordsOf(segment.spans))))
    for (const words of own) seen.set(words, (seen.get(words) ?? 0) + 1)
  })
  const often = Math.max(2, Math.ceil(pages.length * 0.6))
  const isRepeated = (words: string): boolean => pages.length > 1 && (seen.get(normalized(words)) ?? 0) >= often
  const stays = new Map<string, number>()
  pages.forEach((segments, index) => {
    for (const segment of segments) {
      if (standsAlone(segment) || !isMargin(segment, sizes[index]!)) continue
      const words = wordsOf(segment.spans).trim()
      if (!stays.has(normalized(words)) || segment.y > sizes[index]!.height / 2) stays.set(normalized(words), index)
    }
  })
  return pages.map((segments, index) => segments.filter((segment) => {
    if (standsAlone(segment) || !isMargin(segment, sizes[index]!)) return true
    const words = wordsOf(segment.spans).trim()
    if (PAGE_NUMBER.test(words)) return false
    if (!isRepeated(words) || stays.get(normalized(words)) === index) return true
    issues.add('info', 'repeated-lines-dropped', 'Lines that repeat at the top or bottom of the pages are kept only once.', `“${words.slice(0, 60)}”`)
    return false
  }))
}

const lineOf = (segments: readonly Segment[], page: number, left: number, edge: number): Line => ({
  page,
  segments: [...segments].sort((a, b) => a.x - b.x),
  x: Math.min(...segments.map(({ x }) => x)),
  right: Math.max(...segments.map(({ right }) => right)),
  y: segments[0]!.y,
  size: Math.max(...segments.map(({ size }) => size)),
  left,
  edge,
})

const linesOf = (segments: readonly Segment[], page: number): Line[] => {
  if (!segments.length) return []
  const left = segments.reduce((least, { x }) => Math.min(least, x), Number.POSITIVE_INFINITY)
  const edge = segments.reduce((most, { right }) => Math.max(most, right), 0)
  const rows: Segment[][] = []
  for (const segment of [...segments].sort((a, b) => a.y - b.y || a.x - b.x)) {
    const row = rows.at(-1)
    if (row && !standsAlone(segment) && !standsAlone(row[0]!) && segment.y - row[0]!.y <= Math.max(BASELINE_TOLERANCE, segment.size * 0.45)) row.push(segment)
    else rows.push([segment])
  }
  return rows.map((row) => lineOf(row, page, left, edge))
}

/** Where a gap runs down the page between two columns of running text, if there is one. */
const gutterOf = (segments: readonly Segment[], body: number): number | null => {
  const words = segments.filter((segment) => !standsAlone(segment))
  if (words.length < 8) return null
  const left = words.reduce((least, { x }) => Math.min(least, x), Number.POSITIVE_INFINITY)
  const right = words.reduce((most, segment) => Math.max(most, segment.right), 0)
  const width = right - left
  const narrow = words.filter((segment) => segment.right - segment.x < width * 0.6)
  if (narrow.length < 8) return null
  const covered = narrow.map(({ x, right: end }) => [x, end] as const).sort((a, b) => a[0] - b[0])
  let reach = covered[0]![1]
  let best: { at: number; gap: number } | null = null
  for (const [start, end] of covered) {
    const gap = start - reach
    const middle = (start + reach) / 2
    if (gap >= Math.max(10, body) && middle > left + width * 0.25 && middle < left + width * 0.75 && (!best || gap > best.gap)) {
      best = { at: middle, gap }
    }
    reach = Math.max(reach, end)
  }
  if (!best) return null
  const at = best.at
  const sides = [narrow.filter((segment) => segment.right <= at), narrow.filter((segment) => segment.x >= at)]
  // Running text fills its column. The short cells of a table do not.
  const isProse = sides.every((side, index) => {
    const span = index === 0 ? at - left : right - at
    return side.length >= 4 && median(side.map((segment) => segment.right - segment.x)) >= span * 0.6
  })
  return isProse ? at : null
}

/** The regions of a page in the order of reading: columns one after the other, between what spans them. */
const flowsOf = (segments: readonly Segment[], page: number, body: number, depth = 0): Flow[] => {
  const gutter = depth < MAX_COLUMN_DEPTH ? gutterOf(segments, body) : null
  if (gutter === null) return segments.length ? [linesOf(segments, page)] : []
  const across = segments.filter((segment) => segment.x < gutter && segment.right > gutter).sort((a, b) => a.y - b.y)
  const rest = segments.filter((segment) => !across.includes(segment))
  const flows: Flow[] = []
  let above = Number.NEGATIVE_INFINITY
  for (const divider of [...across, null]) {
    const below = divider?.y ?? Number.POSITIVE_INFINITY
    const band = rest.filter((segment) => segment.y > above && segment.y <= below)
    flows.push(
      ...flowsOf(band.filter((segment) => (segment.x + segment.right) / 2 < gutter), page, body, depth + 1),
      ...flowsOf(band.filter((segment) => (segment.x + segment.right) / 2 >= gutter), page, body, depth + 1),
    )
    if (divider) flows.push(linesOf([divider], page))
    above = below
  }
  return flows
}

// ----- tables -----

const anchorsOf = (lines: readonly Line[]): number[] => {
  const anchors: Array<{ x: number; count: number }> = []
  for (const segment of lines.flatMap(({ segments }) => segments).sort((a, b) => a.x - b.x)) {
    const last = anchors.at(-1)
    if (last && segment.x - last.x <= Math.max(6, segment.size * 0.8)) last.count += 1
    else anchors.push({ x: segment.x, count: 1 })
  }
  return anchors.filter(({ count }) => count >= 2).map(({ x }) => x)
}

const columnOf = (anchors: readonly number[], segment: Segment): number => {
  let column = 0
  anchors.forEach((x, index) => { if (segment.x >= x - Math.max(6, segment.size * 0.8)) column = index })
  return column
}

const piecesOf = (spans: readonly Span[], isPlainBold: boolean): Piece[] => {
  const pieces: Piece[] = []
  let right = 0
  let words = ''
  for (const span of spans) {
    let value = span.text
    if (words && span.x - right > span.size * 0.15 && spaced(words, value)) value = ` ${value}`
    words += value
    right = span.x + span.width
    // A space before a link is not part of it, and would be lost inside.
    if (span.link && value.startsWith(' ') && pieces.length && (pieces.at(-1) as { link: string | null }).link !== span.link) {
      pieces.push({ kind: 'text', text: ' ', format: {}, link: null })
      value = value.trimStart()
    }
    pieces.push({ kind: 'text', text: value, format: { strong: span.bold && !isPlainBold, em: span.italic, strike: Boolean(span.struck), code: span.mono }, link: span.link })
  }
  return pieces
}

const tableOf = (lines: readonly Line[], anchors: readonly number[]): Block => {
  const rows: Span[][][] = []
  let previous: Line | undefined
  for (const line of lines) {
    const cells: Span[][] = anchors.map(() => [])
    for (const segment of line.segments) cells[columnOf(anchors, segment)]!.push(...segment.spans)
    // A line that fills nothing in the first column, close below the one before it, goes on in its cells.
    const goesOn = previous && !cells[0]!.length && line.y - previous.y <= line.size * 1.6 && rows.length > 0
    if (goesOn) cells.forEach((spans, column) => rows.at(-1)![column]!.push(...spans.map((span, index) => (index ? span : { ...span, text: ` ${span.text}` }))))
    else rows.push(cells)
    previous = line
  }
  return {
    t: 'table',
    rows: rows.map((cells, row): Cell[] => cells.map((spans) => ({
      header: row === 0,
      colspan: 1,
      rowspan: 1,
      blocks: spans.length ? [{ t: 'paragraph', c: inlinesFrom(piecesOf(spans, row === 0)) }] : [],
    }))),
  }
}

/** How many lines from `at` on make a table, and its columns. */
const tableAt = (flow: Flow, at: number): { length: number; anchors: number[] } | null => {
  const isRow = (line: Line | undefined): boolean => Boolean(line && line.segments.length >= 2 && !line.segments.some(standsAlone))
  if (!isRow(flow[at]) || !isRow(flow[at + 1])) return null
  let end = at + 2
  while (isRow(flow[end]) && flow[end]!.y - flow[end - 1]!.y <= flow[end]!.size * 3) end += 1
  const anchors = anchorsOf(flow.slice(at, end))
  if (anchors.length < 2) return null
  // Lines that go on in a cell have one part only.
  for (let next = flow[end]; next; next = flow[end]) {
    const inside = !next.segments.some(standsAlone) && next.y - flow[end - 1]!.y <= next.size * 1.6
      && next.segments.every((segment) => columnOf(anchors, segment) > 0 && anchors.some((x) => Math.abs(segment.x - x) <= Math.max(6, segment.size * 0.8)))
    if (!inside && !(isRow(next) && next.y - flow[end - 1]!.y <= next.size * 3 && next.segments.every((segment) => anchors.some((x) => Math.abs(segment.x - x) <= Math.max(6, segment.size * 0.8))))) break
    end += 1
  }
  return { length: end - at, anchors }
}

// ----- ruled tables -----

/** The words of a cell: the lines of a paragraph joined, and a new one after a wider step or before a mark. */
const paragraphsOf = (spans: readonly Span[], isHeader: boolean): { blocks: Block[]; lines: number } => {
  const lines = linesOf(segmentsOf(spans), 1)
  const paragraphs: Piece[][] = []
  let previous: Line | undefined
  for (const line of lines) {
    const pieces = piecesOf(line.segments.flatMap((segment, index) =>
      segment.spans.map((span, inner) => (index && !inner ? { ...span, text: ` ${span.text}` } : span))), isHeader)
    // Lines of Japanese and Chinese are set further apart than others.
    if (previous && line.y - previous.y <= line.size * 1.9 && !markerOf(textOfLine(line))) paragraphs.push(joined(paragraphs.pop()!, pieces))
    else paragraphs.push(pieces)
    previous = line
  }
  return { blocks: paragraphs.map((pieces): Block => ({ t: 'paragraph', c: inlinesFrom(pieces) })), lines: lines.length }
}

/**
 * The table that a grid of lines holds, with the words it took. Lines also draw
 * frames around columns of a page and charts, which are left as they are.
 */
const ruledTable = (grid: Grid, spans: readonly Span[], height: number): { segment: Segment; taken: readonly Span[] } | null => {
  const { xs, ys } = grid
  const within = (edges: readonly number[], at: number): number => (at < edges[0]! || at >= edges.at(-1)! ? -1 : edges.findLastIndex((edge) => edge <= at))
  const owner = new Map<number, number>()
  grid.cells.forEach((cell, index) => {
    for (let row = cell.row; row < cell.row + cell.rowspan; row += 1) {
      for (let column = cell.column; column < cell.column + cell.colspan; column += 1) owner.set(row * xs.length + column, index)
    }
  })
  const held: Span[][] = grid.cells.map(() => [])
  const taken: Span[] = []
  for (const span of spans) {
    const column = within(xs, span.x + Math.min(span.width, span.size) / 2)
    const row = within(ys, span.y - span.size * 0.35)
    const cell = column < 0 || row < 0 ? undefined : owner.get(row * xs.length + column)
    if (cell === undefined) continue
    held[cell]!.push(span)
    taken.push(span)
  }
  const contents = held.map((words) => paragraphsOf(words, false))
  const filled = contents.filter(({ blocks }) => blocks.length).length
  if (filled < 2 || filled < grid.cells.length * 0.3) return null
  const rows = ys.length - 1
  const isFrame = contents.some(({ lines }) => lines > 40)
    || (rows === 1 && contents.some(({ lines }) => lines > 6))
    || (rows <= 2 && ys.at(-1)! - ys[0]! > height * 0.8)
  if (isFrame) return null
  const table: RuledTable = {
    columns: xs,
    rows: Array.from({ length: rows }, (_, row) => grid.cells.flatMap(({ column, colspan, rowspan, row: at }, index) =>
      (at === row ? [{ column, colspan, rowspan, spans: held[index]! }] : []))),
  }
  return { segment: { x: xs[0]!, right: xs.at(-1)!, y: ys[0]!, size: 0, spans: [], table }, taken }
}

const tableBlock = ({ rows }: RuledTable): Block => ({
  t: 'table',
  rows: rows.map((cells, row): Cell[] => cells.map(({ colspan, rowspan, spans }) =>
    ({ header: row === 0, colspan, rowspan, blocks: paragraphsOf(spans, row === 0).blocks }))),
})

/**
 * Puts the part of a table on the next page to the part above: without a head
 * that is said again, and with the rest of a row that the pages cut in two,
 * which has nothing in its first column and little in the others.
 */
const goOn = (table: RuledTable, rest: RuledTable, offset: number): boolean => {
  if (table.columns.length !== rest.columns.length || table.columns.some((x, index) => Math.abs(x - rest.columns[index]!) > 3)) return false
  const wordsIn = (cells: RuledTable['rows'][number]): string => cells.map(({ spans }) => wordsOf(spans)).join('\n')
  let rows = rest.rows
  if (rows.length > 1 && table.rows.length && wordsIn(rows[0]!) === wordsIn(table.rows[0]!)) rows = rows.slice(1)
  const [first] = rows
  const filled = first?.filter(({ spans }) => spans.length).length ?? 0
  if (first && table.rows.length > 1 && filled && filled <= first.length / 2 && !first.find(({ column }) => column === 0)?.spans.length) {
    for (const cell of first) {
      if (!cell.spans.length) continue
      // The cell above it, which may reach down over more than one row.
      const above = table.rows.flatMap((cells, row) => cells.filter(({ column, rowspan }) => column === cell.column && row + rowspan >= table.rows.length)).at(-1)
      if (!above) return false
      above.spans = [...above.spans, ...cell.spans.map((span) => ({ ...span, y: span.y + offset }))]
    }
    rows = rows.slice(1)
  }
  table.rows.push(...rows)
  return true
}

/** The words of a page and what stands by itself there, with struck words marked and ruled tables taken whole. */
const segmented = (page: LayoutPage): { segments: Segment[]; tabled: readonly Span[] } => {
  const rules = page.rules ?? []
  const spans: readonly Span[] = struckOf(page.spans, rules)
  const used = new Set<Span>()
  const tables: Segment[] = []
  for (const grid of gridsOf(rules)) {
    const table = ruledTable(grid, spans.filter((span) => !used.has(span)), page.height)
    if (!table) continue
    tables.push(table.segment)
    for (const span of table.taken) used.add(span)
  }
  return {
    tabled: [...used],
    segments: [
      ...segmentsOf(spans.filter((span) => !used.has(span))),
      ...tables,
      ...page.pictures.map((picture): Segment => ({
        x: picture.x, right: picture.x + picture.width, y: picture.y, size: 0, spans: [],
        block: { t: 'paragraph', c: [{ t: 'image', src: picture.address, alt: '' }] },
      })),
    ],
  }
}

// ----- headings, lists and paragraphs -----

interface Marker {
  readonly ordered: boolean
  readonly number: number
  readonly done?: boolean
  readonly length: number
}

const markerOf = (words: string): Marker | null => {
  const box = BOX.exec(words)
  if (box) return { ordered: false, number: 1, done: '☑☒'.includes(box[1]!), length: box[0].length }
  const bullet = BULLET.exec(words)
  if (bullet) return { ordered: false, number: 1, length: bullet[0].length }
  const numbered = NUMBERED.exec(words)
  if (!numbered) return null
  const letter = numbered[3]
  const number = letter ? letter.toLowerCase().charCodeAt(0) - 96 : Number(numbered[1] ?? numbered[2])
  return { ordered: true, number, length: numbered[0].length }
}

/** Without the first `length` characters, which are the mark of a list item. */
const afterMarker = (spans: readonly Span[], length: number): Span[] => {
  let left = length
  return spans.flatMap((span): Span[] => {
    if (left <= 0) return [span]
    const cut = Math.min(left, span.text.length)
    left -= cut
    const text = span.text.slice(cut)
    return text.trim() ? [{ ...span, text: text.replace(/^\s+/, '') }] : []
  })
}

/** The words of two lines of one paragraph. */
const joined = (before: Piece[], after: Piece[]): Piece[] => {
  const last = before.at(-1)
  const next = after.find((piece) => piece.kind === 'text')
  if (!last || last.kind !== 'text' || !next || next.kind !== 'text') return [...before, ...after]
  const end = last.text.trimEnd()
  const start = next.text.trimStart()
  const isBroken = /\p{L}-$/u.test(end)
  const needsSpace = !isBroken && !(CJK.test(end.slice(-1)) && CJK.test(start.slice(0, 1)))
  return [...before.slice(0, -1), { ...last, text: end + (needsSpace ? ' ' : '') }, ...after.map((piece, index) => (index || piece.kind !== 'text' ? piece : { ...piece, text: piece.text.trimStart() }))]
}

interface Open {
  readonly kind: 'text' | 'item' | 'heading' | 'code'
  pieces: Piece[]
  code: string[]
  last: Line
  readonly first: Line
  readonly marker?: Marker
  readonly level?: number
}

export const layoutOf = (pages: readonly LayoutPage[], issues: Issues): Layout => {
  const read = pages.map(segmented)
  const kept = withoutMargins(read.map(({ segments }) => segments), pages, issues)

  // The size that most of the words have, those of tables too, is the size of the running text.
  const weights = new Map<number, number>()
  for (const span of [...read.flatMap(({ tabled }) => tabled), ...kept.flat().flatMap(({ spans }) => spans)]) {
    const size = Math.round(span.size * 2) / 2
    weights.set(size, (weights.get(size) ?? 0) + span.text.length)
  }
  const body = [...weights].sort((a, b) => b[1] - a[1])[0]?.[0] ?? 10

  const flows = kept.flatMap((segments, index) => flowsOf(segments, index + 1, body))

  const steps: number[] = []
  for (const flow of flows) {
    for (let at = 1; at < flow.length; at += 1) {
      const step = flow[at]!.y - flow[at - 1]!.y
      if (Math.abs(flow[at]!.size - body) < 1 && step > 0 && step < body * 4) steps.push(step)
    }
  }
  const usualStep = steps.length ? median(steps) : body * 1.4

  const isLarge = (line: Line): boolean => line.size >= body * 1.15
  const headingSizes = [...new Set(flows.flat()
    .filter((line) => isLarge(line) && textOfLine(line).length <= MAX_HEADING)
    .map((line) => Math.round(line.size * 2) / 2))].sort((a, b) => b - a)

  // The title: the largest words at the top of the first page. A running head or a date may stand above it.
  const opening = flows.flat().filter((line) => line.page === 1 && textOfLine(line)).slice(0, 3)
  const top = opening.find(isLarge) ?? opening[0]
  const topSize = top ? Math.round(top.size * 2) / 2 : 0
  const isTitle = Boolean(top && headingSizes[0] === topSize && top.size >= body * 1.3 && textOfLine(top).length <= MAX_HEADING)
  // A long title takes two lines: it ran to the edge, and the rest stands close below, set alike.
  const titleLines: Line[] = []
  if (top && isTitle) {
    const flow = flows.find((lines) => lines.includes(top))!
    titleLines.push(top)
    for (let at = flow.indexOf(top) + 1, next = flow[at]; next && top.right >= top.edge - top.size * 4
      && Math.round(next.size * 2) / 2 === topSize && next.y - titleLines.at(-1)!.y <= next.size * 2.2 && !markerOf(textOfLine(next)); next = flow[++at]) {
      titleLines.push(next)
    }
  }
  // Chapters are often set as large as the title: their size is then a level of its own.
  const sharesTitleSize = flows.some((lines) => lines.some((line) => !titleLines.includes(line) && Math.round(line.size * 2) / 2 === topSize && textOfLine(line)))
  const levelSizes = isTitle && !sharesTitleSize ? headingSizes.slice(1) : headingSizes
  const levelOf = (line: Line): number => {
    const at = levelSizes.indexOf(Math.round(line.size * 2) / 2)
    return Math.min(3, at < 0 ? levelSizes.length + 1 : at + 1)
  }

  const entries: Entry[] = []
  const places: Array<{ page: number; y: number }> = []
  const emit = (entry: Entry, line: Line): void => {
    entries.push(entry)
    places.push({ page: line.page, y: line.y })
  }
  let title: string | null = null
  let ruled: { readonly table: RuledTable; readonly at: number; page: number } | null = null
  let open: Open | null = null
  /** Where the marks of the items of a list begin. */
  let indents: number[] = []
  let list = 0
  let endedList = true

  const close = (): void => {
    if (!open) return
    const current = open
    open = null
    if (current.kind === 'code') {
      for (const line of current.code) emit({ kind: 'code', text: line }, current.first)
      return
    }
    const inlines: Inline[] = inlinesFrom(current.pieces)
    if (!plainText(inlines).trim()) return
    if (current.kind === 'heading') emit({ kind: 'heading', level: current.level!, inlines }, current.first)
    else if (current.kind === 'text') emit({ kind: 'text', inlines }, current.first)
    else {
      const marker = current.marker!
      const depth = indents.findIndex((x) => Math.abs(x - current.first.x) <= current.first.size * 0.8)
      emit({
        kind: 'item', depth: Math.max(0, depth), ordered: marker.ordered, number: marker.number, list: `list-${list}`,
        ...(marker.done === undefined ? {} : { done: marker.done }), inlines,
      }, current.first)
    }
  }
  const noteIndent = (line: Line): void => {
    if (indents.some((x) => Math.abs(x - line.x) <= line.size * 0.8)) return
    indents = [...indents, line.x].sort((a, b) => a - b).slice(0, 4)
  }

  for (const flow of flows) {
    for (let at = 0; at < flow.length; at += 1) {
      const line = flow[at]!
      const { block, table: drawn } = line.segments[0]!
      if (block) {
        close()
        endedList = true
        emit({ kind: 'block', block }, line)
        continue
      }
      if (drawn) {
        close()
        endedList = true
        // Nothing stands between it and the table at the end of the page before: it is the same one.
        if (ruled && ruled.at === entries.length - 1 && ruled.page === line.page - 1 && goOn(ruled.table, drawn, pages[ruled.page - 1]!.height * ruled.page)) {
          ruled.page = line.page
          entries[ruled.at] = { kind: 'block', block: tableBlock(ruled.table) }
        } else {
          emit({ kind: 'block', block: tableBlock(drawn) }, line)
          ruled = { table: drawn, at: entries.length - 1, page: line.page }
        }
        continue
      }
      const table = tableAt(flow, at)
      if (table) {
        close()
        endedList = true
        emit({ kind: 'block', block: tableOf(flow.slice(at, at + table.length), table.anchors) }, line)
        at += table.length - 1
        continue
      }
      const words = textOfLine(line)
      const spans = line.segments.flatMap((segment, index) =>
        segment.spans.map((span, inner) => (index && !inner ? { ...span, text: ` ${span.text}` } : span)))
      if (titleLines.includes(line)) {
        close()
        const pieces = piecesOf(spans, true)
        title = plainText(inlinesFrom(title === null ? pieces : joined([{ kind: 'text', text: title, format: {}, link: null }], pieces))).trim()
        continue
      }

      const previous = open?.last
      const step = previous ? line.y - previous.y : 0
      const isClose = previous !== undefined && previous.page === line.page && step > 0 && step <= Math.max(usualStep, line.size * 1.3) * 1.3
      const sameSize = previous !== undefined && Math.abs(previous.size - line.size) < 0.8
      // The line before ran to the edge of its column, so it was broken there.
      // A line set to the right, such as a date, ends at the edge too, but what follows starts far left of it.
      const ranOn = previous !== undefined && previous.right >= previous.edge - previous.size * 4 && previous.x - line.x <= line.size * 4
      // A paragraph may go on at the top of the next column or page.
      const carried = previous !== undefined && !isClose && sameSize && ranOn && (previous.page !== line.page || step < 0)
        && !/[.!?:。．！？：]\s*$/u.test(textOfLine(previous)) && /^[\p{Ll}\u3040-\u30ff\u4e00-\u9fff]/u.test(words)

      if (isMono(line)) {
        if (open?.kind !== 'code') {
          close()
          open = { kind: 'code', pieces: [], code: [], first: line, last: line }
          endedList = true
        }
        open.code.push(words)
        open.last = line
        continue
      }

      const marker = markerOf(words)
      const isBoldHeading = isBold(line) && !marker && line.size >= body * 0.95 && words.length <= 80 && !/[.。、,]$/.test(words)
        && (!previous || !isClose || open?.kind === 'heading') && !(flow[at + 1] && isBold(flow[at + 1]!) && flow[at + 1]!.y - line.y <= usualStep * 1.1)
      if ((isLarge(line) && words.length <= MAX_HEADING && !(marker && !marker.ordered)) || isBoldHeading) {
        if (open?.kind === 'heading' && sameSize && isClose) {
          open.pieces = joined(open.pieces, piecesOf(spans, true))
          open.last = line
          continue
        }
        close()
        endedList = true
        open = { kind: 'heading', pieces: piecesOf(spans, true), code: [], first: line, last: line, level: levelOf(line) }
        continue
      }

      // An ordered mark in the middle of running text is a sentence that happens to begin with a number.
      const startsItem = marker && !(marker.ordered && open?.kind === 'text' && isClose && ranOn)
      if (startsItem) {
        close()
        if (endedList) {
          list += 1
          indents = []
          endedList = false
        }
        noteIndent(line)
        open = { kind: 'item', pieces: piecesOf(afterMarker(spans, marker.length), false), code: [], first: line, last: line, marker }
        continue
      }

      const goesOnItem = open?.kind === 'item' && line.x > open.first.x + line.size * 0.5 && (isClose || carried) && sameSize
      const indented = previous !== undefined && line.x > previous.x + line.size * 0.8
      const goesOnText = open?.kind === 'text' && sameSize && ((isClose && !indented && (ranOn || /^\p{Ll}/u.test(words))) || carried)
      if (open && (goesOnItem || goesOnText)) {
        open.pieces = joined(open.pieces, piecesOf(spans, false))
        open.last = line
        continue
      }
      close()
      endedList = true
      open = { kind: 'text', pieces: piecesOf(spans, false), code: [], first: line, last: line }
    }
  }
  close()
  // A running head that only says the title again would stand on the page twice.
  const [start] = entries
  const bare = (words: string): string => words.toLowerCase().replace(/\s+/g, '')
  if (title !== null && start?.kind === 'text' && bare(plainText(start.inlines)) === bare(title)) {
    entries.shift()
    places.shift()
  }
  return { title, entries, places }
}
