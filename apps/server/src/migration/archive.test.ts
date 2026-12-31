import { describe, expect, test } from 'bun:test'
import { randomBytes } from 'node:crypto'
import { crc32, deflateRawSync } from 'node:zlib'
import { existsSync, readdirSync } from 'node:fs'
import { zipSync } from 'fflate'
import { openArchive, type ArchiveLimits, type ByteSource } from './archive.ts'
import { MigrationSourceError } from './errors.ts'
import { zipOf } from './test-support.ts'

const LIMITS: ArchiveLimits = { files: 100, expandedBytes: 512 * 1024 * 1024, expansionRatio: 200 }
const MIB = 1024 * 1024

const sourceOf = (bytes: Uint8Array): ByteSource =>
  ({ size: bytes.byteLength, read: async (offset, length) => bytes.subarray(offset, offset + length) })

const codeOf = async (work: Promise<unknown>): Promise<string> => {
  try {
    await work
  } catch (error) {
    if (error instanceof MigrationSourceError) return error.code
    throw error
  }
  return 'fine'
}

describe('an archive inside an archive', () => {
  const open = (bytes: Uint8Array, limits: Partial<ArchiveLimits> = {}) => openArchive(sourceOf(bytes), { ...LIMITS, ...limits })

  test('is read like any other, and can hold no further one to open', async () => {
    const part = zipOf({ 'a.md': 'A', 'b.zip': zipOf({ 'c.md': 'C' }) })
    const outer = await open(zipOf({ 'part.zip': part }))
    const inner = await outer.nested('part.zip')
    expect(inner.entries.map(({ name }) => name).sort()).toEqual(['a.md', 'b.zip'])
    expect(await inner.text('a.md', 100)).toBe('A')
    expect(await codeOf(inner.nested('b.zip'))).toBe('archive-nested')
  })

  test('counts against the limits of the whole', async () => {
    const part = zipOf({ 'a.md': 'A', 'b.md': 'B' })
    const outer = await open(zipOf({ 'one.zip': part, 'two.zip': part }), { files: 5 })
    await outer.nested('one.zip')
    expect(await codeOf(outer.nested('two.zip'))).not.toBe('fine')
  })

  test('takes one open file for however many packed parts there are', async () => {
    const names = Array.from({ length: 40 }, (_, index) => `${index}.zip`)
    const outer = await open(zipOf(Object.fromEntries(names.map((name, index) => [name, zipOf({ 'a.md': `page ${index} `.repeat(50) })]))))
    const openFiles = (): number => (existsSync('/proc/self/fd') ? readdirSync('/proc/self/fd').length : 0)
    const before = openFiles()

    const parts = []
    for (const name of names) parts.push(await outer.nested(name))
    expect(openFiles() - before).toBeLessThan(5)
    // And again, after the file was given back.
    for (const _round of [1, 2]) {
      for (const [index, part] of parts.entries()) expect(await part.text('a.md', 1_000)).toStartWith(`page ${index} `)
      await outer.close()
    }
  })

  test('is read from a file when it was packed, not held in memory, and again after it was closed', async () => {
    const size = 64 * MIB
    // A part of a large file that is only stored, packed into the archive: small to upload, large once unpacked.
    const upload = (): Uint8Array => {
      const piece = randomBytes(16 * 1024)
      const large = new Uint8Array(size)
      for (let at = 0; at < size; at += piece.length) large.set(piece, at)
      return zipOf({ 'part.zip': zipSync({ 'a.md': new TextEncoder().encode('A'), 'large.bin': large }, { level: 0 }) })
    }
    const outer = await open(upload(), { expansionRatio: 1_000 })
    Bun.gc(true)
    const before = process.memoryUsage().arrayBuffers

    const inner = await outer.nested('part.zip')
    expect(await inner.text('a.md', 100)).toBe('A')
    Bun.gc(true)
    expect(process.memoryUsage().arrayBuffers - before).toBeLessThan(size / 2)

    await outer.close()
    expect(await inner.text('a.md', 100)).toBe('A')
    await outer.close()
  })
})

interface Entry {
  readonly name: string | Uint8Array
  readonly content?: Uint8Array
  readonly flags?: number
  readonly mode?: number
  readonly method?: number
  /** What the archive claims, when it lies. */
  readonly size?: number
  readonly crc?: number
  /** Uses the packed bytes of the entry with this index. */
  readonly sharedWith?: number
  readonly large?: boolean
}

/** Archives that no ordinary tool writes. */
const archiveOf = (entries: readonly Entry[]): Uint8Array => {
  const parts: Buffer[] = []
  const directory: Buffer[] = []
  const offsets: number[] = []
  let at = 0
  for (const { name, content = new Uint8Array(), flags = 0x800, mode = 0o100644, method = 8, size, crc, sharedWith, large } of entries) {
    const nameBytes = Buffer.from(name as Uint8Array)
    const packed = method === 8 ? deflateRawSync(content) : Buffer.from(content)
    const offset = sharedWith === undefined ? at : offsets[sharedWith]!
    offsets.push(offset)
    if (sharedWith === undefined) {
      const header = Buffer.alloc(30)
      header.writeUInt32LE(0x04034b50, 0)
      header.writeUInt16LE(nameBytes.length, 26)
      parts.push(header, nameBytes, packed)
      at += 30 + nameBytes.length + packed.length
    }
    const extra = Buffer.alloc(large ? 28 : 0)
    const claimed = size ?? content.byteLength
    if (large) {
      extra.writeUInt16LE(1, 0)
      extra.writeUInt16LE(24, 2)
      extra.writeBigUInt64LE(BigInt(claimed), 4)
      extra.writeBigUInt64LE(BigInt(packed.length), 12)
      extra.writeBigUInt64LE(BigInt(offset), 20)
    }
    const entry = Buffer.alloc(46)
    entry.writeUInt32LE(0x02014b50, 0)
    entry.writeUInt16LE(3 << 8, 4)
    entry.writeUInt16LE(flags, 8)
    entry.writeUInt16LE(method, 10)
    entry.writeUInt32LE(crc ?? crc32(content), 16)
    entry.writeUInt32LE(large ? 0xffffffff : packed.length, 20)
    entry.writeUInt32LE(large ? 0xffffffff : claimed, 24)
    entry.writeUInt16LE(nameBytes.length, 28)
    entry.writeUInt16LE(extra.length, 30)
    entry.writeUInt32LE((mode << 16) >>> 0, 38)
    entry.writeUInt32LE(large ? 0xffffffff : offset, 42)
    directory.push(entry, nameBytes, extra)
  }
  const list = Buffer.concat(directory)
  const end = Buffer.alloc(22)
  end.writeUInt32LE(0x06054b50, 0)
  end.writeUInt16LE(entries.length, 10)
  end.writeUInt32LE(list.length, 12)
  end.writeUInt32LE(at, 16)
  return Buffer.concat([...parts, list, end])
}

const text = (value: string): Uint8Array => new TextEncoder().encode(value)
const openEntries = (entries: readonly Entry[], limits: Partial<ArchiveLimits> = {}) =>
  openArchive(sourceOf(archiveOf(entries)), { ...LIMITS, ...limits })

describe('archives', () => {
  test('are read by name, stored or packed, small or in the format for large files', async () => {
    const archive = await openArchive(sourceOf(zipOf({ 'a.md': 'one', 'ordner/ü.md': 'zwei' })), LIMITS)
    expect(archive.entries).toEqual([{ name: 'a.md', size: 3 }, { name: 'ordner/ü.md', size: 4 }])
    expect(await archive.text('ordner/ü.md', 10)).toBe('zwei')
    expect(archive.has('b.md')).toBe(false)
    expect(await codeOf(archive.text('b.md', 10))).toBe('missing-file')

    const other = await openEntries([
      { name: 'stored.txt', content: text('as it is'), method: 0 },
      { name: 'large.txt', content: text('with long sizes'), large: true },
    ])
    expect(await other.text('stored.txt', 100)).toBe('as it is')
    expect(await other.text('large.txt', 100)).toBe('with long sizes')
  })

  // The second says UTF-8 and is not, which some tools write.
  test.each([0, 0x800])('may name their files in an older encoding, marked %p', async (flags) => {
    // 議事録.md in Shift_JIS, as Windows writes it.
    const name = new Uint8Array([0x8b, 0x63, 0x8e, 0x96, 0x98, 0x5e, 0x2e, 0x6d, 0x64])
    const archive = await openEntries([{ name, content: text('x'), flags }])
    expect(archive.entries.map((entry) => entry.name)).toEqual(['議事録.md'])
  })

  test('may contain a comment, folders and files of the operating system', async () => {
    const archive = await openEntries([
      { name: 'docs/' }, { name: '__MACOSX/a.md', content: text('x') }, { name: 'docs/.DS_Store', content: text('x') }, { name: 'docs/a.md', content: text('x') },
    ])
    expect(archive.entries.map(({ name }) => name)).toEqual(['docs/a.md'])
    expect(archive.findings).toEqual([])
  })

  test.each([
    '../../etc/passwd', 'docs/../../a.md', '/etc/passwd', 'C:\\Windows\\a.md', 'docs\\..\\..\\a.md', 'a\u0000.md',
  ])('are refused as a whole for the name %p', async (name) => {
    expect(await codeOf(openEntries([{ name: 'fine.md' }, { name }]))).toBe('unsafe-path')
  })

  test('never follow links, and say so', async () => {
    const archive = await openEntries([
      { name: 'link.md', content: text('/etc/passwd'), mode: 0o120777 }, { name: 'a.md', content: text('first') }, { name: 'a.md', content: text('second') },
    ])
    expect(archive.entries.map(({ name }) => name)).toEqual(['a.md'])
    expect(await archive.text('a.md', 10)).toBe('first')
    expect(archive.findings.map(({ code, count }) => [code, count])).toEqual([['links-ignored', 1], ['duplicate-files', 1]])
  })

  test('are refused when they would become too large', async () => {
    const zeros = new Uint8Array(20 * MIB)
    expect(await codeOf(openEntries([{ name: 'a', content: zeros }]))).toBe('expansion-ratio')
    expect(await codeOf(openEntries([{ name: 'a', content: zeros }], { expansionRatio: 1e9, expandedBytes: 19 * MIB }))).toBe('expanded-size')
    expect(await codeOf(openEntries([{ name: 'a' }, { name: 'b' }], { files: 1 }))).toBe('too-many-files')
    const shared = Array.from({ length: 50 }, (_, index) => ({ name: `f${index}`, content: text('x'.repeat(1_000)), ...(index ? { sharedWith: 0 } : {}) }))
    expect(await codeOf(openEntries(shared))).toBe('overlapping-files')
  })

  test('that lie about a size or a checksum are noticed while they are unpacked', async () => {
    const larger = await openEntries([{ name: 'a', content: new Uint8Array(5 * MIB), size: 10 }])
    expect(await codeOf(larger.bytes('a', 100 * MIB))).toBe('archive-damaged')
    const smaller = await openEntries([{ name: 'a', content: text('abc'), size: 5 }])
    expect(await codeOf(smaller.bytes('a', 100))).toBe('archive-damaged')
    const changed = await openEntries([{ name: 'a', content: text('abc'), crc: 1 }])
    expect(await codeOf(changed.bytes('a', 100))).toBe('archive-damaged')
    const fine = await openEntries([{ name: 'a', content: text('abcdef') }])
    expect(await codeOf(fine.bytes('a', 5))).toBe('too-large')
  })

  test('with a password, of another kind or cut off are told apart', async () => {
    expect(await codeOf(openEntries([{ name: 'a', content: text('x'), flags: 1 }]))).toBe('archive-encrypted')
    expect(await codeOf(openArchive(sourceOf(text('%PDF-1.7 and so on, long enough for an end record')), LIMITS))).toBe('not-an-archive')
    expect(await codeOf(openArchive(sourceOf(new Uint8Array()), LIMITS))).toBe('not-an-archive')
    const whole = zipOf({ 'a.md': 'x'.repeat(5_000) })
    expect(await codeOf(openArchive(sourceOf(whole.subarray(0, whole.byteLength - 30)), LIMITS))).toBe('not-an-archive')
    expect(await codeOf(openArchive(sourceOf(whole.subarray(10)), LIMITS))).toBe('archive-damaged')
    expect(await codeOf((await openEntries([{ name: 'a', content: text('x'), method: 12 }])).bytes('a', 10))).toBe('compression')
  })

  test('are never in memory as a whole', async () => {
    // 1 GiB that exists only as a rule for its bytes: one stored file with a list after it.
    const size = 1024 * MIB
    const name = Buffer.from('huge.bin')
    const head = Buffer.alloc(30 + name.length)
    head.writeUInt32LE(0x04034b50, 0)
    head.writeUInt16LE(name.length, 26)
    name.copy(head, 30)
    const piece = new Uint8Array(MIB)
    let checksum = 0
    for (let at = 0; at < size; at += MIB) checksum = crc32(piece, checksum)
    const list = Buffer.from(archiveOf([{ name, method: 0, size, crc: checksum }]).subarray(30 + name.length))
    list.writeUInt32LE(size, 20)
    list.writeUInt32LE(head.length + size, list.length - 6)
    let largest = 0
    const source: ByteSource = {
      size: head.length + size + list.length,
      async read(offset, length) {
        largest = Math.max(largest, length)
        const bytes = new Uint8Array(length)
        const copy = (part: Uint8Array, start: number) => {
          const from = Math.max(0, offset - start)
          if (start + from < offset + length && from < part.byteLength) bytes.set(part.subarray(from, from + offset + length - Math.max(offset, start)), Math.max(0, start - offset))
        }
        copy(head, 0)
        copy(list, head.length + size)
        return bytes
      },
    }
    const archive = await openArchive(source, { ...LIMITS, expandedBytes: 2 * size })
    let total = 0
    for await (const part of archive.stream('huge.bin')) total += part.byteLength
    expect(total).toBe(size)
    expect(largest).toBeLessThanOrEqual(MIB)
  }, 60_000)
})
