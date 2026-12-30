/**
 * Synced blocks. A block lives in one page, its source, between two comments
 * that other readers of Markdown hide:
 *
 *     <!-- kw:synced v=1 id=7f3a9c0d2b14 -->
 *
 *     Anything a page can say.
 *
 *     <!-- /kw:synced -->
 *
 * Other places show it by naming that page and the block. They never hold a
 * copy, so what a reader gets for a reference is decided for that reader when
 * they ask:
 *
 *     ```synced
 *     page: 0b6f4c1e-…
 *     block: 7f3a9c0d2b14
 *     ```
 */
import type { MarkdownIt } from 'markdown-it'
import type { FenceBody } from '../blocks.ts'
import { parseMarkdownFrontmatter } from '../frontmatter.ts'

export const SYNCED_SYNTAX_VERSION = 1
/** The info string of the fence that shows a block of another place. */
export const SYNCED_FENCE = 'synced'
/** A block may show a block that shows a block, and there it ends. */
export const MAX_SYNC_DEPTH = 3
/** Different blocks that one request answers for. */
export const MAX_SYNCED_REFERENCES = 100
/** Places that one answer fills, nested ones included. */
export const MAX_SYNCED_EXPANSIONS = 200
/** How much text one answer, or one page on the screen, holds of other places. */
export const MAX_SYNCED_OUTPUT = 2_000_000
/** Typed fences inside each other that are still read for blocks and references. */
const MAX_FENCE_LEVELS = 8

export interface SyncedRef {
  /** The id of the source page. It says nothing about the page, unlike a path. */
  readonly page: string
  /** The id of the block in that page. */
  readonly block: string
}

/** Why a place shows no block. A reader learns nothing else: "unavailable" covers hidden and gone alike. */
export type SyncedState = 'shown' | 'unavailable' | 'cycle' | 'deep' | 'limit'

export const isSyncedBlockId = (value: string): boolean => /^[A-Za-z0-9_-]{4,64}$/.test(value)
const isPageId = (value: string): boolean => /^[A-Za-z0-9_-]{1,64}$/.test(value)

export const syncedRefKey = ({ page, block }: SyncedRef): string => `${page}#${block}`

export const newSyncedBlockId = (): string =>
  [...crypto.getRandomValues(new Uint8Array(8))].map((byte) => byte.toString(16).padStart(2, '0')).join('')

export const syncedReferenceMarkdown = ({ page, block }: SyncedRef): string =>
  `\`\`\`${SYNCED_FENCE}\npage: ${page}\nblock: ${block}\n\`\`\``

/**
 * Without the empty lines before it and the space after it. A pattern such as
 * `\s+$` would go through a long run of space once for each of its characters.
 */
const withoutBlankEnds = (markdown: string): string => markdown.trimEnd().replace(/^\s*\n/, '')

export const syncedSourceMarkdown = (id: string, markdown: string): string =>
  [`<!-- kw:synced v=${SYNCED_SYNTAX_VERSION} id=${id} -->`, withoutBlankEnds(markdown), '<!-- /kw:synced -->'].filter(Boolean).join('\n\n')

/** What a fence names, or null when it says anything else than one page and one block. */
export const parseSyncedReference = (content: string): SyncedRef | null => {
  const fields = new Map<string, string>()
  for (const line of content.split(/\r?\n/)) {
    if (!line.trim()) continue
    const match = /^(page|block):[ \t]*(\S+)[ \t]*$/.exec(line)
    if (!match || fields.has(match[1]!)) return null
    fields.set(match[1]!, match[2]!)
  }
  const page = fields.get('page') ?? ''
  const block = fields.get('block') ?? ''
  return isPageId(page) && isSyncedBlockId(block) ? { page, block } : null
}

const OPEN = /^<!--\s*kw:synced\s+v=1\s+id=([A-Za-z0-9_-]{4,64})\s*-->\s*$/
const CLOSE = /^<!--\s*\/kw:synced\s*-->\s*$/
const FENCE = /^(`{3,}|~{3,})(.*)$/

export interface SyncedRegion {
  readonly id: string
  /** The line after the closing comment. */
  readonly end: number
}

/**
 * The source of a block that begins on this line, or null when none does: when
 * it is not closed, or another one begins before it ends. `lineOf` gives a line
 * without its indentation, or null where the surrounding block ends.
 */
export const readSyncedRegion = (lineOf: (line: number) => string | null, start: number, limit: number): SyncedRegion | null => {
  const open = OPEN.exec(lineOf(start) ?? '')
  if (!open) return null
  let fence = ''
  for (let line = start + 1; line < limit; line += 1) {
    const text = lineOf(line)
    if (text === null) return null
    const found = FENCE.exec(text)
    if (fence) {
      if (found && found[1]!.startsWith(fence) && !found[2]!.trim()) fence = ''
    } else if (found && !(found[1]![0] === '`' && found[2]!.includes('`'))) fence = found[1]!
    else if (OPEN.test(text)) return null
    else if (CLOSE.test(text)) return { id: open[1]!, end: line + 1 }
  }
  return null
}

/** What the text of a page holds in a place until somebody who may read the block asks for it. */
export const SYNCED_NOTE = 'A synced block is shown in the wiki.'

export const SYNCED_STATE_NOTES: Readonly<Record<Exclude<SyncedState, 'shown'>, string>> = {
  unavailable: 'This synced block is not available.',
  cycle: 'This synced block shows itself, so it is not repeated here.',
  deep: 'This synced block is nested too deeply to be shown here.',
  limit: 'There are too many synced blocks to show this one.',
}

const noteHtml = (text: string): string => `<p class="wiki-media-note">${text}</p>`

const openTag = ({ page, block }: SyncedRef, more = ''): string =>
  `<div class="kw-synced" data-kw-synced-page="${page}" data-kw-synced-block="${block}"${more}>`

export const renderSyncedReference = (content: string): string | null => {
  const ref = parseSyncedReference(content)
  return ref ? `${openTag(ref)}${noteHtml(SYNCED_NOTE)}</div>` : null
}

/** A place that has been answered. It is not asked for again. */
export const filledSyncedPlace = (ref: SyncedRef, state: SyncedState, html = ''): string =>
  `${openTag(ref, ` data-kw-synced-state="${state}"`)}${state === 'shown' ? html : noteHtml(SYNCED_STATE_NOTES[state])}</div>`

/** The ids are words and hyphens, and the text of a page cannot write these tags: it is escaped. */
const PLACE = /<div(?: data-line="\d+")? class="kw-synced" data-kw-synced-page="([\w-]+)" data-kw-synced-block="([\w-]+)"><p class="wiki-media-note">[^<]*<\/p><\/div>/g

/** The HTML cut at the places that wait for a block: text, place, text, place, …, text. */
export const splitAtSyncedPlaces = (html: string): { readonly text: string[]; readonly places: SyncedRef[] } => {
  const text: string[] = []
  const places: SyncedRef[] = []
  let written = 0
  for (const match of html.matchAll(PLACE)) {
    text.push(html.slice(written, match.index))
    places.push({ page: match[1]!, block: match[2]! })
    written = match.index + match[0].length
  }
  text.push(html.slice(written))
  return { text, places }
}

/** The blocks that rendered HTML asks for, each once. */
export const syncedRefsIn = (html: string): SyncedRef[] =>
  [...new Map(splitAtSyncedPlaces(html).places.map((ref) => [syncedRefKey(ref), ref])).values()]

/**
 * HTML of a block that stands in another page: its anchors must not take the
 * names of that page's, and comments belong to the source.
 */
export const isolateSyncedHtml = (html: string, prefix: string): string =>
  html
    .replace(/ data-(?:block-id|line)="[^"]*"/g, '')
    .replace(/ (id|aria-controls|aria-labelledby)="(?=[^"])/g, ` $1="${prefix}-`)
    .replace(/ href="#(?=[^"])/g, ` href="#${prefix}-`)

export interface SyncedSourceBlock {
  readonly id: string
  /** What stands between its two comments, without their indentation or quote marks. */
  readonly markdown: string
  /** The line of the first comment and the line after the second. */
  readonly lines: readonly [number, number]
}

/** A typed fence whose content is Markdown of its own, around something that stands in it. */
export interface SyncedFence {
  readonly info: string
  /** The line of the opening fence, and that of the closing one when there is one. */
  readonly open: number
  readonly close: number | null
  /** The fence itself, as in four backticks. */
  readonly marker: string
}

export interface SyncedUse extends SyncedRef {
  /** The id of the block that this page offers and in which the reference stands. */
  readonly within: string | null
  /** The first line of the fence and the line after its last. */
  readonly lines: readonly [number, number]
  /** The typed fences around it, the outermost first. */
  readonly around?: readonly SyncedFence[]
}

export interface SyncedContent {
  /** The blocks that the text offers. Of two with one id, the first counts. */
  readonly blocks: SyncedSourceBlock[]
  /** The references in the text, in order. */
  readonly uses: SyncedUse[]
}

/** The parts of a typed fence that are rendered as Markdown of their own. */
export type FenceBodies = (info: string, content: string) => readonly FenceBody[]

const lineCount = (text: string): number => text.split('\n').length
const infoOf = (info: string): string => info.trim().split(/\s+/)[0]?.toLowerCase() ?? ''
/** Both kinds of mark hold this word, so most texts need no reading. */
const mayHold = (text: string): boolean => /synced/i.test(text)

/** What a page offers to other places and what it shows from them. */
export const readSyncedContent = (md: MarkdownIt, content: string, bodiesOf: FenceBodies): SyncedContent => {
  const blocks = new Map<string, SyncedSourceBlock>()
  const uses: SyncedUse[] = []
  if (!mayHold(content)) return { blocks: [], uses }
  const lines = content.split('\n')
  const body = parseMarkdownFrontmatter(content).content

  // Callouts, tabs and cards render their text as Markdown of its own, so what stands there is read too.
  const read = (text: string, offset: number, outer: string | null, around: readonly SyncedFence[]): void => {
    let within = outer
    for (const token of md.parse(text, {})) {
      if (token.type === 'kw_synced_close') within = outer
      if (!token.map) continue
      const start = token.map[0] + offset
      const end = token.map[1] + offset
      if (token.type === 'kw_synced_open') {
        const { id, markdown } = token.meta as Pick<SyncedSourceBlock, 'id' | 'markdown'>
        within = id
        if (!blocks.has(id)) blocks.set(id, { id, markdown, lines: [start, end] })
      } else if (token.type !== 'fence') continue
      else if (infoOf(token.info) === SYNCED_FENCE) {
        const ref = parseSyncedReference(token.content)
        if (ref) uses.push({ ...ref, within, lines: [start, end], ...(around.length ? { around } : {}) })
      } else if (around.length < MAX_FENCE_LEVELS && mayHold(token.content)) {
        const closing = new RegExp(`^[ \\t>]*${token.markup[0]}{${token.markup.length},}[ \\t]*$`)
        const fence: SyncedFence = {
          info: infoOf(token.info),
          open: start,
          close: end - 1 > start && closing.test(lines[end - 1] ?? '') ? end - 1 : null,
          marker: token.markup,
        }
        for (const part of bodiesOf(fence.info, token.content)) {
          if (part.body) read(part.body, start + 1 + part.line, within, [...around, fence])
        }
      }
    }
  }

  read(body, lineCount(content) - lineCount(body), null, [])
  return { blocks: [...blocks.values()], uses }
}

/**
 * The same text with references to some pages naming others, as when pages are
 * copied or come from another wiki. Nothing else changes.
 */
export const remapSyncedPages = (md: MarkdownIt, content: string, bodiesOf: FenceBodies, newPageOf: (page: string) => string | undefined): string => {
  const lines = content.split('\n')
  let changed = false
  for (const use of readSyncedContent(md, content, bodiesOf).uses) {
    const next = newPageOf(use.page)
    if (!next || next === use.page) continue
    for (let line = use.lines[0] + 1; line < use.lines[1]; line += 1) {
      lines[line] = lines[line]!.replace(/^([ \t>]*page:[ \t]*)[\w-]+/, (_, before: string) => `${before}${next}`)
    }
    changed = true
  }
  return changed ? lines.join('\n') : content
}

const FENCE_START = /^(.*?)(?:`{3,}|~{3,})/
const FENCE_RUN = /^[ \t>]*(`{3,}|~{3,})/
const HEADING = /^#{1,6}\s+\S/

/** What of a block decides how much writing it adds, wherever it is written. */
interface BlockShape {
  readonly lines: number
  readonly heading: boolean
  /** The longest run of each fence character that begins one of its lines. */
  readonly runs: Readonly<Record<string, number>>
}

const shapeOf = (markdown: string): BlockShape => {
  const lines = markdown.split('\n')
  const runs: Record<string, number> = { '`': 0, '~': 0 }
  for (const line of lines) {
    const run = FENCE_RUN.exec(line)?.[1]
    if (run) runs[run[0]!] = Math.max(runs[run[0]!]!, run.length)
  }
  return { lines: lines.length, heading: lines.some((line) => HEADING.test(line)), runs }
}

type FenceLengths = Map<number, { readonly fence: SyncedFence; readonly length: number }>

/**
 * How long the fences around a written block have to be, so that no fence in it
 * closes one of them, and how many characters that adds. `lengths` holds those
 * that other blocks asked for, by their opening line, and is left as it is.
 */
const lengthenAround = (around: readonly SyncedFence[], runs: BlockShape['runs'], lengths: FenceLengths) => {
  const longest = { ...runs }
  const changes: FenceLengths = new Map()
  let added = 0
  for (const fence of [...around].reverse()) {
    const mark = fence.marker[0]!
    const current = lengths.get(fence.open)?.length ?? fence.marker.length
    const length = Math.max(current, longest[mark]! + 1)
    changes.set(fence.open, { fence, length })
    added += (length - current) * (fence.close === null ? 1 : 2)
    longest[mark] = length
  }
  return { changes, added }
}

/**
 * The same text with references replaced by what they name, for those that
 * `markdownOf` answers for. List markers and quote marks stay around the block.
 *
 * Writing a block can add far more than its own length: every line of it gets
 * what stands before the reference. `takes` is asked with all that one place adds,
 * before any of it is put together, and false leaves the reference as it is.
 */
export const writeOutSyncedReferences = (
  md: MarkdownIt,
  content: string,
  bodiesOf: FenceBodies,
  markdownOf: (use: SyncedUse) => string | null,
  takes: (characters: number) => boolean = () => true,
): string => {
  const lines = content.split('\n')
  const written: Array<{ readonly lines: readonly [number, number]; readonly block: readonly string[]; readonly blank: string }> = []
  const lengths: FenceLengths = new Map()
  // One block can be named in any number of places and is looked through once.
  const shapes = new Map<string, BlockShape>()

  for (const use of readSyncedContent(md, content, bodiesOf).uses) {
    const markdown = markdownOf(use)
    if (markdown === null) continue
    const shape = shapes.get(markdown) ?? shapeOf(markdown)
    shapes.set(markdown, shape)
    const prefix = FENCE_START.exec(lines[use.lines[0]]!)?.[1] ?? ''
    // Tabs are cut at every heading line, so a block with one cannot be written into them.
    if (!prefix && shape.heading && use.around?.some((fence) => fence.info === 'tabs')) continue
    const fences = lengthenAround(use.around ?? [], shape.runs, lengths)
    // An empty line may also be put before the block and after it.
    if (!takes(markdown.length + shape.lines * prefix.length + 2 * (prefix.length + 1) + fences.added)) continue
    for (const [open, fence] of fences.changes) lengths.set(open, fence)
    // Below its first line, a list item goes on with spaces where its marker was.
    const next = prefix.replace(/[-*+]|\d{1,9}[.)]/g, (marker) => ' '.repeat(marker.length))
    const blank = next.trimEnd()
    const block = markdown.split('\n').map((line, index) => line ? `${index ? next : prefix}${line}` : blank)
    written.push({ lines: use.lines, block, blank })
  }

  for (const { fence, length } of lengths.values()) {
    for (const line of fence.close === null ? [fence.open] : [fence.open, fence.close]) {
      lines[line] = lines[line]!.replace(/`{3,}|~{3,}/, fence.marker[0]!.repeat(length))
    }
  }

  const out: string[] = []
  // Lines up to here are written already.
  let done = 0
  const keepTo = (end: number): void => {
    for (; done < end; done += 1) out.push(lines[done]!)
  }
  for (const { lines: [start, end], block, blank } of written) {
    keepTo(start)
    // Blank lines keep the block from running into what stands around it.
    if (out.at(-1)?.replace(/[ \t>]/g, '')) out.push(blank)
    for (const line of block) out.push(line)
    if (lines[end]?.replace(/[ \t>]/g, '')) out.push(blank)
    done = end
  }
  keepTo(lines.length)
  return out.join('\n')
}

export const installSyncedSyntax = (md: MarkdownIt): void => {
  md.block.ruler.before('table', 'kw_synced', (state, startLine, endLine, silent) => {
    if (state.env?.kwInSynced || state.sCount[startLine]! - state.blkIndent >= 4) return false
    const lineOf = (line: number): string | null => {
      const from = state.bMarks[line]! + state.tShift[line]!
      const to = state.eMarks[line]!
      if (from >= to) return ''
      if (state.sCount[line]! < state.blkIndent) return null
      // Four spaces make code, in which nothing closes anything.
      return state.sCount[line]! - state.blkIndent >= 4 ? '    ' : state.src.slice(from, to)
    }
    const region = readSyncedRegion(lineOf, startLine, endLine)
    if (!region) return false
    if (silent) return true

    const lineMax = state.lineMax
    const env = (state.env ??= {}) as { kwInSynced?: boolean }
    env.kwInSynced = true
    const open = state.push('kw_synced_open', 'div', 1)
    open.attrSet('class', 'kw-synced-source')
    open.attrSet('data-kw-synced-id', region.id)
    open.map = [startLine, region.end]
    open.meta = { id: region.id, markdown: withoutBlankEnds(state.getLines(startLine + 1, region.end - 1, state.blkIndent, false)) }
    state.lineMax = region.end - 1
    state.md.block.tokenize(state, startLine + 1, region.end - 1)
    state.push('kw_synced_close', 'div', -1)
    env.kwInSynced = false
    state.lineMax = lineMax
    state.line = region.end
    return true
  }, { alt: ['paragraph', 'reference', 'blockquote', 'list'] })
}
