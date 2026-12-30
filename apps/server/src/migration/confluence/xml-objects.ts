/**
 * Reads `entities.xml` of a Confluence XML export one `<object>` at a time, so
 * that a file of any size needs only the memory of its largest object. It never
 * reads a DTD: entities are those of XML alone.
 */
import { MigrationSourceError } from '../errors.ts'
import { childOf, elementsOf, parseXml, textOf, type XmlElement } from './xml.ts'

/** A page of 5 MB of text with all that Confluence writes around it. */
export const MAX_OBJECT_CHARS = 16 * 1024 * 1024
const OPEN = '<object'
const CLOSE = '</object>'
const CDATA = '<![CDATA['

export interface Reference {
  readonly class: string
  readonly id: string
}

export interface ExportObject {
  readonly class: string
  readonly id: string
  /** Values of simple properties. */
  readonly values: ReadonlyMap<string, string>
  /** Properties that name another object. */
  readonly references: ReadonlyMap<string, Reference>
  /** Ids in each collection. */
  readonly collections: ReadonlyMap<string, readonly string[]>
  /** The object was larger than the limit: only its class and id are known. */
  readonly tooLarge: boolean
}

const referenceOf = (element: XmlElement): Reference | null => {
  const id = childOf(element, 'id')
  return id ? { class: element.attributes.class ?? '', id: textOf(id).trim() } : null
}

const objectOf = (element: XmlElement, tooLarge: boolean): ExportObject => {
  const values = new Map<string, string>()
  const references = new Map<string, Reference>()
  const collections = new Map<string, string[]>()
  for (const child of elementsOf(element)) {
    const name = child.attributes.name ?? ''
    if (child.name === 'property') {
      const reference = child.attributes.class ? referenceOf(child) : null
      if (reference) references.set(name, reference)
      else values.set(name, textOf(child))
    } else if (child.name === 'collection') {
      collections.set(name, elementsOf(child, 'element').flatMap((item) => referenceOf(item)?.id ?? []))
    }
  }
  const id = childOf(element, 'id')
  return { class: element.attributes.class ?? '', id: id ? textOf(id).trim() : '', values, references, collections, tooLarge }
}

const readObject = (source: string, tooLarge: boolean): ExportObject | null => {
  const element = elementsOf(parseXml(source, { maxDepth: 8, maxNodes: 1_000_000 }).root, 'object')[0]
  return element ? objectOf(element, tooLarge) : null
}

/** Where the search for the end of an object got to. */
interface Search {
  at: number
  /** Inside CDATA or a comment, which ends with this. */
  closer: ']]>' | '-->' | null
  end: number
}

/** Walks on until the closing tag, over CDATA and comments, which may hold one. False when more text is needed. */
const findEnd = (buffer: string, search: Search): boolean => {
  for (;;) {
    if (search.closer) {
      const close = buffer.indexOf(search.closer, search.at)
      // What was looked at is not looked at again, except for a closer that is cut between two pieces.
      if (close < 0) {
        search.at = Math.max(search.at, buffer.length - search.closer.length + 1)
        return false
      }
      search.at = close + search.closer.length
      search.closer = null
    }
    const next = buffer.indexOf('<', search.at)
    if (next < 0) {
      search.at = buffer.length
      return false
    }
    search.at = next
    if (buffer.startsWith(CLOSE, next)) {
      search.end = next + CLOSE.length
      return true
    }
    // A tag may be cut between two pieces.
    if (buffer.length - next < CDATA.length) return false
    if (buffer.startsWith(CDATA, next)) {
      search.closer = ']]>'
      search.at = next + CDATA.length
    } else if (buffer.startsWith('<!--', next)) {
      search.closer = '-->'
      search.at = next + 4
    } else search.at = next + 1
  }
}

export async function* readObjects(chunks: AsyncIterable<Uint8Array>, signal: AbortSignal, maxChars = MAX_OBJECT_CHARS): AsyncGenerator<ExportObject> {
  const decoder = new TextDecoder()
  let buffer = ''
  let search: Search | null = null
  /** The start of an object that is too large to keep. */
  let head = ''

  for await (const chunk of chunks) {
    signal.throwIfAborted()
    buffer += decoder.decode(chunk, { stream: true })
    for (;;) {
      if (!search) {
        const start = buffer.indexOf(OPEN)
        if (start < 0) {
          buffer = buffer.slice(-OPEN.length)
          break
        }
        buffer = buffer.slice(start)
        search = { at: OPEN.length, closer: null, end: 0 }
      }
      if (findEnd(buffer, search)) {
        const object: ExportObject | null = head
          ? readObject(`${head}${CLOSE}`, true)
          : readObject(buffer.slice(0, search.end), search.end > maxChars)
        if (object) yield object
        buffer = buffer.slice(search.end)
        search = null
        head = ''
        continue
      }
      if (head || buffer.length > maxChars) {
        // Too large: keep the beginning, which names it, and drop the rest as it is read.
        head ||= buffer.slice(0, buffer.indexOf('</id>') + '</id>'.length)
        buffer = buffer.slice(search.at)
        search.at = 0
      }
      break
    }
  }
  if (search) throw new MigrationSourceError('archive-damaged', 'The list of objects in the export ends too early.')
}
