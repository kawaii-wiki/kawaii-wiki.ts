/**
 * A small tree parser for what Confluence writes: the storage format (XHTML
 * with the `ac:` and `ri:` namespaces), the objects of an XML export and the
 * pages of an HTML export. It takes hostile input: it defines no entities and
 * loads nothing, so there is no entity expansion and no external entity; it
 * reads each character once; and depth and number of nodes are limited.
 */
import { decodeEntities } from '@kawaii-wiki/core'
import { MigrationSourceError } from '../errors.ts'
import { lookup } from './model.ts'

export interface XmlElement {
  readonly type: 'element'
  /** As written, but the namespaces of Confluence always as `ac:` and `ri:`. */
  readonly name: string
  readonly attributes: Readonly<Record<string, string>>
  readonly children: XmlNode[]
  /** Where the element begins and ends in the source. */
  readonly start: number
  end: number
}

export interface XmlText {
  readonly type: 'text'
  readonly text: string
  readonly start: number
  /** Written as CDATA: taken as it is, spaces included. */
  readonly cdata: boolean
}

export type XmlNode = XmlElement | XmlText

export interface ParsedXml {
  /** Holds the top elements: a fragment may have many. */
  readonly root: XmlElement
  /** Elements nested deeper than the limit were made siblings of their parents. */
  readonly tooDeep: boolean
  readonly source: string
}

export interface XmlOptions {
  /** HTML of an export: names without case, some elements never closed, no namespaces. */
  readonly html?: boolean
  readonly maxDepth?: number
  readonly maxNodes?: number
}

export const MAX_DEPTH = 100
export const MAX_NODES = 300_000

/** The addresses that declare the namespaces, when a document declares them at all. */
const NAMESPACES: Readonly<Record<string, string>> = {
  'http://atlassian.com/content': 'ac',
  'http://atlassian.com/resource/identifier': 'ri',
  'http://atlassian.com/template': 'at',
}

const VOID = new Set(['area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'param', 'source', 'track', 'wbr'])
const RAW = new Set(['script', 'style'])
const NAME_START = /[A-Za-z_]/
const NAME_END = /[\s/>=]/
const SPACE = /\s/

const newElement = (name: string, attributes: Record<string, string>, start: number): XmlElement =>
  ({ type: 'element', name, attributes, children: [], start, end: start })

interface Tag {
  readonly name: string
  readonly attributes: Record<string, string>
  readonly empty: boolean
  /** Just after `>`. */
  readonly end: number
}

/** Reads a tag after its `<`. Null when the source ends before the tag does. */
const readTag = (source: string, from: number): Tag | null => {
  const length = source.length
  let at = from
  const word = (): string => {
    const start = at
    while (at < length && !NAME_END.test(source[at]!)) at += 1
    return source.slice(start, at)
  }
  const skipSpace = (): void => { while (at < length && SPACE.test(source[at]!)) at += 1 }

  const name = word()
  // Without a prototype, so that an attribute named `__proto__` is just an attribute.
  const attributes = Object.create(null) as Record<string, string>
  while (at < length) {
    skipSpace()
    const next = source[at]
    if (next === '>') return { name, attributes, empty: false, end: at + 1 }
    if (next === '/' || next === '=') {
      if (next === '/' && source[at + 1] === '>') return { name, attributes, empty: true, end: at + 2 }
      at += 1
      continue
    }
    const key = word()
    skipSpace()
    if (source[at] !== '=') {
      if (key) attributes[key] ??= ''
      continue
    }
    at += 1
    skipSpace()
    const quote = source[at]
    if (quote === '"' || quote === "'") {
      const close = source.indexOf(quote, at + 1)
      if (close < 0) return null
      attributes[key] ??= decodeEntities(source.slice(at + 1, close))
      at = close + 1
    } else {
      const start = at
      while (at < length && !SPACE.test(source[at]!) && source[at] !== '>') at += 1
      attributes[key] ??= decodeEntities(source.slice(start, at))
    }
  }
  return null
}

/** Skips `<!DOCTYPE …>` with its internal subset, so that nothing it declares is ever used. */
const endOfDeclaration = (source: string, from: number): number => {
  let brackets = 0
  for (let at = from; at < source.length; at += 1) {
    const char = source[at]
    if (char === '[') brackets += 1
    else if (char === ']') brackets -= 1
    else if (char === '"' || char === "'") {
      const close = source.indexOf(char, at + 1)
      if (close < 0) return source.length
      at = close
    } else if (char === '>' && brackets <= 0) return at + 1
  }
  return source.length
}

export const parseXml = (source: string, options: XmlOptions = {}): ParsedXml => {
  const { html = false, maxDepth = MAX_DEPTH, maxNodes = MAX_NODES } = options
  const root = newElement('#root', {}, 0)
  root.end = source.length
  const stack: XmlElement[] = [root]
  /** How often each name is open, so that a closing tag that matches nothing costs nothing. */
  const open = new Map<string, number>()
  const prefixes = new Map<string, string>()
  let nodes = 0
  let tooDeep = false

  const add = (node: XmlNode): void => {
    nodes += 1
    if (nodes > maxNodes) throw new MigrationSourceError('too-complex', 'The page has too many elements to be read.')
    stack.at(-1)!.children.push(node)
  }
  const text = (from: number, to: number): void => {
    if (to > from) add({ type: 'text', text: decodeEntities(source.slice(from, to)), start: from, cdata: false })
  }
  const canonical = (name: string): string => {
    if (html) return name.toLowerCase()
    const colon = name.indexOf(':')
    const prefix = colon > 0 ? prefixes.get(name.slice(0, colon)) : undefined
    return prefix ? `${prefix}${name.slice(colon)}` : name
  }
  const declarePrefixes = (attributes: Record<string, string>): void => {
    for (const [key, value] of Object.entries(attributes)) {
      const prefix = key.startsWith('xmlns:') ? lookup(NAMESPACES, value) : undefined
      if (prefix) prefixes.set(key.slice('xmlns:'.length), prefix)
    }
  }
  const attributesOf = (attributes: Record<string, string>): Record<string, string> =>
    Object.fromEntries(Object.entries(attributes).map(([key, value]) => [canonical(key), value]))

  const pop = (): void => {
    const element = stack.pop()!
    open.set(element.name, open.get(element.name)! - 1)
  }
  const close = (name: string, end: number): void => {
    if (!open.get(name)) return
    while (stack.length > 1) {
      const element = stack.at(-1)!
      element.end = end
      pop()
      if (element.name === name) return
    }
  }

  let read = 0
  let at = source.indexOf('<')
  while (at >= 0) {
    let next: number
    if (source.startsWith('<!--', at)) {
      text(read, at)
      const end = source.indexOf('-->', at + 4)
      next = end < 0 ? source.length : end + 3
    } else if (source.startsWith('<![CDATA[', at)) {
      text(read, at)
      const end = source.indexOf(']]>', at + 9)
      next = end < 0 ? source.length : end + 3
      add({ type: 'text', text: source.slice(at + 9, end < 0 ? source.length : end), start: at, cdata: true })
    } else if (source[at + 1] === '!') {
      text(read, at)
      next = endOfDeclaration(source, at + 2)
    } else if (source[at + 1] === '?') {
      text(read, at)
      const end = source.indexOf('>', at + 2)
      next = end < 0 ? source.length : end + 1
    } else if (source[at + 1] === '/' && NAME_START.test(source[at + 2] ?? '')) {
      text(read, at)
      const end = source.indexOf('>', at + 2)
      next = end < 0 ? source.length : end + 1
      if (end >= 0) close(canonical(source.slice(at + 2, end).trim()), next)
    } else if (NAME_START.test(source[at + 1] ?? '')) {
      const tag = readTag(source, at + 1)
      // What is not finished is text. Looking again from the next `<` would take quadratic time.
      if (!tag) break
      text(read, at)
      next = tag.end
      if (!html) declarePrefixes(tag.attributes)
      const element = newElement(canonical(tag.name), attributesOf(tag.attributes), at)
      element.end = tag.end
      // A new item or paragraph of HTML ends the one before it.
      if (html && (element.name === 'li' || element.name === 'p') && stack.at(-1)!.name === element.name) pop()
      add(element)
      const isEmpty = tag.empty || (html && VOID.has(element.name))
      if (html && !isEmpty && RAW.has(element.name)) {
        // Without a copy in lower case: some letters change their length there.
        const closing = new RegExp(`</${element.name}`, 'gi')
        closing.lastIndex = next
        const end = closing.exec(source)?.index ?? -1
        const closed = end < 0 ? -1 : source.indexOf('>', end)
        next = closed < 0 ? source.length : closed + 1
        element.end = next
      } else if (!isEmpty) {
        if (stack.length > maxDepth) tooDeep = true
        else {
          stack.push(element)
          open.set(element.name, (open.get(element.name) ?? 0) + 1)
        }
      }
    } else {
      // A lone `<`, which is text.
      at = source.indexOf('<', at + 1)
      continue
    }
    read = next
    at = source.indexOf('<', next)
  }
  text(read, source.length)
  for (const element of stack.slice(1)) element.end = source.length
  return { root, tooDeep, source }
}

export const isElement = (node: XmlNode | undefined): node is XmlElement => node?.type === 'element'

export const elementsOf = (element: XmlElement, name?: string): XmlElement[] =>
  element.children.filter((child): child is XmlElement => isElement(child) && (name === undefined || child.name === name))

export const childOf = (element: XmlElement, name: string): XmlElement | undefined =>
  element.children.find((child): child is XmlElement => isElement(child) && child.name === name)

/** Everything written inside, without the markup. Takes no recursion, so that depth does not matter. */
export const textOf = (node: XmlNode): string => {
  const parts: string[] = []
  const rest: XmlNode[] = [node]
  while (rest.length) {
    const next = rest.pop()!
    if (next.type === 'text') parts.push(next.text)
    else for (let index = next.children.length - 1; index >= 0; index -= 1) rest.push(next.children[index]!)
  }
  return parts.join('')
}

/** The first element of this name, in document order. */
export const find = (element: XmlElement, matches: (candidate: XmlElement) => boolean): XmlElement | undefined => {
  const rest: XmlElement[] = [element]
  while (rest.length) {
    const next = rest.pop()!
    if (next !== element && matches(next)) return next
    for (let index = next.children.length - 1; index >= 0; index -= 1) {
      const child = next.children[index]!
      if (isElement(child)) rest.push(child)
    }
  }
  return undefined
}

export const hasClass = (element: XmlElement, name: string): boolean =>
  (element.attributes.class ?? '').split(/\s+/).includes(name)

/** `line 3, column 5` of a position in the source. */
export const positionsIn = (source: string): (offset: number) => string => {
  let starts: number[] | null = null
  return (offset) => {
    if (!starts) {
      starts = [0]
      for (let at = source.indexOf('\n'); at >= 0; at = source.indexOf('\n', at + 1)) starts.push(at + 1)
    }
    let low = 0
    let high = starts.length - 1
    while (low < high) {
      const middle = (low + high + 1) >> 1
      if (starts[middle]! <= offset) low = middle
      else high = middle - 1
    }
    return `line ${low + 1}, column ${offset - starts[low]! + 1}`
  }
}
