/**
 * A ZIP that holds files as they are, to send several of them as one. The same
 * files give the same bytes in any order, so that an upload that was cut off
 * can go on after somebody chose them again. The files are not copied into
 * memory: the result points at them.
 */
export interface StoredZipFile {
  readonly name: string
  readonly content: Blob
}

/** Without ZIP64, which nothing that is uploaded here needs. */
const MAX_BYTES = 0xffff_0000
const MAX_FILES = 0xfff0
/** 1 January 1980, the first day that a ZIP can name: the same for every file. */
const DOS_DATE = 0x21
/** The names are UTF-8. */
const UTF8 = 0x800

const CRC_TABLE = Uint32Array.from({ length: 256 }, (_, byte) => {
  let value = byte
  for (let bit = 0; bit < 8; bit += 1) value = value & 1 ? 0xedb8_8320 ^ (value >>> 1) : value >>> 1
  return value >>> 0
})

const crcOf = (bytes: Uint8Array): number => {
  let crc = 0xffff_ffff
  for (let at = 0; at < bytes.length; at += 1) crc = CRC_TABLE[(crc ^ bytes[at]!) & 0xff]! ^ (crc >>> 8)
  return (crc ^ 0xffff_ffff) >>> 0
}

/** Little-endian numbers of two or four bytes, in order, and then the name. */
const record = (values: ReadonlyArray<readonly [bytes: 2 | 4, value: number]>, name: Uint8Array): Uint8Array<ArrayBuffer> => {
  const length = values.reduce((sum, [bytes]) => sum + bytes, 0)
  const out = new Uint8Array(length + name.length)
  const view = new DataView(out.buffer)
  let at = 0
  for (const [bytes, value] of values) {
    if (bytes === 2) view.setUint16(at, value, true)
    else view.setUint32(at, value, true)
    at += bytes
  }
  out.set(name, length)
  return out
}

/** A name that another file has taken gets a number, before its extension. */
const unique = (name: string, taken: Set<string>): string => {
  const dot = name.lastIndexOf('.')
  const [stem, extension] = dot > 0 ? [name.slice(0, dot), name.slice(dot)] : [name, '']
  let next = name
  for (let number = 2; taken.has(next.toLowerCase()); number += 1) next = `${stem} (${number})${extension}`
  taken.add(next.toLowerCase())
  return next
}

/** Null when there is more than such a ZIP can hold. */
export const storedZip = async (files: readonly StoredZipFile[]): Promise<Blob | null> => {
  if (files.length > MAX_FILES || files.reduce((sum, { content }) => sum + content.size, 0) > MAX_BYTES) return null
  const read = []
  // One after another, so that only one file at a time is in memory.
  for (const { name, content } of files) {
    read.push({ name: name.replaceAll('\\', '_').replaceAll('/', '_'), content, crc: crcOf(new Uint8Array(await content.arrayBuffer())) })
  }
  // By code units, which every browser does alike, and then by content.
  read.sort((left, right) => (left.name < right.name ? -1 : left.name > right.name ? 1 : left.content.size - right.content.size || left.crc - right.crc))

  const taken = new Set<string>()
  const parts: BlobPart[] = []
  const directory: Uint8Array<ArrayBuffer>[] = []
  let offset = 0
  for (const { name, content, crc } of read) {
    const written = new TextEncoder().encode(unique(name, taken))
    const size = content.size
    const local = record([[4, 0x0403_4b50], [2, 20], [2, UTF8], [2, 0], [2, 0], [2, DOS_DATE], [4, crc], [4, size], [4, size], [2, written.length], [2, 0]], written)
    directory.push(record([
      [4, 0x0201_4b50], [2, 20], [2, 20], [2, UTF8], [2, 0], [2, 0], [2, DOS_DATE], [4, crc], [4, size], [4, size],
      [2, written.length], [2, 0], [2, 0], [2, 0], [2, 0], [4, 0], [4, offset],
    ], written))
    parts.push(local, content)
    offset += local.length + size
  }
  const listed = directory.reduce((sum, { length }) => sum + length, 0)
  const end = record([[4, 0x0605_4b50], [2, 0], [2, 0], [2, read.length], [2, read.length], [4, listed], [4, offset], [2, 0]], new Uint8Array())
  return new Blob([...parts, ...directory, end], { type: 'application/zip' })
}
