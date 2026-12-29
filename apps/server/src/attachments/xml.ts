/**
 * A scanner for the XML inside Office files. It reads the text once from start
 * to end and knows no document types: an entity is only ever one of the five
 * characters that XML itself defines, so nothing can expand or be fetched.
 */
import { ok, type Result } from '@kawaii-wiki/core'
import { problem, type ExtractionProblem } from './result.ts'

export interface XmlVisitor {
  /** `name` has no namespace prefix; `attributes` is the unparsed rest of the tag. */
  open?(name: string, attributes: string): void
  close?(name: string): void
  text?(value: string): void
  /** Checked after each tag; true ends the scan early. */
  done?(): boolean
}

const NAMED: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" }

const character = (reference: string): string => {
  const code = /^#x/i.test(reference) ? Number.parseInt(reference.slice(2), 16) : Number.parseInt(reference.slice(1), 10)
  return Number.isInteger(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : ''
}

const decodeText = (value: string): string =>
  value.includes('&')
    ? value.replace(/&(#x[0-9a-f]{1,6}|#\d{1,7}|amp|lt|gt|quot|apos);/gi, (whole, name: string) =>
        name.startsWith('#') ? character(name) : NAMED[name] ?? whole)
    : value

/** The value of an attribute, whatever its namespace prefix. */
export const xmlAttribute = (attributes: string, name: string): string | null => {
  const match = new RegExp(`(?:^|[\\s:])${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`).exec(attributes)
  return match ? decodeText(match[1] ?? match[2] ?? '') : null
}

/** Where the tag that starts before `from` ends. A `>` inside a quoted value does not count. */
const tagEnd = (xml: string, from: number): number => {
  for (let at = from; at < xml.length; at += 1) {
    const char = xml[at]
    if (char === '>') return at
    if (char === '"' || char === "'") {
      at = xml.indexOf(char, at + 1)
      if (at < 0) return -1
    }
  }
  return -1
}

const localName = (tag: string): string => {
  const name = /^[^\s/]+/.exec(tag)?.[0] ?? ''
  return name.slice(name.indexOf(':') + 1)
}

export const decodeXml = (bytes: Uint8Array): string => {
  const encoding = bytes[0] === 0xff && bytes[1] === 0xfe ? 'utf-16le' : bytes[0] === 0xfe && bytes[1] === 0xff ? 'utf-16be' : 'utf-8'
  return new TextDecoder(encoding).decode(bytes)
}

export const scanXml = (xml: string, visitor: XmlVisitor): Result<true, ExtractionProblem> => {
  const damaged = problem('corrupt', 'damaged')
  let at = 0
  while (at < xml.length) {
    const tag = xml.indexOf('<', at)
    const textEnd = tag < 0 ? xml.length : tag
    if (textEnd > at) visitor.text?.(decodeText(xml.slice(at, textEnd)))
    if (tag < 0) return ok(true)

    if (xml.startsWith('<!--', tag) || xml.startsWith('<?', tag) || xml.startsWith('<![CDATA[', tag)) {
      const closing = xml[tag + 1] === '?' ? '?>' : xml[tag + 2] === '-' ? '-->' : ']]>'
      const end = xml.indexOf(closing, tag + 2)
      if (end < 0) return damaged
      if (closing === ']]>') visitor.text?.(xml.slice(tag + 9, end))
      at = end + closing.length
      continue
    }
    // Office files must not have a document type. One here can only be an attack.
    if (xml[tag + 1] === '!') return problem('corrupt', 'doctype')

    const end = tagEnd(xml, tag + 1)
    if (end < 0) return damaged
    if (xml[tag + 1] === '/') {
      visitor.close?.(localName(xml.slice(tag + 2, end)))
    } else {
      const body = xml.slice(tag + 1, end)
      const name = localName(body)
      visitor.open?.(name, body)
      if (body.endsWith('/')) visitor.close?.(name)
    }
    if (visitor.done?.()) return ok(true)
    at = end + 1
  }
  return ok(true)
}
