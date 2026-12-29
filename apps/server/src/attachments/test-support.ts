/**
 * PDF and DOCX files for tests, built in code. Only Node built-ins are used, so
 * that the container smoke test can run this file without installed packages.
 */
import { createHash } from 'node:crypto'
import { crc32, deflateRawSync, deflateSync } from 'node:zlib'

// --- PDF -------------------------------------------------------------------

const md5 = (...parts: Uint8Array[]): Buffer => createHash('md5').update(Buffer.concat(parts)).digest()

const rc4 = (key: Uint8Array, data: Uint8Array): Buffer => {
  const state = Uint8Array.from({ length: 256 }, (_, index) => index)
  for (let i = 0, j = 0; i < 256; i += 1) {
    j = (j + state[i]! + key[i % key.length]!) & 255
    ;[state[i], state[j]] = [state[j]!, state[i]!]
  }
  const out = Buffer.alloc(data.length)
  for (let n = 0, i = 0, j = 0; n < data.length; n += 1) {
    i = (i + 1) & 255
    j = (j + state[i]!) & 255
    ;[state[i], state[j]] = [state[j]!, state[i]!]
    out[n] = data[n]! ^ state[(state[i]! + state[j]!) & 255]!
  }
  return out
}

const PASSWORD_PADDING = Buffer.from('28bf4e5e4e758a4164004e56fffa01082e2e00b6d0683e802f0ca9fe6453697a', 'hex')
const padPassword = (password: string): Buffer => Buffer.concat([Buffer.from(password, 'latin1'), PASSWORD_PADDING]).subarray(0, 32)

/** The PDF standard security handler, revision 3 (128-bit RC4). */
const pdfEncryption = (userPassword: string) => {
  const id = Buffer.from('0123456789abcdef')
  const permissions = Buffer.from([0xfc, 0xff, 0xff, 0xff])
  const rounds = (key: Buffer, data: Buffer): Buffer => {
    let out = data
    for (let round = 0; round < 20; round += 1) out = rc4(key.map((byte) => byte ^ round), out)
    return out
  }
  const stretch = (hash: Buffer): Buffer => {
    let out = hash
    for (let round = 0; round < 50; round += 1) out = md5(out)
    return out
  }
  const owner = rounds(stretch(md5(padPassword('owner'))), padPassword(userPassword))
  const key = stretch(md5(padPassword(userPassword), owner, permissions, id))
  const user = Buffer.concat([rounds(key, md5(PASSWORD_PADDING, id)), Buffer.alloc(16)])
  return {
    dictionary: `<< /Filter /Standard /V 2 /R 3 /Length 128 /P -4 /O <${owner.toString('hex')}> /U <${user.toString('hex')}> >>`,
    trailer: `/ID [<${id.toString('hex')}> <${id.toString('hex')}>]`,
    encrypt: (object: number, data: Uint8Array): Buffer =>
      rc4(md5(key, Buffer.from([object & 255, object >> 8, 0, 0, 0])), data),
  }
}

export interface PdfFixture {
  /** One text per page. A page without text looks like a scan. */
  readonly pages: readonly string[]
  readonly title?: string
  /** Encrypt the file. An empty password can be opened by everyone. */
  readonly password?: string
  /** Replaces the content of every page, already encoded with `/FlateDecode`, applied `filters` times. */
  readonly rawContent?: { readonly data: Uint8Array; readonly filters: number }
}

const utf16 = (text: string): string => Buffer.from(text, 'utf16le').swap16().toString('hex')

/** Text is written with a Japanese character map that is not part of the file, as many office programs do. */
export const pdfFile = ({ pages, title, password, rawContent }: PdfFixture): Uint8Array<ArrayBuffer> => {
  const encryption = password === undefined ? null : pdfEncryption(password)
  const objects: Buffer[] = []
  const add = (body: string | Buffer): number => objects.push(Buffer.from(body))
  const stream = (data: Uint8Array, filters: number): number => {
    const number = objects.length + 1
    const bytes = encryption ? encryption.encrypt(number, data) : Buffer.from(data)
    const head = `<< /Length ${bytes.length} /Filter [${'/FlateDecode '.repeat(filters)}] >>\nstream\n`
    return add(Buffer.concat([Buffer.from(head), bytes, Buffer.from('\nendstream')]))
  }

  add('<< /Type /Catalog /Pages 2 0 R >>')
  add('') // the page tree, once the pages are known
  add('<< /Type /Font /Subtype /Type0 /BaseFont /Test /Encoding /UniJIS-UTF16-H /DescendantFonts [4 0 R] >>')
  const string = (text: string): string =>
    `<${(encryption ? encryption.encrypt(objects.length + 1, Buffer.from(text)) : Buffer.from(text)).toString('hex')}>`
  add(`<< /Type /Font /Subtype /CIDFontType0 /BaseFont /Test /CIDSystemInfo << /Registry ${string('Adobe')} /Ordering ${string('Japan1')} /Supplement 6 >> /FontDescriptor 5 0 R /DW 1000 >>`)
  add('<< /Type /FontDescriptor /FontName /Test /Flags 4 /FontBBox [0 -200 1000 900] /ItalicAngle 0 /Ascent 900 /Descent -200 /CapHeight 700 /StemV 80 >>')
  const kids = pages.map((text) => {
    const lines = text ? text.split('\n').map((line) => `<${utf16(line)}> Tj T*`).join('\n') : ''
    const content = rawContent
      ? stream(rawContent.data, rawContent.filters)
      : stream(deflateSync(`BT /F1 12 Tf 14 TL 72 720 Td\n${lines}\nET`), 1)
    return add(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents ${content} 0 R /Resources << /Font << /F1 3 0 R >> >> >>`)
  })
  objects[1] = Buffer.from(`<< /Type /Pages /Count ${kids.length} /Kids [${kids.map((kid) => `${kid} 0 R`).join(' ')}] >>`)
  const info = title && !encryption ? add(`<< /Title <feff${utf16(title)}> >>`) : null
  const encrypt = encryption ? add(encryption.dictionary) : null

  const parts = [Buffer.from('%PDF-1.7\n%\xe2\xe3\xcf\xd3\n', 'latin1')]
  let offset = parts[0]!.length
  const offsets = objects.map((body, index) => {
    const start = offset
    const part = Buffer.concat([Buffer.from(`${index + 1} 0 obj\n`), body, Buffer.from('\nendobj\n')])
    parts.push(part)
    offset += part.length
    return start
  })
  parts.push(Buffer.from([
    `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`,
    ...offsets.map((start) => `${String(start).padStart(10, '0')} 00000 n \n`),
    `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R${info ? ` /Info ${info} 0 R` : ''}`,
    encrypt ? ` /Encrypt ${encrypt} 0 R ${encryption!.trailer}` : '',
    ` >>\nstartxref\n${offset}\n%%EOF\n`,
  ].join('')))
  return new Uint8Array(Buffer.concat(parts))
}

/** A small PDF with a page that expands to `bytes` bytes. */
export const overExpandingPdf = (bytes: number): Uint8Array<ArrayBuffer> =>
  pdfFile({ pages: ['x'], rawContent: { data: deflateSync(deflateSync(Buffer.alloc(bytes, ' '), { level: 1 })), filters: 2 } })

// --- DOCX ------------------------------------------------------------------

export interface ZipEntry {
  readonly name: string
  readonly data: string | Uint8Array
  /** The uncompressed size to claim in the archive, when it should be a lie. */
  readonly claimedSize?: number
  readonly encrypted?: boolean
}

export const zipFile = (entries: readonly ZipEntry[]): Uint8Array<ArrayBuffer> => {
  const files: Buffer[] = []
  const directory: Buffer[] = []
  let offset = 0
  for (const entry of entries) {
    const name = Buffer.from(entry.name)
    const data = Buffer.from(entry.data)
    const packed = deflateRawSync(data)
    const fields = Buffer.alloc(26)
    fields.writeUInt16LE(20, 0)
    fields.writeUInt16LE(entry.encrypted ? 1 : 0, 2)
    fields.writeUInt16LE(8, 4)
    fields.writeUInt32LE(crc32(data), 10)
    fields.writeUInt32LE(packed.length, 14)
    fields.writeUInt32LE(entry.claimedSize ?? data.length, 18)
    fields.writeUInt16LE(name.length, 22)
    const file = Buffer.concat([Buffer.from('PK\x03\x04'), fields, name, packed])
    const tail = Buffer.alloc(14)
    tail.writeUInt32LE(offset, 10)
    directory.push(Buffer.concat([Buffer.from('PK\x01\x02'), Buffer.from([20, 0]), fields, tail, name]))
    files.push(file)
    offset += file.length
  }
  const central = Buffer.concat(directory)
  const end = Buffer.alloc(18)
  end.writeUInt16LE(entries.length, 4)
  end.writeUInt16LE(entries.length, 6)
  end.writeUInt32LE(central.length, 8)
  end.writeUInt32LE(offset, 12)
  return new Uint8Array(Buffer.concat([...files, central, Buffer.from('PK\x05\x06'), end]))
}

const escapeXml = (text: string): string => text.replaceAll('&', '&amp;').replaceAll('<', '&lt;')
const WORD_NAMESPACE = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main'
const CONTENT_TYPE = 'application/vnd.openxmlformats-officedocument.wordprocessingml'

export interface DocxFixture {
  readonly paragraphs: readonly string[]
  readonly title?: string
  /** Replaces the main document part. */
  readonly documentXml?: string
  readonly extraEntries?: readonly ZipEntry[]
}

export const docxFile = ({ paragraphs, title, documentXml, extraEntries = [] }: DocxFixture): Uint8Array<ArrayBuffer> => zipFile([
  {
    name: '[Content_Types].xml',
    data: '<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">'
      + '<Default Extension="xml" ContentType="application/xml"/>'
      + '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>'
      + `<Override PartName="/word/document.xml" ContentType="${CONTENT_TYPE}.document.main+xml"/>`
      + `<Override PartName="/word/footnotes.xml" ContentType="${CONTENT_TYPE}.footnotes+xml"/>`
      + '<Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/></Types>',
  },
  {
    name: '_rels/.rels',
    data: '<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
      + '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>',
  },
  {
    name: 'word/document.xml',
    data: documentXml ?? `<?xml version="1.0" encoding="UTF-8"?><w:document xmlns:w="${WORD_NAMESPACE}"><w:body>${
      paragraphs.map((text) => `<w:p><w:r><w:t xml:space="preserve">${escapeXml(text)}</w:t></w:r></w:p>`).join('')
    }</w:body></w:document>`,
  },
  {
    name: 'docProps/core.xml',
    data: `<?xml version="1.0" encoding="UTF-8"?><cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>${escapeXml(title ?? '')}</dc:title></cp:coreProperties>`,
  },
  ...extraEntries,
])

/** What Word writes for a document with a password: an OLE container, not a ZIP. */
export const encryptedDocx = (): Uint8Array<ArrayBuffer> => {
  const bytes = new Uint8Array(2_048)
  bytes.set([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1])
  bytes.set(Buffer.from('EncryptedPackage', 'utf16le'), 1_024)
  return bytes
}
