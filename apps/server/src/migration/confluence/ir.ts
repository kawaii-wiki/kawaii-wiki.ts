/**
 * What a Confluence page says, without the format it came in. The readers of
 * the storage format, of ADF and of exported HTML produce it, and only
 * `markdown.ts` turns it into the text of a page, so that all escaping is in
 * one place. Addresses in here were already checked.
 */

import { nearestRichColor, type RichColor } from '@kawaii-wiki/core'

export type Mark = 'strong' | 'em' | 'strike' | 'code'

export type Inline =
  | { readonly t: 'text'; readonly v: string }
  | { readonly t: 'mark'; readonly m: Mark; readonly c: readonly Inline[] }
  | { readonly t: 'link'; readonly href: string; readonly c: readonly Inline[] }
  | { readonly t: 'image'; readonly src: string; readonly alt: string }
  | { readonly t: 'break' }
  | { readonly t: 'status'; readonly v: string; readonly color: RichColor }
  /** A day as `2026-12-30`, or whatever the source wrote where a day belongs. */
  | { readonly t: 'date'; readonly v: string }
  /** A formula in TeX, within a line. */
  | { readonly t: 'math'; readonly v: string }
  /** The mark of a footnote. Whoever writes the page also writes the note with this number. */
  | { readonly t: 'note'; readonly n: number }

export interface ListItem {
  /** Left out: not a task. */
  readonly done?: boolean
  readonly blocks: readonly Block[]
}

export interface Cell {
  readonly header: boolean
  readonly colspan: number
  readonly rowspan: number
  readonly blocks: readonly Block[]
  /** The colour behind the cell. */
  readonly color?: RichColor | null
}

export type Block =
  | { readonly t: 'paragraph'; readonly c: readonly Inline[] }
  | { readonly t: 'heading'; readonly level: number; readonly c: readonly Inline[] }
  | { readonly t: 'list'; readonly ordered: boolean; readonly start: number; readonly items: readonly ListItem[] }
  | { readonly t: 'table'; readonly rows: ReadonlyArray<readonly Cell[]> }
  | { readonly t: 'code'; readonly language: string; readonly text: string }
  | { readonly t: 'quote'; readonly c: readonly Block[] }
  | { readonly t: 'callout'; readonly type: string; readonly title?: string; readonly c: readonly Block[] }
  | { readonly t: 'columns'; readonly columns: ReadonlyArray<readonly Block[]>; readonly widths?: ReadonlyArray<number | undefined> }
  /** `frame`: the source showed the page inside its own, which the wiki does where it is allowed to. */
  | { readonly t: 'embed'; readonly url: string; readonly title?: string; readonly frame?: boolean }
  /** A formula in TeX on lines of its own. */
  | { readonly t: 'formula'; readonly v: string }
  /** The text of a Mermaid diagram that the source drew. */
  | { readonly t: 'diagram'; readonly v: string }
  | { readonly t: 'tabs'; readonly tabs: ReadonlyArray<{ readonly title: string; readonly c: readonly Block[] }> }
  | { readonly t: 'recent'; readonly limit: number }
  | { readonly t: 'rule' }
  /** Content that other places of the source show, by the id that they name it by. */
  | { readonly t: 'synced-source'; readonly id: string; readonly c: readonly Block[] }
  /** A place that shows content of another page of the source; `fallback` stands there when that cannot be. */
  | { readonly t: 'synced'; readonly page: string; readonly block: string; readonly fallback: readonly Inline[] }

/** What a reader makes of an element: part of a line, or blocks of their own. */
export type Node = Inline | Block

const INLINE = new Set(['text', 'mark', 'link', 'image', 'break', 'status', 'date', 'math', 'note'])

const COLOURS = new Map<string, RichColor>([
  ['grey', 'gray'], ['gray', 'gray'], ['neutral', 'gray'], ['blue', 'blue'], ['green', 'green'],
  ['yellow', 'yellow'], ['red', 'red'], ['purple', 'purple'],
])

/** The colour of the wiki for a name or a hex value of a source, or null when it says none. */
export const colourOf = (value: unknown): RichColor | null => {
  if (typeof value !== 'string') return null
  const written = value.trim().toLowerCase()
  return COLOURS.get(written) ?? (written.startsWith('#') ? nearestRichColor(written) : null)
}

export const status = (v: string, colour: unknown): Inline => ({ t: 'status', v, color: colourOf(colour) ?? 'gray' })

export const isInline = (node: Node): node is Inline => INLINE.has(node.t)

export const text = (v: string): Inline => ({ t: 'text', v })
export const code = (v: string): Inline => ({ t: 'mark', m: 'code', c: [text(v)] })
export const strong = (c: readonly Inline[]): Inline => ({ t: 'mark', m: 'strong', c })
export const link = (href: string, c: readonly Inline[]): Inline => ({ t: 'link', href, c })
export const paragraph = (c: readonly Inline[]): Block => ({ t: 'paragraph', c })

const hasWords = (inlines: readonly Inline[]): boolean =>
  inlines.some((inline) => {
    if (inline.t === 'image' || inline.t === 'note') return true
    if (inline.t === 'text' || inline.t === 'status' || inline.t === 'date' || inline.t === 'math') return inline.v.trim() !== ''
    return inline.t !== 'break' && hasWords(inline.c)
  })

/** Runs of words between blocks become paragraphs of their own. */
export const toBlocks = (nodes: readonly Node[]): Block[] => {
  const blocks: Block[] = []
  let line: Inline[] = []
  const flush = (): void => {
    if (hasWords(line)) blocks.push(paragraph(line))
    line = []
  }
  for (const node of nodes) {
    if (isInline(node)) line.push(node)
    else {
      flush()
      blocks.push(node)
    }
  }
  flush()
  return blocks
}

/** For places that hold one line only, such as a heading or the text of a link: blocks become their words. */
export const toInlines = (nodes: readonly Node[]): Inline[] => {
  const line: Inline[] = []
  const add = (parts: readonly Inline[]): void => {
    if (!parts.length) return
    if (line.length) line.push(text(' '))
    line.push(...parts)
  }
  for (const node of nodes) {
    if (isInline(node)) line.push(node)
    else if (node.t === 'paragraph' || node.t === 'heading') add(node.c)
    else if (node.t === 'code') add([code(node.text.replace(/\s+/g, ' ').trim())])
    else if (node.t === 'list') add(node.items.flatMap(({ blocks }, index) => [...(index ? [text('; ')] : []), ...toInlines(blocks)]))
    else if (node.t === 'table') add(node.rows.flatMap((row) => row.flatMap((cell) => toInlines(cell.blocks))))
    else if (node.t === 'quote' || node.t === 'callout') add(toInlines(node.c))
    else if (node.t === 'columns') add(node.columns.flatMap(toInlines))
    else if (node.t === 'embed') add([link(node.url, [text(node.title || node.url)])])
    else if (node.t === 'formula') add([{ t: 'math', v: node.v }])
    else if (node.t === 'diagram') add([code(node.v.replace(/\s+/g, ' ').trim())])
    else if (node.t === 'tabs') add(node.tabs.flatMap((tab) => [text(tab.title), text(' '), ...toInlines(tab.c)]))
    else if (node.t === 'synced-source') add(toInlines(node.c))
    else if (node.t === 'synced') add(node.fallback)
  }
  return line
}
