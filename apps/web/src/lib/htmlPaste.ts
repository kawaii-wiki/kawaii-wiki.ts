/**
 * What is pasted as HTML, as the Markdown of this wiki. It is read by the
 * browser's parser in a document of its own, where nothing runs or loads.
 *
 * The HTML comes from anywhere: none of it may be moved or copied into the
 * document of the app, where a picture or a handler would run even unattached.
 * Elements that are needed are built in the document that the parser made.
 */
import {
  columnsMarkdown,
  dateMarkdown,
  DIAGRAM_KINDS,
  diagramMarkdown,
  isRichColor,
  nearestRichColor,
  type RichColor,
  statusMarkdown,
  tableMarkdown,
  type TableCellInput,
} from '@kawaii-wiki/core'
import { editableDomToMarkdown } from './visualMarkdown'

/** What a paste could not keep. */
export type PasteLoss = 'styles' | 'nested-tables' | 'images' | 'cell-blocks' | 'columns' | 'other'

export interface PastedMarkdown {
  readonly markdown: string
  readonly lost: readonly PasteLoss[]
}

const SILENT = new Set(['script', 'style', 'meta', 'link', 'head', 'title', 'noscript', 'template', 'colgroup', 'col'])
const DROPPED = new Set(['iframe', 'object', 'embed', 'form', 'input', 'select', 'textarea', 'svg', 'video', 'audio', 'canvas'])
const BLOCKS = new Set(['address', 'article', 'aside', 'blockquote', 'div', 'dl', 'dt', 'dd', 'figure', 'figcaption', 'footer', 'header', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'hr', 'li', 'main', 'nav', 'ol', 'p', 'pre', 'section', 'table', 'tbody', 'td', 'tfoot', 'th', 'thead', 'tr', 'ul'])

const tagOf = (node: Element): string => node.tagName.toLowerCase()
const isBlock = (node: Node): boolean => node instanceof Element && BLOCKS.has(tagOf(node))
const hasBlocks = (element: Element): boolean => [...element.children].some((child) => isBlock(child) || hasBlocks(child))

const safeAddress = (value: string): string | null => {
  const address = value.trim()
  if (!/^(?:https?:\/\/|mailto:|\/(?!\/)|#)/i.test(address)) return null
  return address.replace(/[\s()]/g, (character) => (character === '(' ? '%28' : character === ')' ? '%29' : encodeURIComponent(character)))
}

const PLAIN_COLORS = /^(?:inherit|initial|unset|transparent|windowtext|black|white|none|#000(?:000)?|#fff(?:fff)?|rgba?\(\s*(?:0\s*,\s*0\s*,\s*0|255\s*,\s*255\s*,\s*255)\b.*|rgba\(.*,\s*0\s*\))$/i

const hasStyle = (element: Element): boolean =>
  tagOf(element) === 'u' || tagOf(element) === 'font' || (element.getAttribute('style') ?? '').split(';').some((rule) => {
    const [name = '', value = ''] = rule.split(':').map((part) => part.trim().toLowerCase())
    return (name === 'color' || name === 'background-color' || name === 'background') && value !== '' && !PLAIN_COLORS.test(value)
  })

const hexOf = (color: string): string | null => {
  const rgb = /^rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)/i.exec(color)
  if (rgb) return `#${rgb.slice(1, 4).map((part) => Number(part).toString(16).padStart(2, '0')).join('')}`
  return /^#[0-9a-f]{6}$/i.test(color) ? color : null
}

/** The colour that this wiki named on an element, in the editor by `data-color` and on a page by its class. */
const namedColorOf = (element: Element, classPrefix: string): RichColor | null => {
  const named = element.getAttribute('data-color')
    ?? [...element.classList].find((name) => name.startsWith(classPrefix))?.slice(classPrefix.length)
  return isRichColor(named) ? named : null
}

const backgroundOf = (element: Element): RichColor | null => {
  const style = /(?:^|;)\s*background(?:-color)?\s*:\s*([^;]+)/i.exec(element.getAttribute('style') ?? '')?.[1]
  const hex = hexOf((style ?? element.getAttribute('bgcolor') ?? '').trim())
  return hex ? nearestRichColor(hex) : null
}

interface Reading {
  readonly lost: Set<PasteLoss>
}

/** Marks stand against the words, not against the spaces around them. */
const marked = (text: string, mark: string): string => {
  const words = text.trim()
  return words ? `${text.slice(0, text.length - text.trimStart().length)}${mark}${words}${mark}${text.slice(text.trimEnd().length)}` : text
}

/** What a block says where only a line can stand is kept apart from what is next to it. */
const inlineOf = (node: Node, reading: Reading): string =>
  isBlock(node) ? `\n${wordsOf(node, reading)}\n` : wordsOf(node, reading)

const wordsOf = (node: Node, reading: Reading): string => {
  if (node.nodeType === Node.TEXT_NODE) return (node.textContent ?? '').replace(/[\s\u00a0]+/g, ' ')
  if (!(node instanceof Element)) return ''
  const tag = tagOf(node)
  if (SILENT.has(tag)) return ''
  if (tag === 'br') return '\n'
  const all = (): string => [...node.childNodes].map((child) => inlineOf(child, reading)).join('')
  // What this editor wrote itself is read as it was.
  if (node.classList.contains('kw-status')) {
    return statusMarkdown({ text: node.textContent ?? '', color: namedColorOf(node, 'kw-status-') ?? 'gray' })
  }
  if (node.classList.contains('kw-date')) return dateMarkdown(node.getAttribute('datetime') ?? '') || all()
  if (tag === 'img') {
    const src = safeAddress(node.getAttribute('src') ?? '')
    const alt = (node.getAttribute('alt') ?? '').replace(/[[\]\n]/g, ' ').trim()
    const kind = DIAGRAM_KINDS.find((candidate) => candidate === node.getAttribute('data-kw-diagram'))
    if (src && kind) return diagramMarkdown({ kind, url: src, title: alt })
    if (src && !src.startsWith('mailto:')) return `![${alt || 'image'}](${src})`
    reading.lost.add('images')
    return alt
  }
  if (DROPPED.has(tag)) {
    reading.lost.add('other')
    return ''
  }
  if (hasStyle(node)) reading.lost.add('styles')
  const text = all()
  const weight = /font-weight\s*:\s*(bold|[6-9]00)/i.test(node.getAttribute('style') ?? '')
  const slant = /font-style\s*:\s*italic/i.test(node.getAttribute('style') ?? '')
  // Google Docs wraps the whole of a paste in a `b` that says it is not bold.
  const plain = /font-weight\s*:\s*(normal|400)/i.test(node.getAttribute('style') ?? '')
  if (((tag === 'b' || tag === 'strong') && !plain) || weight) return marked(text, '**')
  if (tag === 'em' || tag === 'i' || slant) return marked(text, '*')
  if (tag === 's' || tag === 'del' || tag === 'strike') return marked(text, '~~')
  if (tag === 'code' || tag === 'kbd' || tag === 'tt') return text.trim() ? `\`${(node.textContent ?? '').replace(/`/g, "'")}\`` : text
  if (tag === 'a') {
    const href = safeAddress(node.getAttribute('href') ?? '')
    return href && text.trim() ? `[${text.trim().replace(/[[\]]/g, ' ')}](${href})` : text
  }
  return text
}

const lineOf = (element: Element, reading: Reading): string =>
  inlineOf(element, reading).replace(/\n+/g, ' ').replace(/ {2,}/g, ' ').trim()

const listOf = (list: Element, reading: Reading, indent: string): string[] => {
  const ordered = tagOf(list) === 'ol'
  return [...list.children].filter((child) => tagOf(child) === 'li').flatMap((item, index) => {
    const own = item.cloneNode(true) as Element
    const lists = [...own.children].filter((child) => /^[uo]l$/.test(tagOf(child)))
    for (const nested of lists) nested.remove()
    const marker = ordered ? `${index + 1}.` : '-'
    // What belongs to an item stands under its first word.
    const inside = `${indent}${' '.repeat(marker.length + 1)}`
    // An item of one paragraph is one line. One that holds several blocks keeps them as they are.
    const several = own.querySelector('pre, table, blockquote') || own.querySelectorAll(':scope > p, :scope > div').length > 1
    const [first = '', ...rest] = several ? blocksOf(own, reading) : [lineOf(own, reading)]
    const under = (block: string): string => block.split('\n').map((line) => line && `${inside}${line}`).join('\n')
    return [
      `${indent}${marker} ${under(first).slice(inside.length)}`,
      ...rest.map((block) => `\n${under(block)}`),
      ...lists.flatMap((nested) => listOf(nested, reading, inside)),
    ]
  })
}

const rowsOf = (table: Element): Element[] =>
  [...table.querySelectorAll(':scope > thead > tr, :scope > tbody > tr, :scope > tr, :scope > tfoot > tr')]

const cellInput = (cell: Element, reading: Reading): TableCellInput => {
  if (cell.querySelector('table')) reading.lost.add('nested-tables')
  if (cell.querySelector('ul, ol, pre, blockquote, br + *, p + p, div + div')) reading.lost.add('cell-blocks')
  const style = cell.getAttribute('style') ?? ''
  const align = /text-align\s*:\s*(left|center|right)/i.exec(style)?.[1]?.toLowerCase() as TableCellInput['align']
  const background = namedColorOf(cell, 'kw-cell-') ?? backgroundOf(cell)
  // The background becomes the colour of the cell; other colours are lost.
  if (/(?:^|;)\s*color\s*:/i.test(style) && hasStyle(cell)) reading.lost.add('styles')
  return {
    markdown: lineOf(cell, reading),
    colspan: Number(cell.getAttribute('colspan')) || 1,
    rowspan: Number(cell.getAttribute('rowspan')) || 1,
    header: tagOf(cell) === 'th',
    color: background,
    align,
  }
}

/** The widths of the columns of a table of this wiki: in the editor as an attribute, on a page as its columns. */
const widthsOf = (table: Element): number[] | undefined => {
  const written = table.getAttribute('data-widths')?.split(',')
    ?? [...table.querySelectorAll(':scope > colgroup > col')].map((column) => /(?:^|;)\s*width\s*:\s*([\d.]+)%/.exec(column.getAttribute('style') ?? '')?.[1] ?? '')
  return written.length ? written.map(Number) : undefined
}

const tableOf = (table: Element, reading: Reading): string => {
  const rows = rowsOf(table)
    .map((row) => [...row.children].filter((cell) => /^t[dh]$/.test(tagOf(cell))).map((cell) => cellInput(cell, reading)))
  // Tables of this editor say which row and column head them.
  const header = table.getAttribute('data-header')
  const built = tableMarkdown({
    rows: header === null ? rows : rows.map((row, r) => row.map((cell, c) => ({
      ...cell,
      header: (r === 0 && header.includes('row')) || (c === 0 && header.includes('column')),
    }))),
    widths: widthsOf(table),
  })
  if (built.lost.includes('columns')) reading.lost.add('columns')
  return built.markdown
}

const fenced = (element: Element): string => {
  const code = (element.textContent ?? '').replace(/\n+$/, '')
  const fence = code.includes('```') ? '~~~' : '```'
  return `${fence}\n${code}\n${fence}`
}

const blocksOf = (element: Node, reading: Reading): string[] => {
  const blocks: string[] = []
  let line = ''
  const flush = (): void => {
    // Each line that was broken off is a paragraph of its own.
    blocks.push(...line.split('\n').map((part) => part.replace(/ {2,}/g, ' ').trim()).filter(Boolean))
    line = ''
  }
  for (const child of element.childNodes) {
    if (!(child instanceof Element) || (!isBlock(child) && !hasBlocks(child))) {
      line += inlineOf(child, reading)
      continue
    }
    flush()
    const tag = tagOf(child)
    if (['data-md-block', 'data-md-columns', 'data-md-synced'].some((mark) => child.hasAttribute(mark))) {
      const holder = child.ownerDocument.createElement('div')
      holder.append(child.cloneNode(true))
      blocks.push(editableDomToMarkdown(holder).trimEnd())
    } else if (child.classList.contains('kw-columns')) {
      blocks.push(columnsMarkdown([...child.children].map((column) => ({
        markdown: blocksOf(column, reading).join('\n\n'),
        width: Number(column.getAttribute('data-width') ?? /--kw-width\s*:\s*(\d+)/.exec(column.getAttribute('style') ?? '')?.[1]) || 1,
      }))))
    } else if (/^h[1-6]$/.test(tag)) {
      const text = lineOf(child, reading)
      if (text) blocks.push(`${'#'.repeat(Number(tag[1]))} ${text}`)
    } else if (tag === 'ul' || tag === 'ol') blocks.push(listOf(child, reading, '').join('\n'))
    else if (tag === 'table') blocks.push(tableOf(child, reading))
    else if (tag === 'pre') blocks.push(fenced(child))
    else if (tag === 'hr') blocks.push('---')
    else if (tag === 'blockquote') {
      const quoted = blocksOf(child, reading).join('\n\n')
      if (quoted) blocks.push(quoted.split('\n').map((part) => `> ${part}`.trimEnd()).join('\n'))
    } else {
      if (hasStyle(child)) reading.lost.add('styles')
      blocks.push(...blocksOf(child, reading))
    }
  }
  flush()
  return blocks.filter((block) => block.trim())
}

export const htmlToMarkdown = (html: string): PastedMarkdown => {
  const reading: Reading = { lost: new Set() }
  const parsed = new DOMParser().parseFromString(html, 'text/html')
  return { markdown: blocksOf(parsed.body, reading).join('\n\n'), lost: [...reading.lost] }
}
