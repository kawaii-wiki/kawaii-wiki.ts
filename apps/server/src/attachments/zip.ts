/**
 * Reads single files from an untrusted ZIP archive. The sizes that an archive
 * claims are never believed: unpacking stops as soon as a limit is reached.
 */
import { inflateRawSync } from 'node:zlib'
import { ok, type Result } from '@kawaii-wiki/core'
import { EXTRACTION_LIMITS, UNSUSPICIOUS_BYTES } from './limits.ts'
import { problem, type ExtractionProblem } from './result.ts'

const LOCAL_FILE = 0x04034b50
const DIRECTORY_ENTRY = 0x02014b50
const DIRECTORY_END = 0x06054b50
const DIRECTORY_END_SIZE = 22
const MAX_COMMENT = 0xffff
const STORED = 0
const DEFLATED = 8

interface ZipEntry {
  readonly offset: number
  readonly packedSize: number
  readonly method: number
  readonly encrypted: boolean
}

export interface ZipArchive {
  /** The content of a file, or null when the archive has no such file. Names ignore case, as in Office files. */
  read(name: string): Result<Uint8Array | null, ExtractionProblem>
}

const findDirectory = (view: DataView): number | null => {
  const last = view.byteLength - DIRECTORY_END_SIZE
  for (let at = last; at >= Math.max(0, last - MAX_COMMENT); at -= 1) {
    if (view.getUint32(at, true) === DIRECTORY_END) return view.getUint32(at + 16, true)
  }
  return null
}

const readDirectory = (bytes: Uint8Array, view: DataView): Result<Map<string, ZipEntry>, ExtractionProblem> => {
  const start = findDirectory(view)
  if (start === null) return problem('corrupt', 'damaged')
  const entries = new Map<string, ZipEntry>()
  let count = 0
  for (let at = start; at + 46 <= bytes.length && view.getUint32(at, true) === DIRECTORY_ENTRY;) {
    count += 1
    if (count > EXTRACTION_LIMITS.zipEntries) return problem('too-large', 'entry-count')
    const nameEnd = at + 46 + view.getUint16(at + 28, true)
    entries.set(new TextDecoder().decode(bytes.subarray(at + 46, nameEnd)).toLowerCase(), {
      encrypted: (view.getUint16(at + 8, true) & 1) === 1,
      method: view.getUint16(at + 10, true),
      packedSize: view.getUint32(at + 20, true),
      offset: view.getUint32(at + 42, true),
    })
    at = nameEnd + view.getUint16(at + 30, true) + view.getUint16(at + 32, true)
  }
  return count ? ok(entries) : problem('corrupt', 'damaged')
}

const packedContent = (bytes: Uint8Array, view: DataView, entry: ZipEntry): Uint8Array | null => {
  if (entry.offset + 30 > bytes.length || view.getUint32(entry.offset, true) !== LOCAL_FILE) return null
  const start = entry.offset + 30 + view.getUint16(entry.offset + 26, true) + view.getUint16(entry.offset + 28, true)
  const end = start + entry.packedSize
  return end <= bytes.length ? bytes.subarray(start, end) : null
}

export const openZip = (bytes: Uint8Array): Result<ZipArchive, ExtractionProblem> => {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const directory = readDirectory(bytes, view)
  if (!directory.ok) return directory
  let remaining: number = EXTRACTION_LIMITS.expandedBytes

  const unpack = (packed: Uint8Array): Result<Uint8Array, ExtractionProblem> => {
    const plausible = Math.max(UNSUSPICIOUS_BYTES, packed.length * EXTRACTION_LIMITS.expansionRatio)
    try {
      return ok(inflateRawSync(packed, { maxOutputLength: Math.max(1, Math.min(plausible, remaining)) }))
    } catch (error) {
      if ((error as { code?: string }).code !== 'ERR_BUFFER_TOO_LARGE') return problem('corrupt', 'damaged')
      return problem('too-large', plausible < remaining ? 'expansion-ratio' : 'expanded-size')
    }
  }

  return ok({
    read(name) {
      const entry = directory.value.get(name.toLowerCase())
      if (!entry) return ok(null)
      if (entry.encrypted) return problem('encrypted')
      const packed = packedContent(bytes, view, entry)
      if (!packed || (entry.method !== STORED && entry.method !== DEFLATED)) return problem('corrupt', 'damaged')
      const content = entry.method === DEFLATED ? unpack(packed) : ok(packed)
      if (!content.ok) return content
      if (content.value.length > remaining) return problem('too-large', 'expanded-size')
      remaining -= content.value.length
      return content
    },
  })
}
