import { describe, expect, test } from 'bun:test'
import { extractAttachmentText } from './extract.ts'
import { EXTRACTION_LIMITS } from './limits.ts'
import { docxFile, encryptedDocx, pdfFile, zipFile, type DocxFixture } from './test-support.ts'
import { DOCX_MIME, PDF_MIME } from './types.ts'

const pdf = (bytes: Uint8Array) => extractAttachmentText(bytes, PDF_MIME)
const docx = (fixture: DocxFixture) => extractAttachmentText(docxFile(fixture), DOCX_MIME)
const document = (body: string, before = ''): string => `<?xml version="1.0"?>${before}<w:document><w:body>${body}</w:body></w:document>`
const done = (text: string) => ({ state: 'done' as const, reason: null, text, truncated: false })

describe('PDF text', () => {
  test('reads metadata and pages, and joins Japanese lines', async () => {
    const file = pdfFile({ title: '四半期 report', pages: ['Hello\nworld', '契約書の\n内容 2026'] })
    for (const copy of [file.slice(), file.slice()]) {
      expect(await pdf(copy)).toEqual(done('四半期 report Hello world 契約書の内容 2026'))
    }
  })

  test('a scan has no text, even when it has a title', async () => {
    expect(await pdf(pdfFile({ title: 'Scan 12', pages: ['', ''] }))).toEqual({ state: 'no-text', reason: null })
  })

  test('a file with a password is encrypted, one without a password for reading is not', async () => {
    expect(await pdf(pdfFile({ pages: ['secret'], password: 'open sesame' }))).toEqual({ state: 'encrypted', reason: null })
    expect(await pdf(pdfFile({ pages: ['for everyone'], password: '' }))).toEqual(done('for everyone'))
  })

  test('damaged files and other types are corrupt', async () => {
    const file = pdfFile({ pages: ['text'] })
    expect(await pdf(file.slice(0, 100))).toEqual({ state: 'corrupt', reason: 'damaged' })
    expect(await pdf(new TextEncoder().encode('no document'))).toEqual({ state: 'corrupt', reason: 'wrong-type' })
    expect(await pdf(docxFile({ paragraphs: ['text'] }))).toEqual({ state: 'corrupt', reason: 'wrong-type' })
    expect(await extractAttachmentText(file, 'image/png')).toEqual({ state: 'corrupt', reason: 'wrong-type' })
  })

  test('files above the size limit are not opened', async () => {
    expect(await pdf(new Uint8Array(EXTRACTION_LIMITS.fileBytes + 1))).toEqual({ state: 'too-large', reason: 'file-size' })
  })
})

describe('DOCX text', () => {
  test('reads metadata, paragraphs and further parts', async () => {
    const footnotes = { name: 'word/footnotes.xml', data: '<w:footnotes><w:p><w:t>a note</w:t></w:p></w:footnotes>' }
    expect(await docx({ title: 'タイトル', paragraphs: ['Hello & <world>', '契約書'], extraEntries: [footnotes] }))
      .toEqual(done('タイトル Hello & <world> 契約書 a note'))
  })

  test('reads what readers see', async () => {
    const xml = document([
      '<w:p><w:r><w:t>one</w:t></w:r><w:r><w:t>word</w:t><w:tab/><w:t>next</w:t></w:r></w:p>',
      '<w:tbl><w:tr><w:tc><w:p><w:t>cell</w:t></w:p></w:tc><w:tc><w:p><w:t>&#x5951;&#32004;</w:t></w:p></w:tc></w:tr></w:tbl>',
      '<w:p><w:del><w:r><w:delText>deleted</w:delText></w:r></w:del><w:r><w:instrText>PAGE</w:instrText></w:r></w:p>',
      '<!-- comment --><w:p><w:t><![CDATA[a < b]]></w:t></w:p>',
      '<mc:AlternateContent><mc:Choice><w:t>shown</w:t></mc:Choice><mc:Fallback><w:t>shown</w:t></mc:Fallback></mc:AlternateContent>',
    ].join(''))
    expect(await docx({ paragraphs: [], documentXml: xml })).toEqual(done('oneword next cell 契約 a < b shown'))
  })

  test('an empty document has no text', async () => {
    expect(await docx({ title: 'Empty', paragraphs: [''] })).toEqual({ state: 'no-text', reason: null })
  })

  test('encrypted documents are recognised', async () => {
    expect(await extractAttachmentText(encryptedDocx(), DOCX_MIME)).toEqual({ state: 'encrypted', reason: null })
    const locked = zipFile([{ name: '[Content_Types].xml', data: 'x', encrypted: true }])
    expect(await extractAttachmentText(locked, DOCX_MIME)).toEqual({ state: 'encrypted', reason: null })
  })

  test('damaged files and other archives are corrupt', async () => {
    const file = docxFile({ paragraphs: ['text'] })
    expect(await extractAttachmentText(file.slice(0, 200), DOCX_MIME)).toEqual({ state: 'corrupt', reason: 'damaged' })
    expect(await extractAttachmentText(zipFile([{ name: 'a.txt', data: 'text' }]), DOCX_MIME)).toEqual({ state: 'corrupt', reason: 'wrong-type' })
    expect(await docx({ paragraphs: [], documentXml: '<w:document><w:t' })).toEqual({ state: 'corrupt', reason: 'damaged' })
  })

  test('entities are not expanded and nothing is fetched', async () => {
    const bomb = '<!DOCTYPE x [<!ENTITY a "aaaaaaaaaa"><!ENTITY b "&a;&a;&a;&a;"><!ENTITY f SYSTEM "file:///etc/passwd">]>'
    expect(await docx({ paragraphs: [], documentXml: document('<w:t>&b;&f;</w:t>', bomb) })).toEqual({ state: 'corrupt', reason: 'doctype' })
    expect(await docx({ paragraphs: [], documentXml: document('<w:t>&b;&f; &amp;lt;</w:t>') })).toEqual(done('&b;&f; &lt;'))
  })

  test('archives that expand too much are stopped, whatever size they claim', async () => {
    const spaces = (bytes: number) => document(`<w:t>x${' '.repeat(bytes)}</w:t>`)
    expect(await docx({ paragraphs: [], documentXml: spaces(30_000_000) })).toEqual({ state: 'too-large', reason: 'expansion-ratio' })
    const liar = zipFile([{ name: '[Content_Types].xml', data: ' '.repeat(30_000_000), claimedSize: 10 }])
    expect(await extractAttachmentText(liar, DOCX_MIME)).toEqual({ state: 'too-large', reason: 'expansion-ratio' })
    const many = Array.from({ length: EXTRACTION_LIMITS.zipEntries }, (_, index) => ({ name: `${index}`, data: '' }))
    expect(await docx({ paragraphs: ['x'], extraEntries: many })).toEqual({ state: 'too-large', reason: 'entry-count' })
  })

  test('only the beginning of a very long document is read', async () => {
    const result = await docx({ paragraphs: Array.from({ length: 80_000 }, (_, index) => `paragraph ${index}`) })
    expect(result).toMatchObject({ state: 'done', truncated: true })
    expect(result.state === 'done' && result.text.length).toBeLessThanOrEqual(EXTRACTION_LIMITS.characters)
    expect(result.state === 'done' && result.text.length).toBeGreaterThan(EXTRACTION_LIMITS.characters - 100)
  })
})
