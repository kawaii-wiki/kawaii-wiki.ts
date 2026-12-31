/**
 * Reads the storage format of Confluence: XHTML with elements in the `ac:`
 * namespace (macros, links, images, layouts) and `ri:` (what they point to).
 */
import { type RichColor, slugifyHeading } from '@kawaii-wiki/core'
import type { Context, Link, PageTarget } from './context.ts'
import { type Block, type Cell, code, colourOf, link, type ListItem, type Mark, type Node, paragraph, text, toBlocks, toInlines } from './ir.ts'
import { convertMacro, emoticonOf, type Macro, type MacroParam } from './macros.ts'
import { lookup } from './model.ts'
import { childOf, elementsOf, find, isElement, parseXml, positionsIn, textOf, type XmlElement, type XmlNode } from './xml.ts'

interface Reading {
  readonly context: Context
  readonly source: string
  readonly at: (element: XmlElement) => string
}

export const collapseSpace = (value: string): string => value.replace(/[ \t\r\n\f]+/g, ' ')

const MARKS: Readonly<Record<string, Mark>> = {
  strong: 'strong', b: 'strong', em: 'em', i: 'em', s: 'strike', del: 'strike', strike: 'strike',
}
/** Their words are kept, the formatting has no place here. */
const PLAIN_FORMATS = new Set(['u', 'ins', 'sup', 'sub', 'small', 'big', 'font', 'mark', 'abbr', 'kbd', 'samp', 'var', 'cite', 'q', 'dfn'])
const CONTAINERS = new Set([
  '#root', 'html', 'body', 'div', 'span', 'section', 'article', 'main', 'header', 'footer', 'figure', 'figcaption', 'center',
  'tbody', 'thead', 'tfoot', 'dl', 'dt', 'dd', 'label', 'nav', 'aside', 'address', 'colgroup', 'col',
  'ac:link-body', 'ac:rich-text-body', 'ac:layout-cell', 'ac:adf-content', 'ac:adf-fragment-mark', 'ac:adf-fallback', 'ac:caption',
])
const ACTIVE = new Set(['script', 'style', 'iframe', 'frame', 'object', 'embed', 'applet', 'video', 'audio', 'form', 'svg', 'math'])
const INPUTS = new Set(['input', 'button', 'select', 'textarea'])

const targetOf = (resource: XmlElement | undefined): PageTarget | undefined => {
  if (!resource) return undefined
  const { attributes, name } = resource
  if (name === 'ri:content-entity') return { id: attributes['ri:content-id'] }
  const day = attributes['ri:posting-day']?.replaceAll('/', '-')
  return { title: attributes['ri:content-title'], spaceKey: attributes['ri:space-key'], ...(day ? { day } : {}) }
}

const resourceOf = (element: XmlElement): XmlElement | undefined =>
  find(element, (child) => child.name.startsWith('ri:'))

const userOf = (resource: XmlElement): string =>
  resource.attributes['ri:account-id'] ?? resource.attributes['ri:userkey'] ?? resource.attributes['ri:username'] ?? ''

const paramOf = (element: XmlElement): MacroParam => {
  const resource = resourceOf(element)
  const value = textOf(element).trim()
  if (resource?.name === 'ri:page' || resource?.name === 'ri:content-entity' || resource?.name === 'ri:blog-post') {
    return { value: value || resource.attributes['ri:content-title'] || '', page: targetOf(resource) }
  }
  if (resource?.name === 'ri:attachment') {
    const file = resource.attributes['ri:filename'] ?? ''
    return { value: value || file, file, page: targetOf(childOf(resource, 'ri:page') ?? childOf(resource, 'ri:content-entity')) }
  }
  if (resource?.name === 'ri:url') return { value: value || resource.attributes['ri:value'] || '', url: resource.attributes['ri:value'] }
  if (resource?.name === 'ri:user') return { value, user: userOf(resource) }
  if (resource?.name === 'ri:space') return { value: value || resource.attributes['ri:space-key'] || '', space: resource.attributes['ri:space-key'] }
  return { value }
}

const macroOf = (element: XmlElement, reading: Reading, inLine: boolean): Macro => {
  const params = new Map<string, MacroParam>()
  for (const child of elementsOf(element, 'ac:default-parameter')) params.set('', paramOf(child))
  for (const child of elementsOf(element, 'ac:parameter')) params.set(child.attributes['ac:name'] ?? '', paramOf(child))
  const rich = childOf(element, 'ac:rich-text-body')
  const plain = childOf(element, 'ac:plain-text-body')
  return {
    name: element.attributes['ac:name'] ?? 'unnamed',
    params,
    rich: rich ? () => walk(rich, reading, false) : null,
    plain: plain ? textOf(plain) : null,
    source: { language: 'xml', text: reading.source.slice(element.start, element.end) },
    at: reading.at(element),
    inLine,
  }
}

const linkedWords = (found: Link, words: readonly Node[], reading: Reading, element: XmlElement, suffix = ''): Node[] => {
  const label = words.length ? toInlines(words) : [text(found.title)]
  if (found.href) return [link(found.href + suffix, label)]
  // What is held back on purpose is noted as such, and is not a link that was broken in the source.
  if (!found.isWithheld) reading.context.notes.issue('lossy', 'link-broken', `A link leads nowhere in this import: ${found.title}`, reading.at(element))
  return label
}

const confluenceLink = (element: XmlElement, reading: Reading): Node[] => {
  const { context } = reading
  const body = childOf(element, 'ac:link-body') ?? childOf(element, 'ac:plain-text-link-body')
  const words = body ? walk(body, reading, true) : []
  const anchor = element.attributes['ac:anchor']
  const suffix = anchor ? `#${slugifyHeading(anchor)}` : ''
  const resource = element.children.find((child): child is XmlElement => isElement(child) && child.name.startsWith('ri:'))
  if (!resource) {
    if (anchor) return [link(suffix, words.length ? toInlines(words) : [text(anchor)])]
    return words
  }
  const { attributes } = resource
  switch (resource.name) {
    case 'ri:page':
    case 'ri:blog-post':
    case 'ri:content-entity':
      return linkedWords(context.resolve.page(targetOf(resource)!), words, reading, element, suffix)
    case 'ri:attachment': {
      const owner = childOf(resource, 'ri:page') ?? childOf(resource, 'ri:blog-post') ?? childOf(resource, 'ri:content-entity')
      return linkedWords(context.resolve.attachment(attributes['ri:filename'] ?? '', targetOf(owner)), words, reading, element)
    }
    case 'ri:url': {
      const address = attributes['ri:value'] ?? ''
      return linkedWords({ href: context.resolve.url(address), title: address }, words, reading, element, '')
    }
    case 'ri:space':
      return linkedWords(context.resolve.space(attributes['ri:space-key'] ?? ''), words, reading, element)
    case 'ri:user': {
      const account = userOf(resource)
      if (account) context.notes.mention(account)
      const name = context.resolve.userName(account)
      if (!name) context.notes.issue('lossy', 'mention-unnamed', 'The name of a mentioned person is not known.', reading.at(element))
      return words.length ? words : [text(`@${name ?? 'unknown user'}`)]
    }
    default: {
      context.notes.issue('lossy', 'link-broken', `A link of an unknown kind was left as text: ${resource.name}`, reading.at(element))
      return words.length ? words : [text(attributes['ri:key'] ?? '')]
    }
  }
}

const image = (element: XmlElement, reading: Reading): Node[] => {
  const { context } = reading
  const attachment = childOf(element, 'ri:attachment')
  const url = childOf(element, 'ri:url')?.attributes['ri:value']
  const filename = attachment?.attributes['ri:filename'] ?? ''
  const owner = attachment ? childOf(attachment, 'ri:page') ?? childOf(attachment, 'ri:content-entity') : undefined
  const src = attachment ? context.resolve.attachment(filename, targetOf(owner)).href : context.resolve.url(url ?? '')
  const alt = element.attributes['ac:alt'] ?? element.attributes['ac:title'] ?? filename
  const caption = childOf(element, 'ac:caption')
  const under: Node[] = caption ? [paragraph([{ t: 'mark', m: 'em', c: toInlines(walk(caption, reading, true)) }])] : []
  if (element.attributes['ac:width'] || element.attributes['ac:height']) {
    context.notes.issue('info', 'image-size', 'The sizes of pictures are not kept.', reading.at(element))
  }
  if (src) return [{ t: 'image', src, alt }, ...under]
  context.notes.issue('lossy', 'file-missing', `A picture is not available: ${filename || url || 'unknown'}`, reading.at(element))
  return [text(`[${alt || url || 'image'}]`), ...under]
}

const listItems = (element: XmlElement, reading: Reading): ListItem[] => {
  const items: Array<{ blocks: Block[] }> = []
  for (const child of element.children) {
    if (!isElement(child)) continue
    const blocks = toBlocks(child.name === 'li' ? walk(child, reading, false) : convert(child, reading, false))
    // A list that is not inside an item belongs to the item before it.
    if (child.name !== 'li' && items.length) items.at(-1)!.blocks.push(...blocks)
    else items.push({ blocks })
  }
  return items
}

const taskItems = (element: XmlElement, reading: Reading): ListItem[] => {
  const items: Array<{ done: boolean; blocks: Block[] }> = []
  for (const child of elementsOf(element)) {
    if (child.name === 'ac:task') {
      const body = childOf(child, 'ac:task-body')
      const state = childOf(child, 'ac:task-status')
      items.push({ done: state ? textOf(state).trim() === 'complete' : false, blocks: body ? toBlocks(walk(body, reading, false)) : [] })
    } else if (child.name === 'ac:task-list') {
      const last = items.at(-1)
      const nested: Block = { t: 'list', ordered: false, start: 1, items: taskItems(child, reading) }
      if (last) last.blocks.push(nested)
      else items.push({ done: false, blocks: [nested] })
    }
  }
  return items
}

const spanOf = (element: XmlElement, name: string): number => {
  const value = Number.parseInt(element.attributes[name] ?? '1', 10)
  return Number.isInteger(value) && value > 0 ? Math.min(value, 1_000) : 1
}

/** The rows of a table, not of tables inside its cells. */
export const rowsOf = (table: XmlElement): XmlElement[] =>
  elementsOf(table).flatMap((child) =>
    child.name === 'tr' ? [child] : child.name === 'thead' || child.name === 'tbody' || child.name === 'tfoot' ? elementsOf(child, 'tr') : [])

/** The colour that Confluence puts behind a table cell, as a value of its own or as a class. */
export const cellColourOf = ({ attributes }: XmlElement): RichColor | null =>
  colourOf(attributes['data-highlight-colour'] ?? /(?:^|\s)highlight-(\w+)/.exec(attributes.class ?? '')?.[1])

const tableOf = (element: XmlElement, reading: Reading): Node[] => {
  const rows = rowsOf(element).map((row) => elementsOf(row).filter(({ name }) => name === 'th' || name === 'td').map((cell): Cell => ({
    header: cell.name === 'th',
    colspan: spanOf(cell, 'colspan'),
    rowspan: spanOf(cell, 'rowspan'),
    color: cellColourOf(cell),
    blocks: toBlocks(walk(cell, reading, false)),
  })))
  const caption = childOf(element, 'caption')
  return [...(caption ? toBlocks(walk(caption, reading, false)) : []), { t: 'table', rows }]
}

const layout = (element: XmlElement, reading: Reading): Node[] =>
  elementsOf(element, 'ac:layout-section').flatMap((section): Block[] => {
    const columns = elementsOf(section, 'ac:layout-cell').map((cell) => toBlocks(walk(cell, reading, false))).filter((blocks) => blocks.length)
    return columns.length > 1 ? [{ t: 'columns', columns }] : columns.flat()
  })

const PANELS: Readonly<Record<string, string>> = {
  info: 'info', note: 'note', tip: 'tip', success: 'success', warning: 'warning', error: 'danger',
}

export const panelType = (name: string): string => lookup(PANELS, name) ?? 'info'

/** What the newer editor of Confluence Cloud cannot write as XHTML: its ADF node inside the storage format. */
const adfExtension = (element: XmlElement, reading: Reading): Node[] => {
  const node = childOf(element, 'ac:adf-node')
  if (!node) {
    const fallback = childOf(element, 'ac:adf-fallback')
    return fallback ? walk(fallback, reading, false) : []
  }
  const attributes = new Map(elementsOf(node, 'ac:adf-attribute').map((child) => [child.attributes.key ?? '', textOf(child).trim()]))
  const content = childOf(node, 'ac:adf-content') ?? childOf(element, 'ac:adf-fallback')
  const type = node.attributes.type ?? 'unknown'
  if (type === 'panel') {
    return [{ t: 'callout', type: panelType(attributes.get('panel-type') ?? ''), c: toBlocks(content ? walk(content, reading, false) : []) }]
  }
  if (type === 'decision-list') {
    const items = elementsOf(node, 'ac:adf-node').map((item) => ({ blocks: toBlocks(walk(item, reading, false)) }))
    if (items.length) return [{ t: 'list', ordered: false, start: 1, items }]
  }
  return convertMacro({
    name: attributes.get('extension-key') ?? type,
    params: new Map(),
    rich: content ? () => walk(content, reading, false) : null,
    plain: null,
    source: { language: 'xml', text: reading.source.slice(element.start, element.end) },
    at: reading.at(element),
    inLine: false,
  }, reading.context)
}

const anchorElement = (element: XmlElement, reading: Reading, inLine: boolean): Node[] => {
  const { context } = reading
  const words = walk(element, reading, true)
  const address = element.attributes.href
  if (!address) return words
  const href = address.startsWith('#') ? `#${slugifyHeading(address.slice(1))}` : context.resolve.url(address)
  if (!href) {
    context.notes.issue('lossy', 'link-unsafe', 'A link with an address that is not allowed was left as text.', reading.at(element))
    return words
  }
  if (!inLine && element.attributes['data-card-appearance'] === 'embed' && /^https?:/.test(href)) return [{ t: 'embed', url: href }]
  return [link(href, words.length ? toInlines(words) : [text(textOf(element) || address)])]
}

const emoticon = (element: XmlElement): Node => {
  const { attributes } = element
  return text(attributes['ac:emoji-fallback'] ?? emoticonOf(attributes['ac:name'] ?? attributes['ac:emoji-shortname'] ?? ''))
}

/** Macros whose content is a block: Confluence writes one that stands alone on its line into a paragraph. */
const OWN_LINE = new Set(['excerpt', 'excerpt-include', 'include'])

const aloneIn = (element: XmlElement): XmlElement | null => {
  const content = element.children.filter((child) => (child.type === 'text' ? child.text.trim() !== '' : child.name !== 'br'))
  const [only] = content
  return content.length === 1 && only && isElement(only) && (only.name === 'ac:structured-macro' || only.name === 'ac:macro')
    && OWN_LINE.has(only.attributes['ac:name'] ?? '') ? only : null
}

const convert = (element: XmlElement, reading: Reading, inLine: boolean): Node[] => {
  const { context } = reading
  const { name } = element
  const inside = (within = true): Node[] => walk(element, reading, within)

  if (CONTAINERS.has(name)) return inside(inLine)
  if (Object.hasOwn(MARKS, name)) return [{ t: 'mark', m: MARKS[name]!, c: toInlines(inside()) }]
  if (PLAIN_FORMATS.has(name)) {
    context.notes.issue('info', 'format-dropped', 'Some formatting, such as underlining or raised text, is not kept.', reading.at(element))
    return inside(inLine)
  }
  if (/^h[1-6]$/.test(name)) return [{ t: 'heading', level: Number(name[1]), c: toInlines(inside()) }]
  if (ACTIVE.has(name)) {
    context.notes.issue('lossy', 'active-content', `Content that runs in the browser was removed: ${name}`, reading.at(element))
    const address = context.resolve.url(element.attributes.src ?? '')
    return address ? [link(address, [text(address)])] : []
  }

  switch (name) {
    case 'p': {
      if (element.attributes.style) context.notes.issue('info', 'format-dropped', 'Some formatting, such as underlining or raised text, is not kept.', reading.at(element))
      const alone = aloneIn(element)
      return toBlocks(alone ? convert(alone, reading, false) : inside())
    }
    case 'br': return [{ t: 'break' }]
    case 'hr': return [{ t: 'rule' }]
    case 'code':
    case 'tt': return [code(textOf(element))]
    case 'pre': return [{ t: 'code', language: '', text: textOf(element) }]
    case 'blockquote': return [{ t: 'quote', c: toBlocks(inside(false)) }]
    case 'a': return anchorElement(element, reading, inLine)
    case 'img': {
      const src = context.resolve.url(element.attributes.src ?? '')
      return src ? [{ t: 'image', src, alt: element.attributes.alt ?? '' }] : [text(element.attributes.alt ?? '')]
    }
    case 'ul':
    case 'ol': {
      const start = Number.parseInt(element.attributes.start ?? '1', 10)
      return [{ t: 'list', ordered: name === 'ol', start: Number.isInteger(start) && start >= 0 ? start : 1, items: listItems(element, reading) }]
    }
    case 'li': return toBlocks(inside(false))
    case 'table': return tableOf(element, reading)
    case 'tr':
    case 'td':
    case 'th':
    case 'caption': return toBlocks(inside(false))
    case 'time': return [element.attributes.datetime ? { t: 'date', v: element.attributes.datetime } : text(textOf(element))]
    case 'ac:structured-macro':
    case 'ac:macro': return convertMacro(macroOf(element, reading, inLine), context)
    case 'ac:link': return confluenceLink(element, reading)
    case 'ac:image': return image(element, reading)
    case 'ac:emoticon': return [emoticon(element)]
    case 'ac:task-list': return [{ t: 'list', ordered: false, start: 1, items: taskItems(element, reading) }]
    case 'ac:layout': return layout(element, reading)
    case 'ac:adf-extension': return adfExtension(element, reading)
    case 'ac:plain-text-link-body':
    case 'ac:plain-text-body': return [text(textOf(element))]
    case 'ac:inline-comment-marker': {
      if (element.attributes['ac:ref']) context.notes.inlineComment(element.attributes['ac:ref'])
      return inside(inLine)
    }
    // A hint of the editor for who writes there; readers never saw it.
    case 'ac:placeholder':
      context.notes.issue('info', 'placeholder-dropped', 'Hints for authors, which readers never saw, are not kept.', reading.at(element))
      return []
    case 'ac:parameter':
    case 'at:declarations': return []
    case 'at:var': return [text(`$${element.attributes['at:name'] ?? ''}`)]
    default: {
      if (!INPUTS.has(name)) {
        context.notes.issue('lossy', 'element-unknown', `An unknown element was reduced to its content: ${name.slice(0, 100)}`, reading.at(element))
      }
      return inside(inLine)
    }
  }
}

const walk = (parent: XmlElement, reading: Reading, inLine: boolean): Node[] =>
  parent.children.flatMap((child: XmlNode): Node[] =>
    child.type === 'text' ? [text(collapseSpace(child.text))] : convert(child, reading, inLine))

export const readStorage = (source: string, context: Context): Node[] => {
  const { root, tooDeep } = parseXml(source)
  if (tooDeep) context.notes.issue('lossy', 'too-deep', 'Content that is nested very deeply was flattened.')
  const positions = positionsIn(source)
  return walk(root, { context, source, at: (element) => positions(element.start) }, false)
}
