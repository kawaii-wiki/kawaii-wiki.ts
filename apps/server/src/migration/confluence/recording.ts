/**
 * What a REST source answers while an import reads it, kept so that a test can
 * answer the same again. A recording of a real site goes through the sanitiser
 * first: every name and text of its owner is replaced, and only the words that
 * say what kind a thing is stay. No request header is ever kept.
 */
import { fileTypeFromBuffer } from 'file-type'
import { strToU8, zipSync } from 'fflate'
import type { WebhookFetcher } from '../../services/webhooks.ts'

export interface Exchange {
  /** Path and query below the site, or the whole address of another host. */
  readonly url: string
  readonly status: number
  readonly json?: unknown
  /** A file: its length and what kind of file its content is, if that can be told. What is in it is not kept. */
  readonly file?: { readonly length: number; readonly kind?: string }
  /** Where a redirect points, written as `url` is. */
  readonly location?: string
  readonly deprecated?: boolean
}

export interface Recorder {
  /** Passes reads on and keeps the answers. Anything that is not a read is refused before it is sent. */
  readonly fetcher: WebhookFetcher
  /** The last answer of each address. */
  readonly answers: () => ReadonlyArray<Answer>
  readonly reads: () => number
  readonly refused: () => number
}

export interface Answer {
  readonly address: string
  readonly status: number
  readonly headers: Headers
  /** The whole body of data; only the beginning of a file, which is enough to tell its kind. */
  readonly bytes: Uint8Array
  readonly length: number
}

/** Answers that mean "try again": the request is repeated, and that answer is the one to keep. */
const PASSING = new Set([408, 425, 429, 500, 502, 503, 504, 529])
const EMPTY_BODY = new Set([101, 204, 205, 304])
const HEAD_BYTES = 64 * 1024
const DOWNLOAD = /\/download(?:[/?]|$)/
/** `{` or `[` at the start. */
const isData = (bytes: Uint8Array): boolean => /^\s*[[{]/.test(new TextDecoder().decode(bytes.subarray(0, 64)))

export const createRecorder = (fetcher: WebhookFetcher): Recorder => {
  const kept = new Map<string, Answer>()
  let reads = 0
  let refused = 0
  return {
    answers: () => [...kept.values()],
    reads: () => reads,
    refused: () => refused,
    fetcher: async (address, init, target) => {
      if ((init.method ?? 'GET') !== 'GET' || (init.body !== undefined && init.body !== null)) {
        refused += 1
        throw new Error('A source of an import is only read')
      }
      const response = await fetcher(address, init, target)
      reads += 1
      const bytes = new Uint8Array(await response.arrayBuffer())
      const whole = !DOWNLOAD.test(address) && isData(bytes)
      if (!PASSING.has(response.status)) {
        kept.set(address, {
          address, status: response.status, headers: response.headers,
          bytes: whole ? bytes : bytes.slice(0, HEAD_BYTES), length: bytes.byteLength,
        })
      }
      return new Response(EMPTY_BODY.has(response.status) ? null : bytes, { status: response.status, headers: response.headers })
    },
  }
}

const OFFICE: Readonly<Record<string, string>> = { docx: 'word/document.xml', pptx: 'ppt/presentation.xml', xlsx: 'xl/workbook.xml' }
const ascii = (text: string): Uint8Array => Uint8Array.from(text, (letter) => letter.charCodeAt(0))
const SAMPLES: Readonly<Record<string, () => Uint8Array>> = {
  gif: () => ascii('GIF89a\x01\x00\x01\x00\x00\x00\x00;'),
  jpg: () => Uint8Array.of(0xff, 0xd8, 0xff, 0xe0),
  mp4: () => ascii('\x00\x00\x00\x18ftypisom\x00\x00\x02\x00isommp41'),
  pdf: () => ascii('%PDF-1.4\n'),
  png: () => Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64'),
  webp: () => ascii('RIFF\x1a\x00\x00\x00WEBPVP8L\x0d\x00\x00\x00\x2f\x00\x00\x00\x00'),
  zip: () => zipSync({ 'file.txt': strToU8('a') }, { level: 0 }),
}

/** A file of the same length and kind, with nothing of the one it stands for. Without a kind it is text. */
const standIn = ({ length, kind }: NonNullable<Exchange['file']>): Uint8Array<ArrayBuffer> => {
  const part = kind ? OFFICE[kind] : undefined
  const sample = part
    ? zipSync({ '[Content_Types].xml': strToU8('<Types/>'), [part]: strToU8('<a/>') }, { level: 0 })
    : SAMPLES[kind ?? '']?.()
  const bytes = new Uint8Array(length).fill(sample ? 0 : 'a'.charCodeAt(0))
  if (sample) bytes.set(sample.subarray(0, length))
  return bytes
}

export interface SanitiserOptions {
  /** Addresses that requests of the site begin with. */
  readonly roots: readonly string[]
  /** The made-up address that takes their place. */
  readonly canonical: string
}

/** Values under these keys name a kind, a state or a version, not anything of the owner. */
const KINDS = new Set([
  'accountType', 'contentStatus', 'deploymentType', 'location', 'mediaType', 'namespace', 'operation', 'operationKey', 'parentType',
  'prefix', 'principalType', 'representation', 'resolutionStatus', 'state', 'status', 'subtype', 'targetType', 'type', 'typeId', 'version',
])
const WORD = /^[A-Za-z0-9_./+-]{0,64}$/
const DATE = /^\d{4}-\d{2}-\d{2}(?:[T ][\d:.]+(?:Z|[+-]\d{2}:?\d{2})?)?$/
const URL_KEYS = new Set([
  'base', 'baseUrl', 'context', 'download', 'downloadLink', 'editui', 'href', 'next', 'self', 'tinyui', 'url', 'webUrl', 'webui', 'webuiLink',
])
/** Text of a page that is quoted elsewhere, so it is masked the way the page is. */
const QUOTES = new Set(['inlineOriginalSelection', 'originalSelection', 'textSelection'])
const BODIES = new Set(['atlas_doc_format', 'storage', 'view'])
/** Words of the paths of the APIs. */
const SEGMENTS = new Set([
  '1.0', '_edge', 'ancestors', 'api', 'applinks', 'attachment', 'attachments', 'blogposts', 'bulk', 'by-id', 'byOperation', 'child', 'children',
  'comment', 'confluence', 'content', 'custom-content', 'databases', 'descendants', 'display', 'download', 'embeds', 'ex', 'file', 'folders',
  'footer-comments', 'group', 'inline-comments', 'label', 'labels', 'manifest', 'pages', 'permissions', 'properties', 'property', 'rest',
  'restriction', 'restriction-state', 'scan', 'server-information', 'space', 'spaces', 'tenant_info', 'thumbnails', 'user', 'users', 'v2',
  'versions', 'viewpage.action', 'viewpageattachments.action', 'whiteboards', 'wiki',
])
/** Parameters of requests whose values are words of the API or numbers of places in lists. */
const PARAMETERS = new Set(['body-format', 'depth', 'expand', 'limit', 'operation', 'sort', 'start', 'status', 'type', 'version'])
const PARAMETER = /^[\w.,-]*$/
/** Attributes of the storage format that say how something is shown. */
const ATTRIBUTES = new Set([
  'ac:align', 'ac:card-appearance', 'ac:custom-width', 'ac:height', 'ac:layout', 'ac:name', 'ac:schema-version', 'ac:thumbnail', 'ac:type',
  'ac:width', 'class', 'colspan', 'data-colour', 'data-highlight-colour', 'data-layout', 'data-table-width', 'rowspan', 'style',
])
const MACRO_SETTINGS = new Set([
  'collapse', 'color', 'colour', 'depth', 'firstline', 'height', 'language', 'linenumbers', 'maxLevel', 'minLevel', 'outline', 'printable',
  'reverse', 'sort', 'style', 'theme', 'type', 'width',
])
const ADF_SETTINGS = new Set([
  'appearance', 'background', 'color', 'colspan', 'colwidth', 'displayMode', 'extensionKey', 'extensionType', 'isNumberColumnEnabled',
  'language', 'layout', 'level', 'order', 'panelType', 'rowspan', 'shortName', 'state', 'style', 'timestamp', 'width', 'widthType',
])
const SETTING = /^[\w #%.,:;()-]{0,80}$/

const ENTITIES: Readonly<Record<string, string>> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" }
/** Entities of punctuation and spacing; any other may stand for a letter of a word. */
const MARKS = new Set([
  ...Object.keys(ENTITIES), 'bull', 'copy', 'deg', 'hellip', 'larr', 'ldquo', 'lsquo', 'mdash', 'middot', 'nbsp', 'ndash', 'rarr', 'rdquo',
  'reg', 'rsquo', 'times', 'trade',
])
/** Elements of the storage format; anything else between angle brackets is text that was not escaped. */
const ELEMENT = /^(?:(?:ac|ri|at):[\w-]+|a|abbr|b|big|blockquote|br|caption|center|cite|code|col|colgroup|dd|del|div|dl|dt|em|font|h[1-6]|hr|i|img|ins|li|mark|ol|p|pre|s|small|span|strong|sub|sup|table|tbody|td|tfoot|th|thead|time|tr|u|ul)$/i
/** Words by which a page is named relative to the one that names it. */
const RELATIVE = /^@(?:all|home|none|parent|self)$/
const decode = (text: string): string => text.replace(/&(#x?[0-9a-fA-F]+|\w+);/g, (all, name: string) => {
  if (!name.startsWith('#')) return ENTITIES[name] ?? all
  const code = Number.parseInt(name.replace(/^#x?/, ''), name.startsWith('#x') ? 16 : 10)
  return code <= 0x10ffff ? String.fromCodePoint(code) : all
})
const escape = (text: string): string => text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('"', '&quot;')

/** Letters and digits become others of the same sort, so that what a converter has to escape stays. */
export const mask = (text: string): string => text
  .replace(/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/gu, 'あ')
  .replace(/(?!あ)\p{Lu}/gu, 'A')
  .replace(/(?![Aあ])\p{L}/gu, 'a')
  .replace(/\p{N}/gu, '1')

const MARKUP = /<!\[CDATA\[([\s\S]*?)(?:\]\]>|$)|<!--[\s\S]*?(?:-->|$)|<(\/?)([A-Za-z][\w:.-]*)((?:\s+[\w:.-]+(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s"'>]+))?)*)\s*(\/?)>|(&#?\w+;)|([^<&]+|[<&])/g
const ATTRIBUTE = /([\w:.-]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+)))?/g

/** The path under which a site is served, without its last slash. */
/** Endings that say what a file is. Anything else after a dot, such as a family name, is a part of the word. */
const EXTENSION = /\.(?:png|jpe?g|gif|svg|webp|bmp|tiff?|pdf|docx?|xlsx?|pptx?|odt|ods|odp|csv|txt|md|rtf|xml|html?|json|zip|mp3|mp4|mov|webm|drawio)$/i

const contextOf = (root: string | undefined): string => (root ? new URL(root).pathname.replace(/\/+$/, '') : '')

export const createSanitiser = ({ roots, canonical }: SanitiserOptions) => {
  const names = new Map<string, string>()
  const [context, made] = [contextOf(roots[0]), contextOf(canonical)]

  /** The same made-up word for the same word of the source, wherever it stands. */
  const name = (original: string): string => {
    if (!original.trim()) return original
    const known = names.get(original)
    if (known !== undefined) return known
    const next = names.size + 1
    const made = /^\d+$/.test(original) ? String(1_000_000 + next)
      : /^att\d+$/.test(original) ? `att${1_000_000 + next}`
        : /^[A-Z][A-Z0-9]+-\d+$/.test(original) ? `JIRA-${next}`
          : /^[^\s@]+@[^\s@]+$/.test(original) ? `person${next}@example.com`
            : `w${next}${EXTENSION.exec(original)?.[0].toLowerCase() ?? ''}`
    names.set(original, made)
    return made
  }

  const segment = (part: string): string => {
    if (!part || SEGMENTS.has(part)) return part
    let plain = part
    try { plain = decodeURIComponent(part.replaceAll('+', ' ')) } catch { /* Not encoded. */ }
    return encodeURIComponent(name(plain)).replaceAll('%40', '@')
  }

  const path = (relative: string): string => {
    const [whole = '', query] = relative.split('#')[0]!.split('?', 2)
    // The number after `versions` says which version, and is not an id.
    const found = whole.split('/').map((part, at, parts) => (parts[at - 1] === 'versions' && /^\d+$/.test(part) ? part : segment(part))).join('/')
    if (query === undefined) return found
    const params = new URLSearchParams()
    for (const [key, value] of new URLSearchParams(query)) {
      params.append(key, PARAMETERS.has(key) && PARAMETER.test(value) ? value : value.split(',').map(name).join(','))
    }
    return `${found}?${params}`
  }

  /** An address of the site as one of the made-up site; any other becomes one of another made-up host. */
  const address = (given: string): string => {
    if (!/^[a-z][a-z0-9+.-]*:/i.test(given)) {
      // A link written from the root of the host keeps pointing into the site.
      return context && (given === context || given.startsWith(`${context}/`)) ? `${made}${path(given.slice(context.length))}` : path(given)
    }
    const root = roots.find((known) => given === known || given.startsWith(`${known}/`) || given.startsWith(`${known}?`))
    return root ? `${canonical}${path(given.slice(root.length))}` : `https://external.example.com/${name(given)}`
  }

  const attributes = (tag: string, given: string): string => [...given.matchAll(ATTRIBUTE)].map(([, key = '', double, single, bare]) => {
    const value = decode(double ?? single ?? bare ?? '')
    // `key` names a setting of an ADF element, and is a word of the owner anywhere else.
    const setting = ATTRIBUTES.has(key) || (key === 'key' && tag.startsWith('ac:adf-'))
    const written = (setting && SETTING.test(value)) || DATE.test(value) || RELATIVE.test(value) ? value
      : key === 'href' || key === 'src' || key === 'ri:value' ? address(value)
        : key === 'ac:anchor' ? mask(value) : name(value)
    return ` ${key}="${escape(written)}"`
  }).join('')

  /** Text between tags, by the element that holds it. */
  const textIn = (tag: string | undefined, key: string, text: string): string => {
    const value = text.trim()
    if (!value || RELATIVE.test(value)) return text
    if (tag === 'ac:task-status') return value === 'complete' ? value : 'incomplete'
    if (tag === 'ac:task-id') return /^\d+$/.test(value) ? value : name(value)
    if (tag === 'ac:parameter') return MACRO_SETTINGS.has(key) && /^[\w#.%-]{0,32}$/.test(value) ? value : escape(name(decode(value)))
    if (tag === 'ac:adf-attribute') return /^[a-z-]{0,32}$/.test(value) ? value : escape(name(decode(value)))
    return mask(text)
  }

  const masked = (entity: string): string => {
    const word = entity.slice(1, -1)
    if (MARKS.has(word)) return entity
    if (word.startsWith('#')) return escape(mask(decode(entity)))
    return /^[A-Z]/.test(word) ? '&Auml;' : '&auml;'
  }

  const markup = (source: string): string => {
    const open: Array<{ tag: string; key: string }> = []
    let out = ''
    for (const [all, cdata, closing, tag, given = '', selfClosing, entity, text] of source.matchAll(MARKUP)) {
      const inside = open.at(-1)
      if (cdata !== undefined) out += `<![CDATA[${mask(cdata)}]]>`
      else if (tag !== undefined && !ELEMENT.test(tag)) out += mask(all)
      else if (tag !== undefined) {
        if (closing) {
          const at = open.findLastIndex((element) => element.tag === tag)
          if (at >= 0) open.length = at
          out += `</${tag}>`
        } else {
          if (!selfClosing) {
            const key = /(?:ac:name|key)\s*=\s*["']([^"']*)["']/.exec(given)?.[1] ?? ''
            open.push({ tag, key })
          }
          out += `<${tag}${attributes(tag, given)}${selfClosing ? '/' : ''}>`
        }
      } else if (entity !== undefined) out += masked(entity)
      else if (text !== undefined) out += textIn(inside?.tag, inside?.key ?? '', text)
      else if (all.startsWith('<!--')) out += '<!-- -->'
    }
    return out
  }

  const adf = (value: unknown, key = '', settings = false): unknown => {
    if (Array.isArray(value)) return value.map((entry) => adf(entry, key, settings))
    if (typeof value === 'object' && value !== null) {
      return Object.fromEntries(Object.entries(value).map(([inner, entry]) => [inner, adf(entry, inner, settings || inner === 'attrs')]))
    }
    if (typeof value !== 'string') return value
    if (key === 'type') return value
    if (key === 'text') return mask(value)
    if (key === 'href' || key === 'url') return address(value)
    return (settings && ADF_SETTINGS.has(key) && SETTING.test(value)) || DATE.test(value) ? value : name(value)
  }

  const bodyText = (value: string, format: string): string => {
    if (format !== 'atlas_doc_format') return markup(value)
    try { return JSON.stringify(adf(JSON.parse(value))) } catch { return mask(value) }
  }

  /** `theirs`: below a property, where keys and numbers are the owner's too. */
  const json = (value: unknown, key = '', parent = '', theirs = false): unknown => {
    if (Array.isArray(value)) return value.map((entry) => json(entry, key, parent, theirs))
    if (typeof value === 'object' && value !== null) {
      const record = value as Record<string, unknown>
      const format = !theirs && typeof record.value === 'string' && (BODIES.has(key) || typeof record.representation === 'string')
        ? String(record.representation ?? key) : null
      return Object.fromEntries(Object.entries(record).map(([inner, entry]) => [
        theirs ? name(inner) : inner,
        format !== null && inner === 'value' ? bodyText(entry as string, format)
          : json(entry, inner, key, theirs || inner === 'value' || (inner === 'properties' && key === 'metadata')),
      ]))
    }
    if (typeof value === 'number') return theirs ? 0 : /id$/i.test(key) ? Number(name(String(value))) : value
    if (typeof value !== 'string') return value
    if (theirs) return name(value)
    if (URL_KEYS.has(key) || parent === '_links') return address(value)
    // A profile may have a place of its own under `location`; where a comment stands is one lower-case word.
    const kind = key === 'location' ? /^[a-z-]*$/.test(value) : (KINDS.has(key) || (key === 'key' && parent === 'operation')) && WORD.test(value)
    if (kind || DATE.test(value)) return value
    return QUOTES.has(key) ? mask(value) : name(value)
  }

  return { canonical, name, address, json, markup, originals: (): readonly string[] => [...names.keys()] }
}
export type Sanitiser = ReturnType<typeof createSanitiser>

const below = (address: string, roots: readonly string[]): string => {
  const root = roots.find((known) => address.startsWith(`${known}/`))
  return root ? address.slice(root.length) : address
}

/** The answers of a recorder as they are written to a file: sanitised when a sanitiser is given. */
export const exchangesOf = async (answers: ReadonlyArray<Answer>, roots: readonly string[], sanitiser?: Sanitiser): Promise<Exchange[]> =>
  await Promise.all(answers.map(async ({ address, status, headers, bytes, length }): Promise<Exchange> => {
    const made = (given: string) => (sanitiser ? sanitiser.address(given) : given)
    const url = below(made(address), sanitiser ? [sanitiser.canonical] : roots)
    const location = headers.get('location')
    const rest = { url, status, ...(headers.has('deprecation') || headers.has('sunset') ? { deprecated: true } : {}) }
    // Resolved first, so that a path of the site and a whole address of it are written alike.
    if (location) return { ...rest, location: made(new URL(location, address).href) }
    if (status !== 200) return rest
    // Files come from another host or a download link; what they hold is never read.
    const isFile = !url.startsWith('/') || DOWNLOAD.test(url)
    let json: unknown
    try { json = isFile ? undefined : JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)) } catch { json = undefined }
    if (typeof json === 'object' && json !== null) return { ...rest, json: sanitiser ? sanitiser.json(json) : json }
    const kind = (await fileTypeFromBuffer(bytes).catch(() => undefined))?.ext
    return { ...rest, file: { length, ...(kind ? { kind } : {}) } }
  }))

/** An address with its parameters in one order. */
const ordered = (address: string): string => {
  const url = new URL(address)
  url.searchParams.sort()
  return url.href
}

/** Answers as the recorded site did. `missing` collects what it was asked and has no answer for. */
export const replayFetcher = (exchanges: readonly Exchange[], root: string): { fetcher: WebhookFetcher; missing: string[] } => {
  const answers = new Map(exchanges.map((exchange) => [
    ordered(exchange.url.startsWith('/') ? `${root}${exchange.url}` : exchange.url), exchange,
  ]))
  const missing: string[] = []
  return {
    missing,
    fetcher: async (address) => {
      const found = answers.get(ordered(address))
      if (!found) {
        missing.push(address)
        return new Response('not recorded', { status: 404 })
      }
      const headers: Record<string, string> = {
        ...(found.location ? { location: found.location } : {}),
        ...(found.deprecated ? { deprecation: 'true' } : {}),
      }
      if (found.json !== undefined) return Response.json(found.json, { status: found.status, headers })
      if (!found.file) return new Response(null, { status: found.status, headers })
      return new Response(standIn(found.file), { status: found.status, headers })
    },
  }
}

/** A recording with what the preview of it gives, as `fixtures/sites/` holds them. */
export interface SiteFixture {
  /** Where the answers come from: made from published formats, or recorded and sanitised. */
  readonly provenance: string
  readonly adapter: string
  readonly options: Readonly<Record<string, string | boolean>>
  readonly exchanges: readonly Exchange[]
  readonly expected: unknown
}

/** One answer to a line, so that a change to a recording can be read. */
export const fixtureText = ({ provenance, adapter, options, exchanges, expected }: SiteFixture): string => `{
"provenance": ${JSON.stringify(provenance)},
"adapter": ${JSON.stringify(adapter)},
"options": ${JSON.stringify(options)},
"exchanges": [
${[...exchanges].sort((a, b) => a.url.localeCompare(b.url, 'en')).map((exchange) => JSON.stringify(exchange)).join(',\n')}
],
"expected": ${JSON.stringify(expected, null, 1)}
}
`
