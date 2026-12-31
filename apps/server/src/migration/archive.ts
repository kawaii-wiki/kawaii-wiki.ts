/**
 * Reads an untrusted ZIP archive of any size, a piece at a time. Only the list
 * of its files is ever held in memory. Names never become paths on a disk, and
 * the sizes that the archive claims are checked while it is unpacked.
 */
import { crc32, createInflateRaw } from 'node:zlib'
import { randomUUID } from 'node:crypto'
import { close, open, read, write } from 'node:fs'
import { unlink } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { promisify } from 'node:util'
import type { MigrationFinding } from './adapter.ts'
import { MigrationSourceError } from './errors.ts'

const DIRECTORY_END = 0x06054b50
const DIRECTORY_END_64 = 0x06064b50
const DIRECTORY_LOCATOR_64 = 0x07064b50
const DIRECTORY_ENTRY = 0x02014b50
const LOCAL_FILE = 0x04034b50
const DIRECTORY_END_SIZE = 22
const LOCATOR_SIZE = 20
const ENTRY_SIZE = 46
const LOCAL_FILE_SIZE = 30
const MAX_COMMENT = 0xffff
const IN_ZIP64 = 0xffffffff
const STORED = 0
const DEFLATED = 8
const MIB = 1024 * 1024
const PIECE = MIB
/** Metadata that operating systems add. */
const NOISE = /(^|\/)(__MACOSX\/|\.DS_Store$|Thumbs\.db$|desktop\.ini$)/
const UNSAFE_NAME = /^\/|^[A-Za-z]:|(^|\/)\.\.(\/|$)|[\u0000-\u001f\u007f]/
/**
 * Most tools write UTF-8 names, older Windows ones the local encoding. Some say UTF-8 and write the other, so the
 * bytes decide, not the mark of the archive.
 */
const NAME_ENCODINGS = ['utf-8', 'shift_jis'] as const

export interface ArchiveLimits {
  readonly files: number
  /** All files together, unpacked. */
  readonly expandedBytes: number
  /** How much larger than its packed form a file of more than 1 MiB may be. */
  readonly expansionRatio: number
}

/** Bytes that are read in pieces, for example from several stored parts. */
export interface ByteSource {
  readonly size: number
  read(offset: number, length: number): Promise<Uint8Array>
}

export interface ArchiveEntry {
  readonly name: string
  readonly size: number
}

export interface MigrationArchive {
  /** Regular files in the order of the archive, without links and system files. */
  readonly entries: readonly ArchiveEntry[]
  /** What is worth telling about the archive itself. */
  readonly findings: readonly MigrationFinding[]
  has(name: string): boolean
  /** Unpacks a file piece by piece, for parsers that can work on a stream. */
  stream(name: string): AsyncIterable<Uint8Array>
  bytes(name: string, maxBytes: number): Promise<Uint8Array>
  /** UTF-8 text. Bytes that are not UTF-8 become replacement characters. */
  text(name: string, maxBytes: number): Promise<string>
  /**
   * An archive that stands inside this one, such as a part of a large export.
   * What it holds counts against the same limits, and it cannot hold archives to
   * open in turn.
   */
  nested(name: string): Promise<MigrationArchive>
  /** Gives back the disk that archives inside this one take. Reading them again unpacks them again. */
  close(): Promise<void>
}

/** A packed archive inside an archive is unpacked into a temporary file. One that is only stored is read where it is. */
const MAX_PACKED_INNER = 256 * 1024 * 1024

interface StoredEntry extends ArchiveEntry {
  readonly packedSize: number
  readonly offset: number
  readonly method: number
  readonly crc: number
}

const damaged = (detail: string): MigrationSourceError =>
  new MigrationSourceError('archive-damaged', `The archive is damaged: ${detail}`)

const viewOf = (bytes: Uint8Array): DataView => new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)

const uint64 = (view: DataView, at: number): number => {
  const value = view.getBigUint64(at, true)
  if (value > BigInt(Number.MAX_SAFE_INTEGER)) throw damaged('a size is out of range')
  return Number(value)
}

const readExactly = async (source: ByteSource, offset: number, length: number): Promise<Uint8Array> => {
  if (offset < 0 || length < 0 || offset + length > source.size) throw damaged('it ends too early')
  const bytes = await source.read(offset, length)
  if (bytes.byteLength !== length) throw damaged('it ends too early')
  return bytes
}

interface Directory {
  readonly offset: number
  readonly size: number
  readonly count: number
}

const directoryIn64 = async (source: ByteSource, endOffset: number): Promise<Directory> => {
  const locator = viewOf(await readExactly(source, endOffset - LOCATOR_SIZE, LOCATOR_SIZE))
  if (locator.getUint32(0, true) !== DIRECTORY_LOCATOR_64) throw damaged('its list of files is missing')
  const end = viewOf(await readExactly(source, uint64(locator, 8), 56))
  if (end.getUint32(0, true) !== DIRECTORY_END_64) throw damaged('its list of files is missing')
  return { count: uint64(end, 32), size: uint64(end, 40), offset: uint64(end, 48) }
}

const findDirectory = async (source: ByteSource): Promise<Directory> => {
  const tailSize = Math.min(source.size, DIRECTORY_END_SIZE + MAX_COMMENT)
  const tail = viewOf(await readExactly(source, source.size - tailSize, tailSize))
  for (let at = tailSize - DIRECTORY_END_SIZE; at >= 0; at -= 1) {
    if (tail.getUint32(at, true) !== DIRECTORY_END || at + DIRECTORY_END_SIZE + tail.getUint16(at + 20, true) !== tailSize) continue
    const count = tail.getUint16(at + 10, true)
    const size = tail.getUint32(at + 12, true)
    const offset = tail.getUint32(at + 16, true)
    const endOffset = source.size - tailSize + at
    const directory = count === 0xffff || size === IN_ZIP64 || offset === IN_ZIP64
      ? await directoryIn64(source, endOffset)
      : { count, size, offset }
    if (directory.offset + directory.size > endOffset) throw damaged('its list of files is missing')
    return directory
  }
  throw new MigrationSourceError('not-an-archive', 'The file is not a ZIP archive, or its end is missing.')
}

const decodeName = (bytes: Uint8Array): string => {
  for (const encoding of NAME_ENCODINGS) {
    try {
      return new TextDecoder(encoding, { fatal: true }).decode(bytes)
    } catch {
      // Try the next one.
    }
  }
  return new TextDecoder().decode(bytes)
}

/** Values that do not fit into 32 bits are in an extra field, in a fixed order and only as far as they are needed. */
const largeValues = (extra: DataView, needed: readonly boolean[]): number[] => {
  for (let at = 0; at + 4 <= extra.byteLength; at += 4 + extra.getUint16(at + 2, true)) {
    if (extra.getUint16(at, true) !== 1) continue
    const values = needed.filter(Boolean).map((_, index) => at + 4 + index * 8)
    if (values.some((start) => start + 8 > extra.byteLength)) break
    return values.map((start) => uint64(extra, start))
  }
  if (needed.some(Boolean)) throw damaged('the size of a file is missing')
  return []
}

interface DirectoryEntry extends StoredEntry {
  readonly encrypted: boolean
  readonly isLink: boolean
}

const parseEntry = (bytes: Uint8Array): DirectoryEntry => {
  const view = viewOf(bytes)
  const flags = view.getUint16(8, true)
  const nameEnd = ENTRY_SIZE + view.getUint16(28, true)
  const name = decodeName(bytes.subarray(ENTRY_SIZE, nameEnd)).replaceAll('\\', '/')
  const plain = [view.getUint32(24, true), view.getUint32(20, true), view.getUint32(42, true)]
  const large = largeValues(viewOf(bytes.subarray(nameEnd, nameEnd + view.getUint16(30, true))), plain.map((value) => value === IN_ZIP64))
  const [size = 0, packedSize = 0, offset = 0] = plain.map((value) => (value === IN_ZIP64 ? large.shift() ?? 0 : value))
  const madeOnUnix = view.getUint16(4, true) >> 8 === 3
  return {
    name, size, packedSize, offset,
    method: view.getUint16(10, true),
    crc: view.getUint32(16, true),
    encrypted: (flags & 1) === 1,
    isLink: madeOnUnix && ((view.getUint32(38, true) >>> 16) & 0xf000) === 0xa000,
  }
}

async function* readDirectory(source: ByteSource, directory: Directory): AsyncGenerator<DirectoryEntry> {
  let position = directory.offset
  const end = directory.offset + directory.size
  let buffer: Uint8Array = new Uint8Array()
  const fill = async (needed: number): Promise<void> => {
    if (buffer.byteLength >= needed) return
    const more = await readExactly(source, position, Math.min(Math.max(PIECE, needed - buffer.byteLength), end - position))
    position += more.byteLength
    buffer = Buffer.concat([buffer, more])
    if (buffer.byteLength < needed) throw damaged('its list of files ends too early')
  }
  for (let index = 0; index < directory.count; index += 1) {
    await fill(ENTRY_SIZE)
    const view = viewOf(buffer)
    if (view.getUint32(0, true) !== DIRECTORY_ENTRY) throw damaged('its list of files cannot be read')
    const length = ENTRY_SIZE + view.getUint16(28, true) + view.getUint16(30, true) + view.getUint16(32, true)
    await fill(length)
    yield parseEntry(buffer.subarray(0, length))
    buffer = buffer.subarray(length)
  }
}

const checkEntry = (entry: DirectoryEntry, limits: ArchiveLimits): void => {
  if (UNSAFE_NAME.test(entry.name)) {
    throw new MigrationSourceError('unsafe-path', 'The archive contains a file whose name points outside of it.')
  }
  if (entry.encrypted) throw new MigrationSourceError('archive-encrypted', 'The archive is protected with a password.')
  if (entry.size > MIB && entry.size > entry.packedSize * limits.expansionRatio) {
    throw new MigrationSourceError('expansion-ratio', 'A file in the archive would become suspiciously large when it is unpacked.')
  }
}

/** Files that share their packed bytes are how a small archive unpacks to a huge size. */
const checkOverlaps = (entries: readonly StoredEntry[], directoryOffset: number): void => {
  let end = 0
  for (const entry of [...entries].sort((left, right) => left.offset - right.offset)) {
    if (entry.offset < end) throw new MigrationSourceError('overlapping-files', 'Files in the archive overlap.')
    end = entry.offset + LOCAL_FILE_SIZE + entry.packedSize
  }
  if (end > directoryOffset) throw damaged('a file is longer than the archive')
}

const listEntries = async (source: ByteSource, limits: ArchiveLimits) => {
  const directory = await findDirectory(source)
  if (directory.count > limits.files) {
    throw new MigrationSourceError('too-many-files', `The archive contains more than ${limits.files} files.`)
  }
  const all: StoredEntry[] = []
  const files = new Map<string, StoredEntry>()
  let expanded = 0
  let links = 0
  let duplicates = 0
  for await (const entry of readDirectory(source, directory)) {
    checkEntry(entry, limits)
    all.push(entry)
    expanded += entry.size
    if (expanded > limits.expandedBytes) {
      throw new MigrationSourceError('expanded-size', 'The archive is too large when it is unpacked.')
    }
    if (entry.isLink) links += 1
    else if (files.has(entry.name)) duplicates += 1
    else if (!entry.name.endsWith('/') && !NOISE.test(entry.name)) files.set(entry.name, entry)
  }
  checkOverlaps(all, directory.offset)
  const findings: MigrationFinding[] = []
  if (links) findings.push({ severity: 'warning', code: 'links-ignored', message: 'Symbolic links in the archive are ignored.', count: links })
  if (duplicates) {
    findings.push({
      severity: 'warning', code: 'duplicate-files', count: duplicates,
      message: 'The archive contains several files with the same name. Only the first one is read.',
    })
  }
  return { files, findings, directoryOffset: directory.offset }
}

async function* packedPieces(source: ByteSource, start: number, length: number): AsyncGenerator<Uint8Array> {
  for (let done = 0; done < length; done += PIECE) yield await readExactly(source, start + done, Math.min(PIECE, length - done))
}

async function* inflate(packed: AsyncIterable<Uint8Array>): AsyncGenerator<Uint8Array> {
  const inflater = createInflateRaw()
  const finished = pipeline(Readable.from(packed), inflater)
  // The error reaches the loop below as well. This only keeps it from counting as unhandled.
  finished.catch(() => undefined)
  try {
    for await (const piece of inflater) yield piece as Uint8Array
  } catch (error) {
    throw error instanceof MigrationSourceError ? error : damaged('a file cannot be unpacked')
  } finally {
    inflater.destroy()
  }
}

/** Also ends a file that unpacks to more than the archive says. */
async function* verified(entry: StoredEntry, content: AsyncIterable<Uint8Array>): AsyncGenerator<Uint8Array> {
  let size = 0
  let checksum = 0
  for await (const piece of content) {
    size += piece.byteLength
    if (size > entry.size) throw damaged('a file is larger than it says')
    checksum = crc32(piece, checksum)
    yield piece
  }
  if (size !== entry.size || checksum !== entry.crc) throw damaged('a file does not match its checksum')
}

/** By number: a `FileHandle` that is dropped without being closed is an error when it is collected. */
const openFile = promisify(open)
const readFrom = promisify(read)
const writeTo = promisify(write)
const closeFile = promisify(close)

const temporaryFile = async (): Promise<number> => {
  const path = join(tmpdir(), `kawaii-wiki-part-${randomUUID()}`)
  const file = await openFile(path, 'wx+', 0o600)
  try {
    await unlink(path)
  } catch (error) {
    await closeFile(file)
    throw error
  }
  return file
}

/**
 * Where the packed archives inside an archive are unpacked: one temporary file,
 * read a piece at a time, so that neither the memory nor the open files grow
 * with their number. It loses its name as soon as it is open, so nothing stays
 * behind.
 */
const createSpool = () => {
  let file: Promise<number> | null = null
  let end = 0
  return {
    /** Room for a part of this size, which is filled with `content` when it is first read. */
    add(size: number, content: () => AsyncIterable<Uint8Array>): ByteSource {
      const start = end
      end += size
      let unpacked: { readonly into: Promise<number>; readonly ready: Promise<number> } | null = null
      const unpack = async (into: Promise<number>): Promise<number> => {
        const opened = await into
        let at = start
        for await (const piece of content()) {
          for (let done = 0; done < piece.byteLength;) {
            const { bytesWritten } = await writeTo(opened, piece, done, piece.byteLength - done, at)
            done += bytesWritten
            at += bytesWritten
          }
        }
        return opened
      }
      return {
        size,
        async read(offset, length) {
          const into = (file ??= temporaryFile().catch((error: unknown) => {
            file = null
            throw error
          }))
          if (unpacked?.into !== into) unpacked = { into, ready: unpack(into) }
          const opened = await unpacked.ready.catch((error: unknown) => {
            unpacked = null
            throw error
          })
          const buffer = Buffer.alloc(Math.max(0, Math.min(length, size - offset)))
          for (let done = 0; done < buffer.length;) {
            const { bytesRead } = await readFrom(opened, buffer, done, buffer.length - done, start + offset + done)
            if (!bytesRead) throw damaged('it ends too early')
            done += bytesRead
          }
          return buffer
        },
      }
    },
    async close(): Promise<void> {
      const opened = await file?.catch(() => null)
      file = null
      if (typeof opened === 'number') await closeFile(opened)
    },
  }
}

const openAt = async (source: ByteSource, limits: ArchiveLimits, isInner: boolean): Promise<MigrationArchive> => {
  const { files, findings, directoryOffset } = await listEntries(source, limits)

  /** Where the packed bytes of a file begin. */
  const startOf = async (entry: StoredEntry): Promise<number> => {
    const header = viewOf(await readExactly(source, entry.offset, LOCAL_FILE_SIZE))
    if (header.getUint32(0, true) !== LOCAL_FILE) throw damaged('a file cannot be found')
    const start = entry.offset + LOCAL_FILE_SIZE + header.getUint16(26, true) + header.getUint16(28, true)
    if (start + entry.packedSize > directoryOffset) throw damaged('a file is longer than the archive')
    if (entry.method !== STORED && entry.method !== DEFLATED) {
      throw new MigrationSourceError('compression', 'A file in the archive is packed in a way that is not supported.')
    }
    return start
  }

  const entryOf = (name: string): StoredEntry => {
    const entry = files.get(name)
    if (!entry) throw new MigrationSourceError('missing-file', 'The archive has no such file.')
    return entry
  }

  async function* stream(name: string): AsyncGenerator<Uint8Array> {
    const entry = entryOf(name)
    const packed = packedPieces(source, await startOf(entry), entry.packedSize)
    yield* verified(entry, entry.method === DEFLATED ? inflate(packed) : packed)
  }

  const bytes = async (name: string, maxBytes: number): Promise<Uint8Array> => {
    if ((files.get(name)?.size ?? 0) > maxBytes) throw new MigrationSourceError('too-large', 'The file is too large.')
    const pieces: Uint8Array[] = []
    for await (const piece of stream(name)) pieces.push(piece)
    return Buffer.concat(pieces)
  }

  const innerSource = async (entry: StoredEntry): Promise<ByteSource> => {
    if (entry.method === STORED && entry.size === entry.packedSize) {
      const start = await startOf(entry)
      return { size: entry.size, read: (offset, length) => readExactly(source, start + offset, Math.min(length, entry.size - offset)) }
    }
    if (entry.size > MAX_PACKED_INNER) {
      throw new MigrationSourceError(
        'archive-part-too-large',
        'A part inside the archive is too large to be unpacked here. Unpack the download, put the files of all parts into one ZIP, and upload that.',
      )
    }
    return spool.add(entry.size, () => stream(entry.name))
  }
  const spool = createSpool()

  // What is left of the limits for the archives inside this one.
  const left = { files: limits.files - files.size, expandedBytes: limits.expandedBytes - [...files.values()].reduce((sum, { size }) => sum + size, 0) }
  const inside = new Map<string, MigrationArchive>()
  const nested = async (name: string): Promise<MigrationArchive> => {
    if (isInner) throw new MigrationSourceError('archive-nested', 'The archive holds archives inside archives inside it.')
    const known = inside.get(name)
    if (known) return known
    const opened = await openAt(await innerSource(entryOf(name)), { ...limits, ...left }, true)
    left.files -= opened.entries.length
    left.expandedBytes -= opened.entries.reduce((sum, { size }) => sum + size, 0)
    inside.set(name, opened)
    return opened
  }

  return {
    entries: [...files.values()].map(({ name, size }) => ({ name, size })),
    findings,
    has: (name) => files.has(name),
    stream,
    bytes,
    text: async (name, maxBytes) => new TextDecoder().decode(await bytes(name, maxBytes)),
    nested,
    close: () => spool.close(),
  }
}

export const openArchive = (source: ByteSource, limits: ArchiveLimits): Promise<MigrationArchive> => openAt(source, limits, false)
