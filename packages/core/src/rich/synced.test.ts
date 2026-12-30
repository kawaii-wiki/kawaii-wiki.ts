import { describe, expect, test } from 'bun:test'
import { annotateBlocks } from '../anchors/blocks.ts'
import { createRenderer, extractPageLinks, renderMarkdown, toPlainText } from '../markdown.ts'
import {
  filledSyncedPlace,
  isolateSyncedHtml,
  newSyncedBlockId,
  parseSyncedReference,
  readSyncedContent,
  remapSyncedPages,
  splitAtSyncedPlaces,
  syncedReferenceMarkdown,
  syncedRefsIn,
  syncedSourceMarkdown,
  writeOutSyncedReferences,
} from './synced.ts'

const md = createRenderer().markdown
const source = syncedSourceMarkdown('steps-1', '## Steps\n\n1. Open\n2. Close')
const reference = syncedReferenceMarkdown({ page: 'page-1', block: 'steps-1' })

describe('synced block source', () => {
  test('is rendered as its own content, and its parts stay blocks to comment on', () => {
    const { html } = renderMarkdown(`Before\n\n${source}\n\nAfter`)
    expect(html).toContain('<div class="kw-synced-source" data-kw-synced-id="steps-1">')
    expect(html).toContain('<li>Open</li>')
    expect(html).not.toContain('kw:synced')
    expect(annotateBlocks(html).blocks.map((block) => block.text)).toEqual(['Before', 'Steps', 'Open', 'Close', 'After'])
  })

  test('is read with its Markdown, also in a list item and a quote', () => {
    const inList = `- item\n\n  <!-- kw:synced v=1 id=abcd -->\n  text\n  more\n  <!-- /kw:synced -->`
    expect(readSyncedContent(md, inList).blocks).toEqual([{ id: 'abcd', markdown: 'text\nmore', lines: [2, 6] }])
    const inQuote = '> <!-- kw:synced v=1 id=efgh -->\n>\n> quoted\n>\n> <!-- /kw:synced -->'
    expect(readSyncedContent(md, inQuote).blocks).toEqual([{ id: 'efgh', markdown: 'quoted', lines: [0, 5] }])
  })

  test('counts the first of two with one id, and none that is not closed or holds another', () => {
    const twice = `${syncedSourceMarkdown('same', 'one')}\n\n${syncedSourceMarkdown('same', 'two')}`
    expect(readSyncedContent(md, twice).blocks.map(({ id, markdown }) => [id, markdown])).toEqual([['same', 'one']])
    expect(readSyncedContent(md, '<!-- kw:synced v=1 id=open -->\n\ntext').blocks).toEqual([])
    const nested = '<!-- kw:synced v=1 id=outer -->\n<!-- kw:synced v=1 id=inner -->\nx\n<!-- /kw:synced -->\n<!-- /kw:synced -->'
    expect(readSyncedContent(md, nested).blocks.map((block) => block.id)).toEqual(['inner'])
  })

  test('is not read from a code example', () => {
    const example = `\`\`\`\`markdown\n${source}\n\n${reference}\n\`\`\`\``
    expect(readSyncedContent(md, example)).toEqual({ blocks: [], uses: [] })
    expect(renderMarkdown(example).html).not.toContain('class="kw-synced')
  })

  test('stands inside columns', () => {
    const columns = `<!-- kw:columns v=1 -->\n\n${source}\n\n<!-- kw:column -->\n\nRight\n\n<!-- /kw:columns -->`
    expect(readSyncedContent(md, columns).blocks).toHaveLength(1)
  })

  test('has a new id of its own each time', () => {
    expect(newSyncedBlockId()).toMatch(/^[0-9a-f]{16}$/)
    expect(newSyncedBlockId()).not.toBe(newSyncedBlockId())
  })
})

describe('synced block reference', () => {
  test('is a place that says nothing about its source', () => {
    const { html } = renderMarkdown(reference)
    expect(html.trim()).toBe('<div class="kw-synced" data-kw-synced-page="page-1" data-kw-synced-block="steps-1"><p class="wiki-media-note">A synced block is shown in the wiki.</p></div>')
    expect(toPlainText(reference)).toBe('A synced block is shown in the wiki.')
    expect(extractPageLinks(reference)).toEqual([])
    expect(annotateBlocks(html).blocks).toEqual([])
  })

  test('names one page and one block, and anything else is code', () => {
    expect(parseSyncedReference('page: a\nblock: abcd\n')).toEqual({ page: 'a', block: 'abcd' })
    for (const content of ['page: a', 'block: abcd', 'page: a\nblock: abcd\ntitle: x', 'page: a b\nblock: abcd', 'page: "><img\nblock: abcd', 'page: a\nblock: ab']) {
      expect(parseSyncedReference(content)).toBeNull()
      expect(renderMarkdown(`\`\`\`synced\n${content}\n\`\`\``).html).toContain('<pre')
    }
  })

  test('is listed with the offered block it stands in', () => {
    const content = `${reference}\n\n<!-- kw:synced v=1 id=mine -->\n\n${syncedReferenceMarkdown({ page: 'page-2', block: 'other' })}\n\n<!-- /kw:synced -->`
    expect(readSyncedContent(md, content).uses.map((use) => [use.page, use.block, use.within])).toEqual([['page-1', 'steps-1', null], ['page-2', 'other', 'mine']])
  })

  test('is found in rendered HTML, once each, and filled without being asked for again', () => {
    const { html } = createRenderer({ sourceLines: true }).renderMarkdown(`a\n\n${reference}\n\n- ${reference.replace(/\n/g, '\n  ')}`)
    expect(syncedRefsIn(html)).toEqual([{ page: 'page-1', block: 'steps-1' }])
    const { text, places } = splitAtSyncedPlaces(html)
    expect(places).toHaveLength(2)
    expect(text).toHaveLength(3)
    const filled = filledSyncedPlace(places[0]!, 'shown', '<p>here</p>') + filledSyncedPlace(places[0]!, 'unavailable')
    expect(filled).toContain('data-kw-synced-state="shown"><p>here</p></div>')
    expect(filled).toContain('This synced block is not available.')
    expect(syncedRefsIn(filled)).toEqual([])
    // Text cannot write a place: it is escaped.
    expect(syncedRefsIn(renderMarkdown('<div class="kw-synced" data-kw-synced-page="x" data-kw-synced-block="yyyy">').html)).toEqual([])
  })

  test('keeps its anchors apart from those of the page it stands in', () => {
    const { html } = createRenderer({ sourceLines: true }).renderMarkdown('## Title\n\n[up](#title) [out](https://example.com/#title)')
    const isolated = isolateSyncedHtml(html, 's1')
    expect(isolated).toContain('id="s1-title"')
    expect(isolated).toContain('href="#s1-title"')
    expect(isolated).toContain('href="https://example.com/#title"')
    expect(isolated).not.toContain('data-line')
  })
})

describe('rewriting references', () => {
  const content = `page: page-1\n\n${reference}\n\n\`\`\`\`\n${reference}\n\`\`\`\`\n\n> ${reference.replace(/\n/g, '\n> ')}`

  test('renames pages in references and nowhere else', () => {
    const renamed = remapSyncedPages(md, content, (page) => page === 'page-1' ? 'copy' : undefined)
    expect(readSyncedContent(md, renamed).uses.map((use) => use.page)).toEqual(['copy', 'copy'])
    expect(renamed.match(/page: page-1/g)).toHaveLength(2)
    expect(remapSyncedPages(md, content, () => undefined)).toBe(content)
  })

  test('writes blocks out where they are shown, and leaves those without an answer', () => {
    const out = writeOutSyncedReferences(md, content, () => 'one\n\ntwo')
    expect(out).toBe(`page: page-1\n\none\n\ntwo\n\n\`\`\`\`\n${reference}\n\`\`\`\`\n\n> one\n>\n> two`)
    expect(writeOutSyncedReferences(md, content, () => null)).toBe(content)
  })

  test('keeps list markers and separates the block from its neighbours', () => {
    const list = `text\n- ${reference.replace(/\n/g, '\n  ')}\nafter`
    expect(writeOutSyncedReferences(md, list, () => 'first\nsecond')).toBe('text\n\n- first\n  second\n\nafter')
  })

  test('counts lines below the settings at the head of a text', () => {
    const headed = `---\ntoc: false\n---\n\n${reference}`
    expect(writeOutSyncedReferences(md, headed, () => 'here')).toBe('---\ntoc: false\n---\n\nhere')
  })
})
