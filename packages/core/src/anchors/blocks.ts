/** The parts of a page that a comment can stand next to, and their names. */
import { slugifySegment } from '../slug.ts'
import { attributeOf, isInterfaceText, plainTextOf, readMarkup, separatesWords, type MarkupTag } from './markup.ts'

export const BLOCK_KINDS = ['heading', 'paragraph', 'list-item', 'code', 'table', 'embed'] as const
export type BlockKind = (typeof BLOCK_KINDS)[number]

export interface ContentBlock {
  /** Unique on the page. The same content has the same id on every rendering. */
  readonly id: string
  readonly kind: BlockKind
  /** What it says, with single spaces. An image says its description. */
  readonly text: string
  /** Its number on the page, from 0. */
  readonly position: number
  /** The line of the Markdown source it begins on, from 0, where the renderer was asked for it. */
  readonly line: number | null
}

/** Marks the element of a block, and carries the `id:` of a fence from the renderer to here. */
export const BLOCK_ID_ATTRIBUTE = 'data-block-id'
export const SOURCE_LINE_ATTRIBUTE = 'data-line'

const MAX_ID_LENGTH = 120

export const blockIdFrom = (value: string): string => slugifySegment(value).slice(0, MAX_ID_LENGTH)

const hashOf = (value: string): string => {
  let hash = 0x811c9dc5
  for (let index = 0; index < value.length; index += 1) hash = Math.imul(hash ^ value.charCodeAt(index), 0x01000193)
  return (hash >>> 0).toString(16).padStart(8, '0').slice(0, 6)
}

/** A block while it is read. */
export interface BlockDraft {
  readonly kind: BlockKind
  /** Begins the ids made from the content. */
  readonly prefix: string
  readonly tag: MarkupTag
  raw: string
  /** Addresses and settings in it. They tell two widgets without text apart. */
  readonly sources: string[]
  image: string | null
}

interface OpenElement {
  readonly name: string
  readonly block: BlockDraft | null
  /** Nothing in it is a block of its own. */
  readonly whole: boolean
  readonly hidden: boolean
}

export type BlockRole = Pick<BlockDraft, 'kind' | 'prefix'> & { readonly whole: boolean }

export interface BlockRules {
  /** The block that begins with this element, or null. */
  begins(tag: MarkupTag): BlockRole | null
  /** Its text belongs to no block, but blocks may be in it. */
  parts(name: string): boolean
  hides?(tag: MarkupTag): boolean
  /** What stands for a picture in the text, or null for any other element. */
  picture(tag: MarkupTag): string | null
  /** Called before the element takes effect, with the block it is in. */
  onTag?(tag: MarkupTag, block: BlockDraft | null): void
}

const sourcesOf = (attributes: string): string[] =>
  [...attributes.matchAll(/\s(?:href|src|data-(?!block-id|line)[\w-]+)="([^"]*)"/g)].map((match) => match[1]!)

const inside = (tag: MarkupTag, parent: OpenElement, rules: BlockRules, drafts: BlockDraft[]): OpenElement => {
  const same = { name: tag.name, block: parent.block, whole: parent.whole, hidden: parent.hidden || Boolean(rules.hides?.(tag)) }
  if (parent.whole || same.hidden) return same
  const role = rules.begins(tag)
  // The paragraphs of a list item are its text.
  if (role && !(role.kind === 'paragraph' && parent.block?.kind === 'list-item')) {
    const block: BlockDraft = { kind: role.kind, prefix: role.prefix, tag, raw: '', sources: [], image: null }
    drafts.push(block)
    return { ...same, block, whole: role.whole }
  }
  return rules.parts(tag.name) ? { ...same, block: null } : same
}

export const readBlocks = (source: string, rules: BlockRules): BlockDraft[] => {
  const drafts: BlockDraft[] = []
  const open: OpenElement[] = [{ name: '', block: null, whole: false, hidden: false }]
  const current = (): OpenElement => open.at(-1)!
  // How many elements of each name are open, so that an end without a beginning is not looked for.
  const named = new Map<string, number>()
  const count = (name: string, by: number): void => { named.set(name, (named.get(name) ?? 0) + by) }

  readMarkup(source, {
    text(text) {
      const { block, hidden } = current()
      if (block && !hidden) block.raw += text
    },
    tag(tag) {
      const parent = current()
      rules.onTag?.(tag, parent.block)
      if (parent.block && separatesWords(tag.name)) parent.block.raw += '\n'
      if (tag.closing) {
        const index = named.get(tag.name) ? open.findLastIndex((element) => element.name === tag.name) : -1
        if (index > 0) {
          for (const { name } of open.splice(index)) count(name, -1)
        }
        if (current().block && separatesWords(tag.name)) current().block!.raw += '\n'
        return
      }
      const element = inside(tag, parent, rules, drafts)
      if (element.block?.kind === 'embed') element.block.sources.push(...sourcesOf(tag.attributes))
      const picture = element.block && rules.picture(tag)
      if (element.block && picture) {
        element.block.image ??= picture
        element.block.sources.push(attributeOf(tag.attributes, 'src') ?? '')
      }
      if (!tag.empty) {
        open.push(element)
        count(element.name, 1)
      }
    },
  })
  return drafts
}

const HEADING = /^h[1-6]$/
const WIDGET = /(?:^|\s)wiki-([\w-]+)/
/** Elements that only lay out the blocks inside them. */
const LAYOUT = /(?:^|\s)kw-(?:columns?|frame|synced(?:-source)?)(?:\s|$)/

const HTML_RULES: BlockRules = {
  begins({ name, attributes }) {
    if (LAYOUT.test(attributeOf(attributes, 'class') ?? '')) return null
    if (HEADING.test(name)) return { kind: 'heading', prefix: 'h', whole: true }
    if (name === 'p') return { kind: 'paragraph', prefix: 'p', whole: true }
    if (name === 'li') return { kind: 'list-item', prefix: 'li', whole: false }
    const widget = attributeOf(attributes, 'class')?.match(WIDGET)?.[1]
    if (widget) return { kind: 'embed', prefix: widget, whole: true }
    if (name === 'pre') return { kind: 'code', prefix: 'code', whole: true }
    if (name === 'table') return { kind: 'table', prefix: 'table', whole: true }
    // Browsers add these when somebody types into an editable page.
    if (name === 'div') return { kind: 'paragraph', prefix: 'p', whole: false }
    return null
  },
  parts: (name) => ['ul', 'ol', 'blockquote', 'section', 'dl'].includes(name),
  picture({ name, attributes }) {
    if (name !== 'img') return null
    const source = attributeOf(attributes, 'src') ?? ''
    return attributeOf(attributes, 'alt')?.trim() || source.split(/[?#]/)[0]!.split('/').at(-1) || source
  },
  hides: ({ name, attributes }) => isInterfaceText(name, attributeOf(attributes, 'class') ?? ''),
}

const textOf = (draft: BlockDraft): string => plainTextOf(draft.raw).text || (draft.image ?? '')

const hasContent = (draft: BlockDraft): boolean =>
  Boolean(textOf(draft)) || (draft.kind === 'embed' && draft.sources.some(Boolean))

const givenId = ({ kind, tag }: BlockDraft): string | null =>
  attributeOf(tag.attributes, BLOCK_ID_ATTRIBUTE) || (kind === 'heading' ? attributeOf(tag.attributes, 'id') : null)

const contentId = (draft: BlockDraft): string => {
  const text = textOf(draft)
  if (draft.kind === 'heading') return blockIdFrom(text) || 'section'
  // Words name a block. Addresses do so only where there are few words, as in an embed or an image.
  const sources = draft.kind === 'embed' || !plainTextOf(draft.raw).text ? draft.sources.join('\n') : ''
  return `${draft.prefix}-${hashOf(`${text.normalize('NFC')}\n${sources}`)}`
}

const uniqueIds = (drafts: readonly BlockDraft[]): string[] => {
  const taken = new Set<string>()
  const take = (id: string): string => {
    let unique = id
    for (let occurrence = 2; taken.has(unique); occurrence += 1) unique = `${id}-${occurrence}`
    taken.add(unique)
    return unique
  }
  const given = drafts.map(givenId)
  const ids = new Map<number, string>()
  // The ids of headings are in use as link targets, so they go first; made-up ids give way to all others.
  const rank = (index: number): number => given[index] === null ? 2 : drafts[index]!.kind === 'heading' ? 0 : 1
  for (const turn of [0, 1, 2]) {
    drafts.forEach((draft, index) => {
      if (rank(index) === turn) ids.set(index, take(given[index] ?? contentId(draft)))
    })
  }
  return drafts.map((_, index) => ids.get(index)!)
}

const lineOf = ({ tag }: BlockDraft): number | null => {
  const line = attributeOf(tag.attributes, SOURCE_LINE_ATTRIBUTE)
  return line === null ? null : Number.parseInt(line, 10)
}

const escapeAttribute = (value: string): string =>
  value.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;')

export interface AnnotatedHtml {
  /** The same HTML, with the id of each block on its element. */
  readonly html: string
  readonly blocks: ContentBlock[]
}

export const annotateBlocks = (html: string): AnnotatedHtml => {
  const drafts = readBlocks(html, HTML_RULES).filter(hasContent)
  const ids = uniqueIds(drafts)
  let annotated = ''
  let written = 0
  drafts.forEach(({ tag }, index) => {
    const nameEnd = tag.start + 1 + tag.name.length
    const rest = tag.attributes.replace(/\sdata-block-id="[^"]*"/, '')
    annotated += `${html.slice(written, nameEnd)} ${BLOCK_ID_ATTRIBUTE}="${escapeAttribute(ids[index]!)}"${rest}`
    written = nameEnd + tag.attributes.length
  })
  return {
    html: annotated + html.slice(written),
    blocks: drafts.map((draft, position) => ({
      id: ids[position]!, kind: draft.kind, text: textOf(draft), position, line: lineOf(draft),
    })),
  }
}

export const listBlocks = (html: string): ContentBlock[] => annotateBlocks(html).blocks
