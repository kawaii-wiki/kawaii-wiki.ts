/**
 * What a Word or PDF file says, without the format it came in. The readers of
 * both produce it, and `assemble.ts` turns it into the pages and files of an
 * import.
 */
import type { MigrationIssue, MigrationSeverity, SourceComment } from '../adapter.ts'
import { paragraph, text, type Block, type Inline, type ListItem, type Mark } from '../confluence/ir.ts'

/** A piece of a document in the order of reading. */
export type Entry =
  | { readonly kind: 'heading'; readonly level: number; readonly inlines: readonly Inline[] }
  | { readonly kind: 'text'; readonly inlines: readonly Inline[] }
  | {
    readonly kind: 'item'
    readonly depth: number
    readonly ordered: boolean
    readonly number: number
    readonly done?: boolean
    readonly inlines: readonly Inline[]
    /** Items of different lists do not become one. */
    readonly list: string
  }
  | { readonly kind: 'quote'; readonly inlines: readonly Inline[] }
  | { readonly kind: 'code'; readonly text: string }
  | { readonly kind: 'block'; readonly block: Block }

export interface DocumentComment {
  /** Index of the entry that it stands at. */
  readonly at: number
  readonly comment: SourceComment
}

export interface DocumentFile {
  /** Stays the same for the same picture of the same file. */
  readonly key: string
  readonly filename: string
  readonly bytes: Uint8Array
}

export interface DocumentModel {
  /** Null: the name of the file is the title. */
  readonly title: string | null
  readonly entries: readonly Entry[]
  /** Lines that stood above and below every sheet of the document. */
  readonly header?: readonly string[]
  readonly footer?: readonly string[]
  /** The text of the footnotes by the number of their mark. */
  readonly notes: ReadonlyMap<number, readonly Block[]>
  readonly comments: readonly DocumentComment[]
  readonly files: readonly DocumentFile[]
  readonly issues: readonly MigrationIssue[]
  /** Why the file itself is not attached to its page. Null: it is attached. */
  readonly withheld: string | null
}

/** What a reader needs from whoever asked for the file to be read. */
export interface ReadSettings {
  /** The address to write for a picture or an attached file of this document. */
  readonly fileAddress: (key: string) => string
  /** The address to write for a link to another document of the import. */
  readonly documentAddress: (href: string) => string | null
  /** Largest file that the wiki takes. */
  readonly assetBytes: number
}

/** A file that cannot be read at all. */
export class DocumentError extends Error {
  constructor(readonly code: string, message: string) {
    super(message)
    this.name = 'DocumentError'
  }
}

/** Pictures and attached files of one document. */
export const MAX_FILES = 150
/** All of them together. */
export const MAX_FILE_BYTES = 100 * 1024 * 1024
/** A title of a page. */
export const MAX_TITLE = 255

const NAMED_PLACES = 5
const PLACE_LENGTH = 80

export interface Issues {
  add(severity: MigrationSeverity, code: string, message: string, place?: string): void
  has(code: string): boolean
  list(): MigrationIssue[]
}

/** One remark per kind, with the places it is about. */
export const createIssues = (): Issues => {
  const found = new Map<string, { severity: MigrationSeverity; message: string; places: string[]; more: number }>()
  return {
    add(severity, code, message, place) {
      let issue = found.get(code)
      if (!issue) {
        issue = { severity, message, places: [], more: 0 }
        found.set(code, issue)
      }
      if (!place || issue.places.includes(place)) return
      if (issue.places.length < NAMED_PLACES) issue.places.push(place)
      else issue.more += 1
    },
    has: (code) => found.has(code),
    list: () => [...found].map(([code, { severity, message, places, more }]) => ({
      severity, code, message,
      ...(places.length ? { position: places.join('; ') + (more ? ` +${more}` : '') } : {}),
    })),
  }
}

export const shorten = (value: string, length = PLACE_LENGTH): string => {
  const words = value.replace(/\s+/g, ' ').trim()
  const characters = Array.from(words.slice(0, length * 2 + 2))
  return characters.length > length ? `${characters.slice(0, length - 1).join('')}…` : words
}

/** The words of a line, without its marks. */
export const plainText = (inlines: readonly Inline[]): string =>
  inlines.map((inline) => {
    if (inline.t === 'text' || inline.t === 'math' || inline.t === 'status' || inline.t === 'date') return inline.v
    if (inline.t === 'break') return ' '
    if (inline.t === 'image') return ''
    if (inline.t === 'note') return ''
    return plainText(inline.c)
  }).join('')

type Item = Extract<Entry, { kind: 'item' }>

/** The items of one run of list entries, with the deeper ones inside the one before them. */
const listsOf = (items: readonly Item[]): Block[] => {
  const blocks: Block[] = []
  let at = 0
  const build = (depth: number): Block[] => {
    const lists: Block[] = []
    let current: { ordered: boolean; start: number; list: string; items: Array<{ done?: boolean; blocks: Block[] }> } | null = null
    const close = (): void => {
      if (current) lists.push({ t: 'list', ordered: current.ordered, start: current.start, items: current.items as ListItem[] })
      current = null
    }
    while (at < items.length && items[at]!.depth >= depth) {
      const item = items[at]!
      if (item.depth > depth) {
        const inner = build(depth + 1)
        // A list that starts deeper than it should stands at this level.
        if (current) current.items.at(-1)!.blocks.push(...inner)
        else lists.push(...inner)
        continue
      }
      if (current && (current.ordered !== item.ordered || (item.ordered && current.list !== item.list))) close()
      current ??= { ordered: item.ordered, start: item.number, list: item.list, items: [] }
      current.items.push({ ...(item.done === undefined ? {} : { done: item.done }), blocks: [paragraph(item.inlines)] })
      at += 1
    }
    close()
    return lists
  }
  const shallowest = items.reduce((least, { depth }) => Math.min(least, depth), Number.POSITIVE_INFINITY)
  while (at < items.length) blocks.push(...build(shallowest))
  return blocks
}

/** Entries as the blocks of a page: list items become lists, and code lines and quoted lines stay together. */
export const blocksFrom = (entries: readonly Entry[]): Block[] => {
  const blocks: Block[] = []
  let items: Item[] = []
  let code: string[] = []
  let quote: Block[] = []
  const flush = (): void => {
    if (items.length) blocks.push(...listsOf(items))
    if (code.length) blocks.push({ t: 'code', language: '', text: code.join('\n') })
    if (quote.length) blocks.push({ t: 'quote', c: quote })
    items = []
    code = []
    quote = []
  }
  for (const entry of entries) {
    if (entry.kind === 'item') {
      if (code.length || quote.length) flush()
      items.push(entry)
    } else if (entry.kind === 'code') {
      if (items.length || quote.length) flush()
      code.push(entry.text)
    } else if (entry.kind === 'quote') {
      if (items.length || code.length) flush()
      quote.push(paragraph(entry.inlines))
    } else {
      flush()
      if (entry.kind === 'heading') blocks.push({ t: 'heading', level: entry.level, c: entry.inlines })
      else if (entry.kind === 'text') blocks.push(paragraph(entry.inlines))
      else blocks.push(entry.block)
    }
  }
  flush()
  return blocks
}

export const textEntry = (value: string): Entry => ({ kind: 'text', inlines: [text(value)] })

// ----- pieces of a line -----

export interface Format {
  readonly strong?: boolean
  readonly em?: boolean
  readonly strike?: boolean
  readonly code?: boolean
}

export type Piece =
  | { readonly kind: 'text'; readonly text: string; readonly format: Format; readonly link: string | null }
  | { readonly kind: 'inline'; readonly inline: Inline; readonly link: string | null }

const MARKS: readonly Mark[] = ['strong', 'em', 'strike', 'code']

/** Neighbours with the same marks become one, the outer mark around all that share it. */
const marked = (pieces: readonly Piece[], marks: readonly Mark[]): Inline[] => {
  const mark = marks[0]
  if (!mark) {
    const inlines: Inline[] = []
    let words = ''
    const flush = (): void => {
      if (words) inlines.push({ t: 'text', v: words })
      words = ''
    }
    for (const piece of pieces) {
      if (piece.kind === 'text') words += piece.text
      else {
        flush()
        inlines.push(piece.inline)
      }
    }
    flush()
    return inlines
  }
  const has = (piece: Piece): boolean => piece.kind === 'text' && Boolean(piece.format[mark as keyof Format])
  const inlines: Inline[] = []
  for (let at = 0; at < pieces.length;) {
    const is = has(pieces[at]!)
    let end = at + 1
    while (end < pieces.length && has(pieces[end]!) === is) end += 1
    const inner = marked(pieces.slice(at, end), marks.slice(1))
    if (is) inlines.push({ t: 'mark', m: mark, c: inner })
    else for (const inline of inner) inlines.push(inline)
    at = end
  }
  return inlines
}

export const inlinesFrom = (pieces: readonly Piece[]): Inline[] => {
  const inlines: Inline[] = []
  for (let at = 0; at < pieces.length;) {
    const { link } = pieces[at]!
    let end = at + 1
    while (end < pieces.length && pieces[end]!.link === link) end += 1
    const inner = marked(pieces.slice(at, end), MARKS)
    if (link) inlines.push({ t: 'link', href: link, c: inner })
    else for (const inline of inner) inlines.push(inline)
    at = end
  }
  return inlines
}
