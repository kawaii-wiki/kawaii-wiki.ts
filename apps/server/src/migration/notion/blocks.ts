/**
 * The blocks of a page as the API gives them, in the blocks of the wiki. The
 * table of `docs/NOTION.md` follows this file. What the wiki has no form for
 * stays visible: a note of what it was, its words and its source.
 * https://developers.notion.com/reference/block
 */
import type { RichColor } from '@kawaii-wiki/core'
import { type Block, colourOf, type Cell, type Inline, type ListItem } from '../confluence/ir.ts'
import { safeUrl } from '../confluence/urls.ts'
import { type Json, jsonOf, listOf, stringOf } from './client.ts'
import { externalIdOf, notionAddress, notionId, unsigned } from './ids.ts'
import { linkTo, type Note, pageReference, paragraphOf, textOf } from './model.ts'
import { plainText, richText } from './rich-text.ts'

export interface BlockNode {
  readonly id: string
  readonly type: string
  /** What the block has under the name of its type. */
  readonly data: Json
  readonly children: readonly BlockNode[]
  /** A synced block: the original, or a place that shows the block `block` of another page, when that can be read. */
  readonly synced?:
    { readonly state: 'source' } | { readonly state: 'reference'; readonly pageId: string; readonly block: string } | { readonly state: 'unavailable' }
}

/** A file that Notion holds, under the block that shows it. */
export interface HostedFile {
  readonly blockId: string
  readonly name: string
  readonly url: string
  /** Its address is the one that an embed or a bookmark shows, which whoever wrote the page chose. */
  readonly embedded?: boolean
}

export interface BlockContext {
  readonly pageId: string
  readonly note: Note
  /** Takes a file of Notion into the import, and gives what stands for it in the page. */
  hosted(file: HostedFile): string
  /** The title of a page that the reading knows of. */
  titleOf(id: string): string | undefined
}

/** A snapshot of a block that cannot be imported is cut here. */
const MAX_SNAPSHOT = 4_000

const at = (node: BlockNode): string => `block ${node.id}`

const BACKGROUNDS: Readonly<Record<string, RichColor>> = { brown: 'yellow', orange: 'yellow', pink: 'red' }
const colourName = (value: unknown): string => stringOf(value).replace(/_background$/, '')
const background = (value: unknown): RichColor | null => {
  if (!stringOf(value).endsWith('_background')) return null
  const name = colourName(value)
  return Object.hasOwn(BACKGROUNDS, name) ? BACKGROUNDS[name]! : colourOf(name)
}

/** The box of the wiki for the colour of a callout of Notion. */
const CALLOUTS: Readonly<Record<string, string>> = {
  red: 'danger', yellow: 'warning', orange: 'warning', brown: 'warning', green: 'success', blue: 'info',
}

const LANGUAGES: Readonly<Record<string, string>> = {
  'plain text': '', 'c++': 'cpp', 'c#': 'csharp', 'f#': 'fsharp', 'objective-c': 'objectivec', docker: 'dockerfile',
  'java/c/c++/c#': '',
}

export const codeBlock = (language: string, text: string): Block => {
  const name = language.toLowerCase()
  if (name === 'mermaid') return { t: 'diagram', v: text }
  return { t: 'code', language: Object.hasOwn(LANGUAGES, name) ? LANGUAGES[name]! : name, text }
}

export const emojiOf = (icon: unknown): string => stringOf(jsonOf(icon).emoji)

const captioned = (node: BlockNode, context: BlockContext): Block[] => {
  const caption = richText(node.data.caption, context.note, at(node))
  return caption.length ? [paragraphOf(caption)] : []
}

/** Where Notion keeps the files that it holds: its own hosts and buckets, not any bucket of the same cloud. */
const isNotionFileHost = ({ hostname, pathname }: URL): boolean =>
  hostname === 'file.notion.so' || hostname === 'file.notion.com' || hostname.endsWith('.notion-static.com')
  // The region has its own shape: a bucket with a dot in its name must not look like one of these.
  || /^prod-files-secure\.s3\.[a-z]{2}-[a-z]+-\d\.amazonaws\.com$/.test(hostname)
  || (/^s3[.-]us-west-2\.amazonaws\.com$/.test(hostname)
    && /^\/(?:secure\.notion-static\.com|public\.notion-static\.com|prod-files-secure)\//.test(pathname))

/**
 * Whether an address is one of Notion's own for a file, which stops working
 * after an hour. Anyone who writes a page chooses the address of an embed, so
 * only those of Notion are fetched.
 */
export const isSigned = (address: string): boolean => {
  if (!URL.canParse(address)) return false
  const url = new URL(address)
  if (url.protocol !== 'https:' || !isNotionFileHost(url)) return false
  return url.searchParams.has('X-Amz-Signature') || url.searchParams.has('signature') || url.hostname.endsWith('.notion-static.com')
}

const nameFromAddress = (address: string): string => {
  const last = unsigned(address)?.split('/').at(-1) ?? ''
  try {
    return decodeURIComponent(last)
  } catch {
    return last
  }
}

/** A picture, or a link to a file: held by Notion, or on the web where it stays. */
const fileBlock = (node: BlockNode, context: BlockContext): Block[] => {
  const { data } = node
  const source = stringOf(data.type)
  const address = stringOf(jsonOf(data[source]).url)
  const caption = plainText(data.caption).trim()
  const isPicture = node.type === 'image'
  if (source === 'external') {
    // A video of another service plays where it is.
    const url = safeUrl(address)
    if (!url) {
      context.note('lossy', 'link-unsafe', 'A link with an address that is not allowed was left as text.', at(node))
      return [paragraphOf([textOf(address)]), ...captioned(node, context)]
    }
    if (node.type === 'video') return [{ t: 'embed', url, frame: true, ...(caption ? { title: caption } : {}) }]
    const shown: Inline = isPicture ? { t: 'image', src: url, alt: caption } : linkTo(url, [textOf(stringOf(data.name) || caption || address)])
    return [paragraphOf([shown]), ...captioned(node, context)]
  }
  const name = stringOf(data.name) || nameFromAddress(address) || `${node.type}-${node.id.slice(0, 8)}`
  if (!address) {
    context.note('lossy', 'file-missing', `A file or picture is not available: ${name}`, at(node))
    return [paragraphOf([textOf(name)]), ...captioned(node, context)]
  }
  const reference = context.hosted({ blockId: node.id, name, url: address })
  const shown: Inline = isPicture ? { t: 'image', src: reference, alt: caption || name } : linkTo(reference, [textOf(name)])
  return [paragraphOf([shown]), ...captioned(node, context)]
}

const cardBlock = (node: BlockNode, context: BlockContext): Block[] => {
  const address = stringOf(node.data.url)
  // An embed that shows an uploaded file, such as an HTML block, is that file.
  if (isSigned(address)) {
    const name = nameFromAddress(address) || `embed-${node.id.slice(0, 8)}`
    const file = context.hosted({ blockId: node.id, name, url: address, embedded: true })
    return [paragraphOf([linkTo(file, [textOf(name)])]), ...captioned(node, context)]
  }
  const url = safeUrl(address)
  if (!url || !/^https?:/.test(url)) {
    context.note('lossy', 'link-unsafe', 'A link with an address that is not allowed was left as text.', at(node))
    return [paragraphOf([textOf(address)]), ...captioned(node, context)]
  }
  const title = plainText(node.data.caption).trim()
  return [{ t: 'embed', url, ...(title ? { title } : {}), ...(node.type === 'embed' ? { frame: true } : {}) }]
}

const tableBlock = (node: BlockNode, context: BlockContext): Block[] => {
  const spans = new Map<string, { colspan: number; rowspan: number }>()
  const covered = new Set<string>()
  const rows = node.children.filter((child) => child.type === 'table_row')
  const width = Math.min(100, Number(node.data.table_width) || 100)
  for (const merged of listOf(node.data.merged_cells)) {
    const row = Number(merged.row_index)
    const column = Number(merged.column_index)
    const colspan = Math.max(1, Math.min(Number(merged.column_span) || 1, width))
    const rowspan = Math.max(1, Math.min(Number(merged.row_span) || 1, rows.length))
    if (!Number.isInteger(row) || !Number.isInteger(column) || row < 0 || column < 0 || row >= rows.length || column >= width) continue
    spans.set(`${row}:${column}`, { colspan, rowspan })
    for (let down = 0; down < rowspan; down += 1) {
      for (let across = 0; across < colspan; across += 1) if (down || across) covered.add(`${row + down}:${column + across}`)
    }
  }
  const cells = rows.map((row, r): Cell[] => (Array.isArray(row.data.cells) ? row.data.cells : []).flatMap((content: unknown, c: number) => {
    if (covered.has(`${r}:${c}`)) return []
    const parts = listOf(content)
    const colours = new Set(parts.map((part) => background(jsonOf(part.annotations).color)))
    const color = colours.size === 1 ? [...colours][0]! : null
    // The colour behind the words becomes that of the cell, so it is not lost.
    const words = richText(
      color ? parts.map((part) => ({ ...part, annotations: { ...jsonOf(part.annotations), color: 'default' } })) : parts,
      context.note, at(row),
    )
    // Notion names the row of headings `has_column_header`, and the column of them `has_row_header`.
    const header = Boolean((node.data.has_column_header && r === 0) || (node.data.has_row_header && c === 0))
    return [{ header, ...(spans.get(`${r}:${c}`) ?? { colspan: 1, rowspan: 1 }), color, blocks: words.length ? [paragraphOf(words)] : [] }]
  }))
  return cells.length ? [{ t: 'table', rows: cells }] : []
}

/** The source of a block without what signs its addresses, to keep what could not be read. */
const snapshot = (value: unknown): string => {
  const written = JSON.stringify(value, (_key, part: unknown) =>
    (typeof part === 'string' && /^https?:\/\//i.test(part) ? unsigned(part) ?? '' : part), 2) ?? ''
  return written.length > MAX_SNAPSHOT ? `${written.slice(0, MAX_SNAPSHOT)}\n…` : written
}

const unsupported = (node: BlockNode, context: BlockContext): Block[] => {
  const type = node.type === 'unsupported' ? stringOf(node.data.block_type) || 'unsupported' : node.type
  const name = type.replace(/[^\w -]/g, '').slice(0, 60) || 'unknown'
  context.note('unsupported', 'node-unknown', `An unknown kind of content is kept as its source: ${name}`, at(node))
  const words = plainText(node.data.rich_text) || plainText(node.data.title) || stringOf(node.data.title)
  return [{
    t: 'callout',
    type: 'warning',
    title: 'Not imported from Notion',
    c: [
      paragraphOf([textOf(`This was a block of the type “${name}” in Notion, which cannot be imported.`)]),
      ...(words ? [paragraphOf([textOf(words)])] : []),
      paragraphOf([linkTo(notionAddress(context.pageId, node.id), [textOf('Original in Notion')])]),
      ...(Object.keys(node.data).length ? [{ t: 'code', language: 'json', text: snapshot({ type: node.type, ...node.data }) } as const] : []),
      ...blocksOf(node.children, context),
    ],
  }]
}

const toggle = (node: BlockNode, context: BlockContext): Block[] => {
  const words = richText(node.data.rich_text, context.note, at(node))
  if (!node.children.length) return words.length ? [paragraphOf(words)] : []
  context.note('lossy', 'expand-open', 'Folded sections are shown open.', at(node))
  const title = plainText(node.data.rich_text).replace(/\s+/g, ' ').trim()
  // The title of the box is plain text, so a line with links or formulas stands in it as well.
  const isPlain = words.every((word) => word.t === 'text' || word.t === 'mark')
  return [{
    t: 'callout', type: 'expand', ...(title ? { title } : {}),
    c: [...(isPlain && title ? [] : words.length ? [paragraphOf(words)] : []), ...blocksOf(node.children, context)],
  }]
}

const linkBlock = (id: string | null, title: string): Block[] => (id ? [paragraphOf([linkTo(pageReference(id), [textOf(title)])])] : [])

const syncedBlock = (node: BlockNode, context: BlockContext): Block[] => {
  const { synced } = node
  if (synced?.state === 'reference') {
    return [{
      t: 'synced', page: externalIdOf(synced.pageId), block: synced.block,
      fallback: [textOf('Synced content of '), linkTo(pageReference(synced.pageId), [textOf('another page')])],
    }]
  }
  if (synced?.state === 'unavailable') {
    context.note('lossy', 'notion-synced-unavailable', 'Synced content that could not be read is missing.', at(node))
    return [paragraphOf([textOf('Synced content that could not be read.')])]
  }
  const content = blocksOf(node.children, context)
  return synced ? [{ t: 'synced-source', id: node.id, c: content }] : content
}

const columns = (node: BlockNode, context: BlockContext): Block[] => {
  const parts = node.children.filter((child) => child.type === 'column')
  const written = parts.map((column) => blocksOf(column.children, context))
  if (written.length < 2) return written.flat()
  return [{ t: 'columns', columns: written, widths: parts.map((column) => Number(column.data.width_ratio) || undefined) }]
}

const tabs = (node: BlockNode, context: BlockContext): Block[] => [{
  t: 'tabs',
  tabs: node.children.map((tab) => ({
    title: [emojiOf(tab.data.icon), plainText(tab.data.rich_text)].filter(Boolean).join(' '),
    c: blocksOf(tab.children, context),
  })),
}]

/** A block that is not an item of a list. */
const blockOf = (node: BlockNode, context: BlockContext): Block[] => {
  const { data, type } = node
  const words = (): Inline[] => richText(data.rich_text, context.note, at(node))
  const inside = (): Block[] => blocksOf(node.children, context)
  const line = (): Block[] => {
    const found = words()
    return found.length ? [paragraphOf(found)] : []
  }
  switch (type) {
    case 'paragraph': return [...line(), ...inside()]
    case 'heading_1':
    case 'heading_2':
    case 'heading_3':
    case 'heading_4': {
      if (data.is_toggleable === true && node.children.length) context.note('lossy', 'expand-open', 'Folded sections are shown open.', at(node))
      return [{ t: 'heading', level: Number(type.at(-1)), c: words() }, ...inside()]
    }
    case 'toggle': return toggle(node, context)
    case 'quote': return [{ t: 'quote', c: [...line(), ...inside()] }]
    case 'callout': {
      const icon = emojiOf(data.icon)
      return [{
        t: 'callout', type: CALLOUTS[colourName(data.color)] ?? 'note', ...(icon ? { title: icon } : {}), c: [...line(), ...inside()],
      }]
    }
    case 'divider': return [{ t: 'rule' }]
    case 'code':
      return [codeBlock(stringOf(data.language), plainText(data.rich_text)), ...captioned(node, context)]
    case 'equation': return [{ t: 'formula', v: stringOf(data.expression) }]
    case 'table': return tableBlock(node, context)
    case 'column_list': return columns(node, context)
    case 'column': return inside()
    case 'bookmark':
    case 'link_preview':
    case 'embed': return cardBlock(node, context)
    case 'image':
    case 'video':
    case 'audio':
    case 'file':
    case 'pdf': return fileBlock(node, context)
    case 'child_page': return linkBlock(node.id, stringOf(data.title) || 'Untitled')
    case 'child_database': return linkBlock(node.id, stringOf(data.title) || 'Database')
    case 'link_to_page': {
      const id = notionId(data[stringOf(data.type)])
      return linkBlock(id, (id && context.titleOf(id)) || 'Linked page')
    }
    case 'synced_block': return syncedBlock(node, context)
    case 'tab': return tabs(node, context)
    case 'table_of_contents': {
      context.note('info', 'toc-moved', 'The table of contents stands where this wiki puts it.', at(node))
      return []
    }
    case 'breadcrumb': {
      context.note('info', 'notion-navigation', 'A breadcrumb block is left to the wiki, which shows where a page stands.', at(node))
      return []
    }
    case 'template': {
      context.note('lossy', 'notion-template', 'A template button is not kept; what it would add is shown.', at(node))
      return [...line(), ...inside()]
    }
    case 'meeting_notes': {
      context.note('lossy', 'notion-meeting', 'The recording and the calendar details of meeting notes are not kept.', at(node))
      const title = richText(data.title, context.note, at(node))
      return [...(title.length ? [{ t: 'heading', level: 2, c: title } as const] : []), ...inside()]
    }
    default: return unsupported(node, context)
  }
}

const ITEMS: Readonly<Record<string, boolean>> = { bulleted_list_item: false, numbered_list_item: true, to_do: false }

const itemOf = (node: BlockNode, context: BlockContext): ListItem => {
  const words = richText(node.data.rich_text, context.note, at(node))
  return {
    ...(node.type === 'to_do' ? { done: node.data.checked === true } : {}),
    blocks: [paragraphOf(words), ...blocksOf(node.children, context)],
  }
}

export const blocksOf = (nodes: readonly BlockNode[], context: BlockContext): Block[] => {
  const blocks: Block[] = []
  let list: { ordered: boolean; type: string; start: number; items: ListItem[] } | null = null
  for (const node of nodes) {
    if (!Object.hasOwn(ITEMS, node.type)) {
      list = null
      blocks.push(...blockOf(node, context))
      continue
    }
    if (!list || list.type !== node.type) {
      const start = Number(node.data.list_start_index)
      list = { ordered: ITEMS[node.type]!, type: node.type, start: Number.isInteger(start) && start >= 0 ? start : 1, items: [] }
      blocks.push({ t: 'list', ordered: list.ordered, start: list.start, items: list.items })
      const format = stringOf(node.data.list_format)
      if (format && format !== 'numbers') context.note('lossy', 'format-dropped', 'A list numbered with letters or Roman numerals is numbered with digits.', at(node))
    }
    list.items.push(itemOf(node, context))
  }
  return blocks
}
