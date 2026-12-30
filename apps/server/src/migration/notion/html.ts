/**
 * A page of a Notion HTML export. Only what it says is taken: nothing of its
 * markup, styles or scripts reaches a page. Elements that are not known give up
 * their content and are named in the report.
 */
import type { Block, Cell, Inline, ListItem, Mark, Node } from '../confluence/ir.ts'
import { toBlocks } from '../confluence/ir.ts'
import { childOf, elementsOf, find, hasClass, isElement, parseXml, textOf as textIn, type XmlElement, type XmlNode } from '../confluence/xml.ts'
import { codeBlock } from './blocks.ts'
import { linkTo, paragraphOf, textOf } from './model.ts'
import type { PageFile, PageFileContext, PageProperty } from './page-file.ts'

/** Elements that only group others. */
const GROUPS = new Set([
  'html', 'body', 'article', 'section', 'div', 'span', 'header', 'footer', 'main', 'font', 'center', 'small', 'big', 'sup', 'sub',
  'tbody', 'thead', 'figure', 'label', 'time', 'cite', 'abbr', 'q', 'kbd', 'li', 'summary', 'dl', 'dt', 'dd',
])
/** Elements that do something, or load something: left out with all they hold. */
const ACTIVE = new Set(['script', 'style', 'iframe', 'object', 'embed', 'form', 'applet', 'frame', 'frameset', 'svg', 'math', 'template', 'noscript'])
const MARKS: Readonly<Record<string, Mark>> = { strong: 'strong', b: 'strong', em: 'em', i: 'em', del: 'strike', s: 'strike', strike: 'strike', code: 'code' }
/** Computed from other pages. */
const COMPUTED = new Set(['formula', 'rollup'])
const CALLOUTS: Readonly<Record<string, string>> = {
  red: 'danger', pink: 'danger', yellow: 'warning', orange: 'warning', brown: 'warning', green: 'success', teal: 'success', blue: 'info',
}

const classOf = (element: XmlElement): string => element.attributes.class ?? ''
const styleOf = (element: XmlElement): string => (element.attributes.style ?? '').replace(/\s+/g, '').toLowerCase()
const squeezed = (text: string): string => text.replace(/[\t\n\f\r ]+/g, ' ')

/** The formula of an equation that was drawn with KaTeX. */
const texOf = (element: XmlElement): string => {
  const annotation = find(element, (candidate) => candidate.name === 'annotation')
  return annotation ? textIn(annotation).trim() : ''
}

const createReader = (context: PageFileContext) => {
  const { note } = context

  const formatDropped = (): void => note('lossy', 'format-dropped', 'Some formatting, such as underlining or raised text, is not kept.')

  const linked = (element: XmlElement, words: Inline[]): Inline[] => {
    const href = element.attributes.href ?? ''
    // A link within the page itself has nowhere to lead.
    const target = href && !href.startsWith('#') ? context.link(href) : null
    if (!target) return words
    return [linkTo(target, words.length ? words : [textOf(href)])]
  }

  const picture = (element: XmlElement): Inline[] => {
    const alt = element.attributes.alt ?? ''
    // Notion draws some emoji as pictures.
    if (/\b(notion-emoji|emoji)\b/.test(classOf(element))) return [textOf(alt)]
    const src = context.image(element.attributes.src ?? '')
    return src ? [{ t: 'image', src, alt }] : alt ? [textOf(alt)] : []
  }

  /** The parts of a line. */
  const inlines = (nodes: readonly XmlNode[]): Inline[] => nodes.flatMap((node): Inline[] => {
    if (!isElement(node)) return node.text ? [textOf(squeezed(node.text))] : []
    const { name } = node
    if (name === 'br') return [{ t: 'break' }]
    if (name === 'img') return picture(node)
    if (hasClass(node, 'notion-text-equation-token') || hasClass(node, 'katex')) {
      const tex = texOf(node)
      return tex ? [{ t: 'math', v: tex }] : [textOf(squeezed(textIn(node)))]
    }
    if (ACTIVE.has(name)) {
      if (name !== 'svg') note('lossy', 'active-content', `Content that runs in the browser was removed: ${name}`)
      return []
    }
    if (name === 'input') return []
    const words = inlines(node.children)
    if (name === 'a') return linked(node, words)
    const mark = MARKS[name]
    if (mark) return words.length ? [{ t: 'mark', m: mark, c: words }] : []
    if (name === 'u' || name === 'mark' || /\b(highlight-|block-color-)(?!default)/.test(classOf(node)) || styleOf(node).includes('border-bottom')) {
      formatDropped()
    }
    return words
  })

  const line = (element: XmlElement): Block[] => toBlocks(inlines(element.children))

  /** Of the table of a database, only what names each row: its other cells belong to pages of their own. */
  const rowNames = (rows: readonly XmlElement[][]): Block[] => {
    const cells = rows.flat().filter(({ name }) => name === 'td')
    if (cells.some((cell) => !hasClass(cell, 'cell-title'))) {
      note('lossy', 'notion-database-values-omitted',
        'Who may see the rows is not known, so their values are on the rows only, not in the table of the database.')
    }
    const items = cells.filter((cell) => hasClass(cell, 'cell-title')).map((cell) => ({ blocks: [paragraphOf(inlines(cell.children))] }))
    return items.length ? [{ t: 'list', ordered: false, start: 1, items }] : []
  }

  const tableOf = (table: XmlElement): Block[] => {
    const found: XmlElement[][] = []
    const walk = (element: XmlElement): void => {
      for (const child of elementsOf(element)) {
        if (child.name === 'tr') found.push(elementsOf(child).filter(({ name }) => name === 'td' || name === 'th'))
        else if (['thead', 'tbody', 'tfoot'].includes(child.name)) walk(child)
      }
    }
    walk(table)
    if (hasClass(table, 'collection-content') || found.some((cells) => cells.some((cell) => hasClass(cell, 'cell-title')))) {
      note('lossy', 'notion-database', 'A database became a page that lists its rows; its views, filters and property types are not kept.')
      // On the page of the database itself, the rows are listed from the table that the export holds beside it.
      if (context.rowsListed) return []
      if (!context.computed) return rowNames(found)
    }
    const rows: Cell[][] = found.map((cells) => cells.map((cell) => ({
      header: cell.name === 'th',
      colspan: Math.max(1, Math.min(Number(cell.attributes.colspan) || 1, 100)),
      rowspan: Math.max(1, Math.min(Number(cell.attributes.rowspan) || 1, 1_000)),
      blocks: blocks(cell.children),
    })))
    return rows.length ? [{ t: 'table', rows }] : []
  }

  const todoBox = (item: XmlElement): XmlElement | undefined => find(item, (candidate) => hasClass(candidate, 'checkbox'))

  const listItem = (item: XmlElement, isTask: boolean): ListItem => {
    const box = isTask ? todoBox(item) : undefined
    const content = blocks(item.children.filter((child) => child !== box))
    return {
      ...(isTask ? { done: box ? hasClass(box, 'checkbox-on') : false } : {}),
      blocks: content[0]?.t === 'paragraph' ? content : [paragraphOf([]), ...content],
    }
  }

  const details = (element: XmlElement): Block[] => {
    const summary = childOf(element, 'summary')
    const words = summary ? inlines(summary.children) : []
    const inside = blocks(element.children.filter((child) => child !== summary))
    const size = summary ? /font-size:([\d.]+)em/.exec(styleOf(summary))?.[1] : undefined
    const level = size === '1.875' ? 1 : size === '1.5' ? 2 : size === '1.25' ? 3 : 0
    if (!inside.length) return level ? [{ t: 'heading', level, c: words }] : toBlocks(words)
    note('lossy', 'expand-open', 'Folded sections are shown open.')
    if (level) return [{ t: 'heading', level, c: words }, ...inside]
    const title = summary ? squeezed(textIn(summary)).trim() : ''
    const isPlain = words.every((word) => word.t === 'text' || word.t === 'mark')
    return [{ t: 'callout', type: 'expand', ...(title ? { title } : {}), c: [...(isPlain && title ? [] : toBlocks(words)), ...inside] }]
  }

  const callout = (figure: XmlElement): Block[] => {
    const parts = elementsOf(figure)
    const content = parts.at(-1)
    const iconPart = parts.length > 1 ? parts[0] : undefined
    const icon = iconPart ? find(iconPart, (candidate) => hasClass(candidate, 'icon')) : undefined
    if (icon?.name === 'img') note('lossy', 'notion-icon-dropped', 'An icon that is a picture is left out; only emoji become icons.')
    const emoji = icon && icon.name !== 'img' ? textIn(icon).trim() : ''
    const color = /block-color-([a-z]+)/.exec(classOf(figure))?.[1] ?? ''
    return [{
      t: 'callout', type: CALLOUTS[color] ?? 'note', ...(emoji ? { title: emoji } : {}),
      c: content ? blocks(content.children) : [],
    }]
  }

  const bookmark = (anchor: XmlElement): Block[] => {
    const url = context.link(anchor.attributes.href ?? '')
    const titled = find(anchor, (candidate) => hasClass(candidate, 'bookmark-title'))
    const title = titled ? squeezed(textIn(titled)).trim() : ''
    if (!url || !/^https?:/.test(url)) return toBlocks(inlines([anchor]))
    return [{ t: 'embed', url, ...(title ? { title } : {}) }]
  }

  const columnsOf = (list: XmlElement): Block[] => {
    const parts = elementsOf(list).filter((child) => hasClass(child, 'column'))
    const written = parts.map((column) => blocks(column.children))
    if (written.length < 2) return written.flat()
    const widths = parts.map((column) => {
      const percent = Number(/width:([\d.]+)%/.exec(styleOf(column))?.[1])
      return percent > 0 ? percent / 100 : undefined
    })
    return [{ t: 'columns', columns: written, widths }]
  }

  /** What one element gives: blocks, or parts of a line. */
  const nodesOf = (node: XmlNode): Node[] => {
    if (!isElement(node)) return node.text.trim() || node.text.includes(' ') ? [textOf(squeezed(node.text))] : []
    const { name } = node
    if (ACTIVE.has(name) && !hasClass(node, 'katex')) {
      if (name !== 'svg') note('lossy', 'active-content', `Content that runs in the browser was removed: ${name}`)
      return []
    }
    switch (name) {
      case 'p': return line(node)
      case 'h1':
      case 'h2':
      case 'h3':
      case 'h4':
      case 'h5':
      case 'h6': return [{ t: 'heading', level: Number(name[1]), c: inlines(node.children) }]
      case 'ul':
      case 'ol': {
        const isTask = hasClass(node, 'to-do-list')
        const items = elementsOf(node, 'li')
        if (hasClass(node, 'toggle')) return items.flatMap((item) => blocks(item.children))
        const start = Number(node.attributes.start ?? 1)
        return [{ t: 'list', ordered: name === 'ol', start: Number.isInteger(start) && start >= 0 ? start : 1, items: items.map((item) => listItem(item, isTask)) }]
      }
      case 'details': return details(node)
      case 'blockquote': return [{ t: 'quote', c: blocks(node.children) }]
      case 'aside': return [{ t: 'callout', type: 'note', c: blocks(node.children) }]
      case 'hr': return [{ t: 'rule' }]
      case 'pre': {
        const code = childOf(node, 'code')
        const language = /language-([^\s]+)/.exec(code ? classOf(code) : '')?.[1] ?? ''
        const text = textIn(code ?? node).replace(/^\n/, '').replace(/\n$/, '')
        return [codeBlock(language === 'Mermaid' ? 'mermaid' : language, text)]
      }
      case 'table': return tableOf(node)
      case 'figure': {
        if (hasClass(node, 'callout')) return callout(node)
        if (hasClass(node, 'equation')) {
          const tex = texOf(node)
          return tex ? [{ t: 'formula', v: tex }] : line(node)
        }
        return toBlocks(node.children.flatMap(nodesOf))
      }
      case 'figcaption': return line(node)
      case 'nav': {
        note('info', 'toc-moved', 'The table of contents stands where this wiki puts it.')
        return []
      }
      case 'video':
      case 'audio':
      case 'source': {
        const src = node.attributes.src ?? find(node, ({ attributes }) => Boolean(attributes.src))?.attributes.src ?? ''
        const target = src ? context.link(src) : null
        return target ? [paragraphOf([linkTo(target, [textOf(decodeName(src))])])] : []
      }
      case 'a':
        return hasClass(node, 'bookmark') ? bookmark(node) : inlines([node])
      default: break
    }
    if (hasClass(node, 'column-list')) return columnsOf(node)
    if (hasClass(node, 'equation')) {
      const tex = texOf(node)
      return tex ? [{ t: 'formula', v: tex }] : inlines([node])
    }
    if (name === 'div' && hasClass(node, 'source')) return toBlocks(inlines(node.children))
    if (name === 'div') return toBlocks(node.children.flatMap(nodesOf))
    if (GROUPS.has(name)) return node.children.flatMap(nodesOf)
    if (MARKS[name] || name === 'br' || name === 'img' || name === 'u' || name === 'mark' || name === 'input') return inlines([node])
    note('unsupported', 'element-unknown', `An unknown element was reduced to its content: ${name.replace(/[^\w:-]/g, '').slice(0, 40)}`)
    return node.children.flatMap(nodesOf)
  }

  const decodeName = (src: string): string => {
    const last = src.split(/[?#]/)[0]!.split('/').at(-1) ?? src
    try {
      return decodeURIComponent(last)
    } catch {
      return last
    }
  }

  /** Lists that the export writes one item at a time are one list. */
  const merged = (found: readonly Block[]): Block[] => {
    const done: Block[] = []
    // The list that the next one may join. Items are added in place, as a page may have very many.
    let open: { ordered: boolean; start: number; isTask: boolean; items: ListItem[] } | null = null
    for (const block of found) {
      if (block.t !== 'list') {
        open = null
        done.push(block)
        continue
      }
      const isTask = block.items.some((item) => item.done !== undefined)
      if (open && open.ordered === block.ordered && open.isTask === isTask
        && (!block.ordered || block.start === 1 || block.start === open.start + open.items.length)) {
        for (const item of block.items) open.items.push(item)
        continue
      }
      const items = [...block.items]
      open = { ordered: block.ordered, start: block.start, isTask, items }
      done.push({ ...block, items })
    }
    return done
  }

  const blocks = (nodes: readonly XmlNode[]): Block[] => merged(toBlocks(nodes.flatMap(nodesOf)))

  const properties = (table: XmlElement): PageProperty[] => {
    const found: PageProperty[] = []
    const rows = elementsOf(childOf(table, 'tbody') ?? table, 'tr')
    for (const row of rows) {
      const header = childOf(row, 'th')
      const data = childOf(row, 'td')
      if (!header || !data) continue
      const type = /property-row-([a-z_]+)/.exec(classOf(row))?.[1] ?? ''
      const name = squeezed(textIn(header)).trim()
      if (COMPUTED.has(type) && !context.computed) {
        note('lossy', 'notion-computed-omitted', 'Formulas and rollups are computed from other pages, so their values are not copied.')
        continue
      }
      const box = find(data, (candidate) => hasClass(candidate, 'checkbox'))
      const tags = elementsOf(data, 'span').filter((span) => hasClass(span, 'selected-value'))
      const value: Inline[] = box
        ? [textOf(hasClass(box, 'checkbox-on') ? '☑' : '☐')]
        : tags.length ? [textOf(tags.map((tag) => squeezed(textIn(tag)).trim()).join(', '))] : inlines(data.children)
      if (value.some((part) => part.t !== 'text' || part.v.trim())) found.push({ name, value })
    }
    return found
  }

  return { inlines, blocks, properties }
}

export const parseHtmlPage = (source: string, context: PageFileContext): PageFile => {
  const { root, tooDeep } = parseXml(source, { html: true })
  if (tooDeep) context.note('lossy', 'too-deep', 'Content that is nested very deeply was flattened.')
  const reader = createReader(context)
  const byClass = (name: string): XmlElement | undefined => find(root, (element) => hasClass(element, name))

  const article = find(root, (element) => element.name === 'article') ?? find(root, (element) => element.name === 'body') ?? root
  const titled = byClass('page-title')
  const body = byClass('page-body')
  const coverImage = byClass('page-cover-image')
  const iconHolder = byClass('page-header-icon')
  const icon = iconHolder ? find(iconHolder, (element) => hasClass(element, 'icon')) : undefined
  if (icon?.name === 'img') context.note('lossy', 'notion-icon-dropped', 'An icon that is a picture is left out; only emoji become icons.')
  const emoji = icon && icon.name !== 'img' ? textIn(icon).trim() : ''
  const table = find(article, (element) => element.name === 'table' && hasClass(element, 'properties'))
  const description = byClass('page-description')

  const position = coverImage ? /object-position:center([\d.]+)%/.exec(styleOf(coverImage))?.[1] : undefined
  const content = body ?? article
  const title = titled ? squeezed(textIn(titled)).trim() : ''
  return {
    ...(title ? { title } : {}),
    ...(emoji && emoji.length <= 16 ? { icon: emoji } : {}),
    ...(coverImage?.attributes.src
      ? {
          cover: {
            src: coverImage.attributes.src,
            ...(position === undefined ? {} : { position: Number(position) < 34 ? 'top' : Number(position) > 66 ? 'bottom' : 'center' }),
          },
        }
      : {}),
    blocks: [
      ...(description ? toBlocks(reader.inlines(description.children)) : []),
      // Without a body of its own, the parts of the head are not read a second time.
      ...reader.blocks(content.children.filter((child) => body || !isElement(child) || !['header'].includes(child.name))),
    ],
    properties: table ? reader.properties(table) : [],
  }
}
