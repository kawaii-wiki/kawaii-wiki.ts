/**
 * Word and PDF files for tests and for trying the import, built in code, so that
 * the repository holds no document of anybody else.
 */
import { deflateSync } from 'node:zlib'
import { zipFile, type ZipEntry } from '../../attachments/test-support.ts'
import { PNG } from '../test-support.ts'

export { encryptedDocx, overExpandingPdf } from '../../attachments/test-support.ts'

// ----- Word -----

const escapeXml = (value: string): string => value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('"', '&quot;')

const NAMESPACES = [
  'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"',
  'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"',
  'xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing"',
  'xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"',
  'xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture"',
  'xmlns:m="http://schemas.openxmlformats.org/officeDocument/2006/math"',
  'xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006"',
  'xmlns:v="urn:schemas-microsoft-com:vml"',
  'xmlns:o="urn:schemas-microsoft-com:office:office"',
  'xmlns:w14="http://schemas.microsoft.com/office/word/2010/wordml"',
  'xmlns:w15="http://schemas.microsoft.com/office/word/2012/wordml"',
].join(' ')

const xml = (root: string, inner: string): string => `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><${root} ${NAMESPACES}>${inner}</${root}>`

export interface ParagraphOptions {
  readonly style?: string
  readonly list?: readonly [numId: number, level: number]
}

export const run = (text: string, properties = ''): string =>
  `<w:r>${properties ? `<w:rPr>${properties}</w:rPr>` : ''}<w:t xml:space="preserve">${escapeXml(text)}</w:t></w:r>`

export const paragraph = (content: string, { style, list }: ParagraphOptions = {}): string => {
  const properties = (style ? `<w:pStyle w:val="${style}"/>` : '')
    + (list ? `<w:numPr><w:ilvl w:val="${list[1]}"/><w:numId w:val="${list[0]}"/></w:numPr>` : '')
  return `<w:p>${properties ? `<w:pPr>${properties}</w:pPr>` : ''}${content}</w:p>`
}

export const line = (text: string, options?: ParagraphOptions): string => paragraph(run(text), options)

export const table = (rows: ReadonlyArray<readonly string[]>): string =>
  `<w:tbl><w:tblPr><w:tblLook w:firstRow="1"/></w:tblPr>${rows.map((cells) => `<w:tr>${cells.map((cell) => `<w:tc>${line(cell)}</w:tc>`).join('')}</w:tr>`).join('')}</w:tbl>`

/** A picture in the line, named by the relationship `id`. */
export const image = (id: string, description: string): string =>
  `<w:r><w:drawing><wp:inline><wp:docPr id="1" name="Picture 1" descr="${escapeXml(description)}"/><a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:pic><pic:blipFill><a:blip r:embed="${id}"/></pic:blipFill></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r>`

export const chart = (): string =>
  '<w:r><w:drawing><wp:inline><wp:docPr id="2" name="Chart 1"/><a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/chart"/></a:graphic></wp:inline></w:drawing></w:r>'

export const footnoteMark = (id: number): string => `<w:r><w:footnoteReference w:id="${id}"/></w:r>`

export const commented = (id: number, content: string): string =>
  `<w:commentRangeStart w:id="${id}"/>${content}<w:commentRangeEnd w:id="${id}"/><w:r><w:commentReference w:id="${id}"/></w:r>`

export const hyperlink = (id: string, text: string): string => `<w:hyperlink r:id="${id}">${run(text)}</w:hyperlink>`

export interface WordComment {
  readonly id: number
  readonly author: string
  readonly text: string
  readonly replyTo?: number
  readonly done?: boolean
  /** As programs other than Word write it: its paragraph has no id. */
  readonly plain?: boolean
}

export interface WordFile {
  /** The inside of `w:body`. */
  readonly body: string
  /** By id: the text of each footnote. */
  readonly footnotes?: Readonly<Record<number, string>>
  readonly comments?: readonly WordComment[]
  /** By id: an address outside the file. */
  readonly links?: Readonly<Record<string, string>>
  /** By id: a file in `word/`. */
  readonly media?: Readonly<Record<string, readonly [name: string, data: Uint8Array, type?: string]>>
  readonly header?: string
  /** Styles beside the ones of every document, as `w:style` elements. */
  readonly styles?: string
  readonly extra?: readonly ZipEntry[]
}

const STYLES = [
  ['Title', 'Title', ''],
  ['Heading1', 'heading 1', ''],
  ['Heading2', 'heading 2', ''],
  ['Quote', 'Quote', ''],
  ['Code', 'HTML Preformatted', ''],
  ['ListBullet', 'List Bullet', '<w:pPr><w:numPr><w:numId w:val="1"/></w:numPr></w:pPr>'],
] as const

const level = (at: number, format: string, text: string): string =>
  `<w:lvl w:ilvl="${at}"><w:start w:val="1"/><w:numFmt w:val="${format}"/><w:lvlText w:val="${text}"/></w:lvl>`

/** List 1 has bullets, list 2 numbers, list 3 check boxes. */
const NUMBERING = xml('w:numbering', [
  `<w:abstractNum w:abstractNumId="1">${level(0, 'bullet', '•')}${level(1, 'bullet', '◦')}</w:abstractNum>`,
  `<w:abstractNum w:abstractNumId="2">${level(0, 'decimal', '%1.')}${level(1, 'lowerLetter', '%2)')}</w:abstractNum>`,
  `<w:abstractNum w:abstractNumId="3">${level(0, 'bullet', '☐')}</w:abstractNum>`,
  '<w:num w:numId="1"><w:abstractNumId w:val="1"/></w:num>',
  '<w:num w:numId="2"><w:abstractNumId w:val="2"/></w:num>',
  '<w:num w:numId="3"><w:abstractNumId w:val="3"/></w:num>',
].join(''))

const relationship = (id: string, type: string, target: string, external = false): string =>
  `<Relationship Id="${id}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/${type}" Target="${escapeXml(target)}"${external ? ' TargetMode="External"' : ''}/>`

const relationships = (inner: string): string =>
  `<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${inner}</Relationships>`

export const wordFile = ({ body, footnotes = {}, comments = [], links = {}, media = {}, header, styles = '', extra = [] }: WordFile): Uint8Array<ArrayBuffer> => {
  const parts: ZipEntry[] = [
    { name: '[Content_Types].xml', data: '<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>' },
    { name: '_rels/.rels', data: relationships(relationship('rId1', 'officeDocument', 'word/document.xml')) },
    { name: 'word/document.xml', data: xml('w:document', `<w:body>${body}${header === undefined ? '' : '<w:sectPr><w:headerReference w:type="default" r:id="rHeader"/></w:sectPr>'}</w:body>`) },
    {
      name: 'word/styles.xml',
      data: xml('w:styles', STYLES.map(([id, name, more]) => `<w:style w:type="paragraph" w:styleId="${id}"><w:name w:val="${name}"/>${more}</w:style>`).join('') + styles),
    },
    { name: 'word/numbering.xml', data: NUMBERING },
    {
      name: 'word/footnotes.xml',
      data: xml('w:footnotes', Object.entries(footnotes).map(([id, text]) => `<w:footnote w:id="${id}">${line(text)}</w:footnote>`).join('')),
    },
    {
      name: 'word/comments.xml',
      data: xml('w:comments', comments.map(({ id, author, text, plain }) =>
        `<w:comment w:id="${id}" w:author="${escapeXml(author)}" w:date="2026-12-01T10:00:00Z"><w:p${plain ? '' : ` w14:paraId="P${id}"`}>${run(text)}</w:p></w:comment>`).join('')),
    },
    {
      name: 'word/commentsExtended.xml',
      data: xml('w15:commentsEx', comments.map(({ id, replyTo, done }) =>
        `<w15:commentEx w15:paraId="P${id}"${replyTo === undefined ? '' : ` w15:paraIdParent="P${replyTo}"`}${done ? ' w15:done="1"' : ''}/>`).join('')),
    },
    {
      name: 'word/_rels/document.xml.rels',
      data: relationships([
        relationship('rStyles', 'styles', 'styles.xml'),
        relationship('rNumbering', 'numbering', 'numbering.xml'),
        relationship('rFootnotes', 'footnotes', 'footnotes.xml'),
        relationship('rComments', 'comments', 'comments.xml'),
        `<Relationship Id="rExtended" Type="http://schemas.microsoft.com/office/2011/relationships/commentsExtended" Target="commentsExtended.xml"/>`,
        ...Object.entries(links).map(([id, url]) => relationship(id, 'hyperlink', url, true)),
        ...Object.entries(media).map(([id, [name, , type = 'image']]) => relationship(id, type, name)),
        ...(header === undefined ? [] : [relationship('rHeader', 'header', 'header1.xml')]),
      ].join('')),
    },
    ...Object.values(media).map(([name, data]) => ({ name: `word/${name}`, data })),
    ...(header === undefined ? [] : [{ name: 'word/header1.xml', data: xml('w:hdr', line(header)) }]),
    ...extra,
  ]
  return zipFile(parts)
}

/** A document with one of each thing that the import keeps, and a few that it cannot. */
export const sampleWordFile = (): Uint8Array<ArrayBuffer> => wordFile({
  body: [
    line('Release handbook', { style: 'Title' }),
    paragraph(run('How we ship. ') + run('Read this first.', '<w:b/>') + footnoteMark(1)),
    line('Checklist', { style: 'Heading1' }),
    line('Write the notes', { list: [1, 0] }),
    line('Ask a second reader', { list: [1, 1] }),
    line('Tag the commit', { list: [2, 0] }),
    line('Watch the build', { list: [2, 0] }),
    line('☒ Backups checked'),
    line('☐ Announcement sent'),
    line('Who does what', { style: 'Heading2' }),
    table([['Role', 'Name'], ['Author', 'Aoi'], ['Reviewer', 'Ren']]),
    paragraph(run('The ') + hyperlink('rLink', 'status page') + run(' is public.')),
    paragraph(commented(0, run('Never release on Friday.')) + run(' It is a rule.')),
    paragraph(image('rImage', 'The release flow')),
    paragraph(run('A chart: ') + chart()),
    paragraph(run('Red warning', '<w:color w:val="FF0000"/>')),
  ].join(''),
  footnotes: { 1: 'Or ask the team.' },
  comments: [
    { id: 0, author: 'Ren', text: 'Also not before a holiday.' },
    { id: 1, author: 'Aoi', text: 'Agreed.', replyTo: 0, done: true },
  ],
  links: { rLink: 'https://status.example.com/' },
  media: { rImage: ['media/flow.png', PNG] },
  header: 'Example Ltd — internal',
})

// ----- PDF -----

export interface PdfText {
  /** From the left and from the bottom of the page, in points. */
  readonly at: readonly [x: number, y: number]
  readonly text: string
  readonly size?: number
  /** `flagged` is a font that the file calls fixed-pitch though it is not, as some office programs write theirs. */
  readonly font?: 'plain' | 'bold' | 'mono' | 'japanese' | 'flagged'
}

export interface PdfPage {
  readonly texts?: readonly PdfText[]
  /** A picture of one colour. */
  readonly pictures?: ReadonlyArray<readonly [x: number, y: number, width: number, height: number]>
  /** A picture of black and white that only says where it paints, as scanners write them. */
  readonly stencils?: ReadonlyArray<readonly [x: number, y: number, width: number, height: number]>
  /** Straight lines, as borders and strokes through words are drawn: from and to, from the left and the bottom. */
  readonly lines?: ReadonlyArray<readonly [x1: number, y1: number, x2: number, y2: number]>
  readonly links?: ReadonlyArray<readonly [rect: readonly [number, number, number, number], url: string]>
  readonly comments?: ReadonlyArray<{
    readonly rect: readonly [number, number, number, number]
    readonly text: string
    readonly author?: string
    /** A viewer does not show it. */
    readonly hidden?: boolean
  }>
  /** Operators as they are, after the rest. `/GS1 gs` paints fully transparent, `/OC /L1 BDC … EMC` is a layer that is off. */
  readonly raw?: string
}

export interface PdfDocument {
  readonly pages: readonly PdfPage[]
  /** Run by a viewer when the file is opened. */
  readonly script?: string
}

const utf16 = (value: string): string => Buffer.from(value, 'utf16le').swap16().toString('hex')
/** WinAnsi, which has the bullet where Latin-1 has none. */
const literal = (value: string): string => `(${value.replace(/[\\()]/g, '\\$&').replaceAll('•', '\x95')})`
const hexString = (value: string): string => `<feff${utf16(value)}>`

const FONTS = { plain: 'F1', bold: 'F2', mono: 'F3', japanese: 'F4', flagged: 'F5' } as const

export const pdfDocument = ({ pages, script }: PdfDocument): Uint8Array<ArrayBuffer> => {
  const objects: Buffer[] = []
  const add = (body: string | Buffer): number => objects.push(Buffer.from(body))
  const stream = (head: string, data: Buffer): number =>
    add(Buffer.concat([Buffer.from(`<< ${head} /Length ${data.length} /Filter /FlateDecode >>\nstream\n`), data, Buffer.from('\nendstream')]))

  add('') // the catalog, once the layer that is off has a number
  add('') // the page tree, once the pages are known
  add('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>')
  add('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>')
  add('<< /Type /Font /Subtype /Type1 /BaseFont /Courier /Encoding /WinAnsiEncoding >>')
  // A Japanese font that is not part of the file, as many office programs write it.
  add('<< /Type /Font /Subtype /Type0 /BaseFont /Test /Encoding /UniJIS-UTF16-H /DescendantFonts [7 0 R] >>')
  add('<< /Type /Font /Subtype /CIDFontType0 /BaseFont /Test /CIDSystemInfo << /Registry (Adobe) /Ordering (Japan1) /Supplement 6 >> /FontDescriptor 8 0 R /DW 1000 >>')
  add('<< /Type /FontDescriptor /FontName /Test /Flags 4 /FontBBox [0 -200 1000 900] /ItalicAngle 0 /Ascent 900 /Descent -200 /CapHeight 700 /StemV 80 >>')

  const flagged = add('<< /Type /Font /Subtype /Type1 /BaseFont /ABCDEF+OfficeSerif /Encoding /WinAnsiEncoding /FontDescriptor << /Type /FontDescriptor /FontName /ABCDEF+OfficeSerif /Flags 33 /FontBBox [0 -200 1000 900] /ItalicAngle 0 /Ascent 900 /Descent -200 /CapHeight 700 /StemV 80 >> >>')

  const layer = add('<< /Type /OCG /Name (Off) >>')
  objects[0] = Buffer.from(`<< /Type /Catalog /Pages 2 0 R /OCProperties << /OCGs [${layer} 0 R] /D << /OFF [${layer} 0 R] >> >>${script === undefined ? '' : ` /OpenAction << /S /JavaScript /JS ${literal(script)} >>`} >>`)

  const kids = pages.map(({ texts = [], pictures = [], stencils = [], lines = [], links = [], comments = [], raw = '' }, index) => {
    const images = pictures.map((_, at) => stream(
      '/Type /XObject /Subtype /Image /Width 40 /Height 40 /ColorSpace /DeviceRGB /BitsPerComponent 8',
      deflateSync(Buffer.alloc(40 * 40 * 3, 60 + (index * 7 + at * 31) % 190)),
    ))
    const masks = stencils.map(() => stream('/Type /XObject /Subtype /Image /Width 40 /Height 40 /ImageMask true /BitsPerComponent 1', deflateSync(Buffer.alloc(5 * 40, 0x0f))))
    const content = [
      ...texts.map(({ at: [x, y], text, size = 11, font = 'plain' }) =>
        `BT /${FONTS[font]} ${size} Tf ${x} ${y} Td ${font === 'japanese' ? `<${utf16(text)}>` : literal(text)} Tj ET`),
      ...pictures.map(([x, y, width, height], at) => `q ${width} 0 0 ${height} ${x} ${y} cm /Im${at} Do Q`),
      ...stencils.map(([x, y, width, height], at) => `q ${width} 0 0 ${height} ${x} ${y} cm /Ma${at} Do Q`),
      ...lines.map(([x1, y1, x2, y2]) => `0.5 w ${x1} ${y1} m ${x2} ${y2} l S`),
      raw,
    ].join('\n')
    const stored = stream('', deflateSync(Buffer.from(content, 'latin1')))
    const annotations = [
      ...links.map(([rect, url]) => add(`<< /Type /Annot /Subtype /Link /Rect [${rect.join(' ')}] /A << /S /URI /URI ${literal(url)} >> >>`)),
      ...comments.map(({ rect, rect: [x1, y1, x2, y2], text, author, hidden }) => add(
        `<< /Type /Annot${hidden ? ' /F 2' : ''} /Subtype /Highlight /Rect [${rect.join(' ')}] /QuadPoints [${x1} ${y2} ${x2} ${y2} ${x1} ${y1} ${x2} ${y1}] /Contents ${hexString(text)}${author ? ` /T ${hexString(author)}` : ''} >>`,
      )),
    ]
    const xobjects = [...images.map((image, at) => `/Im${at} ${image} 0 R`), ...masks.map((mask, at) => `/Ma${at} ${mask} 0 R`)].join(' ')
    return add(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents ${stored} 0 R /Annots [${annotations.map((id) => `${id} 0 R`).join(' ')}] /Resources << /Font << /F1 3 0 R /F2 4 0 R /F3 5 0 R /F4 6 0 R /F5 ${flagged} 0 R >> /XObject << ${xobjects} >> /ExtGState << /GS1 << /ca 0 /CA 0 >> >> /Properties << /L1 ${layer} 0 R >> >> >>`)
  })
  objects[1] = Buffer.from(`<< /Type /Pages /Count ${kids.length} /Kids [${kids.map((kid) => `${kid} 0 R`).join(' ')}] >>`)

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
    `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${offset}\n%%EOF\n`,
  ].join('')))
  return new Uint8Array(Buffer.concat(parts))
}

/** Two pages with a title, headings, paragraphs, lists, a table, a picture, a link, a comment, columns, a repeated header and page numbers. */
export const samplePdfFile = (): Uint8Array<ArrayBuffer> => {
  const furniture = (number: number): PdfText[] => [
    { at: [72, 760], text: 'Example Ltd internal', size: 9 },
    { at: [300, 30], text: `${number}`, size: 9 },
  ]
  return pdfDocument({
    pages: [
      {
        texts: [
          ...furniture(1),
          { at: [72, 715], text: 'Office guide', size: 22, font: 'bold' },
          { at: [72, 680], text: 'Getting in', size: 15, font: 'bold' },
          { at: [72, 658], text: 'The front door opens with your card from eight in the morning until the last person' },
          { at: [72, 644], text: 'leaves. Visitors wait at the desk.' },
          { at: [72, 616], text: '• Carry your card' },
          { at: [72, 602], text: '• Close the door behind you' },
          { at: [86, 588], text: 'even when it is warm' },
          { at: [72, 560], text: '1. Sign in' },
          { at: [72, 546], text: '2. Sign out' },
          { at: [72, 510], text: 'Rooms', size: 15, font: 'bold' },
          { at: [72, 488], text: 'Room', font: 'bold' }, { at: [220, 488], text: 'Seats', font: 'bold' },
          { at: [72, 472], text: 'Sakura' }, { at: [220, 472], text: '4' },
          { at: [72, 456], text: 'Momiji' }, { at: [220, 456], text: '12' },
          { at: [72, 420], text: 'The floor plan is on the intranet.' },
          { at: [72, 392], text: '日本語の段落は、行の終わりで空白を入れずに次の行へとつながるように組みます。長い', font: 'japanese' },
          { at: [72, 378], text: '文はここで折り返されます。', font: 'japanese' },
        ],
        links: [[[130, 416, 240, 430], 'https://intranet.example.com/plan']],
        pictures: [[72, 220, 160, 120]],
        comments: [{ rect: [72, 470, 200, 484], text: 'Is Sakura still four?', author: 'Ren' }],
      },
      {
        texts: [
          ...furniture(2),
          { at: [72, 715], text: 'Kitchen', size: 15, font: 'bold' },
          ...Array.from({ length: 6 }, (_, at): PdfText[] => [
            { at: [72, 690 - at * 14], text: `left column line ${at + 1} of the kitchen rules` },
            { at: [320, 690 - at * 14], text: `right column line ${at + 1} about the dishwasher` },
          ]).flat(),
        ],
      },
    ],
  })
}
