/** Reads HTML, or the XHTML of Confluence, without a DOM: the server has none. */

export interface MarkupTag {
  readonly name: string
  /** What stands between the name and the end of the tag, as written. */
  readonly attributes: string
  readonly closing: boolean
  /** It has no content, so no closing tag follows. */
  readonly empty: boolean
  readonly start: number
}

export interface MarkupHandler {
  tag(tag: MarkupTag): void
  text(text: string): void
}

/**
 * A comment or a CDATA section that nobody ends goes to the end, and a tag does
 * not reach over the start of another one. Without that, a text of many openings
 * is read again from each of them.
 */
const MARKUP = /<!--[\s\S]*?(?:-->|$)|<!\[CDATA\[([\s\S]*?)(?:\]\]>|$)|<(\/?)([A-Za-z][\w:.-]*)((?:[^<>"']|"[^"]*"|'[^']*')*)>/g
const EMPTY_ELEMENTS = new Set(['area', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'source', 'track', 'wbr'])

const ENTITIES: Readonly<Record<string, string>> = {
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: '\u00a0',
  // Confluence stores these by name.
  ndash: '–', mdash: '—', hellip: '…', bull: '•', middot: '·', times: '×', rarr: '→', larr: '←',
  lsquo: '‘', rsquo: '’', ldquo: '“', rdquo: '”', laquo: '«', raquo: '»',
  copy: '©', reg: '®', trade: '™', deg: '°', euro: '€', pound: '£', yen: '¥', sect: '§',
  auml: 'ä', ouml: 'ö', uuml: 'ü', Auml: 'Ä', Ouml: 'Ö', Uuml: 'Ü', szlig: 'ß',
  agrave: 'à', aacute: 'á', acirc: 'â', atilde: 'ã', aring: 'å', aelig: 'æ', ccedil: 'ç',
  egrave: 'è', eacute: 'é', ecirc: 'ê', euml: 'ë', igrave: 'ì', iacute: 'í', icirc: 'î', iuml: 'ï',
  ntilde: 'ñ', ograve: 'ò', oacute: 'ó', ocirc: 'ô', otilde: 'õ', oslash: 'ø', ugrave: 'ù', uacute: 'ú', ucirc: 'û',
}

const codePoint = (value: number, entity: string): string =>
  value > 0 && value <= 0x10ffff ? String.fromCodePoint(value) : entity

export const decodeEntities = (text: string): string =>
  text.replace(/&(?:#(\d{1,7})|#[xX]([\da-fA-F]{1,6})|([A-Za-z]{2,8}));/g, (entity, decimal?: string, hex?: string, name?: string) => {
    if (decimal) return codePoint(Number.parseInt(decimal, 10), entity)
    if (hex) return codePoint(Number.parseInt(hex, 16), entity)
    return ENTITIES[name ?? ''] ?? entity
  })

export const readMarkup = (source: string, handler: MarkupHandler): void => {
  let read = 0
  const textUntil = (end: number): void => {
    if (end > read) handler.text(decodeEntities(source.slice(read, end)))
  }
  for (const match of source.matchAll(MARKUP)) {
    textUntil(match.index)
    read = match.index + match[0].length
    const [, verbatim, slash, rawName, attributes = ''] = match
    if (verbatim !== undefined) handler.text(verbatim)
    if (!rawName) continue
    const name = rawName.toLowerCase()
    handler.tag({
      name,
      attributes,
      closing: slash === '/',
      empty: EMPTY_ELEMENTS.has(name) || attributes.endsWith('/'),
      start: match.index,
    })
  }
  textUntil(source.length)
}

export const attributeOf = (attributes: string, name: string): string | null => {
  for (const [, key, double, single] of attributes.matchAll(/([^\s=/"']+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)) {
    if (key?.toLowerCase() === name) return decodeEntities(double ?? single ?? '')
  }
  return null
}

/** Elements that part the words before them from the words after them. */
const SEPARATORS = new Set([
  'address', 'article', 'aside', 'blockquote', 'br', 'dd', 'details', 'div', 'dl', 'dt', 'figure', 'footer',
  'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'header', 'hr', 'li', 'ol', 'p', 'pre', 'section', 'summary',
  'table', 'tbody', 'td', 'tfoot', 'th', 'thead', 'tr', 'ul',
])

export const separatesWords = (name: string): boolean => SEPARATORS.has(name)

/** Buttons and hints that a widget shows around its content. */
export const isInterfaceText = (name: string, className: string): boolean =>
  name === 'button' || /(?:^|\s)wiki-(?:media-note|media-kicker|event-kicker|code-copy)(?:\s|$)/.test(className)

export interface PlainText {
  /** Without space at the ends, and with one space for each run of it. */
  readonly text: string
  /** Where each character of `text` stands in the original; one more entry for the end. */
  readonly origins: readonly number[]
}

const SPACE = /\s/
const INVISIBLE = /[\u200b\u2060\ufeff]/

export const plainTextOf = (raw: string): PlainText => {
  let text = ''
  const origins: number[] = []
  let space = -1
  for (let index = 0; index < raw.length; index += 1) {
    if (INVISIBLE.test(raw[index]!)) continue
    if (SPACE.test(raw[index]!)) {
      if (space < 0) space = index
      continue
    }
    if (space >= 0 && text) {
      text += ' '
      origins.push(space)
    }
    space = -1
    text += raw[index]
    origins.push(index)
  }
  origins.push(origins.length ? origins.at(-1)! + 1 : 0)
  return { text, origins }
}
