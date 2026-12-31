/**
 * Reads a Word document (Office Open XML). It takes hostile input: the archive
 * is unpacked within limits, the XML parser defines no entities and loads
 * nothing, and nothing in the file is ever run or fetched.
 */
import { posix } from 'node:path'
import type { CommentAnchor } from '@kawaii-wiki/core'
import type { SourceComment } from '../adapter.ts'
import { openArchive, type MigrationArchive } from '../archive.ts'
import { commentLines } from '../confluence/comment-text.ts'
import { colourOf, type Block, type Cell, type Inline } from '../confluence/ir.ts'
import { safeUrl } from '../confluence/urls.ts'
import { isElement, parseXml, textOf, type XmlElement } from '../confluence/xml.ts'
import {
  blocksFrom, createIssues, DocumentError, inlinesFrom, MAX_FILE_BYTES, MAX_FILES, plainText, shorten, type DocumentComment,
  type DocumentFile, type DocumentModel, type Entry, type Format, type Piece, type ReadSettings,
} from './model.ts'

const MIB = 1024 * 1024
/** One part of the document. Real ones stay far below. */
const MAX_PART_BYTES = 48 * MIB
const MAX_PARTS = 10_000
const MAX_DEPTH = 200
const MAX_NODES = 3_000_000
const MAX_COMMENTS = 2_000
const MAX_QUOTE = 1_000
const MAX_AROUND = 10
const MAX_STYLE_STEPS = 20
const MAX_OPEN_FIELDS = 50
const IMAGE_NAME = /\.(png|jpe?g|gif|webp|avif)$/i
/** Files inside a document that a page can offer for download. Those that can hold macros are not among them. */
const PACKAGE_NAME = /\.(docx|xlsx|pptx|pdf)$/i
const MONOSPACE = /^(courier( new)?|consolas|menlo|monaco|source code pro|dejavu sans mono|lucida console|cascadia (code|mono)|ms gothic)$/i
const CODE_STYLE = /^(html preformatted|source code|code|code block|preformatted text|macro text)$/i
const QUOTE_STYLE = /^(quote|intense quote|block text|quotations)$/i
/** Characters of the symbol fonts that stand for something a reader can see. */
const SYMBOLS: Readonly<Record<string, string>> = {
  'wingdings:6f': '☐', 'wingdings:a8': '☐', 'wingdings:fe': '☑', 'wingdings:fd': '☒', 'wingdings:fc': '✓', 'wingdings:fb': '✗',
  'wingdings:e0': '→', 'wingdings:df': '←', 'wingdings:e8': '➔', 'wingdings:4a': '☺', 'wingdings:6c': '●', 'wingdings:a7': '▪',
  'wingdings 2:a3': '☐', 'wingdings 2:52': '☑', 'wingdings 2:53': '☒', 'wingdings 2:50': '✓',
  'symbol:ae': '→', 'symbol:ac': '←', 'symbol:de': '⇒', 'symbol:b7': '•', 'symbol:b1': '±', 'symbol:b4': '×', 'symbol:a3': '≤', 'symbol:b3': '≥',
}
const TASK = /^\s*([☐□☑☒])[\s\u00a0]*/

// ----- XML by local name, whatever prefix the writer of the file chose -----

const local = (name: string): string => name.slice(name.indexOf(':') + 1)

const elements = (element: XmlElement | undefined, name?: string): XmlElement[] =>
  (element?.children ?? []).filter((node): node is XmlElement => isElement(node) && (name === undefined || local(node.name) === name))

const first = (element: XmlElement | undefined, name: string): XmlElement | undefined =>
  element?.children.find((node): node is XmlElement => isElement(node) && local(node.name) === name)

const attr = (element: XmlElement | undefined, name: string): string | undefined => {
  if (!element) return undefined
  for (const key of Object.keys(element.attributes)) {
    if (!key.startsWith('xmlns') && local(key) === name) return element.attributes[key]
  }
  return undefined
}

const value = (element: XmlElement | undefined, name: string): string | undefined => attr(first(element, name), 'val')

/** A switch such as `<w:b/>`: on unless it says that it is off. */
const isOn = (element: XmlElement | undefined): boolean =>
  element !== undefined && !['0', 'false', 'none', 'off'].includes(attr(element, 'val') ?? '')

const descendants = (element: XmlElement, matches: (name: string) => boolean): XmlElement[] => {
  const found: XmlElement[] = []
  const rest = [...elements(element)].reverse()
  while (rest.length) {
    const next = rest.pop()!
    const name = local(next.name)
    // The copy for old programs says the same again.
    if (name === 'Fallback') continue
    if (matches(name)) found.push(next)
    else for (const inner of elements(next).reverse()) rest.push(inner)
  }
  return found
}

/** The part of the two copies that newer programs read. */
const chosen = (element: XmlElement): XmlElement[] => {
  const choice = first(element, 'Choice') ?? first(element, 'Fallback')
  return choice ? [choice] : []
}

// ----- parts, styles and numbering -----

interface Relationship {
  readonly type: string
  readonly target: string
  readonly external: boolean
}

type Relationships = ReadonlyMap<string, Relationship>

const readPart = async (archive: MigrationArchive, name: string): Promise<XmlElement | null> => {
  if (!archive.has(name)) return null
  const source = await archive.text(name, MAX_PART_BYTES)
  return parseXml(source, { maxDepth: MAX_DEPTH, maxNodes: MAX_NODES }).root
}

const relationshipsOf = async (archive: MigrationArchive, part: string): Promise<Relationships> => {
  const root = await readPart(archive, posix.join(posix.dirname(part), '_rels', `${posix.basename(part)}.rels`))
  const found = new Map<string, Relationship>()
  for (const relationship of elements(first(root ?? undefined, 'Relationships'), 'Relationship')) {
    const external = attr(relationship, 'TargetMode') === 'External'
    const target = attr(relationship, 'Target') ?? ''
    found.set(attr(relationship, 'Id') ?? '', {
      type: (attr(relationship, 'Type') ?? '').split('/').at(-1) ?? '',
      external,
      // Inside the archive, relative to the folder of the part that names it.
      target: external ? target : posix.normalize(target.startsWith('/') ? target.slice(1) : posix.join(posix.dirname(part), target)),
    })
  }
  return found
}

interface Style {
  readonly name: string
  readonly basedOn?: string
  readonly outline?: number
  readonly numId?: string
  readonly ilvl?: number
  /** Undefined: the style says nothing about it. */
  readonly hidden?: boolean
}

const numberOf = (value: string | undefined): number | undefined => {
  const number = Number(value)
  return value !== undefined && Number.isInteger(number) ? number : undefined
}

const isBold = (inline: Inline): boolean =>
  (inline.t === 'mark' && (inline.m === 'strong' || inline.c.every(isBold)))
  || (inline.t === 'link' && inline.c.every(isBold))
  || (inline.t === 'text' && !inline.v.trim()) || inline.t === 'note' || inline.t === 'break'

/** Every word of the row is bold, and there are words. */
const isAllBold = (cells: ReadonlyArray<{ readonly blocks: readonly Block[] }>): boolean => {
  const lines = cells.flatMap(({ blocks }) => blocks)
  return lines.length > 0 && lines.every((block) => block.t === 'paragraph' && block.c.every(isBold))
}

const stylesOf = (root: XmlElement | null): ReadonlyMap<string, Style> => {
  const styles = new Map<string, Style>()
  for (const style of elements(first(root ?? undefined, 'styles'), 'style')) {
    const paragraph = first(style, 'pPr')
    const numbering = first(paragraph, 'numPr')
    const vanish = first(first(style, 'rPr'), 'vanish')
    // A table style can hide only some cells, such as its first row. All of the table then counts as hidden:
    // what somebody reading the file does not see must not come.
    const inParts = elements(style, 'tblStylePr').some((part) => isOn(first(first(part, 'rPr'), 'vanish')))
    styles.set(attr(style, 'styleId') ?? '', {
      name: value(style, 'name') ?? '',
      basedOn: value(style, 'basedOn'),
      outline: numberOf(value(paragraph, 'outlineLvl')),
      numId: value(numbering, 'numId'),
      ilvl: numberOf(value(numbering, 'ilvl')),
      hidden: inParts || (vanish ? isOn(vanish) : undefined),
    })
  }
  return styles
}

/** What applies where a paragraph, a table or the text itself names no style. */
const defaultsOf = (root: XmlElement | null): { paragraph?: string; table?: string; hidden: boolean } => {
  const all = first(root ?? undefined, 'styles')
  const marked = (type: string): string | undefined =>
    attr(elements(all, 'style').find((style) => attr(style, 'type') === type && ['1', 'true', 'on'].includes(attr(style, 'default') ?? '')), 'styleId')
  return {
    paragraph: marked('paragraph'),
    table: marked('table'),
    hidden: isOn(first(first(first(first(all, 'docDefaults'), 'rPrDefault'), 'rPr'), 'vanish')),
  }
}

/** Whether an element, or something in it, is as `matches` says. */
const some = (element: XmlElement, matches: (node: XmlElement) => boolean): boolean => {
  const rest = [element]
  while (rest.length) {
    const next = rest.pop()!
    if (matches(next)) return true
    for (const inner of elements(next)) rest.push(inner)
  }
  return false
}

/** A picture, shape or object that the file keeps and does not show. */
const isUnseen = (element: XmlElement): boolean => some(element, (node) =>
  (['docPr', 'cNvPr'].includes(local(node.name)) && ['1', 'true', 'on'].includes(attr(node, 'hidden') ?? ''))
  || /visibility\s*:\s*hidden/i.test(attr(node, 'style') ?? ''))

const symbolOf = (node: XmlElement): string | undefined =>
  SYMBOLS[`${(attr(node, 'font') ?? '').toLowerCase()}:${(attr(node, 'char') ?? '').toLowerCase().replace(/^f0/, '')}`]

/** A style and those that it is based on, the closest first. */
const chainOf = (styles: ReadonlyMap<string, Style>, id: string | undefined): Style[] => {
  const chain: Style[] = []
  const seen = new Set<string>()
  for (let next = id; next !== undefined && !seen.has(next) && chain.length < MAX_STYLE_STEPS;) {
    seen.add(next)
    const style = styles.get(next)
    if (!style) break
    chain.push(style)
    next = style.basedOn
  }
  return chain
}

interface Level {
  readonly format: string
  readonly text: string
  readonly start: number
  /** The number or mark is not shown. */
  readonly hidden: boolean
}

interface AbstractList {
  readonly levels: ReadonlyMap<number, Level>
  readonly linkedStyle?: string
}

interface NumberedList {
  readonly abstract: string
  readonly starts: ReadonlyMap<number, number>
}

interface Numbering {
  /** The list of a paragraph, its levels and where its counting stands. Null: it has no such list. */
  next(numId: string, ilvl: number): { level: Level; number: number; label: string; key: string } | null
}

const letters = (number: number): string => {
  const letter = String.fromCharCode(97 + ((number - 1) % 26))
  return letter.repeat(Math.min(8, Math.floor((number - 1) / 26) + 1))
}

const ROMAN: ReadonlyArray<readonly [number, string]> = [
  [1000, 'm'], [900, 'cm'], [500, 'd'], [400, 'cd'], [100, 'c'], [90, 'xc'], [50, 'l'], [40, 'xl'], [10, 'x'], [9, 'ix'], [5, 'v'], [4, 'iv'], [1, 'i'],
]

const roman = (number: number): string => {
  let rest = Math.min(number, 3999)
  let written = ''
  for (const [worth, mark] of ROMAN) {
    while (rest >= worth) {
      written += mark
      rest -= worth
    }
  }
  return written
}

const formatted = (format: string, number: number): string => {
  if (number < 1) return String(number)
  if (format === 'lowerLetter') return letters(number)
  if (format === 'upperLetter') return letters(number).toUpperCase()
  if (format === 'lowerRoman') return roman(number)
  if (format === 'upperRoman') return roman(number).toUpperCase()
  return String(number)
}

const numberingOf = (root: XmlElement | null, styles: ReadonlyMap<string, Style>): Numbering => {
  const numbering = first(root ?? undefined, 'numbering')
  const abstracts = new Map<string, AbstractList>()
  for (const list of elements(numbering, 'abstractNum')) {
    const levels = new Map<number, Level>()
    for (const level of elements(list, 'lvl')) {
      levels.set(numberOf(attr(level, 'ilvl')) ?? 0, {
        format: value(level, 'numFmt') ?? 'decimal',
        text: value(level, 'lvlText') ?? '',
        start: numberOf(value(level, 'start')) ?? 1,
        hidden: isOn(first(first(level, 'rPr'), 'vanish')),
      })
    }
    abstracts.set(attr(list, 'abstractNumId') ?? '', { levels, linkedStyle: value(list, 'numStyleLink') })
  }
  const lists = new Map<string, NumberedList>()
  for (const list of elements(numbering, 'num')) {
    const starts = new Map<number, number>()
    for (const override of elements(list, 'lvlOverride')) {
      const start = numberOf(value(override, 'startOverride'))
      if (start !== undefined) starts.set(numberOf(attr(override, 'ilvl')) ?? 0, start)
    }
    lists.set(attr(list, 'numId') ?? '', { abstract: value(list, 'abstractNumId') ?? '', starts })
  }
  /** A list style points at the list that has the levels. */
  const resolve = (abstract: string): string => {
    const linked = abstracts.get(abstract)?.linkedStyle
    const numId = linked === undefined ? undefined : styles.get(linked)?.numId
    return (numId === undefined ? undefined : lists.get(numId)?.abstract) ?? abstract
  }

  const counters = new Map<string, number[]>()
  const restarted = new Set<string>()
  return {
    next(numId, ilvl) {
      const list = lists.get(numId)
      if (!list) return null
      const abstract = resolve(list.abstract)
      const levels = abstracts.get(abstract)?.levels
      const level = levels?.get(ilvl)
      if (!levels || !level) return null
      const counts = counters.get(abstract) ?? []
      counters.set(abstract, counts)
      const override = list.starts.get(ilvl)
      if (override !== undefined && !restarted.has(`${numId}:${ilvl}`)) {
        restarted.add(`${numId}:${ilvl}`)
        counts[ilvl] = override - 1
      }
      counts[ilvl] = (counts[ilvl] ?? level.start - 1) + 1
      counts.length = ilvl + 1
      const label = level.text.replace(/%([1-9])/g, (_match, digit: string) => {
        const at = Number(digit) - 1
        const other = levels.get(at)
        return other ? formatted(other.format, counts[at] ?? other.start) : ''
      })
      return { level, number: counts[ilvl]!, label, key: `${numId}` }
    },
  }
}

interface Field {
  instruction: string
  /** After `separate`: what follows is what the field showed last. */
  showing: boolean
  kind: string
  link: string | null
  /** The state of a check box of a form. */
  box: boolean | null
}

interface Paragraph {
  readonly pieces: Piece[]
  readonly problems: Array<readonly [severity: 'info' | 'lossy' | 'unsupported', code: string, message: string]>
  /** What stood in boxes beside the line. */
  readonly boxes: XmlElement[]
  readonly comments: string[]
  /** What its text is where a run says nothing of its own. */
  readonly hidden: boolean
}

interface Story {
  readonly relationships: Relationships
  readonly fields: Field[]
  /** Comments whose words are being gathered. */
  readonly quoting: Set<string>
}

interface Wanted {
  readonly key: string
  readonly part: string
  readonly filename: string
}

export const readDocx = async (bytes: Uint8Array, settings: ReadSettings): Promise<DocumentModel> => {
  const archive = await openArchive(
    { size: bytes.byteLength, read: async (offset, length) => bytes.subarray(offset, offset + length) },
    { files: MAX_PARTS, expandedBytes: 512 * MIB, expansionRatio: 250 },
  )
  const sizes = new Map(archive.entries.map(({ name, size }) => [name, size]))
  const packageRelationships = await relationshipsOf(archive, '')
  const main = [...packageRelationships.values()].find(({ type }) => type === 'officeDocument')?.target ?? 'word/document.xml'
  const documentRoot = await readPart(archive, main)
  const body = first(first(documentRoot ?? undefined, 'document'), 'body')
  if (!body) throw new DocumentError('not-a-document', 'The file is not a Word document.')

  const relationships = await relationshipsOf(archive, main)
  const partOf = (type: string): string | undefined =>
    [...relationships.values()].find((relationship) => relationship.type === type && !relationship.external)?.target
  const read = async (type: string): Promise<XmlElement | null> => {
    const part = partOf(type)
    return part ? await readPart(archive, part) : null
  }
  const stylesRoot = await read('styles')
  const styles = stylesOf(stylesRoot)
  const defaults = defaultsOf(stylesRoot)
  const numbering = numberingOf(await read('numbering'), styles)

  const issues = createIssues()
  const wanted = new Map<string, Wanted>()
  /** Words of each commented range, and the entry where it begins. */
  const quotes = new Map<string, string>()
  const commentAt = new Map<string, number>()
  const notes: Array<{ part: 'footnotes' | 'endnotes'; id: string }> = []
  const noteNumbers = new Map<string, number>()
  let heading = ''
  let paragraphs = 0
  let trackedChanges = false
  let hiddenText = false
  let programs = archive.entries.some(({ name }) => /(^|\/)vbaProject\.bin$/i.test(name))

  // ----- what somebody reading the file does not see -----

  const hiddenBy = (id: string | undefined): boolean | undefined => chainOf(styles, id).find((style) => style.hidden !== undefined)?.hidden
  /** What the style of the table says that is being read. */
  let tableHidden: boolean | undefined
  const tableStyleHidden = (table: XmlElement): boolean | undefined => hiddenBy(value(first(table, 'tblPr'), 'tblStyle') ?? defaults.table)
  const paragraphHidden = (paragraph: XmlElement): boolean =>
    hiddenBy(value(first(paragraph, 'pPr'), 'pStyle') ?? defaults.paragraph) ?? tableHidden ?? defaults.hidden
  /** A run has its own say, then its style, then what is around it. A run of an equation has two sets of properties. */
  const runHidden = (run: XmlElement, around: boolean): boolean => {
    const properties = elements(run, 'rPr')
    const direct = properties.map((each) => first(each, 'vanish')).find((vanish) => vanish !== undefined)
    if (direct) return isOn(direct)
    return hiddenBy(properties.map((each) => value(each, 'rStyle')).find((id) => id !== undefined)) ?? around
  }

  /**
   * Calls `take` for what somebody reading the file sees below an element:
   * nothing hidden, and nothing that tracked changes took out. Where it answers
   * true, what is inside is left to it.
   */
  const visit = (element: XmlElement, hidden: boolean, take: (node: XmlElement, name: string) => boolean | void): void => {
    for (const node of elements(element)) {
      const name = local(node.name)
      // The copy for old programs says the same again.
      if (name === 'Fallback' || name === 'rPr' || name === 'pPr') continue
      if (name === 'del' || name === 'moveFrom') trackedChanges = true
      else if (name === 'tr' && isOn(first(first(node, 'trPr'), 'hidden'))) hiddenText = true
      else if ((name === 'drawing' || name === 'pict' || name === 'object') && isUnseen(node)) hiddenText = true
      else if (name === 'r' && runHidden(node, hidden)) {
        hiddenText ||= some(node, (inner) => ['t', 'sym', 'textpath', 'drawing', 'pict', 'object'].includes(local(inner.name)))
      } else {
        if (name === 'ins' || name === 'moveTo') trackedChanges = true
        const outer = tableHidden
        if (name === 'tbl') tableHidden = tableStyleHidden(node)
        if (!take(node, name)) visit(node, name === 'p' ? paragraphHidden(node) : hidden, take)
        tableHidden = outer
      }
    }
  }

  /** The words below an element that somebody reading the file sees. */
  const wordsSeen = (element: XmlElement, hidden: boolean): string => {
    const parts: string[] = []
    visit(element, hidden, (node, name) => {
      if (name === 't') parts.push(textOf(node))
      else if (name === 'tab') parts.push(' ')
      else if (name === 'noBreakHyphen') parts.push('-')
      else if (name === 'sym') parts.push(symbolOf(node) ?? '')
      else if (name === 'br' || name === 'cr') parts.push('\n')
    })
    return parts.join('')
  }

  const placeOf = (words: string): string => {
    const quoted = words.trim() ? `“${shorten(words, 40)}”` : `¶ ${paragraphs}`
    return heading ? `${shorten(heading, 40)} › ${quoted}` : quoted
  }

  const addText = (story: Story, paragraph: Paragraph, words: string, format: Format, link: string | null): void => {
    if (!words) return
    paragraph.pieces.push({ kind: 'text', text: words, format, link })
    for (const id of story.quoting) {
      const quote = quotes.get(id) ?? ''
      if (quote.length < MAX_QUOTE) quotes.set(id, quote + words)
    }
  }

  const fileFor = (part: string, filename: string, problem: (code: string, message: string) => void): string | null => {
    const known = wanted.get(part)
    if (known) return settings.fileAddress(known.key)
    const size = sizes.get(part)
    if (size === undefined) {
      problem('picture-missing', 'A picture or file that the document names is not in it.')
      return null
    }
    if (size > settings.assetBytes) {
      problem('file-too-large', `A picture or file in the document is larger than the wiki takes and is left out: ${filename}`)
      return null
    }
    const total = [...wanted.values()].reduce((sum, file) => sum + (sizes.get(file.part) ?? 0), size)
    if (wanted.size >= MAX_FILES || total > MAX_FILE_BYTES) {
      problem('files-capped', 'The document has more pictures and files than one page can take. The rest are left out.')
      return null
    }
    const key = part.replace(/^word\//, '')
    wanted.set(part, { key, part, filename })
    return settings.fileAddress(key)
  }

  const picture = (story: Story, paragraph: Paragraph, id: string | undefined, alt: string, link: string | null): void => {
    const relationship = id === undefined ? undefined : story.relationships.get(id)
    const problem = (code: string, message: string): void => void paragraph.problems.push(['unsupported', code, message])
    if (!relationship) return
    if (relationship.external) {
      const url = safeUrl(relationship.target)
      paragraph.problems.push(['unsupported', 'external-image', 'A picture that the document only links to is not fetched.'])
      if (url) paragraph.pieces.push({ kind: 'inline', inline: { t: 'link', href: url, c: [{ t: 'text', v: alt || 'picture' }] }, link: null })
      return
    }
    const filename = posix.basename(relationship.target)
    if (!IMAGE_NAME.test(filename)) {
      problem('image-format', 'A picture in a format that browsers cannot show, such as EMF, WMF or TIFF, is left out.')
      return
    }
    const address = fileFor(relationship.target, filename, problem)
    if (address) paragraph.pieces.push({ kind: 'inline', inline: { t: 'image', src: address, alt }, link })
  }

  const textBox = (paragraph: Paragraph, content: XmlElement): void => {
    paragraph.boxes.push(content)
    paragraph.problems.push(['lossy', 'text-box', 'The text of a text box is put after the paragraph that it stood beside.'])
  }

  const drawing = (story: Story, paragraph: Paragraph, element: XmlElement, link: string | null): void => {
    const frame = descendants(element, (name) => name === 'docPr')[0]
    const alt = shorten(attr(frame, 'descr') || attr(frame, 'title') || '', 200)
    let shown = false
    for (const content of descendants(element, (name) => name === 'txbxContent')) {
      textBox(paragraph, content)
      shown = true
    }
    for (const blip of descendants(element, (name) => name === 'blip' || name === 'imagedata')) {
      picture(story, paragraph, attr(blip, 'embed') ?? attr(blip, 'link') ?? attr(blip, 'id'), alt, link)
      shown = true
    }
    for (const data of descendants(element, (name) => name === 'graphicData')) {
      const uri = attr(data, 'uri') ?? ''
      if (uri.endsWith('/chart') || uri.includes('chartex')) {
        paragraph.problems.push(['unsupported', 'chart', 'A chart is left out. Save it as a picture in the document to bring it.'])
        shown = true
      } else if (uri.endsWith('/diagram')) {
        paragraph.problems.push(['unsupported', 'smartart', 'A SmartArt diagram is left out. Save it as a picture in the document to bring it.'])
        shown = true
      }
    }
    for (const path of descendants(element, (name) => name === 'textpath')) {
      paragraph.problems.push(['unsupported', 'watermark', `A watermark is left out: ${shorten(attr(path, 'string') ?? '', 40)}`])
      shown = true
    }
    // A horizontal line is drawn as a shape, too.
    if (!shown && !descendants(element, (name) => name === 'rect').some((rect) => attr(rect, 'hr') === 't')) {
      paragraph.problems.push(['unsupported', 'shape', 'A drawn shape is left out.'])
    }
  }

  const embedded = (story: Story, paragraph: Paragraph, element: XmlElement): void => {
    const object = descendants(element, (name) => name === 'OLEObject')[0]
    const relationship = story.relationships.get(attr(object, 'id') ?? '')
    const problem = (code: string, message: string): void => void paragraph.problems.push(['unsupported', code, message])
    if (relationship && !relationship.external && relationship.type === 'package' && PACKAGE_NAME.test(relationship.target)) {
      const filename = posix.basename(relationship.target)
      const address = fileFor(relationship.target, filename, problem)
      if (address) paragraph.pieces.push({ kind: 'inline', inline: { t: 'link', href: address, c: [{ t: 'text', v: filename }] }, link: null })
      return
    }
    programs = true
    problem('embedded-object', 'An embedded object of another program is left out. It is never run.')
  }

  const formatOf = (properties: XmlElement | undefined, link: string | null, paragraph: Paragraph): Format => {
    const style = chainOf(styles, value(properties, 'rStyle'))[0]?.name.toLowerCase() ?? ''
    const fonts = first(properties, 'rFonts')
    const lost: string[] = []
    if (!link) {
      const colour = value(properties, 'color')
      if (colour && !['auto', '000000'].includes(colour.toLowerCase())) lost.push('colour')
      if (value(properties, 'highlight') && value(properties, 'highlight') !== 'none') lost.push('highlighting')
      if (first(properties, 'u') && isOn(first(properties, 'u'))) lost.push('underlining')
    }
    const position = value(properties, 'vertAlign')
    if (position === 'superscript' || position === 'subscript') lost.push(`${position}`)
    for (const what of lost) {
      paragraph.problems.push(['lossy', `${what}-dropped`, `Text keeps its words but loses its ${what}.`])
    }
    return {
      strong: isOn(first(properties, 'b')) || style === 'strong',
      em: isOn(first(properties, 'i')) || style === 'emphasis',
      strike: isOn(first(properties, 'strike')) || isOn(first(properties, 'dstrike')),
      code: /code|verbatim/.test(style) || MONOSPACE.test(attr(fonts, 'ascii') ?? ''),
    }
  }

  const isDropped = (fields: readonly Field[]): boolean => fields.some((field) => !field.showing || field.kind === 'TOC')
  const linkOf = (fields: readonly Field[]): string | null => fields.findLast((field) => field.link !== null)?.link ?? null

  /** A link to a web address, to another document of the import, or words alone. */
  const addressOf = (target: string, paragraph: Paragraph): string | null => {
    const url = safeUrl(target)
    if (url) return url
    const document = settings.documentAddress(target)
    if (document) return document
    paragraph.problems.push(['lossy', 'local-link', 'A link to a file or place outside the wiki is left as words.'])
    return null
  }

  const beginResult = (story: Story, paragraph: Paragraph, field: Field): void => {
    const [word = '', ...rest] = field.instruction.trim().split(/\s+/)
    field.showing = true
    field.kind = word.toUpperCase()
    const argument = /^"([^"]*)"|^(\S+)/.exec(rest.join(' '))
    const target = argument?.[1] ?? argument?.[2] ?? ''
    if (field.kind === 'HYPERLINK') {
      if (target && !target.startsWith('\\')) field.link = addressOf(target, paragraph)
      else paragraph.problems.push(['info', 'internal-link', 'Links to places inside the document are left as words.'])
    } else if (field.kind === 'DDE' || field.kind === 'DDEAUTO') {
      paragraph.problems.push(['unsupported', 'dde-field', 'A field that asks another program for data is not run. What it showed last is kept.'])
      programs = true
    } else if (field.kind === 'INCLUDEPICTURE' || field.kind === 'INCLUDETEXT') {
      paragraph.problems.push(['lossy', 'external-content', 'Content that the document takes from elsewhere is not fetched. What it showed last is kept.'])
    } else if (field.kind === 'TOC') {
      paragraph.problems.push(['info', 'toc-dropped', 'The table of contents is left out: the wiki shows its own.'])
    } else if (field.kind === 'FORMCHECKBOX' && field.box !== null && !isDropped(story.fields.slice(0, -1))) {
      addText(story, paragraph, field.box ? '☒' : '☐', {}, null)
    }
  }

  const fieldChar = (story: Story, paragraph: Paragraph, element: XmlElement): void => {
    const type = attr(element, 'fldCharType')
    if (type === 'begin') {
      if (story.fields.length >= MAX_OPEN_FIELDS) return
      const box = first(first(element, 'ffData'), 'checkBox')
      const state = first(box, 'checked') ?? first(box, 'default')
      story.fields.push({ instruction: '', showing: false, kind: '', link: null, box: box ? isOn(state) : null })
      return
    }
    const field = story.fields.at(-1)
    if (!field) return
    if (type === 'separate') beginResult(story, paragraph, field)
    else if (type === 'end') {
      // A field without a result is read only now.
      if (!field.showing) beginResult(story, paragraph, field)
      story.fields.pop()
    }
  }

  /** Comments whose mark in the text is hidden, which a reader of the file does not get to see either. */
  const hiddenComments = new Set<string>()
  const leftHidden = (paragraph: Paragraph): void => {
    hiddenText = true
    paragraph.problems.push(['lossy', 'hidden-text', 'Hidden text is not imported.'])
  }

  const run = (story: Story, paragraph: Paragraph, element: XmlElement, link: string | null): void => {
    const properties = first(element, 'rPr')
    const hidden = runHidden(element, paragraph.hidden)
    let format: Format | undefined
    const add = (words: string): void => {
      if (!words || isDropped(story.fields)) return
      if (hidden) {
        leftHidden(paragraph)
        return
      }
      const address = linkOf(story.fields) ?? link
      format ??= formatOf(properties, address, paragraph)
      addText(story, paragraph, words, format, address)
    }
    const content = (node: XmlElement): void => {
      const name = local(node.name)
      if (name === 'fldChar') fieldChar(story, paragraph, node)
      else if (name === 'instrText') {
        const field = story.fields.at(-1)
        if (field && !field.showing && field.instruction.length < 4_000) field.instruction += textOf(node)
      } else if (name === 't') add(textOf(node))
      else if (name === 'tab') add(' ')
      else if (name === 'noBreakHyphen') add('-')
      else if (name === 'sym') {
        const symbol = symbolOf(node)
        if (symbol) add(symbol)
        else paragraph.problems.push(['lossy', 'symbol-lost', 'A character of a symbol font is left out.'])
      } else if (isDropped(story.fields) || hidden) {
        if (!hidden) return
        if (name === 'commentReference') hiddenComments.add(attr(node, 'id') ?? '')
        if (['drawing', 'pict', 'object', 'footnoteReference', 'endnoteReference', 'commentReference'].includes(name)) leftHidden(paragraph)
      } else if ((name === 'drawing' || name === 'pict' || name === 'object') && isUnseen(node)) {
        leftHidden(paragraph)
      } else if (name === 'br' || name === 'cr') {
        const type = attr(node, 'type')
        if (type !== 'page' && type !== 'column') paragraph.pieces.push({ kind: 'inline', inline: { t: 'break' }, link })
      } else if (name === 'drawing' || name === 'pict') drawing(story, paragraph, node, linkOf(story.fields) ?? link)
      // Ink, drawn by hand.
      else if (name === 'contentPart') paragraph.problems.push(['unsupported', 'shape', 'A drawn shape is left out.'])
      else if (name === 'object') embedded(story, paragraph, node)
      else if (name === 'footnoteReference' || name === 'endnoteReference') {
        const part = name === 'footnoteReference' ? 'footnotes' : 'endnotes'
        const id = attr(node, 'id') ?? ''
        let number = noteNumbers.get(`${part}:${id}`)
        if (number === undefined) {
          number = notes.push({ part, id })
          noteNumbers.set(`${part}:${id}`, number)
        }
        paragraph.pieces.push({ kind: 'inline', inline: { t: 'note', n: number }, link: null })
      } else if (name === 'commentReference') paragraph.comments.push(attr(node, 'id') ?? '')
      else if (name === 'ruby') {
        const base = wordsSeen(first(node, 'rubyBase') ?? node, hidden)
        const above = first(node, 'rt')
        const reading = above ? wordsSeen(above, hidden) : ''
        add(reading ? `${base}（${reading}）` : base)
        paragraph.problems.push(['lossy', 'ruby', 'Readings above characters are written after them in brackets.'])
      } else if (name === 'AlternateContent') for (const inner of chosen(node)) for (const next of elements(inner)) content(next)
    }
    for (const node of elements(element)) content(node)
  }

  const inline = (story: Story, paragraph: Paragraph, nodes: readonly XmlElement[], link: string | null): void => {
    for (const node of nodes) {
      const name = local(node.name)
      if (name === 'r') run(story, paragraph, node, link)
      else if (name === 'hyperlink') {
        const relationship = story.relationships.get(attr(node, 'id') ?? '')
        let address = link
        if (relationship?.external) address = addressOf(relationship.target, paragraph)
        else if (attr(node, 'anchor') !== undefined) {
          paragraph.problems.push(['info', 'internal-link', 'Links to places inside the document are left as words.'])
        }
        inline(story, paragraph, elements(node), address)
      } else if (name === 'del' || name === 'moveFrom') trackedChanges = true
      else if (name === 'ins' || name === 'moveTo') {
        trackedChanges = true
        inline(story, paragraph, elements(node), link)
      } else if (name === 'fldSimple') {
        const field: Field = { instruction: attr(node, 'instr') ?? '', showing: false, kind: '', link: null, box: null }
        story.fields.push(field)
        beginResult(story, paragraph, field)
        inline(story, paragraph, elements(node), link)
        story.fields.splice(story.fields.lastIndexOf(field), 1)
      } else if (name === 'oMath' || name === 'oMathPara') {
        const formula = wordsSeen(node, paragraph.hidden)
        if (formula && !isDropped(story.fields)) {
          addText(story, paragraph, formula, {}, link)
          paragraph.problems.push(['lossy', 'equation-flattened', 'An equation is written as plain characters. Check it against the original.'])
        }
      } else if (name === 'commentRangeStart') {
        const id = attr(node, 'id') ?? ''
        story.quoting.add(id)
        paragraph.comments.push(id)
      } else if (name === 'commentRangeEnd') story.quoting.delete(attr(node, 'id') ?? '')
      else if (name === 'sdt') inline(story, paragraph, elements(first(node, 'sdtContent')), link)
      else if (name === 'AlternateContent') for (const inner of chosen(node)) inline(story, paragraph, elements(inner), link)
      else if (name !== 'pPr' && name !== 'rPr') inline(story, paragraph, elements(node), link)
    }
  }

  const headingLevel = (properties: XmlElement | undefined, chain: readonly Style[]): number | 'title' | null => {
    const own = numberOf(value(properties, 'outlineLvl'))
    if (own !== undefined && own >= 0 && own <= 8) return own + 1
    for (const style of chain) {
      const named = /^heading\s*([1-9])$/i.exec(style.name)?.[1]
      if (named) return Number(named)
      if (style.name.toLowerCase() === 'title') return 'title'
      if (style.outline !== undefined && style.outline >= 0 && style.outline <= 8) return style.outline + 1
    }
    return null
  }

  /** Entries, and for the first paragraph of each, whether it is the title of the document. */
  const titles = new Set<Entry>()

  const paragraphEntries = (story: Story, element: XmlElement, out: Entry[]): void => {
    paragraphs += 1
    const properties = first(element, 'pPr')
    const chain = chainOf(styles, value(properties, 'pStyle'))
    const paragraph: Paragraph = { pieces: [], problems: [], boxes: [], comments: [], hidden: paragraphHidden(element) }
    // A comment that began in an earlier paragraph goes on here.
    for (const id of story.quoting) {
      const quote = quotes.get(id)
      if (quote && quote.length < MAX_QUOTE) quotes.set(id, `${quote} `)
    }
    inline(story, paragraph, elements(element), null)
    for (const id of paragraph.comments) if (!commentAt.has(id)) commentAt.set(id, out.length)

    let inlines = inlinesFrom(paragraph.pieces)
    const words = plainText(inlines)
    const hasContent = words.trim() !== '' || paragraph.pieces.some((piece) => piece.kind === 'inline' && piece.inline.t !== 'break')
    const numbered = first(properties, 'numPr')
    const numId = value(numbered, 'numId') ?? chain.find((style) => style.numId !== undefined)?.numId
    const ilvl = numberOf(value(numbered, 'ilvl')) ?? chain.find((style) => style.ilvl !== undefined)?.ilvl ?? 0
    const counted = hasContent && numId !== undefined && numId !== '0' ? numbering.next(numId, ilvl) : null
    const level = headingLevel(properties, chain)
    const styleName = chain[0]?.name ?? ''
    // Before this paragraph becomes the heading that later places are named by.
    const place = placeOf(words)

    if (hasContent) {
      if (level !== null && words.trim()) {
        // A heading is bold by itself.
        inlines = inlinesFrom(paragraph.pieces.map((piece) => piece.kind === 'text' ? { ...piece, format: { ...piece.format, strong: false } } : piece))
        // A number that is not shown may hold words of its own.
        if (counted?.level.hidden && /\p{L}/u.test(counted.level.text.replace(/%\d/g, ''))) leftHidden(paragraph)
        const label = counted && !counted.level.hidden && counted.level.format !== 'bullet' && counted.level.format !== 'none' ? counted.label.trim() : ''
        if (label) inlines = [{ t: 'text', v: `${label} ` }, ...inlines]
        const entry: Entry = { kind: 'heading', level: level === 'title' ? 1 : Math.min(level, 6), inlines }
        if (level === 'title') titles.add(entry)
        heading = words.trim()
        out.push(entry)
      } else if (counted && counted.level.format !== 'none') {
        const bullet = counted.level.format === 'bullet'
        const box = TASK.exec(words) ?? (bullet ? TASK.exec(counted.level.text) : null)
        out.push({
          kind: 'item', depth: ilvl, ordered: !bullet, number: counted.number, list: counted.key,
          ...(box ? { done: '☑☒'.includes(box[1]!), inlines: withoutBox(inlines) } : { inlines }),
        })
      } else if (QUOTE_STYLE.test(styleName)) out.push({ kind: 'quote', inlines })
      else if (CODE_STYLE.test(styleName)) out.push({ kind: 'code', text: paragraph.pieces.map((piece) => piece.kind === 'text' ? piece.text : piece.inline.t === 'break' ? '\n' : '').join('') })
      else {
        const box = TASK.exec(words)
        out.push(box
          ? { kind: 'item', depth: 0, ordered: false, number: 1, list: 'tasks', done: '☑☒'.includes(box[1]!), inlines: withoutBox(inlines) }
          : { kind: 'text', inlines })
      }
    } else if (CODE_STYLE.test(styleName) && out.at(-1)?.kind === 'code') out.push({ kind: 'code', text: '' })
    for (const [severity, code, message] of paragraph.problems) issues.add(severity, code, message, place)
    for (const box of paragraph.boxes) blockEntries(story, elements(box), out)
  }

  const withoutBox = (inlines: readonly Inline[]): Inline[] => {
    let done = false
    const strip = (parts: readonly Inline[]): Inline[] => parts.map((part): Inline => {
      if (done) return part
      if (part.t === 'text') {
        if (!part.v.trim()) return part
        done = true
        return { t: 'text', v: part.v.replace(TASK, '') }
      }
      if (part.t === 'mark' || part.t === 'link') return { ...part, c: strip(part.c) }
      return part
    })
    return strip(inlines)
  }

  const table = (story: Story, element: XmlElement): Block => {
    const look = first(first(element, 'tblPr'), 'tblLook')
    const firstRowIsHeader = attr(look, 'firstRow') === '1' || (attr(look, 'firstRow') === undefined && (Number.parseInt(attr(look, 'val') ?? '0', 16) & 0x20) !== 0)
    const rowsOf = (node: XmlElement): XmlElement[] => elements(node).flatMap((inner) => {
      const name = local(inner.name)
      if (name === 'tr') return [inner]
      if (name === 'sdt') return rowsOf(first(inner, 'sdtContent') ?? inner)
      return name === 'ins' || name === 'customXml' || name === 'sdtContent' ? rowsOf(inner) : []
    })
    const cellsOf = (node: XmlElement): XmlElement[] => elements(node).flatMap((inner) => {
      const name = local(inner.name)
      if (name === 'tc') return [inner]
      if (name === 'sdt') return cellsOf(first(inner, 'sdtContent') ?? inner)
      return name === 'ins' || name === 'customXml' || name === 'sdtContent' ? cellsOf(inner) : []
    })
    type Open = { -readonly [K in keyof Cell]: Cell[K] }
    const rows: Open[][] = []
    /** The cell that each column of the grid is merged into. */
    const merged = new Map<number, Open>()
    const outer = tableHidden
    tableHidden = tableStyleHidden(element)
    for (const row of rowsOf(element)) {
      const properties = first(row, 'trPr')
      if (first(properties, 'del')) {
        trackedChanges = true
        continue
      }
      if (isOn(first(properties, 'hidden'))) {
        hiddenText = true
        continue
      }
      const header = isOn(first(properties, 'tblHeader')) || (firstRowIsHeader && rows.length === 0)
      const cells: Open[] = []
      let column = Math.max(0, Math.min(numberOf(value(properties, 'gridBefore')) ?? 0, 100))
      if (column) cells.push({ header, colspan: column, rowspan: 1, blocks: [] })
      for (const cell of cellsOf(row)) {
        const settings = first(cell, 'tcPr')
        const width = Math.max(1, Math.min(numberOf(value(settings, 'gridSpan')) ?? 1, 100))
        const merge = first(settings, 'vMerge')
        const above = merged.get(column)
        if (merge && (attr(merge, 'val') ?? 'continue') === 'continue' && above) {
          above.rowspan += 1
          column += width
          continue
        }
        const entries: Entry[] = []
        blockEntries(story, elements(cell), entries)
        const fill = attr(first(settings, 'shd'), 'fill')
        const colour = fill && !['auto', 'ffffff'].includes(fill.toLowerCase()) ? colourOf(`#${fill}`) : null
        const written: Open = { header, colspan: width, rowspan: 1, blocks: blocksFrom(entries), ...(colour ? { color: colour } : {}) }
        if (merge) merged.set(column, written)
        else merged.delete(column)
        cells.push(written)
        column += width
      }
      rows.push(cells)
    }
    tableHidden = outer
    // Not every program says that the first row is the heading. One that is all in bold is.
    const top = rows[0]
    if (rows.length > 1 && top && !top.some((cell) => cell.header) && isAllBold(top)) for (const cell of top) cell.header = true
    return { t: 'table', rows }
  }

  const blockEntries = (story: Story, nodes: readonly XmlElement[], out: Entry[]): void => {
    for (const node of nodes) {
      const name = local(node.name)
      if (name === 'p') paragraphEntries(story, node, out)
      else if (name === 'tbl') {
        const block = table(story, node)
        if (block.t === 'table' && block.rows.length) out.push({ kind: 'block', block })
      } else if (name === 'sdt') {
        const gallery = value(first(first(node, 'sdtPr'), 'docPartObj'), 'docPartGallery')
        if (gallery?.toLowerCase() === 'table of contents') {
          issues.add('info', 'toc-dropped', 'The table of contents is left out: the wiki shows its own.')
        } else blockEntries(story, elements(first(node, 'sdtContent')), out)
      } else if (name === 'del' || name === 'moveFrom') trackedChanges = true
      else if (name === 'ins' || name === 'moveTo') {
        trackedChanges = true
        blockEntries(story, elements(node), out)
      } else if (name === 'altChunk') {
        issues.add('unsupported', 'alt-chunk', 'Content in another format inside the document, such as a web page, is left out.', placeOf(''))
        programs = true
      } else if (name === 'AlternateContent') for (const inner of chosen(node)) blockEntries(story, elements(inner), out)
      else if (name === 'commentRangeStart') {
        const id = attr(node, 'id') ?? ''
        story.quoting.add(id)
        if (!commentAt.has(id)) commentAt.set(id, out.length)
      } else if (name === 'commentRangeEnd') story.quoting.delete(attr(node, 'id') ?? '')
      else if (name !== 'sectPr' && name !== 'tcPr') blockEntries(story, elements(node), out)
    }
  }

  const story = (part: Relationships): Story => ({ relationships: part, fields: [], quoting: new Set() })
  const entries: Entry[] = []
  blockEntries(story(relationships), elements(body), entries)

  // ----- footnotes and endnotes -----

  const noteBlocks = new Map<number, Block[]>()
  const noteParts = new Map<string, { byId: Map<string, XmlElement>; relationships: Relationships }>()
  // A note may hold the mark of another one, which is then added to the list while it is read.
  for (let at = 0; at < notes.length; at += 1) {
    const { part, id } = notes[at]!
    let known = noteParts.get(part)
    if (!known) {
      const path = partOf(part)
      const root = path ? await readPart(archive, path) : null
      const list = elements(first(root ?? undefined, part), part === 'footnotes' ? 'footnote' : 'endnote')
      known = {
        byId: new Map(list.map((note) => [attr(note, 'id') ?? '', note])),
        relationships: path ? await relationshipsOf(archive, path) : new Map(),
      }
      noteParts.set(part, known)
    }
    const note = known.byId.get(id)
    const written: Entry[] = []
    heading = ''
    if (note) blockEntries(story(known.relationships), elements(note), written)
    noteBlocks.set(at + 1, blocksFrom(written))
  }

  // ----- comments -----

  const comments: DocumentComment[] = []
  const commentRoot = await read('comments')
  const written = elements(first(commentRoot ?? undefined, 'comments'), 'comment')
  if (written.length > MAX_COMMENTS) {
    issues.add('lossy', 'comments-capped', `Only the first ${MAX_COMMENTS} comments are imported.`)
  }
  const extended = elements(first(await read('commentsExtended') ?? undefined, 'commentsEx'), 'commentEx')
  const extensions = new Map(extended.map((entry) => [attr(entry, 'paraId') ?? '', entry]))
  const byParagraph = new Map<string, string>()
  /** Keys that are taken: two comments of a file may claim one number. */
  const keys = new Set<string>()
  for (const comment of written.slice(0, MAX_COMMENTS)) {
    const id = attr(comment, 'id') ?? ''
    if (hiddenComments.has(id)) continue
    let key = id
    for (let number = 2; keys.has(key); number += 1) key = `${id}+${number}`
    keys.add(key)
    const lines = descendants(comment, (name) => name === 'p')
    // Only Word names the paragraphs of its comments, which is how it tells what answers what.
    const paraId = attr(lines.at(-1), 'paraId')
    if (paraId !== undefined) byParagraph.set(paraId, key)
    const extension = paraId === undefined ? undefined : extensions.get(paraId)
    const parentPara = attr(extension, 'paraIdParent')
    const parent = parentPara === undefined ? undefined : byParagraph.get(parentPara)
    const words = lines.map((line) => wordsSeen(line, paragraphHidden(line))).join('\n').trim()
    if (!words) continue
    const quote = (quotes.get(id) ?? '').replace(/\s+/g, ' ').trim().slice(0, MAX_QUOTE)
    const anchor: CommentAnchor | undefined = quote
      ? { blockId: '', kind: 'paragraph', quote, exact: quote, prefix: '', suffix: '', blockText: quote, position: 0, lost: false }
      : undefined
    const author = (attr(comment, 'author') ?? '').trim()
    const date = attr(comment, 'date')
    const value: SourceComment = {
      key,
      ...(parent !== undefined && parent !== key ? { parentKey: parent } : {}),
      ...(author ? { author: { key: '', name: author } } : {}),
      ...(date ? { createdAt: date } : {}),
      ...(attr(extension, 'done') === '1' ? { resolved: true } : {}),
      body: commentLines(words.split('\n')),
      ...(anchor && parent === undefined ? { anchor, marked: true } : {}),
    }
    comments.push({ at: commentAt.get(id) ?? 0, comment: value })
  }

  // ----- what stands around the pages -----

  // A page of the wiki has no sheets to repeat them on, so each line is said once: of the headers above the
  // text, of the footers below it. A mark such as “confidential” must not get lost.
  const around: Record<'header' | 'footer', string[]> = { header: [], footer: [] }
  // Word keeps headers for a first page or for even pages that it does not show unless that is switched on.
  const sections = descendants(body, (name) => name === 'sectPr')
  const isFirstShown = sections.some((section) => isOn(first(section, 'titlePg')))
  const isEvenShown = isOn(first(first(await read('settings') ?? undefined, 'settings'), 'evenAndOddHeaders'))
  const shown = new Set(sections.flatMap((section) => elements(section))
    .filter((reference) => /^(header|footer)Reference$/.test(local(reference.name)))
    .filter((reference) => {
      const type = attr(reference, 'type') ?? 'default'
      return type === 'default' || (type === 'first' && isFirstShown) || (type === 'even' && isEvenShown)
    })
    .map((reference) => attr(reference, 'id')))
  for (const [id, relationship] of relationships) {
    if ((relationship.type !== 'header' && relationship.type !== 'footer') || relationship.external || !shown.has(id)) continue
    const root = await readPart(archive, relationship.target)
    if (!root) continue
    const lines = around[relationship.type]
    let inField = 0
    const paragraphsSeen: Array<readonly [paragraph: XmlElement, hidden: boolean]> = []
    visit(root, defaults.hidden, (node, name) => {
      if (name !== 'p') return false
      paragraphsSeen.push([node, paragraphHidden(node)])
      return true
    })
    for (const [paragraph, hidden] of paragraphsSeen) {
      const parts: string[] = []
      visit(paragraph, hidden, (node, name) => {
        if (name === 'fldChar') {
          const type = attr(node, 'fldCharType')
          if (type === 'begin') inField += 1
          else if (type === 'end') inField -= 1
        } else if (name === 'textpath') parts.push(attr(node, 'string') ?? '')
        else if (inField <= 0 && (name === 't' || name === 'tab')) parts.push(name === 'tab' ? ' ' : textOf(node))
      })
      const line = parts.join('').replace(/\s+/g, ' ').trim()
      // Page numbers alone say nothing.
      if (!line.replace(/[\d\s\-–—/|.]+|page|of/gi, '')) continue
      if (lines.length < MAX_AROUND && !lines.includes(line)) lines.push(shorten(line, 300))
    }
  }
  const [besides] = [...around.header, ...around.footer]
  if (besides) issues.add('info', 'header-footer', 'The text of headers and footers is at the top and the bottom of the page, once.', `“${shorten(besides, 60)}”`)

  // Also for what was hidden where no line of the page stands for it, such as a header or a row.
  if (hiddenText) issues.add('lossy', 'hidden-text', 'Hidden text is not imported.')
  if (trackedChanges) issues.add('lossy', 'tracked-changes', 'Tracked changes are imported as if they were accepted.')
  if (archive.entries.some(({ name }) => /(^|\/)vbaProject\.bin$/i.test(name))) {
    issues.add('unsupported', 'macros-dropped', 'The document holds macros. They are not imported and never run.')
  }

  const files: DocumentFile[] = []
  for (const { key, part, filename } of wanted.values()) {
    files.push({ key, filename, bytes: await archive.bytes(part, settings.assetBytes) })
  }

  // The title of the document: its title line, or else the only top heading that it begins with.
  const [start] = entries
  const tops = entries.filter((entry) => entry.kind === 'heading' && entry.level === 1)
  const isTitle = start?.kind === 'heading' && (titles.has(start) || (start.level === 1 && tops.length === 1))
  const title = isTitle ? plainText(start.inlines).trim() : null

  const withheld = [
    ...(programs ? ['macros or programs inside it'] : []),
    ...(hiddenText ? ['hidden text'] : []),
    ...(trackedChanges ? ['text that was deleted with tracked changes'] : []),
  ]
  return {
    title,
    entries: title ? entries.slice(1) : entries,
    header: around.header,
    footer: around.footer,
    notes: noteBlocks,
    comments: title ? comments.map(({ at, comment }) => ({ at: Math.max(0, at - 1), comment })) : comments,
    files,
    issues: issues.list(),
    withheld: withheld.length ? withheld.join(', ') : null,
  }
}
