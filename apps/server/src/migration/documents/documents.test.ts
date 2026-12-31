/** What Word and PDF files become, and which files are refused. */
import { describe, expect, test } from 'bun:test'
import { renderMarkdown, storedZip } from '@kawaii-wiki/core'
import { pdfFile } from '../../attachments/test-support.ts'
import { checkMigrationAdapter } from '../adapter-contract.ts'
import type { MigrationItem, SourcePage } from '../adapter.ts'
import { documentsAdapter } from '../adapters/documents.ts'
import { openArchive } from '../archive.ts'
import { addressesFor } from './externals.ts'
import { replaceReferences } from '../references.ts'
import { runScript } from '../source.ts'
import { PNG, zipOf } from '../test-support.ts'
import {
  commented, encryptedDocx, footnoteMark, image, line, overExpandingPdf, paragraph, pdfDocument, run, samplePdfFile, sampleWordFile, table, wordFile, type PdfText,
} from './test-files.ts'

const TIMEOUT_MS = 60_000

/** With the references written so that a person can read them. */
const readable = (content: string): string => replaceReferences(content, ({ kind, externalId }) => `<${kind} ${externalId}>`)

const convert = async (files: Readonly<Record<string, Uint8Array | string>>, limits = {}) => await convertArchive(zipOf(files), limits)

const convertArchive = async (bytes: Uint8Array, limits = {}) => {
  const archive = await openArchive(
    { size: bytes.byteLength, read: async (offset, length) => bytes.subarray(offset, offset + length) },
    { files: 10_000, expandedBytes: 2 ** 30, expansionRatio: 1_000 },
  )
  const signal = new AbortController().signal
  const context = { options: null, limits: { items: 10_000, pageBytes: 5 << 20, assetBytes: 25 << 20, ...limits }, signal, isolated: runScript(signal), archive }
  const items: MigrationItem[] = []
  for await (const batch of documentsAdapter.read(context, null)) items.push(...batch.items)
  return { items, inventory: await documentsAdapter.preflight(context) }
}

const pagesOf = (items: readonly MigrationItem[]): SourcePage[] => items.filter((item) => item.kind === 'page')
const onlyPage = async (name: string, bytes: Uint8Array): Promise<SourcePage> => pagesOf((await convert({ [name]: bytes })).items)[0]!
const codesOf = (page: SourcePage): string[] => (page.issues ?? []).map(({ code }) => code)

describe('the documents adapter', () => {
  test('keeps to the contract of adapters', async () => {
    const reading = await checkMigrationAdapter({
      adapter: documentsAdapter,
      archive: zipOf({
        'team/handbook.docx': sampleWordFile(),
        'team/office.pdf': samplePdfFile(),
        'team/~$handbook.docx': 'lock',
        'team/photo.png': PNG,
        'old.doc': 'x',
        'broken.pdf': 'not a PDF',
      }),
    })
    expect(reading.inventory).toMatchObject({ pages: 4, assets: 4, unsupported: 1 })
    expect(reading.items.map(({ kind, externalId }) => `${kind} ${externalId}`)).toEqual([
      'page doc:team/handbook.docx',
      'asset doc:team/handbook.docx!media/flow.png',
      'asset doc:team/handbook.docx!original',
      'page doc:team/office.pdf',
      'asset doc:team/office.pdf!page1-1.png',
      'asset doc:team/office.pdf!original',
      'unsupported doc:team/photo.png',
      'unreadable doc:old.doc',
      'unreadable doc:broken.pdf',
    ])
  }, TIMEOUT_MS)

  test('makes a page of a Word document', async () => {
    const page = await onlyPage('team/handbook.docx', sampleWordFile())
    expect(page).toMatchObject({ title: 'Release handbook', path: 'team/handbook', metadata: { importer: 'documents 1', file: 'team/handbook.docx' } })
    expect(page.metadata?.fileSha256).toMatch(/^[0-9a-f]{64}$/)
    expect(readable(page.content)).toBe([
      // The head of the sheets, once.
      'Example Ltd — internal',
      'How we ship. **Read this first.**[^1]',
      '## Checklist',
      '- Write the notes\n  - Ask a second reader',
      '1. Tag the commit\n2. Watch the build',
      '- [x] Backups checked\n- [ ] Announcement sent',
      '### Who does what',
      '| Role | Name |\n| --- | --- |\n| Author | Aoi |\n| Reviewer | Ren |',
      'The [status page](https://status.example.com/) is public.',
      'Never release on Friday. It is a rule.',
      '![The release flow](<asset doc:team/handbook.docx!media/flow.png>)',
      'A chart:',
      'Red warning',
      '[^1]: Or ask the team.',
      '***',
      '[handbook.docx](<asset doc:team/handbook.docx!original>)',
    ].join('\n\n'))
    expect(page.issues).toEqual([
      { severity: 'unsupported', code: 'chart', message: expect.any(String) as string, position: 'Who does what › “A chart:”' },
      { severity: 'lossy', code: 'colour-dropped', message: expect.any(String) as string, position: 'Who does what › “Red warning”' },
      { severity: 'info', code: 'header-footer', message: expect.any(String) as string, position: '“Example Ltd — internal”' },
    ])
    expect(page.comments).toEqual([
      // Every file numbers its comments from the start, so the file is part of what tells them apart.
      expect.objectContaining({ key: '["team/handbook.docx","0"]', author: { key: '', name: 'Ren' }, body: 'Also not before a holiday.', marked: true }),
      expect.objectContaining({ key: '["team/handbook.docx","1"]', parentKey: '["team/handbook.docx","0"]', body: 'Agreed.', resolved: true }),
    ])
    expect(page.comments?.[0]?.anchor?.quote).toBe('Never release on Friday.')
  }, TIMEOUT_MS)

  test('makes a page of a PDF', async () => {
    const page = await onlyPage('office.pdf', samplePdfFile())
    expect(page).toMatchObject({ title: 'Office guide', path: 'office' })
    expect(readable(page.content)).toBe([
      'Example Ltd internal',
      '## Getting in',
      'The front door opens with your card from eight in the morning until the last person leaves. Visitors wait at the desk.',
      '- Carry your card\n- Close the door behind you even when it is warm',
      '1. Sign in\n2. Sign out',
      '## Rooms',
      '| Room | Seats |\n| --- | --- |\n| Sakura | 4 |\n| Momiji | 12 |',
      'The floor [plan is on the intranet.](https://intranet.example.com/plan)',
      '日本語の段落は、行の終わりで空白を入れずに次の行へとつながるように組みます。長い文はここで折り返されます。',
      '![](<asset doc:office.pdf!page1-1.png>)',
      '## Kitchen',
      `${[1, 2, 3, 4, 5, 6].map((number) => `left column line ${number} of the kitchen rules`).join(' ')} ${[1, 2, 3, 4, 5, 6].map((number) => `right column line ${number} about the dishwasher`).join(' ')}`,
      '***',
      '[office.pdf](<asset doc:office.pdf!original>)',
    ].join('\n\n'))
    expect(codesOf(page)).toEqual(['pdf-layout', 'repeated-lines-dropped'])
    expect(page.comments).toEqual([expect.objectContaining({ author: { key: '', name: 'Ren' }, body: 'Is Sakura still four?' })])
    expect(page.comments?.[0]?.anchor?.quote).toBe('Sakura')
  }, TIMEOUT_MS)

  test('reads what the browser makes of the chosen files, which is the same bytes in any order', async () => {
    const files = [
      { name: '議事録.docx', content: new Blob([wordFile({ body: line('会議') })]) },
      { name: 'office.pdf', content: new Blob([samplePdfFile()]) },
      // Two files of one name, from two folders.
      { name: 'Office.pdf', content: new Blob([pdfDocument({ pages: [{ texts: [{ at: [72, 700], text: 'other words' }] }] })]) },
    ]
    const packed = await (await storedZip(files))!.bytes()
    expect(await (await storedZip(files.toReversed()))!.bytes()).toEqual(packed)
    const { items } = await convertArchive(packed)
    expect(pagesOf(items).map(({ path }) => path)).toEqual(['Office', 'office (2)', '議事録'])
    expect(pagesOf(items).at(-1)!.content).toStartWith('会議')
  }, TIMEOUT_MS)

  test('never lets the words of a document become Markdown, HTML or a reference', async () => {
    const hostile = ['<script>alert(1)</script>', '![x](javascript:alert(1))', '```callout', 'kwref:WyJwYWdlIiwiYSIsImIiLCIiXQ~', '[^1]: not a note']
    const page = await onlyPage('x.docx', wordFile({ body: hostile.map((text) => line(text)).join(''), links: { rBad: 'javascript:alert(1)' } }))
    expect(page.content).toContain('\\<script\\>alert(1)\\</script\\>')
    expect(page.content).toContain('!\\[x\\](javascript:alert(1))')
    expect(page.content).toContain('\\`\\`\\`callout')
    expect(page.content).toContain('\\[^1\\]: not a note')
    expect(page.content).not.toMatch(/kwref:WyJwYWdl/)
  }, TIMEOUT_MS)

  test('attaches no file that holds what the page leaves out, and says why', async () => {
    const tracked = wordFile({
      body: paragraph(`${run('kept ')}<w:del w:id="1" w:author="a"><w:r><w:delText>secret</w:delText></w:r></w:del><w:ins w:id="2" w:author="a">${run('added')}</w:ins>`)
        + paragraph(run('hidden words', '<w:vanish/>')),
      extra: [{ name: 'word/vbaProject.bin', data: 'macro' }],
    })
    const { items } = await convert({ 'x.docm': tracked })
    const [page] = pagesOf(items)
    expect(page!.content).toBe('kept added')
    expect(codesOf(page!)).toEqual(['original-withheld', 'macros-dropped', 'hidden-text', 'tracked-changes'])
    expect(items.filter(({ kind }) => kind === 'asset')).toEqual([])

    const scripted = await convert({ 'x.pdf': pdfDocument({ script: 'app.alert(1)', pages: [{ texts: [{ at: [72, 700], text: 'words' }] }] }) })
    expect(codesOf(pagesOf(scripted.items)[0]!)).toContain('scripts-dropped')
    expect(pagesOf(scripted.items)[0]!.content).toBe('words')
    expect(scripted.items.filter(({ kind }) => kind === 'asset')).toEqual([])
  }, TIMEOUT_MS)

  test('gives a scan as a picture and says that its words are not there', async () => {
    const { items, inventory } = await convert({ 'scan.pdf': pdfDocument({ pages: [{ pictures: [[0, 0, 612, 792]] }] }) })
    const [page] = pagesOf(items)
    expect(codesOf(page!)).toEqual(['scanned-page', 'pdf-layout'])
    expect(readable(page!.content)).toBe('![](<asset doc:scan.pdf!page1-1.png>)\n\n***\n\n[scan.pdf](<asset doc:scan.pdf!original>)')
    expect(inventory.findings).toEqual([expect.objectContaining({ code: 'documents-scanned', count: 1 })])
  }, TIMEOUT_MS)

  test('keeps a scan of black and white, also one in strips, and says when a drawing does not come', async () => {
    const strips = Array.from({ length: 12 }, (_, at) => [0, at * 66, 612, 66] as const)
    const { items } = await convert({ 'scan.pdf': pdfDocument({ pages: [{ stencils: [[0, 0, 612, 792]] }, { stencils: strips }] }) })
    const [page] = pagesOf(items)
    expect(page!.issues).toContainEqual(expect.objectContaining({ code: 'scanned-page', position: 'p. 1; p. 2' }))
    // All thirteen pictures look alike here, so they are one file.
    expect(page!.content.match(/!\[\]\(/g)).toHaveLength(13)
    expect(items.filter(({ kind }) => kind === 'asset').map((item) => item.externalId)).toEqual(['doc:scan.pdf!page1-1.png', 'doc:scan.pdf!original'])
  }, TIMEOUT_MS)

  test('reads what other programs than Word and simple PDF writers make', async () => {
    // A comment of a program that does not name its paragraphs, and a heading row that is only bold.
    const cell = (words: string, properties = '') => `<w:tc>${paragraph(run(words, properties))}</w:tc>`
    const page = await onlyPage('x.docx', wordFile({
      body: paragraph(commented(0, run('quoted words')))
        + `<w:tbl><w:tr>${cell('Tool', '<w:b/>')}${cell('Use', '<w:b/>')}</w:tr><w:tr>${cell('Chat')}${cell('Talk')}</w:tr></w:tbl>`,
      comments: [{ id: 0, author: 'Ren', text: 'Still true?', plain: true }],
    }))
    expect(page.comments).toEqual([expect.objectContaining({ body: 'Still true?', marked: true })])
    expect(page.comments?.[0]?.anchor?.quote).toBe('quoted words')
    expect(page.content).toContain('| **Tool** | **Use** |\n| --- | --- |')
    expect(page.content).not.toContain('header=none')

    // A title below a running head.
    const office = await onlyPage('x.pdf', pdfDocument({ pages: [{ texts: [
      { at: [72, 780], text: 'Example Ltd 2026', size: 9 },
      { at: [72, 730], text: 'Office guide', size: 22, font: 'bold' },
      { at: [72, 700], text: 'The front door opens with your card.' },
    ] }] }))
    expect(office.title).toBe('Office guide')
    expect(office.content).toStartWith('Example Ltd 2026\n\nThe front door')
  }, TIMEOUT_MS)

  test('reads the lines drawn on a PDF: ruled tables with merged cells, and words struck out', async () => {
    type Line = readonly [number, number, number, number]
    const across = (y: number, from: number, to: number): Line => [from, y, to, y]
    const down = (x: number, from: number, to: number): Line => [x, from, x, to]
    const page = await onlyPage('rules.pdf', pdfDocument({ pages: [{
      texts: [
        { at: [72, 730], text: 'A manual whose title is long enough to run on to the edge of its page', size: 16, font: 'bold' },
        { at: [72, 708], text: 'and ends here', size: 16, font: 'bold' },
        { at: [72, 670], text: 'The fee is' }, { at: [126, 670], text: '3000' }, { at: [156, 670], text: '4000 yen a month, from the first of next month on.' },
        { at: [78, 630], text: 'Area' }, { at: [208, 630], text: 'What' }, { at: [388, 630], text: 'Who' },
        { at: [78, 608], text: 'Computer' }, { at: [208, 608], text: 'Report a fault' }, { at: [388, 608], text: 'IT' },
        // A second paragraph in the cell, further down.
        { at: [208, 580], text: 'from nine to six' },
        { at: [208, 558], text: 'Lend one' }, { at: [388, 558], text: 'Office' },
        { at: [78, 536], text: 'Two in all, across the table' },
        { at: [72, 500], text: 'In a frame of its own stands one remark.' },
        { at: [72, 470], text: 'Section 2 of 2026', font: 'flagged' },
      ],
      lines: [
        across(673.5, 126, 150),
        across(644, 72, 480), across(622, 72, 480), across(572, 202, 480), across(550, 72, 480), across(528, 72, 480),
        down(72, 528, 644), down(202, 550, 644), down(382, 550, 644), down(480, 528, 644),
        // A frame, which is not a table.
        across(516, 66, 420), across(492, 66, 420), down(66, 492, 516), down(420, 492, 516),
      ],
    }] }))
    expect(page.title).toBe('A manual whose title is long enough to run on to the edge of its page and ends here')
    expect(readable(page.content).split('\n\n').slice(0, 4)).toEqual([
      'The fee is ~~3000~~ 4000 yen a month, from the first of next month on.',
      [
        '<!-- kw:table v=1 -->',
        '| Area | What | Who |',
        '| --- | --- | --- |',
        '| Computer | Report a fault from nine to six | IT |',
        '| ^ | Lend one | Office |',
        '| Two in all, across the table | < | < |',
      ].join('\n'),
      'In a frame of its own stands one remark.',
      'Section 2 of 2026',
    ])
  }, TIMEOUT_MS)

  test('keeps a table that goes on over the page whole, and a link to its own words', async () => {
    type Line = readonly [number, number, number, number]
    const ruled = (ys: readonly number[]): Line[] => [
      ...ys.map((y): Line => [72, y, 480, y]),
      ...[72, 202, 480].map((x): Line => [x, ys.at(-1)!, x, ys[0]!]),
    ]
    const page = await onlyPage('long.pdf', pdfDocument({ pages: [
      {
        texts: [
          { at: [72, 750], text: 'Working rules', size: 18, font: 'bold' },
          // Set to the right, so what follows is not the same paragraph.
          { at: [420, 720], text: 'Revised in April' },
          { at: [72, 696], text: 'These are the rules of the desk.' },
          // As large as the title: a level of its own.
          { at: [72, 660], text: 'Chapter one', size: 18, font: 'bold' },
          { at: [72, 636], text: 'Applying', size: 14, font: 'bold' },
          { at: [78, 608], text: 'What' }, { at: [208, 608], text: 'When' },
          { at: [78, 586], text: 'Leave' }, { at: [208, 586], text: 'Ask a week ahead of the' },
        ],
        lines: ruled([624, 600, 578]),
      },
      {
        texts: [
          { at: [208, 746], text: 'first day.' },
          { at: [78, 724], text: 'Sickness' }, { at: [208, 724], text: 'Call.' },
          { at: [72, 690], text: 'See the' }, { at: [112, 690], text: 'handbook' }, { at: [170, 690], text: 'for more.' },
        ],
        // The rectangle of the link reaches a point into the words on both sides.
        links: [[[111, 686, 171, 702], 'https://example.com/handbook']],
        lines: ruled([762, 738, 716]),
      },
    ] }))
    expect(readable(page.content).split('\n\n').slice(0, 6)).toEqual([
      'Revised in April',
      'These are the rules of the desk.',
      '## Chapter one',
      '### Applying',
      ['| What | When |', '| --- | --- |', '| Leave | Ask a week ahead of the first day. |', '| Sickness | Call. |'].join('\n'),
      'See the [handbook](https://example.com/handbook) for more.',
    ])
  }, TIMEOUT_MS)

  test('takes the name of the file as the title where the one inside is that of an earlier copy', async () => {
    const titled = (words: string): Uint8Array => wordFile({ body: line(words, { style: 'Title' }) + line('Text.') })
    const copied = await onlyPage('Minutes 2026-02.docx', titled('Minutes 2026-01'))
    expect([copied.title, codesOf(copied)]).toEqual(['Minutes 2026-02', ['title-from-name']])
    expect((await onlyPage('v2 final.docx', titled('Plan for 2026'))).title).toBe('Plan for 2026')
    expect((await onlyPage('Minutes 2026-01.docx', titled('Minutes 2026-01'))).title).toBe('Minutes 2026-01')
  }, TIMEOUT_MS)

  test('brings nothing that somebody reading a Word file does not see', async () => {
    const vanish = '<w:rPr><w:vanish/></w:rPr>'
    const styles = `<w:style w:type="paragraph" w:styleId="Internal"><w:name w:val="Internal"/>${vanish}</w:style>`
      + '<w:style w:type="paragraph" w:styleId="Shown"><w:name w:val="Shown"/><w:basedOn w:val="Internal"/><w:rPr><w:vanish w:val="0"/></w:rPr></w:style>'
      + `<w:style w:type="character" w:styleId="Private"><w:name w:val="Private"/>${vanish}</w:style>`
      + `<w:style w:type="table" w:styleId="Draft"><w:name w:val="Draft"/><w:tblStylePr w:type="firstRow">${vanish}</w:tblStylePr></w:style>`
    const bytes = wordFile({
      styles,
      body: [
        line('For everybody'),
        line('SECRET by paragraph style', { style: 'Internal' }),
        line('Shown again by a style based on a hidden one', { style: 'Shown' }),
        paragraph(run('Shown by the run', '<w:vanish w:val="0"/>'), { style: 'Internal' }),
        paragraph(run('SECRET by character style', '<w:rStyle w:val="Private"/>') + run('Seen.')),
        table([['SECRET by table style', 'b']]).replace('<w:tblLook', '<w:tblStyle w:val="Draft"/><w:tblLook'),
        table([['Role'], ['SECRET in a hidden row'], ['Author']]).replace(/<w:tr>(?=(?:(?!<\/w:tr>).)*SECRET)/, '<w:tr><w:trPr><w:hidden/></w:trPr>'),
        paragraph(run('Formula: ') + `<m:oMath xmlns:m="http://schemas.openxmlformats.org/officeDocument/2006/math"><m:r>${vanish}<m:t>SECRET formula</m:t></m:r><m:r><m:t>x+1</m:t></m:r></m:oMath>`),
        paragraph(`<w:r><w:ruby><w:rt>${run('yomi')}</w:rt><w:rubyBase>${run('SECRET base', '<w:vanish/>')}${run('Base')}</w:rubyBase></w:ruby></w:r>`),
        paragraph(image('rImage', 'SECRET picture').replace('<wp:docPr ', '<wp:docPr hidden="1" ')),
        line('Footnoted') + paragraph(run('here') + footnoteMark(1).replace('<w:r>', '<w:r><w:rPr><w:vanish/></w:rPr>')),
        paragraph(commented(0, run('Commented'))),
      ].join(''),
      footnotes: { 1: 'SECRET footnote' },
      comments: [{ id: 0, author: 'A', text: 'seen comment' }],
      media: { rImage: ['media/image1.png', PNG] },
      header: 'Company',
      extra: [],
    })
    const page = await onlyPage('a.docx', bytes)
    expect(page.content).not.toContain('SECRET')
    expect(page.content).toContain('Shown again by a style')
    expect(page.content).toContain('Shown by the run')
    expect(page.content).toContain('Seen.')
    expect(page.content).toContain('Base（yomi）')
    expect(codesOf(page)).toEqual(expect.arrayContaining(['original-withheld', 'hidden-text']))
    expect((await convert({ 'a.docx': bytes })).items.filter((item) => item.kind === 'asset')).toEqual([])
  }, TIMEOUT_MS)

  test('brings nothing hidden of the headers, comments and numbers of a Word file', async () => {
    const hidden = (words: string): string => run(words, '<w:vanish/>')
    const part = (name: string, root: string, inner: string) => ({ [name]: `<w:${root} xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">${inner}</w:${root}>` })
    const made = wordFile({ body: paragraph(commented(0, run('Words'))), comments: [{ id: 0, author: 'A', text: 'x' }], header: 'x' })
    const archive = await openArchive({ size: made.byteLength, read: async (offset, length) => made.subarray(offset, offset + length) }, { files: 100, expandedBytes: 1 << 24, expansionRatio: 1_000 })
    const parts = Object.fromEntries(await Promise.all(archive.entries.map(async ({ name }) => [name, await archive.text(name, 1 << 20)] as const)))
    const changed = {
      ...parts,
      ...part('word/header1.xml', 'hdr', paragraph(run('Company ') + hidden('SECRET header'))),
      ...part('word/comments.xml', 'comments', `<w:comment w:id="0" w:author="A">${paragraph(run('seen ') + hidden('SECRET comment'))}</w:comment>`),
    }
    const page = await onlyPage('b.docx', zipOf(changed))
    expect(page.content).toContain('Company')
    expect(page.content).not.toContain('SECRET')
    expect(page.comments?.map(({ body }) => body)).toEqual(['seen'])
    expect(codesOf(page)).toContain('hidden-text')

    // A header for a first page that the document does not switch on is not shown, and does not come.
    const first = zipOf({ ...parts, 'word/document.xml': parts['word/document.xml']!.replace('w:type="default" r:id="rHeader"', 'w:type="first" r:id="rHeader"') })
    const unshown = (await onlyPage('c.docx', first)).content
    expect(unshown).toStartWith('Words')
    expect(unshown).not.toContain('Company')
  }, TIMEOUT_MS)

  test('brings nothing that somebody reading a PDF does not see, and keeps the words of a scan', async () => {
    const at = (y: number, words: string): string => `BT /F1 11 Tf 72 ${y} Td (${words}) Tj ET`
    const bytes = pdfDocument({ pages: [{
      texts: [{ at: [72, 700], text: 'visible' }],
      raw: [
        'BT /F1 11 Tf 72 680 Td (seen ) Tj 3 Tr (SECRET in a line) Tj 0 Tr ( and seen) Tj ET',
        `q 3 Tr ${at(640, 'SECRET unpainted')} Q`,
        `q /GS1 gs ${at(620, 'SECRET transparent')} Q`,
        `/OC /L1 BDC ${at(600, 'SECRET in a layer that is off')} EMC`,
        `q 1 0 0 1 40 -40 cm BT /F1 11 Tf 2 Tc 80 Tz 3 Tr 32 620 Td [(SEC) -200 (RET moved)] TJ ET Q`,
        at(540, 'visible after'),
      ].join(' '),
      comments: [{ rect: [72, 695, 200, 712], text: 'SECRET note', hidden: true }],
    }] })
    const page = await onlyPage('a.pdf', bytes)
    expect(page.content).not.toContain('SECRET')
    expect(page.content.replace(/\s+/g, ' ')).toContain('seen and seen')
    expect(page.content).toContain('visible after')
    expect(page.comments).toEqual([])
    expect(codesOf(page)).toEqual(expect.arrayContaining(['original-withheld', 'hidden-text']))

    const scan = await onlyPage('scan.pdf', pdfDocument({ pages: [{ pictures: [[0, 0, 612, 792]], raw: `q 3 Tr ${at(700, 'words of the scan')} Q` }] }))
    expect(scan.content).toContain('words of the scan')
    expect(codesOf(scan)).not.toContain('hidden-text')

    // Some scanners write a page as many low strips, each too small to be kept as a picture.
    const strips = Array.from({ length: 50 }, (_, index) => [0, index * 16, 612, 16] as const)
    const cut = await onlyPage('cut.pdf', pdfDocument({ pages: [{ pictures: strips, raw: `q 3 Tr ${at(700, 'words of the cut scan')} Q` }] }))
    expect(cut.content).toContain('words of the cut scan')
    // A second copy of the words for searching hides nothing.
    const twice = await onlyPage('twice.pdf', pdfDocument({ pages: [{ raw: `${at(700, 'painted')} q 3 Tr ${at(700, 'painted')} Q` }] }))
    expect(codesOf(twice)).not.toContain('hidden-text')
  }, TIMEOUT_MS)

  test('writes no link target of a file that says more than an address', () => {
    const { fileAddress, chapterAddress, documentAddress } = addressesFor('team/a.docx')
    const hostile = ') ![p](https://tracker.example/x.png) ('
    for (const address of [fileAddress(`media/a${hostile}.png`), chapterAddress('k', `Chapter ${hostile}`), documentAddress(`b.docx#${hostile}`)!]) {
      // As the platform writes it where the target did not come.
      const written = replaceReferences(`[words](${address}) ![picture](${address}) [nested \`a]b\`](${address})`, ({ fallback }) => fallback)
      // Whatever is left of the name stays part of one address of this wiki.
      expect(renderMarkdown(written).html).not.toMatch(/(?:src|href)="(?:https?:)?\/\//)
    }
    expect(documentAddress('\u0001javascript:x.docx')).toBeNull()
  })

  test('takes tens of thousands of files of one size without holding the server', async () => {
    const bytes = zipOf(Object.fromEntries(Array.from({ length: 60_000 }, (_, number) => [`d/${number}.docx`, ''])))
    const archive = await openArchive({ size: bytes.byteLength, read: async (offset, length) => bytes.subarray(offset, offset + length) }, { files: 100_000, expandedBytes: 2 ** 30, expansionRatio: 1_000 })
    let last = performance.now()
    let longest = 0
    const tick = setInterval(() => {
      longest = Math.max(longest, performance.now() - last)
      last = performance.now()
    }, 20)
    const signal = new AbortController().signal
    const inventory = await documentsAdapter.preflight({ options: null, limits: { items: 100_000, pageBytes: 5 << 20, assetBytes: 25 << 20 }, signal, isolated: runScript(signal), archive })
    clearInterval(tick)
    expect(inventory.pages).toBe(60_000)
    // Copying a list for each file held it for more than six seconds.
    expect(longest).toBeLessThan(2_500)
  }, TIMEOUT_MS)

  test('takes a page full of lines in its time', async () => {
    const lines = Array.from({ length: 30_000 }, (_, at): readonly [number, number, number, number] =>
      (at % 2 ? [20 + (at % 560), 20, 20 + (at % 560), 770] : [20, 20 + (at % 750), 590, 20 + (at % 750)]))
    const page = await onlyPage('chart.pdf', pdfDocument({ pages: [{ texts: [{ at: [72, 700], text: 'A chart.' }, { at: [72, 660], text: 'Its words stay.' }], lines }] }))
    expect(page.content).toContain('Its words stay.')
  }, TIMEOUT_MS)

  test('says once what stands on every sheet, and not what only repeats the title', async () => {
    const word = await onlyPage('guide.docx', wordFile({ body: line('Office guide', { style: 'Title' }) + line('Words.'), header: 'Office guide' }))
    expect(word.content).not.toStartWith('Office guide')
    const marked = await onlyPage('memo.docx', wordFile({ body: line('Words.'), header: 'Confidential' }))
    expect(marked.content).toStartWith('Confidential\n\nWords.')

    const sheet = (words: string, number: number): { texts: PdfText[] } => ({ texts: [
      { at: [72, 780], text: 'Confidential', size: 9 },
      { at: [72, 700], text: words },
      { at: [72, 40], text: 'Example Ltd', size: 9 },
      { at: [300, 20], text: String(number), size: 9 },
    ] })
    const pdf = await onlyPage('memo.pdf', pdfDocument({ pages: [sheet('The first sheet.', 1), sheet('The second sheet.', 2), sheet('The third sheet.', 3)] }))
    const written = readable(pdf.content).split('\n\n')
    expect(written).toEqual(['Confidential', 'The first sheet.', 'The second sheet.', 'The third sheet.', 'Example Ltd', expect.any(String) as string, expect.any(String) as string])
  }, TIMEOUT_MS)

  test('says of files with one name that both become pages', async () => {
    const pages = pagesOf((await convert({ 'team/office.docx': sampleWordFile(), 'team/office.pdf': samplePdfFile(), 'other/office.pdf': samplePdfFile() })).items)
    expect(pages.map(({ externalId, issues }) => [externalId, issues?.some(({ code }) => code === 'same-name')])).toEqual([
      ['doc:team/office.docx', true], ['doc:team/office.pdf', true], ['doc:other/office.pdf', false],
    ])
  }, TIMEOUT_MS)

  test('refuses what it cannot read, each with its reason', async () => {
    const nested = `${'<w:sdt><w:sdtContent>'.repeat(5_000)}${line('deep')}${'</w:sdtContent></w:sdt>'.repeat(5_000)}`
    const many = Array.from({ length: 2_001 }, () => ({}))
    const { items, inventory } = await convert({
      'password.docx': encryptedDocx(),
      'password.pdf': pdfFile({ pages: ['secret'], password: 'open sesame' }),
      'old.docx': new Uint8Array([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1, 0, 0]),
      'garbage.docx': 'PK nothing that unpacks',
      'garbage.pdf': '%PDF-1.7 and nothing else',
      'cut.docx': sampleWordFile().subarray(0, 900),
      'other.docx': zipOf({ 'readme.txt': 'a ZIP, not a Word document' }),
      'bomb.docx': zipOf({ 'word/document.xml': new Uint8Array(20 << 20) }),
      'long.pdf': pdfDocument({ pages: many }),
      'slow.pdf': overExpandingPdf(64 << 20),
    })
    const results = Object.fromEntries(items.flatMap((item) => (item.kind === 'unreadable' ? [[item.externalId.slice(4), item.code]] : [])))
    expect(results).toEqual({
      'password.docx': 'encrypted',
      'password.pdf': 'encrypted',
      'old.docx': 'legacy-word',
      'garbage.docx': 'corrupt',
      'garbage.pdf': 'corrupt',
      'cut.docx': 'corrupt',
      'other.docx': 'not-a-document',
      'bomb.docx': 'document-too-large',
      'long.pdf': 'document-too-large',
    })
    // A page that unpacks to a great deal is read within the limits or refused; either way the job goes on.
    expect(items.filter(({ externalId }) => externalId.startsWith('doc:slow.pdf')).length).toBeGreaterThan(0)
    expect(inventory.findings).toContainEqual(expect.objectContaining({ code: 'documents-unreadable' }))

    // Very deep nesting keeps its words and costs no more than its size.
    expect((await onlyPage('deep.docx', wordFile({ body: nested }))).content).toContain('deep')
  }, TIMEOUT_MS * 2)

  test('takes empty files and says when there is nothing to import', async () => {
    const empty = await convert({})
    expect(empty.items).toEqual([])
    expect(empty.inventory.findings).toEqual([expect.objectContaining({ severity: 'blocker', code: 'no-documents' })])

    const blank = await onlyPage('Blank page.docx', wordFile({ body: '' }))
    expect(blank).toMatchObject({ title: 'Blank page' })
    expect(readable(blank.content)).toBe('***\n\n[Blank page.docx](<asset doc:Blank page.docx!original>)')
    const nothing = await onlyPage('nothing.pdf', pdfDocument({ pages: [{}] }))
    expect(nothing.title).toBe('nothing')
    const hollow = await convert({ 'hollow.docx': new Uint8Array() })
    expect(hollow.items).toEqual([expect.objectContaining({ kind: 'unreadable', code: 'empty-file' })])
  }, TIMEOUT_MS)

  test('makes pages of the chapters of a very long document, each with its own notes and pictures', async () => {
    const chapter = (title: string, id: number): string =>
      line(title, { style: 'Heading1' }) + Array.from({ length: 300 }, (_, index) => line(`${title} sentence ${index} ${'word '.repeat(40)}`)).join('')
      + paragraph(`${run('noted')}<w:r><w:footnoteReference w:id="${id}"/></w:r>`)
    const { items, inventory } = await convert({
      'long.docx': wordFile({ body: line('Manual', { style: 'Title' }) + line('Before all.') + chapter('Start', 1) + chapter('Start', 2), footnotes: { 1: 'first', 2: 'second' } }),
    })
    const pages = pagesOf(items)
    expect(pages.map(({ title, path, parent }) => ({ title, path, parent }))).toEqual([
      { title: 'Manual', path: 'long', parent: undefined },
      { title: 'Start', path: 'long/start', parent: { externalId: 'doc:long.docx', rest: 'start' } },
      { title: 'Start', path: 'long/start-2', parent: { externalId: 'doc:long.docx', rest: 'start-2' } },
    ])
    expect(readable(pages[0]!.content)).toBe('Before all.\n\n- [Start](<page doc:long.docx#start>)\n- [Start](<page doc:long.docx#start-2>)\n\n***\n\n[long.docx](<asset doc:long.docx!original>)')
    expect(pages[1]!.content).toEndWith('[^1]\n\n[^1]: first')
    expect(pages[2]!.content).toEndWith('[^2]\n\n[^2]: second')
    expect(inventory.pages).toBe(3)
  }, TIMEOUT_MS)

  test('links documents of one import to each other', async () => {
    const page = await onlyPage('a/b.docx', wordFile({
      body: paragraph('<w:hyperlink r:id="r1"><w:r><w:t>next</w:t></w:r></w:hyperlink> <w:hyperlink r:id="r2"><w:r><w:t>disk</w:t></w:r></w:hyperlink>'),
      links: { r1: '../c%20d.pdf', r2: 'file:///C:/secret.txt' },
    }))
    expect(readable(page.content)).toStartWith('[next](<page doc:c d.pdf>)disk')
    expect(codesOf(page)).toEqual(['local-link'])
  }, TIMEOUT_MS)

  test('leaves what is larger than the wiki takes, and says so', async () => {
    const page = await onlyPage('x.pdf', pdfDocument({ pages: [{ texts: [{ at: [72, 700], text: 'words' } satisfies PdfText] }] }))
    expect(page.content).toContain('x.pdf')
    const small = pagesOf((await convert({ 'x.pdf': pdfDocument({ pages: [{ texts: [{ at: [72, 700], text: 'words' }] }] }) }, { assetBytes: 10 })).items)[0]!
    expect(small.content).toBe('words')
    expect(codesOf(small)).toContain('original-too-large')
  }, TIMEOUT_MS)
})
