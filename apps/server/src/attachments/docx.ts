/** The text of a Word document (Office Open XML). */
import { ok, type Result } from '@kawaii-wiki/core'
import { problem, type ExtractedText, type ExtractionProblem } from './result.ts'
import { createTextCollector, type TextCollector } from './text.ts'
import { decodeXml, scanXml, xmlAttribute } from './xml.ts'
import { openZip, type ZipArchive } from './zip.ts'

const WORD = 'wordprocessingml'
/** The parts with text for readers, in the order in which they are read. */
const PART_KINDS = ['core-properties', 'document.main', 'footnotes', 'endnotes', 'comments', 'header', 'footer'] as const
type PartKind = (typeof PART_KINDS)[number]

const METADATA = new Set(['title', 'creator', 'subject', 'keywords', 'description'])
/** Instructions of fields, deleted text of tracked changes, readings above characters, and copies for old programs. */
const SKIPPED = new Set(['instrText', 'delText', 'delInstrText', 'rt', 'Fallback'])
const BREAKS = new Set(['p', 'tc', 'tab', 'br', 'cr'])

const partKind = (contentType: string): PartKind | undefined =>
  PART_KINDS.find((kind) =>
    contentType.endsWith(`${kind}+xml`) && (kind === 'core-properties' || contentType.includes(WORD)))

const readXml = (archive: ZipArchive, name: string): Result<string | null, ExtractionProblem> => {
  const part = archive.read(name)
  return part.ok ? ok(part.value && decodeXml(part.value)) : part
}

const listParts = (archive: ZipArchive): Result<Map<PartKind, string[]>, ExtractionProblem> => {
  const contentTypes = readXml(archive, '[Content_Types].xml')
  if (!contentTypes.ok) return contentTypes
  if (contentTypes.value === null) return problem('corrupt', 'wrong-type')
  const parts = new Map<PartKind, string[]>()
  const scanned = scanXml(contentTypes.value, {
    open(name, attributes) {
      if (name !== 'Override') return
      const kind = partKind(xmlAttribute(attributes, 'ContentType') ?? '')
      const path = xmlAttribute(attributes, 'PartName')?.replace(/^\//, '')
      if (kind && path) parts.set(kind, [...(parts.get(kind) ?? []), path])
    },
  })
  if (!scanned.ok) return scanned
  return parts.has('document.main') ? ok(parts) : problem('corrupt', 'wrong-type')
}

const collectMetadata = (xml: string, text: TextCollector): Result<true, ExtractionProblem> => {
  let inside = false
  return scanXml(xml, {
    open: (name) => { inside = METADATA.has(name) },
    text: (value) => { if (inside) text.add(value) },
    close: () => {
      if (inside) text.separate()
      inside = false
    },
    done: text.full,
  })
}

const collectBody = (xml: string, text: TextCollector): Result<true, ExtractionProblem> => {
  let skipped = 0
  let inText = false
  return scanXml(xml, {
    open(name) {
      if (SKIPPED.has(name)) skipped += 1
      inText = name === 't'
      if (name === 'noBreakHyphen') text.add('-')
    },
    text(value) {
      if (inText && skipped === 0) text.add(value)
    },
    close(name) {
      if (SKIPPED.has(name)) skipped = Math.max(0, skipped - 1)
      if (BREAKS.has(name)) text.separate()
      inText = false
    },
    done: text.full,
  })
}

export const extractDocxText = (bytes: Uint8Array): Result<ExtractedText, ExtractionProblem> => {
  const archive = openZip(bytes)
  if (!archive.ok) return archive
  const parts = listParts(archive.value)
  if (!parts.ok) return parts

  const text = createTextCollector()
  for (const kind of PART_KINDS) {
    if (kind === 'document.main') text.startBody()
    for (const path of (parts.value.get(kind) ?? []).sort()) {
      if (text.full()) break
      const xml = readXml(archive.value, path)
      if (!xml.ok) return xml
      if (xml.value === null) {
        if (kind === 'document.main') return problem('corrupt', 'damaged')
        continue
      }
      const collected = kind === 'core-properties' ? collectMetadata(xml.value, text) : collectBody(xml.value, text)
      if (!collected.ok) return collected
      text.separate()
    }
  }
  return ok(text.result())
}
