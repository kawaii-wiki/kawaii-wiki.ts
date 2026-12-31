/**
 * Pure Markdown ⇄ editable-DOM conversion used by the visual editor.
 *
 * Markdown stays the stored form. A part of a page that the editor would write
 * back with another meaning is shown as its source instead, unchanged.
 */
import {
  alignOfDelimiter,
  columnsMarkdown,
  dateMarkdown,
  DIAGRAM_KINDS,
  diagramKindOfTitle,
  diagramMarkdown,
  formatDay,
  gridFromRows,
  isBlockIdValue,
  isRichColor,
  isTableDelimiterRow,
  matchDate,
  matchStatus,
  parseSyncedReference,
  parseTableDirective,
  readColumns,
  readSyncedRegion,
  syncedSourceMarkdown,
  serializeTableGrid,
  splitTableRow,
  statusMarkdown,
  tableSettingsFit,
  type ColumnInput,
  type TableGrid,
} from '@kawaii-wiki/core'
import { t } from './i18n'
import { defaultMarkdownFeatureSettings, rendererForMarkdownFeatures, type MarkdownFeatureSettings } from './markdownEnhance'
import { readTableGrid, tableHtml } from './visualTable'

interface CalloutBlock {
  /** Comments find the callout by it. */
  id: string
  type: string
  title: string
  body: string
}


export const escapeHtml = (value: string): string =>
  value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')

export const escapeAttr = escapeHtml

const visibleText = (node: Node): string =>
  (node.textContent ?? '')
    .replace(/\u00a0/g, ' ')
    .replace(/[ \t]+\n/g, '\n')

const isBlank = (line: string): boolean => line.trim() === ''
const isFenceStart = (line: string): RegExpMatchArray | null => line.match(/^```([A-Za-z0-9_-]*)\s*$/)
const isHeading = (line: string): RegExpMatchArray | null => line.match(/^(#{1,6})\s+(.+)$/)
const isSetextUnderline = (line: string): boolean => /^ {0,3}(?:=+|-+)\s*$/.test(line)
const isPipeRow = (line: string): boolean => line.trim().startsWith('|') && line.trim().endsWith('|')
const isListItem = (line: string): RegExpMatchArray | null => line.match(/^([-*+]|\d+[.)])\s+(.+)$/)
const isRawBlockStart = (line: string): boolean =>
  /^(>\s+| {4,}|\t|\s+[-*+]\s+|\s+\d+[.)]\s+|---+$|\*\*\*+$|___+$)/.test(line)

const parseCallout = (content: string): CalloutBlock => {
  const fields = new Map<string, string>()
  const body: string[] = []
  let inBody = false

  for (const line of content.split('\n')) {
    const match = !inBody ? line.match(/^([A-Za-z][A-Za-z_-]*):\s*(.*)$/) : null
    const [key, value] = [match?.[1]?.toLowerCase(), match?.[2]?.trim() ?? '']
    if (key === 'type' || key === 'title' || (key === 'id' && isBlockIdValue(value))) {
      fields.set(key, value)
      continue
    }
    inBody = true
    body.push(line)
  }

  const type = fields.get('type') || 'info'
  return {
    id: fields.get('id') ?? '',
    type: ['info', 'success', 'warning', 'danger'].includes(type) ? type : 'info',
    title: fields.get('title') || type,
    body: body.join('\n').trim(),
  }
}

const LINK = /^!?\[[^\]]*\]\([^)]+\)/
const IMAGE = /^!\[((?:\\[\s\S]|[^\]\\])*)\]\(([^)]+)\)/
const IMAGE_TITLE = /^([\s\S]*?)\s+"([^"]*)"$/
const CODE = /^`[^`]+`/
const ESCAPED = /^\\[!-/:-@[-`{-~]/

const isSpace = (character: string): boolean => character === '' || /\s/.test(character)
const isLetter = (character: string): boolean => /[\p{L}\p{N}]/u.test(character)
const isPunctuation = (character: string): boolean => !isSpace(character) && !isLetter(character)

/** Whether the `_` here can begin or end emphasis. CommonMark lets it do neither inside a word, as in `max_retries`. */
const underscoreAt = (markdown: string, index: number): { readonly opens: boolean; readonly closes: boolean } => {
  const [before, after] = [markdown.charAt(index - 1), markdown.charAt(index + 1)]
  const leftFlanking = !isSpace(after) && (isLetter(after) || !isLetter(before))
  const rightFlanking = !isSpace(before) && (isLetter(before) || !isLetter(after))
  return {
    opens: leftFlanking && (!rightFlanking || isPunctuation(before)),
    closes: rightFlanking && (!leftFlanking || isPunctuation(after)),
  }
}

const isDoubled = (markdown: string, index: number): boolean => markdown[index - 1] === '_' || markdown[index + 1] === '_'

/**
 * What the `_` at the start emphasizes, or null. An `_` in a link or in code ends nothing.
 * In doubt, as with `__`, the text stays as it was typed.
 */
const underscored = (markdown: string, start: number): string | null => {
  if (isDoubled(markdown, start) || !underscoreAt(markdown, start).opens) return null
  let index = start + 1
  while (index < markdown.length) {
    const rest = markdown.slice(index)
    const whole = rest.match(ESCAPED) ?? rest.match(CODE) ?? rest.match(LINK)
    if (whole) {
      index += whole[0].length
      continue
    }
    if (rest.startsWith('_')) {
      const { opens, closes } = underscoreAt(markdown, index)
      if (isDoubled(markdown, index)) return null
      if (closes) return markdown.slice(start + 1, index)
      if (opens) return null
    }
    index += 1
  }
  return null
}

const imageHtml = (alt: string, target: string): string => {
  const titled = IMAGE_TITLE.exec(target)
  const [src, title] = titled ? [titled[1]!, titled[2]!] : [target, null]
  const kind = diagramKindOfTitle(title)
  if (kind) {
    const name = alt.replace(/\\([!-/:-@[-`{-~])/g, '$1')
    return `<img src="${escapeAttr(src)}" alt="${escapeAttr(name)}" class="kw-diagram" data-kw-diagram="${kind}" tabindex="0" />`
  }
  return `<img src="${escapeAttr(src)}" alt="${escapeAttr(alt)}"${title === null ? '' : ` title="${escapeAttr(title)}"`} />`
}

/** An address that a browser would run instead of opening. It reads past tabs and line breaks, so this does too. */
const runs = (address: string): boolean => /^(?:javascript|vbscript|data):/i.test(address.replace(/[\u0000-\u0020]/g, ''))

/** A status or a date is one piece that the cursor passes as a whole. */
const chipHtml = (rest: string, features: MarkdownFeatureSettings): { html: string; length: number } | null => {
  const status = matchStatus(rest)
  if (status) {
    const { text, color } = status.value
    return {
      html: `<span class="kw-status kw-status-${color}" data-md-inline="status" data-color="${color}" contenteditable="false" tabindex="0">${escapeHtml(text)}</span>`,
      length: status.length,
    }
  }
  const date = matchDate(rest)
  if (!date) return null
  const shown = formatDay(date.value, { locale: features.defaultLocale, dateFormat: features.dateFormat })
  return {
    html: `<time class="kw-date" datetime="${date.value}" data-md-inline="date" contenteditable="false" tabindex="0">${escapeHtml(shown)}</time>`,
    length: date.length,
  }
}

const inlineToHtml = (markdown: string, features: MarkdownFeatureSettings): string => {
  let html = ''
  let index = 0

  while (index < markdown.length) {
    const rest = markdown.slice(index)
    const escaped = rest.match(ESCAPED)
    if (escaped) {
      html += escapeHtml(escaped[0])
      index += escaped[0].length
      continue
    }

    const image = rest.match(IMAGE)
    if (image) {
      html += imageHtml(image[1] ?? '', image[2] ?? '')
      index += image[0].length
      continue
    }

    const link = rest.match(/^\[([^\]]+)\]\(([^)]+)\)/)
    if (link && !runs(link[2] ?? '')) {
      html += `<a href="${escapeAttr(link[2] ?? '')}">${inlineToHtml(link[1] ?? '', features)}</a>`
      index += link[0].length
      continue
    }

    const bold = rest.match(/^\*\*([^*]+)\*\*/)
    if (bold) {
      html += `<strong>${inlineToHtml(bold[1] ?? '', features)}</strong>`
      index += bold[0].length
      continue
    }

    const italic = rest.match(/^\*([^*]+)\*/)
    if (italic) {
      html += `<em>${inlineToHtml(italic[1] ?? '', features)}</em>`
      index += italic[0].length
      continue
    }

    const underItalic = rest.startsWith('_') ? underscored(markdown, index) : null
    if (underItalic !== null) {
      html += `<em>${inlineToHtml(underItalic, features)}</em>`
      index += underItalic.length + 2
      continue
    }

    const code = rest.match(/^`([^`]+)`/)
    if (code) {
      html += `<code>${escapeHtml(code[1] ?? '')}</code>`
      index += code[0].length
      continue
    }

    const chip = rest.startsWith(':') ? chipHtml(rest, features) : null
    if (chip) {
      html += chip.html
      index += chip.length
      continue
    }

    html += escapeHtml(markdown[index] ?? '')
    index += 1
  }

  return html
}

/** The source as it is. `fallback` says that the editor could show it, but not without changing it. */
const rawBlockHtml = (markdown: string, fallback = false): string =>
  `<pre class="visual-editor-raw" data-md-block="raw" data-md-source="${escapeAttr(markdown)}"${fallback ? ' data-kw-fallback="true"' : ''}>${escapeHtml(markdown)}</pre>`

const calloutHtml = (content: string, features: MarkdownFeatureSettings): string => {
  const callout = parseCallout(content)
  return `<aside class="visual-editor-callout wiki-callout wiki-callout-${escapeAttr(callout.type)}" data-md-block="callout" data-callout-type="${escapeAttr(callout.type)}"${callout.id ? ` data-callout-id="${escapeAttr(callout.id)}"` : ''}>
    <div class="wiki-callout-title" data-callout-title="true">${inlineToHtml(callout.title, features)}</div>
    <div class="wiki-callout-body" data-callout-body="true">${blocksHtml(callout.body, features)}</div>
  </aside>`
}

/** A card looks as on the page, and is changed as a whole. */
const embedHtml = (source: string, features: MarkdownFeatureSettings): string => {
  const card = rendererForMarkdownFeatures(features).renderMarkdown(source).html
  return card.includes('wiki-embed')
    ? `<div class="visual-editor-embed" data-md-block="embed" data-md-source="${escapeAttr(source)}" contenteditable="false" tabindex="0">${card}</div>`
    : rawBlockHtml(source)
}

interface TableSource {
  readonly grid: TableGrid
  readonly end: number
  /** Whether writing the table back would lose something: cells beyond the header, or settings of its comment. */
  readonly asSource: boolean
}

const tableAt = (lines: readonly string[], index: number): TableSource | null => {
  const settings = parseTableDirective(lines[index] ?? '')
  // A comment about a table with something unknown in it stays with its table.
  const unknown = !settings && /^<!--\s*kw:table\b/.test((lines[index] ?? '').trim())
  const start = settings || unknown ? index + 1 : index
  if (!isPipeRow(lines[start] ?? '') || !isTableDelimiterRow(lines[start + 1] ?? '')) return null
  const header = splitTableRow(lines[start]!)
  const delimiter = splitTableRow(lines[start + 1]!)
  if (header.length !== delimiter.length) return null
  const rows = [header]
  let end = start + 2
  let overfull = false
  while (end < lines.length && !isBlank(lines[end] ?? '') && lines[end]!.includes('|') && !isFenceStart(lines[end]!)) {
    const cells = splitTableRow(lines[end]!)
    overfull ||= cells.length > header.length
    rows.push(Array.from({ length: header.length }, (_, column) => cells[column] ?? ''))
    end += 1
  }
  const grid = gridFromRows(rows, delimiter.map(alignOfDelimiter), settings)
  return { grid, end, asSource: overfull || unknown || (settings !== null && !tableSettingsFit(grid, settings)) }
}

const unindented = (lines: readonly string[]) => (line: number): string => (/^ {4}/.test(lines[line]!) ? '    ' : lines[line]!.trimStart())

const columnsAt = (lines: readonly string[], index: number): ReturnType<typeof readColumns> =>
  readColumns(unindented(lines), index, lines.length)

const syncedAt = (lines: readonly string[], index: number): ReturnType<typeof readSyncedRegion> =>
  readSyncedRegion(unindented(lines), index, lines.length)

/** A reference to a block of another page: one thing, which shows that block and is not written in here. */
const referenceHtml = (source: string, body: string): string => {
  const ref = parseSyncedReference(body)
  return ref
    ? `<div class="visual-editor-synced kw-synced" data-md-block="synced" data-md-source="${escapeAttr(source)}" data-kw-synced-page="${ref.page}" data-kw-synced-block="${ref.block}" contenteditable="false" tabindex="0"><p class="wiki-media-note">${escapeHtml(t('syncedBlockNote'))}</p></div>`
    : rawBlockHtml(source)
}

/** Whether a paragraph or a list ends before this line. */
const beginsBlock = (lines: readonly string[], index: number): boolean => {
  const line = lines[index] ?? ''
  return Boolean(isFenceStart(line) || isHeading(line) || isRawBlockStart(line) || tableAt(lines, index) || columnsAt(lines, index) || syncedAt(lines, index))
}

/** A list with more in it than one line for each item: lists in it, or text that goes on. */
const listAt = (lines: readonly string[], index: number): { end: number; plain: boolean } => {
  let end = index
  let plain = true
  const ordered = /^\d/.test(lines[index]!)
  while (end < lines.length) {
    const line = lines[end]!
    if (isBlank(line)) {
      let next = end + 1
      while (next < lines.length && isBlank(lines[next]!)) next += 1
      // An indented part after an empty line still belongs to the last item.
      if (!/^(?: {2,}|\t)\S/.test(lines[next] ?? '')) break
      plain = false
      end = next
      continue
    }
    const item = isListItem(line)
    if (item && /^\d/.test(item[1]!) === ordered) end += 1
    else if (item || (!/^\s/.test(line) && beginsBlock(lines, end))) break
    else {
      plain = false
      end += 1
    }
  }
  return { end, plain }
}

/** One part of a page: the lines it takes and what the editor shows for them. */
interface Piece {
  readonly end: number
  readonly html: string
}

const pieceAt = (lines: readonly string[], index: number, features: MarkdownFeatureSettings): Piece => {
  const line = lines[index]!
  const source = (end: number): string => lines.slice(index, end).join('\n')

  const fence = isFenceStart(line)
  if (fence) {
    const info = (fence[1] ?? '').toLowerCase()
    let end = index + 1
    while (end < lines.length && !/^```\s*$/.test(lines[end] ?? '')) end += 1
    const body = lines.slice(index + 1, end).join('\n')
    if (end < lines.length) end += 1
    if (info === 'callout') return { end, html: calloutHtml(body, features) }
    if (info === 'synced') return { end, html: referenceHtml(source(end), body) }
    return { end, html: info === 'embed' ? embedHtml(source(end), features) : rawBlockHtml(source(end)) }
  }

  const columns = columnsAt(lines, index)
  if (columns) {
    if (!columns.widthsFit) return { end: columns.end, html: rawBlockHtml(source(columns.end), true) }
    const parts = columns.parts.map(([from, to], column) => {
      const width = columns.widths[column]!
      return `<div class="kw-column" style="--kw-width:${width}" data-width="${width}">${blocksHtml(lines.slice(from, to).join('\n'), features)}</div>`
    })
    return { end: columns.end, html: `<div class="kw-columns" data-md-columns="true">${parts.join('')}</div>` }
  }

  const synced = syncedAt(lines, index)
  if (synced) {
    const inner = blocksHtml(lines.slice(index + 1, synced.end - 1).join('\n'), features)
    return { end: synced.end, html: `<div class="kw-synced-source" data-md-synced="${synced.id}" data-kw-label="${escapeAttr(t('syncedSourceLabel'))}">${inner}</div>` }
  }

  const heading = isHeading(line)
  if (heading) {
    const level = heading[1]!.length
    return { end: index + 1, html: `<h${level}>${inlineToHtml(heading[2] ?? '', features)}</h${level}>` }
  }

  const table = tableAt(lines, index)
  if (table) {
    const cell = (markdown: string): string => inlineToHtml(markdown.replace(/^\\([<^])$/, '$1'), features)
    return { end: table.end, html: table.asSource ? rawBlockHtml(source(table.end), true) : tableHtml(table.grid, cell) }
  }

  const list = isListItem(line)
  if (list) {
    const { end, plain } = listAt(lines, index)
    // Nested and continued lists are kept as source: flattening them would silently change them.
    if (!plain) return { end, html: rawBlockHtml(source(end)) }
    const tag = /^\d/.test(list[1] ?? '') ? 'ol' : 'ul'
    const items = lines.slice(index, end).map((item) => `<li>${inlineToHtml(isListItem(item)![2] ?? '', features)}</li>`)
    return { end, html: `<${tag}>${items.join('')}</${tag}>` }
  }

  if (isRawBlockStart(line)) {
    let end = index
    while (end < lines.length && !isBlank(lines[end] ?? '')) end += 1
    // Unsupported block Markdown stays visible and round-trips as raw text
    // instead of being rendered through an incomplete visual parser.
    return { end, html: rawBlockHtml(source(end)) }
  }

  let end = index + 1
  while (end < lines.length) {
    const next = lines[end]!
    // A line of `=` or `-` makes a heading of the lines above it.
    if (!isSetextUnderline(next) && (isBlank(next) || isListItem(next) || beginsBlock(lines, end))) break
    end += 1
  }
  return { end, html: `<p>${inlineToHtml(lines.slice(index, end).join(' '), features)}</p>` }
}

const BLOCK_TAG = /\s*(<\/?(?:p|ul|ol|li|table|thead|tbody|tr|th|td|h[1-6]|div|aside|blockquote|hr|colgroup|col|section)\b[^>]*>)\s*/g

/** The rendered HTML without what a browser does not show. */
const comparable = (markdown: string, features: MarkdownFeatureSettings): string =>
  rendererForMarkdownFeatures(features)
    .renderMarkdown(markdown)
    .html.split(/(<pre[\s\S]*?<\/pre>)/)
    .map((part, index) => (index % 2 ? part : part.replace(BLOCK_TAG, '$1').replace(/\s+/g, ' ')))
    .join('')
    .trim()

/** Whether the page would look the same from what the editor writes back for this HTML. */
const keepsMeaning = (source: string, html: string, features: MarkdownFeatureSettings): boolean => {
  // In a template nothing loads and nothing runs.
  const template = document.createElement('template')
  template.innerHTML = html
  const written = childrenMarkdown(template.content)
  return written === source.trimEnd() || comparable(written, features) === comparable(source, features)
}

const blocksHtml = (markdown: string, features: MarkdownFeatureSettings): string => {
  const lines = markdown.split('\n')
  const blocks: string[] = []
  let index = 0
  while (index < lines.length) {
    if (isBlank(lines[index]!)) {
      index += 1
      continue
    }
    const { end, html } = pieceAt(lines, index, features)
    const source = lines.slice(index, end).join('\n')
    blocks.push(keepsMeaning(source, html, features) ? html : rawBlockHtml(source, true))
    index = end
  }
  return blocks.join('\n') || '<p><br></p>'
}

export const markdownToEditableHtml = (markdown: string, features: MarkdownFeatureSettings = defaultMarkdownFeatureSettings): string => {
  const source = markdown.replace(/\r\n?/g, '\n')
  const html = blocksHtml(source, features)
  // Parts that are right alone can still mean something else next to each other.
  return !source.trim() || keepsMeaning(source.replace(/^(?:[ \t]*\n)+/, ''), html, features) ? html : rawBlockHtml(source.trimEnd(), true)
}

const markdownText = (node: Node): string => visibleText(node).replace(/\s+/g, ' ').trim()

const inlineMarkdown = (nodes: NodeListOf<ChildNode> | ChildNode[]): string =>
  Array.from(nodes)
    .map((node) => {
      if (node.nodeType === Node.TEXT_NODE) return node.textContent ?? ''
      if (!(node instanceof HTMLElement)) return ''
      const tag = node.tagName.toLowerCase()
      if (tag === 'br') return '\n'
      if (tag === 'strong' || tag === 'b') return `**${inlineMarkdown(node.childNodes)}**`
      if (tag === 'em' || tag === 'i') return `*${inlineMarkdown(node.childNodes)}*`
      if (tag === 'code') return `\`${visibleText(node).replace(/`/g, '\\`')}\``
      if (tag === 'a') {
        const href = node.getAttribute('href')
        const label = inlineMarkdown(node.childNodes) || href || ''
        return href ? `[${label}](${href})` : label
      }
      if (tag === 'img') {
        const src = node.getAttribute('src') || ''
        if (!src) return ''
        const kind = DIAGRAM_KINDS.find((candidate) => candidate === node.getAttribute('data-kw-diagram'))
        if (kind) return diagramMarkdown({ kind, url: src, title: node.getAttribute('alt') ?? '' })
        const title = node.getAttribute('title')
        return `![${node.getAttribute('alt') ?? 'image'}](${src}${title === null ? '' : ` "${title}"`})`
      }
      if (node.dataset.mdInline === 'status') {
        const color = node.dataset.color
        return statusMarkdown({ text: node.textContent ?? '', color: isRichColor(color) ? color : 'gray' })
      }
      if (node.dataset.mdInline === 'date') return dateMarkdown(node.getAttribute('datetime') ?? '')
      return inlineMarkdown(node.childNodes)
    })
    .join('')

const rawMarkdown = (node: HTMLElement): string => {
  const text = visibleText(node)
  const source = node.dataset.mdSource
  // Untouched source keeps what `visibleText` takes away, such as the two spaces that break a line.
  return source !== undefined && text === source.replace(/\u00a0/g, ' ').replace(/[ \t]+\n/g, '\n') ? source : text
}

const BLOCK_ELEMENT = /^(?:h[1-6]|p|ul|ol|li|table|pre|blockquote|div|aside|section|article|figure|hr)$/i

const inLine = (node: ChildNode): boolean =>
  node.nodeType === Node.TEXT_NODE || (node instanceof Element && !BLOCK_ELEMENT.test(node.tagName))

/**
 * The Markdown of each block among these. Text, pictures, links and labels that
 * stand between blocks, where typing and inserting can put them, are one
 * paragraph together.
 */
const blocksMarkdown = (nodes: readonly ChildNode[]): string[] => {
  const blocks: string[] = []
  let line: ChildNode[] = []
  const flush = (): void => {
    blocks.push(inlineMarkdown(line).trim())
    line = []
  }
  for (const node of nodes) {
    if (node.nodeType === Node.COMMENT_NODE) continue
    if (inLine(node)) line.push(node)
    else {
      flush()
      blocks.push(nodeMarkdown(node))
    }
  }
  flush()
  return blocks.filter((block) => block.trim().length > 0)
}

const columnsOf = (container: Element): ColumnInput[] => {
  const columns: Array<{ nodes: ChildNode[]; width: number }> = []
  // What a browser puts between the columns goes into the column before it.
  const stray: ChildNode[] = []
  for (const child of container.childNodes) {
    if (child instanceof HTMLElement && child.classList.contains('kw-column')) {
      columns.push({ nodes: [child], width: Number(child.dataset.width) || 1 })
    } else if (child.textContent?.trim()) (columns.at(-1)?.nodes ?? stray).push(child)
  }
  return columns.map(({ nodes: [column, ...rest], width }, index) => ({
    width,
    markdown: [
      ...(index === 0 ? blocksMarkdown(stray) : []),
      childrenMarkdown(column as Element),
      ...blocksMarkdown(rest),
    ].filter((block) => block.trim()).join('\n\n'),
  }))
}

const blockMarkdown = (node: Element): string => {
  const tag = node.tagName.toLowerCase()

  if (node instanceof HTMLElement && node.dataset.mdBlock === 'raw') return rawMarkdown(node)
  if (node instanceof HTMLElement && (node.dataset.mdBlock === 'embed' || node.dataset.mdBlock === 'synced')) return node.dataset.mdSource ?? ''

  if (node instanceof HTMLElement && node.dataset.mdSynced) {
    const inner = childrenMarkdown(node)
    // A block in a block has no Markdown: the inner one is part of the outer one.
    return node.parentElement?.closest('[data-md-synced]') ? inner : syncedSourceMarkdown(node.dataset.mdSynced, inner)
  }

  if (node instanceof HTMLElement && node.dataset.mdColumns) {
    const columns = columnsOf(node)
    // Columns inside columns have no Markdown: their parts follow each other.
    return node.parentElement?.closest('[data-md-columns]')
      ? columns.map((column) => column.markdown).filter(Boolean).join('\n\n')
      : columnsMarkdown(columns)
  }

  if (node instanceof HTMLElement && node.dataset.mdBlock === 'callout') {
    const type = node.dataset.calloutType || 'info'
    // Typing over a selection that reaches into a callout takes its title away. What is left is not the title.
    const titled = node.querySelector(':scope > [data-callout-title="true"]')
    const title = titled ? markdownText(titled) : ''
    // An edit that runs across the title can leave a browser with two of them, or with words
    // beside the parts. Whatever is not the title goes into the body, so that none of it is lost.
    const rest = Array.from(node.childNodes).flatMap((child) => {
      if (child === titled) return []
      return child instanceof Element && child.matches('[data-callout-body="true"]') ? Array.from(child.childNodes) : [child]
    })
    const bodyMarkdown = blocksMarkdown(rest).join('\n\n').trim()
    const id = node.dataset.calloutId
    return ['```callout', ...(id ? [`id: ${id}`] : []), `type: ${type}`, `title: ${title}`, '', bodyMarkdown, '```'].join('\n')
  }

  if (/^h[1-6]$/.test(tag)) return `${'#'.repeat(Number(tag[1]))} ${inlineMarkdown(node.childNodes).trim()}`
  if (tag === 'p') return inlineMarkdown(node.childNodes).trim()
  if (tag === 'ul' || tag === 'ol') {
    return Array.from(node.children)
      .filter((child) => child.tagName.toLowerCase() === 'li')
      .map((child, index) => `${tag === 'ol' ? `${index + 1}.` : '-'} ${inlineMarkdown(child.childNodes).trim()}`)
      .join('\n')
  }
  if (tag === 'table') return serializeTableGrid(readTableGrid(node, (cell) => inlineMarkdown(cell.childNodes)))
  if (tag === 'pre') return visibleText(node)
  if (tag === 'blockquote') {
    return visibleText(node)
      .split('\n')
      .map((line) => `> ${line}`)
      .join('\n')
  }
  if (tag === 'div') {
    const blockChildren = Array.from(node.children).filter((child) => isBlockElement(child))
    return blockChildren.length ? childrenMarkdown(node) : inlineMarkdown(node.childNodes).trim()
  }

  return inlineMarkdown(node.childNodes).trim()
}

const isBlockElement = (element: Element): boolean => BLOCK_ELEMENT.test(element.tagName)

const nodeMarkdown = (node: ChildNode): string =>
  node instanceof Element ? blockMarkdown(node).trimEnd() : ''

const childrenMarkdown = (root: ParentNode): string => blocksMarkdown(Array.from(root.childNodes)).join('\n\n')

/** The Markdown of what stands in a line, such as in a cell of a table. */
export const inlineDomToMarkdown = (element: Element): string => inlineMarkdown(element.childNodes)

/** The editor's HTML for Markdown that stands in a line. */
export const inlineEditableHtml = (markdown: string, features: MarkdownFeatureSettings = defaultMarkdownFeatureSettings): string =>
  inlineToHtml(markdown, features)

export const editableDomToMarkdown = (root: ParentNode): string => {
  const markdown = childrenMarkdown(root).trimEnd()
  return markdown ? `${markdown}\n` : ''
}

/** How many parts are shown as source because the editor would change them. */
export const sourceFallbacks = (root: ParentNode): number => root.querySelectorAll('[data-kw-fallback]').length
