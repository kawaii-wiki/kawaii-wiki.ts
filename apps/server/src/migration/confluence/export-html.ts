/**
 * Reads the page content of a Confluence HTML export. Macros are no longer
 * there, only what they showed; the classes that Confluence gives its boxes,
 * code, tasks and layouts say what each part was. `resolve.media` finds a file
 * by its name in the export.
 */
import { slugifyHeading } from '@kawaii-wiki/core'
import type { Context } from './context.ts'
import { type Block, type Cell, code, link, type ListItem, type Mark, type Node, paragraph, status, text, toBlocks, toInlines } from './ir.ts'
import { emoticonOf, languageOf } from './macros.ts'
import { cellColourOf, collapseSpace, rowsOf } from './storage.ts'
import { childOf, elementsOf, find, hasClass, isElement, positionsIn, textOf, type ParsedXml, type XmlElement, type XmlNode } from './xml.ts'

interface Reading {
  readonly context: Context
  readonly at: (element: XmlElement) => string
  /** The ids of the headings on this page, so that links to them keep working. */
  readonly headings: ReadonlyMap<string, string>
}

const MARKS: Readonly<Record<string, Mark>> = {
  strong: 'strong', b: 'strong', em: 'em', i: 'em', s: 'strike', del: 'strike', strike: 'strike',
}
const ACTIVE = new Set(['script', 'style', 'iframe', 'frame', 'object', 'embed', 'applet', 'video', 'audio', 'form', 'svg', 'math'])
const PAGE_FILE = /^(?:[^/?#]*_)?(\d+)\.html(?:#(.*))?$/
const PANELS: Readonly<Record<string, string>> = {
  'confluence-information-macro-information': 'info',
  'confluence-information-macro-note': 'note',
  'confluence-information-macro-warning': 'warning',
  'confluence-information-macro-tip': 'tip',
}

const byClass = (element: XmlElement, name: string): XmlElement | undefined => find(element, (child) => hasClass(child, name))

const decodePath = (path: string): string => {
  try {
    return decodeURIComponent(path)
  } catch {
    return path
  }
}

/** The name of a file of the export that an address points to. */
export const exportedFile = (address: string): string | null => {
  const path = decodePath(address.split(/[?#]/)[0] ?? '').replace(/^\.\//, '')
  return path.startsWith('attachments/') ? path : null
}

const fileLink = (element: XmlElement, path: string, words: readonly Node[], reading: Reading): Node[] => {
  const file = reading.context.resolve.media(path)
  const label = words.length ? toInlines(words) : [text(file?.title ?? path)]
  if (file?.href) return [link(file.href, label)]
  reading.context.notes.issue('lossy', 'file-missing', `A file is not in the export: ${path.slice(0, 200)}`, reading.at(element))
  return label
}

const anchor = (element: XmlElement, reading: Reading): Node[] => {
  const { context, headings } = reading
  const words = walk(element, reading)
  const address = element.attributes.href
  if (!address) return words
  if (hasClass(element, 'confluence-userlink')) {
    const account = element.attributes['data-account-id'] ?? element.attributes['data-username'] ?? element.attributes['data-userkey']
    if (account) context.notes.mention(account)
    return [text(`@${textOf(element).trim().replace(/^@/, '')}`)]
  }
  const label = words.length ? toInlines(words) : [text(address)]
  if (address.startsWith('#')) {
    const fragment = decodePath(address.slice(1))
    return [link(`#${headings.get(fragment) ?? slugifyHeading(fragment)}`, label)]
  }
  const file = exportedFile(address)
  if (file) return fileLink(element, file, words, reading)
  const page = PAGE_FILE.exec(address)
  if (page) {
    const found = context.resolve.page({ id: page[1] })
    if (found.href) return [link(found.href + (page[2] ? `#${slugifyHeading(decodePath(page[2]))}` : ''), label)]
    context.notes.issue('lossy', 'link-broken', `A link leads nowhere in this import: ${address.slice(0, 200)}`, reading.at(element))
    return label
  }
  const href = context.resolve.url(address)
  if (href) return [link(href, label)]
  context.notes.issue('lossy', 'link-unsafe', 'A link with an address that is not allowed was left as text.', reading.at(element))
  return label
}

const image = (element: XmlElement, reading: Reading): Node[] => {
  const { context } = reading
  const { attributes } = element
  if (hasClass(element, 'emoticon')) {
    const name = attributes['data-emoticon-name'] ?? ''
    return [text(attributes['data-emoji-fallback'] ?? (name ? emoticonOf(name) : attributes.alt ?? ''))]
  }
  const source = attributes.src ?? ''
  const alt = attributes['data-linked-resource-default-alias'] ?? attributes.alt ?? ''
  const path = exportedFile(source)
  if (path) {
    const file = context.resolve.media(path)
    if (file?.href) return [{ t: 'image', src: file.href, alt: alt || file.title }]
  }
  // Pictures of Confluence itself, such as the icons in lists.
  if (/^(?:\.\/)?images\/icons\//.test(source)) return []
  const src = path ? null : context.resolve.url(source)
  if (src) return [{ t: 'image', src, alt }]
  context.notes.issue('lossy', 'file-missing', `A picture is not available: ${(alt || source).slice(0, 200)}`, reading.at(element))
  return [text(`[${alt || 'image'}]`)]
}

const codeBlock = (element: XmlElement, reading: Reading): Node[] => {
  const pre = element.name === 'pre' ? element : find(element, ({ name }) => name === 'pre')
  if (!pre) return walk(element, reading)
  const language = /brush:\s*([\w#+.-]+)/.exec(pre.attributes['data-syntaxhighlighter-params'] ?? '')?.[1] ?? ''
  const block: Block = { t: 'code', language: languageOf(language), text: textOf(pre).replace(/^\n/, '') }
  const header = byClass(element, 'codeHeader')
  const title = header ? textOf(header).trim() : ''
  return title ? [paragraph([{ t: 'mark', m: 'strong', c: [text(title)] }]), block] : [block]
}

const listItems = (element: XmlElement, reading: Reading, tasks: boolean): ListItem[] => {
  const items: Array<{ done?: boolean; blocks: Block[] }> = []
  for (const child of element.children) {
    if (!isElement(child)) continue
    const blocks = toBlocks(child.name === 'li' ? walk(child, reading) : convert(child, reading))
    if (child.name !== 'li' && items.length) items.at(-1)!.blocks.push(...blocks)
    else items.push({ ...(tasks ? { done: hasClass(child, 'checked') } : {}), blocks })
  }
  return items
}

/** Green and red are what their classes say in every release; other colour classes changed their look. */
const statusLabel = (element: XmlElement, reading: Reading): Node[] => {
  const colour = hasClass(element, 'aui-lozenge-success')
    ? 'green'
    : hasClass(element, 'aui-lozenge-error') || hasClass(element, 'aui-lozenge-removed') ? 'red' : null
  if (!colour && /aui-lozenge-(?:current|complete|inprogress|progress|new|moved)\b/.test(element.attributes.class ?? '')) {
    reading.context.notes.issue('info', 'status-colour', 'The colour of some status labels could not be told from the export.', reading.at(element))
  }
  return [status(textOf(element).trim(), colour)]
}

const table = (element: XmlElement, reading: Reading): Node[] => {
  const span = (cell: XmlElement, name: string) => {
    const value = Number.parseInt(cell.attributes[name] ?? '1', 10)
    return Number.isInteger(value) && value > 0 ? Math.min(value, 1_000) : 1
  }
  const rows = rowsOf(element).map((row) => elementsOf(row).filter(({ name }) => name === 'th' || name === 'td').map((cell): Cell => ({
    header: cell.name === 'th', colspan: span(cell, 'colspan'), rowspan: span(cell, 'rowspan'), color: cellColourOf(cell),
    blocks: toBlocks(walk(cell, reading)),
  })))
  const caption = childOf(element, 'caption')
  return [...(caption ? toBlocks(walk(caption, reading)) : []), { t: 'table', rows }]
}

const columns = (element: XmlElement, reading: Reading): Node[] => {
  const cells = elementsOf(element).filter((child) => hasClass(child, 'cell'))
  const read = cells.map((cell) => toBlocks(walk(cell, reading))).filter((blocks) => blocks.length)
  return read.length > 1 ? [{ t: 'columns', columns: read }] : read.flat()
}

const division = (element: XmlElement, reading: Reading): Node[] => {
  const { context } = reading
  if (hasClass(element, 'toc-macro')) {
    context.notes.toc()
    context.notes.issue('info', 'toc-moved', 'The table of contents stands where this wiki puts it.', reading.at(element))
    return []
  }
  if (hasClass(element, 'confluence-information-macro')) {
    const type = Object.entries(PANELS).find(([name]) => hasClass(element, name))?.[1] ?? 'info'
    const title = elementsOf(element, 'p').find((child) => hasClass(child, 'title'))
    const inside = byClass(element, 'confluence-information-macro-body') ?? element
    return [{ t: 'callout', type, title: title ? textOf(title).trim() : undefined, c: toBlocks(walk(inside, reading)) }]
  }
  if (hasClass(element, 'expand-container')) {
    const title = byClass(element, 'expand-control-text')
    const inside = byClass(element, 'expand-content')
    context.notes.issue('lossy', 'expand-open', 'Folded sections are shown open.', reading.at(element))
    return [{ t: 'callout', type: 'expand', title: title ? textOf(title).trim() : undefined, c: inside ? toBlocks(walk(inside, reading)) : [] }]
  }
  if (hasClass(element, 'code') || hasClass(element, 'preformatted')) return codeBlock(element, reading)
  if (hasClass(element, 'panel')) {
    const header = elementsOf(element).find((child) => hasClass(child, 'panelHeader'))
    const inside = elementsOf(element).find((child) => hasClass(child, 'panelContent')) ?? element
    return [{ t: 'callout', type: 'note', title: header ? textOf(header).trim() : undefined, c: toBlocks(walk(inside, reading)) }]
  }
  if (hasClass(element, 'columnLayout')) return columns(element, reading)
  return toBlocks(walk(element, reading))
}

const convert = (element: XmlElement, reading: Reading): Node[] => {
  const { context } = reading
  const { name } = element
  if (name === 'div') return division(element, reading)
  if (Object.hasOwn(MARKS, name)) return [{ t: 'mark', m: MARKS[name]!, c: toInlines(walk(element, reading)) }]
  if (/^h[1-6]$/.test(name)) return [{ t: 'heading', level: Number(name[1]), c: toInlines(walk(element, reading)) }]
  if (ACTIVE.has(name)) {
    context.notes.issue('lossy', 'active-content', `Content that runs in the browser was removed: ${name}`, reading.at(element))
    const address = context.resolve.url(element.attributes.src ?? '')
    return address ? [link(address, [text(address)])] : []
  }
  switch (name) {
    case 'p': return toBlocks(walk(element, reading))
    case 'br': return [{ t: 'break' }]
    case 'hr': return [{ t: 'rule' }]
    case 'code':
    case 'tt': return [code(textOf(element))]
    case 'pre': return codeBlock(element, reading)
    case 'blockquote': return [{ t: 'quote', c: toBlocks(walk(element, reading)) }]
    case 'a': return anchor(element, reading)
    case 'img': return image(element, reading)
    case 'time': return [element.attributes.datetime ? { t: 'date', v: element.attributes.datetime } : text(textOf(element))]
    case 'ul':
    case 'ol': {
      const start = Number.parseInt(element.attributes.start ?? '1', 10)
      return [{
        t: 'list', ordered: name === 'ol', start: Number.isInteger(start) && start >= 0 ? start : 1,
        items: listItems(element, reading, hasClass(element, 'inline-task-list')),
      }]
    }
    case 'table': return table(element, reading)
    case 'span':
      return hasClass(element, 'status-macro') ? statusLabel(element, reading) : walk(element, reading)
    default: return walk(element, reading)
  }
}

const walk = (parent: XmlElement, reading: Reading): Node[] =>
  parent.children.flatMap((child: XmlNode): Node[] =>
    child.type === 'text' ? [text(collapseSpace(child.text))] : convert(child, reading))

const headingsOf = (element: XmlElement): Map<string, string> => {
  const headings = new Map<string, string>()
  const rest = [element]
  while (rest.length) {
    const next = rest.pop()!
    if (/^h[1-6]$/.test(next.name) && next.attributes.id) headings.set(next.attributes.id, slugifyHeading(textOf(next).trim()))
    for (const child of next.children) if (isElement(child)) rest.push(child)
  }
  return headings
}

/** `content` is the element of the parsed page that holds what its authors wrote. */
export const readExportHtml = (page: ParsedXml, content: XmlElement, context: Context): Node[] => {
  if (page.tooDeep) context.notes.issue('lossy', 'too-deep', 'Content that is nested very deeply was flattened.')
  const positions = positionsIn(page.source)
  return walk(content, { context, at: (element) => positions(element.start), headings: headingsOf(content) })
}
