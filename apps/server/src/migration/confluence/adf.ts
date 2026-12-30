/**
 * Reads the Atlassian Document Format (ADF), version 1: the JSON that the
 * editor of Confluence Cloud writes. Another version is refused, not guessed at.
 * https://developer.atlassian.com/cloud/jira/platform/apis/document/structure/
 */
import { MigrationSourceError } from '../errors.ts'
import type { Context } from './context.ts'
import { type Block, type Cell, code, type Inline, link, type ListItem, type Node, paragraph, text, toBlocks, toInlines } from './ir.ts'
import { convertMacro, emoticonOf, languageOf, type MacroParam, placeholder, STATUS_WORD } from './macros.ts'
import { panelType } from './storage.ts'
import { MAX_DEPTH, MAX_NODES } from './xml.ts'

interface AdfMark {
  readonly type: string
  readonly attrs: Readonly<Record<string, unknown>>
}

interface AdfNode {
  readonly type: string
  readonly attrs: Readonly<Record<string, unknown>>
  readonly content: readonly unknown[]
  readonly marks: readonly AdfMark[]
  readonly text: string
  readonly raw: unknown
}

interface Reading {
  readonly context: Context
  count: number
  /** The source of an unknown node around this one is kept whole, this one with it. */
  kept?: boolean
  /** Characters of source written out so far. */
  written?: number
}

/** A source that is kept is as long as this at most. */
const MAX_SOURCE = 64 * 1024
/** Nodes inside one another would each be written out again, so a page has a limit for all of them. */
const MAX_SOURCES = 8 * 1024 * 1024

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

const textOr = (value: unknown, fallback = ''): string =>
  typeof value === 'string' ? value : typeof value === 'number' ? String(value) : fallback

const nodeOf = (raw: unknown): AdfNode => {
  const value = isObject(raw) ? raw : {}
  return {
    type: textOr(value.type, 'unknown').slice(0, 100),
    attrs: isObject(value.attrs) ? value.attrs : {},
    content: Array.isArray(value.content) ? value.content : [],
    marks: (Array.isArray(value.marks) ? value.marks : []).filter(isObject)
      .map((mark) => ({ type: textOr(mark.type), attrs: isObject(mark.attrs) ? mark.attrs : {} })),
    text: textOr(value.text),
    raw,
  }
}

/** The same node always gives the same text, whatever order its source wrote. */
export const canonicalJson = (value: unknown): string => {
  try {
    return JSON.stringify(value, (_key, part: unknown) =>
      isObject(part) ? Object.fromEntries(Object.entries(part).sort(([a], [b]) => (a < b ? -1 : 1))) : part, 2) ?? ''
  } catch (error) {
    if (!(error instanceof RangeError)) throw error
    throw new MigrationSourceError('too-complex', 'The page has too many elements to be read.')
  }
}

const sourceOf = (node: AdfNode, reading: Reading): string => {
  if ((reading.written ?? 0) > MAX_SOURCES) return 'The source is too long to be kept.'
  const source = canonicalJson(node.raw)
  reading.written = (reading.written ?? 0) + source.length
  return source
}

const walk = (content: readonly unknown[], reading: Reading, depth: number, at: string): Node[] =>
  content.flatMap((child, index) => convert(nodeOf(child), reading, depth + 1, `${at}content[${index}]`))

const PLAIN_MARKS = new Set([
  'underline', 'textColor', 'backgroundColor', 'subsup', 'border', 'fontSize', 'alignment', 'indentation',
])

const marked = (node: AdfNode, reading: Reading, at: string): Inline => {
  const { notes, resolve } = reading.context
  const types = new Map(node.marks.map((mark) => [mark.type, mark.attrs]))
  let inline: Inline = types.has('code') ? code(node.text) : text(node.text)
  for (const [type, m] of [['strike', 'strike'], ['em', 'em'], ['strong', 'strong']] as const) {
    if (types.has(type)) inline = { t: 'mark', m, c: [inline] }
  }
  for (const [type, attrs] of types) {
    if (PLAIN_MARKS.has(type)) notes.issue('info', 'format-dropped', 'Some formatting, such as underlining or raised text, is not kept.', at)
    else if (type === 'annotation') notes.inlineComment(textOr(attrs.id))
    else if (type !== 'link' && type !== 'code' && type !== 'em' && type !== 'strong' && type !== 'strike') {
      notes.issue('lossy', 'format-unknown', `An unknown kind of formatting was dropped, its text is kept: ${type.slice(0, 50)}`, at)
    }
  }
  const address = types.get('link')
  if (!address) return inline
  const href = resolve.url(textOr(address.href))
  if (href) return link(href, [inline])
  notes.issue('lossy', 'link-unsafe', 'A link with an address that is not allowed was left as text.', at)
  return inline
}

const items = (node: AdfNode, reading: Reading, depth: number, at: string): ListItem[] => {
  const result: Array<{ done?: boolean; blocks: Block[] }> = []
  node.content.forEach((raw, index) => {
    const child = nodeOf(raw)
    const here = `${at}content[${index}]`
    const blocks = toBlocks(walk(child.content, reading, depth + 1, `${here}.`))
    const task = child.type === 'taskItem' || child.type === 'blockTaskItem'
    if (child.type === 'listItem' || task || child.type === 'decisionItem') {
      result.push({ ...(task ? { done: child.attrs.state === 'DONE' } : {}), blocks })
    } else {
      // A task list inside a task list belongs to the item before it.
      const nested = toBlocks(convert(child, reading, depth + 1, here))
      const last = result.at(-1)
      if (last) last.blocks.push(...nested)
      else result.push({ blocks: nested })
    }
  })
  return result
}

const rows = (node: AdfNode, reading: Reading, depth: number, at: string): Cell[][] =>
  node.content.map((rawRow, row) => nodeOf(rawRow).content.map((rawCell, column) => {
    const cell = nodeOf(rawCell)
    const span = (value: unknown) => (typeof value === 'number' && value > 0 ? Math.min(Math.trunc(value), 1_000) : 1)
    return {
      header: cell.type === 'tableHeader',
      colspan: span(cell.attrs.colspan),
      rowspan: span(cell.attrs.rowspan),
      blocks: toBlocks(walk(cell.content, reading, depth + 2, `${at}content[${row}].content[${column}].`)),
    }
  }))

const media = (node: AdfNode, reading: Reading, at: string): Node => {
  const { notes, resolve } = reading.context
  const alt = textOr(node.attrs.alt)
  const linked = node.marks.find((mark) => mark.type === 'link')
  for (const mark of node.marks) if (mark.type === 'annotation') notes.inlineComment(textOr(mark.attrs.id))
  let shown: Inline
  if (node.attrs.type === 'external') {
    const src = resolve.url(textOr(node.attrs.url))
    shown = src ? { t: 'image', src, alt } : text(`[${alt || 'image'}]`)
  } else {
    const file = resolve.media(textOr(node.attrs.id))
    if (file?.href) {
      shown = file.mediaType.startsWith('image/') ? { t: 'image', src: file.href, alt: alt || file.title } : link(file.href, [text(file.title)])
    } else {
      notes.issue('lossy', 'file-missing', `A picture is not available: ${alt || textOr(node.attrs.id).slice(0, 100)}`, at)
      shown = text(`[${alt || 'file'}]`)
    }
  }
  const href = linked ? resolve.url(textOr(linked.attrs.href)) : null
  return href ? link(href, [shown]) : shown
}

const card = (node: AdfNode, reading: Reading, depth: number, at: string): Node[] => {
  const data = isObject(node.attrs.data) ? node.attrs.data : {}
  const address = textOr(node.attrs.url) || textOr(data.url)
  const href = address ? reading.context.resolve.url(address) : null
  if (!href) return unknownNode(node, reading, depth, at)
  if (node.type !== 'inlineCard' && /^https?:/.test(href)) return [{ t: 'embed', url: href }]
  return [link(href, [text(textOr(data.name) || address)])]
}

/** Parameters that name a page, by macro. */
const PAGE_PARAMS: Readonly<Record<string, string>> = { include: '', 'excerpt-include': '', children: 'page' }

const extension = (node: AdfNode, reading: Reading, depth: number, at: string): Node[] => {
  const { context } = reading
  const name = textOr(node.attrs.extensionKey, 'unknown').slice(0, 100)
  const parameters = isObject(node.attrs.parameters) ? node.attrs.parameters : {}
  const macroParams = isObject(parameters.macroParams) ? parameters.macroParams : {}
  const params = new Map<string, MacroParam>(Object.entries(macroParams).map(([key, raw]) => {
    const value = textOr(isObject(raw) ? raw.value : raw)
    const page = value && PAGE_PARAMS[name] === key ? { title: value.includes(':') ? value.slice(value.indexOf(':') + 1) : value, spaceKey: value.includes(':') ? value.slice(0, value.indexOf(':')) : undefined } : undefined
    return [key, { value, ...(page ? { page } : {}), ...(key === 'url' ? { url: value } : {}) }]
  }))
  const macro = {
    name,
    params,
    rich: node.content.length ? () => walk(node.content, reading, depth, `${at}.`) : null,
    plain: null,
    // Written out only for a macro that is kept as its source.
    source: { language: 'json' as const, get text() { return sourceOf(node, reading) } },
    at,
    inLine: node.type === 'inlineExtension',
  }
  if (textOr(node.attrs.extensionType).startsWith('com.atlassian.confluence.macro')) return convertMacro(macro, context)
  context.notes.issue('unsupported', 'macro-unknown', `The macro “${name}” was not converted. Its settings and source are kept on the page.`, at)
  return placeholder(macro, context)
}

const unknownNode = (node: AdfNode, reading: Reading, depth: number, at: string): Node[] => {
  const { notes } = reading.context
  notes.issue('unsupported', 'node-unknown', `An unknown kind of content is kept as its source: ${node.type}`, at)
  const source = reading.kept ? null : sourceOf(node, reading)
  const isCut = source !== null && source.length > MAX_SOURCE
  if (isCut) notes.issue('lossy', 'macro-source-cut', `The source of the macro “${node.type}” is too long to be kept whole.`, at)
  const before = reading.kept
  reading.kept = before || (source !== null && !isCut)
  const inside = toBlocks(walk(node.content, reading, depth, `${at}.`))
  reading.kept = before
  return [{
    t: 'callout',
    type: 'confluence-macro',
    title: `Confluence content: ${node.type}`,
    c: [...inside, ...(source === null ? [] : [{ t: 'code' as const, language: 'json', text: source.slice(0, MAX_SOURCE) }])],
  }]
}

const convert = (node: AdfNode, reading: Reading, depth: number, at: string): Node[] => {
  const { context } = reading
  reading.count += 1
  if (reading.count > MAX_NODES) throw new MigrationSourceError('too-complex', 'The page has too many elements to be read.')
  if (depth > MAX_DEPTH) {
    context.notes.issue('lossy', 'too-deep', 'Content that is nested very deeply was flattened.', at)
    return [text(flatText(node.raw))]
  }
  const inside = (): Node[] => walk(node.content, reading, depth, `${at}.`)
  const { attrs } = node

  switch (node.type) {
    case 'text': return [marked(node, reading, at)]
    case 'hardBreak': return [{ t: 'break' }]
    case 'paragraph':
      if (node.marks.length) context.notes.issue('info', 'format-dropped', 'Some formatting, such as underlining or raised text, is not kept.', at)
      return toBlocks(inside())
    case 'heading': return [{ t: 'heading', level: typeof attrs.level === 'number' ? attrs.level : 1, c: toInlines(inside()) }]
    case 'bulletList':
    case 'taskList':
      return [{ t: 'list', ordered: false, start: 1, items: items(node, reading, depth, `${at}.`) }]
    case 'orderedList':
      return [{ t: 'list', ordered: true, start: typeof attrs.order === 'number' && attrs.order >= 0 ? Math.trunc(attrs.order) : 1, items: items(node, reading, depth, `${at}.`) }]
    case 'decisionList':
      context.notes.issue('lossy', 'decisions-listed', 'Decisions became a plain list.', at)
      return [{ t: 'list', ordered: false, start: 1, items: items(node, reading, depth, `${at}.`) }]
    case 'listItem':
    case 'taskItem':
    case 'blockTaskItem':
    case 'decisionItem': return toBlocks(inside())
    case 'codeBlock': return [{ t: 'code', language: languageOf(textOr(attrs.language)), text: node.content.map((child) => nodeOf(child).text).join('') }]
    case 'blockquote': return [{ t: 'quote', c: toBlocks(inside()) }]
    case 'panel': return [{ t: 'callout', type: panelType(textOr(attrs.panelType)), c: toBlocks(inside()) }]
    case 'rule': return [{ t: 'rule' }]
    case 'table': return [{ t: 'table', rows: rows(node, reading, depth, `${at}.`) }]
    case 'expand':
    case 'nestedExpand':
      context.notes.issue('lossy', 'expand-open', 'Folded sections are shown open.', at)
      return [{ t: 'callout', type: 'expand', title: textOr(attrs.title) || undefined, c: toBlocks(inside()) }]
    case 'layoutSection': {
      const columns = node.content.map((raw, index) => toBlocks(walk(nodeOf(raw).content, reading, depth + 1, `${at}.content[${index}].`)))
        .filter((blocks: Block[]) => blocks.length)
      return columns.length > 1 ? [{ t: 'columns', columns }] : columns.flat()
    }
    case 'layoutColumn': return toBlocks(inside())
    case 'mediaSingle':
    case 'mediaGroup':
      return node.content.flatMap((raw, index): Node[] => {
        const child = nodeOf(raw)
        if (child.type === 'media') return [paragraph([media(child, reading, `${at}.content[${index}]`) as Inline])]
        if (child.type === 'caption') return [paragraph([{ t: 'mark', m: 'em', c: toInlines(walk(child.content, reading, depth + 1, `${at}.content[${index}].`)) }])]
        return convert(child, reading, depth + 1, `${at}.content[${index}]`)
      })
    case 'media':
    case 'mediaInline': return [media(node, reading, at)]
    case 'emoji': {
      const short = textOr(attrs.shortName).replace(/^:|:$/g, '')
      return [text(textOr(attrs.text) || emoticonOf(short))]
    }
    case 'mention': {
      const account = textOr(attrs.id)
      if (account) context.notes.mention(account)
      const name = textOr(attrs.text).replace(/^@/, '') || context.resolve.userName(account) || 'unknown user'
      return [text(`@${name}`)]
    }
    case 'status':
      context.notes.issue('info', 'status-colour', 'The colour of status labels is not kept.', at)
      return [STATUS_WORD(textOr(attrs.text))]
    case 'date': {
      const time = new Date(Number(attrs.timestamp))
      return [text(Number.isNaN(time.getTime()) ? textOr(attrs.timestamp) : time.toISOString().slice(0, 10))]
    }
    case 'inlineCard':
    case 'blockCard':
    case 'embedCard': return card(node, reading, depth, at)
    case 'extension':
    case 'bodiedExtension':
    case 'inlineExtension': return extension(node, reading, depth, at)
    case 'placeholder':
      context.notes.issue('info', 'placeholder-dropped', 'Hints for authors, which readers never saw, are not kept.', at)
      return []
    case 'bodiedSyncBlock':
      context.notes.issue('lossy', 'synced-copied', 'A synced block became an ordinary copy.', at)
      return toBlocks(inside())
    default: return unknownNode(node, reading, depth, at)
  }
}

/** Every text inside, for content that is nested too deeply to be read as it is. No recursion. */
const flatText = (value: unknown): string => {
  const parts: string[] = []
  const rest: unknown[] = [value]
  while (rest.length) {
    const next = rest.pop()
    if (!isObject(next)) continue
    if (typeof next.text === 'string') parts.push(next.text)
    if (Array.isArray(next.content)) for (let index = next.content.length - 1; index >= 0; index -= 1) rest.push(next.content[index])
  }
  return parts.join(' ')
}

export const readAdf = (source: string, context: Context): Node[] => {
  let value: unknown
  try {
    value = JSON.parse(source)
  } catch {
    throw new MigrationSourceError('adf-unreadable', 'The text of the page is not valid ADF.')
  }
  if (!isObject(value) || value.type !== 'doc' || value.version !== 1) {
    throw new MigrationSourceError('adf-version', 'The page is written in a version of ADF that this importer does not know.')
  }
  return walk(Array.isArray(value.content) ? value.content : [], { context, count: 0 }, 0, '')
}
