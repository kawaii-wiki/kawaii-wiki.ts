import { describe, expect, test } from 'bun:test'
import { annotateBlocks } from '../anchors/blocks.ts'
import { createRenderer, extractPageLinks, extractSyncedContent, remapSyncedReferences, renderMarkdown, toPlainText, writeOutSynced } from '../markdown.ts'
import {
  filledSyncedPlace,
  isolateSyncedHtml,
  newSyncedBlockId,
  parseSyncedReference,
  splitAtSyncedPlaces,
  syncedReferenceMarkdown,
  syncedRefsIn,
  syncedSourceMarkdown,
} from './synced.ts'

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
    expect(extractSyncedContent(inList).blocks).toEqual([{ id: 'abcd', markdown: 'text\nmore', lines: [2, 6] }])
    const inQuote = '> <!-- kw:synced v=1 id=efgh -->\n>\n> quoted\n>\n> <!-- /kw:synced -->'
    expect(extractSyncedContent(inQuote).blocks).toEqual([{ id: 'efgh', markdown: 'quoted', lines: [0, 5] }])
  })

  test('counts the first of two with one id, and none that is not closed or holds another', () => {
    const twice = `${syncedSourceMarkdown('same', 'one')}\n\n${syncedSourceMarkdown('same', 'two')}`
    expect(extractSyncedContent(twice).blocks.map(({ id, markdown }) => [id, markdown])).toEqual([['same', 'one']])
    expect(extractSyncedContent('<!-- kw:synced v=1 id=open -->\n\ntext').blocks).toEqual([])
    const nested = '<!-- kw:synced v=1 id=outer -->\n<!-- kw:synced v=1 id=inner -->\nx\n<!-- /kw:synced -->\n<!-- /kw:synced -->'
    expect(extractSyncedContent(nested).blocks.map((block) => block.id)).toEqual(['inner'])
  })

  test('is not read from a code example', () => {
    const example = `\`\`\`\`markdown\n${source}\n\n${reference}\n\`\`\`\``
    expect(extractSyncedContent(example)).toEqual({ blocks: [], uses: [] })
    expect(renderMarkdown(example).html).not.toContain('class="kw-synced')
  })

  test('stands inside columns', () => {
    const columns = `<!-- kw:columns v=1 -->\n\n${source}\n\n<!-- kw:column -->\n\nRight\n\n<!-- /kw:columns -->`
    expect(extractSyncedContent(columns).blocks).toHaveLength(1)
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
    // Search excerpts and descriptions hold no sentence of the wiki's own where the block stands.
    expect(toPlainText(reference)).toBe('')
    expect(toPlainText(`Before\n\n${reference}\n\nAfter`)).toBe('Before After')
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
    expect(extractSyncedContent(content).uses.map((use) => [use.page, use.block, use.within])).toEqual([['page-1', 'steps-1', null], ['page-2', 'other', 'mine']])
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
    const renamed = remapSyncedReferences(content, (page) => page === 'page-1' ? 'copy' : undefined)
    expect(extractSyncedContent(renamed).uses.map((use) => use.page)).toEqual(['copy', 'copy'])
    expect(renamed.match(/page: page-1/g)).toHaveLength(2)
    expect(remapSyncedReferences(content, () => undefined)).toBe(content)
  })

  test('writes blocks out where they are shown, and leaves those without an answer', () => {
    const out = writeOutSynced(content, () => 'one\n\ntwo')
    expect(out).toBe(`page: page-1\n\none\n\ntwo\n\n\`\`\`\`\n${reference}\n\`\`\`\`\n\n> one\n>\n> two`)
    expect(writeOutSynced(content, () => null)).toBe(content)
  })

  test('keeps list markers and separates the block from its neighbours', () => {
    const list = `text\n- ${reference.replace(/\n/g, '\n  ')}\nafter`
    expect(writeOutSynced(list, () => 'first\nsecond')).toBe('text\n\n- first\n  second\n\nafter')
  })

  test('asks for room for all that a place adds, before it writes it', () => {
    const code = '``````text\nrun\n``````'
    const texts = ['one', `one\n${'\n'.repeat(40)}two`, code]
    const places = [
      reference,
      `${'>    '.repeat(6)}${reference.replace(/\n/g, `\n${'>    '.repeat(6)}`)}`,
      `123456789. ${reference.replace(/\n/g, '\n           ')}`,
      `\`\`\`\`callout\n${reference}\n\`\`\`\``,
    ]
    for (const place of places) {
      for (const text of texts) {
        const asked: number[] = []
        const written = writeOutSynced(place, () => text, (characters) => { asked.push(characters); return true })
        expect(written.length).toBeLessThanOrEqual(place.length + asked[0]!)
        // Refused, the text stays as it was, the fences around the place included.
        expect(writeOutSynced(place, () => text, () => false)).toBe(place)
      }
    }
    const quoted: number[] = []
    writeOutSynced(places[1]!, () => texts[1]!, (characters) => { quoted.push(characters); return false })
    expect(quoted[0]).toBeGreaterThan(42 * 30)
  })

  test('goes through a long run of empty lines once', () => {
    const markdown = `x\n${'\n'.repeat(100_000)}y`
    const started = performance.now()
    const text = syncedSourceMarkdown('steps-1', `${markdown}\n\n`)
    expect(renderMarkdown(text).html).toContain('<p>y</p>')
    // Looking through the run once for each of its lines takes many seconds.
    expect(performance.now() - started).toBeLessThan(3_000)
  })

  test('counts lines below the settings at the head of a text', () => {
    const headed = `---\ntoc: false\n---\n\n${reference}`
    expect(writeOutSynced(headed, () => 'here')).toBe('---\ntoc: false\n---\n\nhere')
  })
})

describe('synced blocks inside typed fences', () => {
  const reference = (block: string): string => syncedReferenceMarkdown({ page: 'page-1', block })
  // One of every typed fence that renders Markdown of its own, with a reference in each.
  const containers = [
    `\`\`\`\`callout\ntype: info\n\n${reference('in-callout')}\n\`\`\`\``,
    `\`\`\`\`infobox\ntitle: Card\nStatus: on\n\n${reference('in-infobox')}\n\`\`\`\``,
    `\`\`\`\`profile\ntitle: Person\n${reference('in-profile')}\n\`\`\`\``,
    `\`\`\`\`tabs\n## First\n\ntext\n\n## Second\n\n${reference('in-tabs')}\n\`\`\`\``,
    `\`\`\`\`hero\ntitle: Welcome\n\n${reference('in-hero')}\n\`\`\`\``,
    `\`\`\`\`\`callout\n\n\`\`\`\`callout\n${reference('in-two')}\n\`\`\`\`\n\`\`\`\`\``,
    `> \`\`\`\`callout\n${reference('in-quote').split('\n').map((line) => `> ${line}`).join('\n')}\n> \`\`\`\``,
  ]
  const content = `---\ntoc: false\n---\n\n${containers.join('\n\n')}`
  const found = ['in-callout', 'in-infobox', 'in-profile', 'in-tabs', 'in-hero', 'in-two', 'in-quote']

  test('are read where the page shows them, with their lines', () => {
    const { uses } = extractSyncedContent(content)
    expect(uses.map((use) => use.block)).toEqual(found)
    expect(renderMarkdown(content).html.match(/data-kw-synced-block="/g)).toHaveLength(found.length)
    const lines = content.split('\n')
    for (const use of uses) {
      expect(lines[use.lines[0]]).toContain('```synced')
      expect(lines.slice(...use.lines).join('\n')).toContain(`block: ${use.block}`)
    }
  })

  test('are copied to other pages with the rest of the text', () => {
    const renamed = remapSyncedReferences(content, () => 'copy')
    expect(extractSyncedContent(renamed).uses.map((use) => use.page)).toEqual(found.map(() => 'copy'))
    expect(renamed.replaceAll('page: copy', 'page: page-1')).toBe(content)
  })

  test('offer the blocks that stand in them', () => {
    const inside = `\`\`\`callout\n\n${syncedSourceMarkdown('boxed', 'words')}\n\`\`\``
    expect(extractSyncedContent(inside).blocks).toEqual([{ id: 'boxed', markdown: 'words', lines: [2, 7] }])
  })

  test('are written out without a fence in them closing one around them', () => {
    const code = '```js\nrun()\n```'
    const written = writeOutSynced(content, () => code)
    expect(extractSyncedContent(written).uses).toEqual([])
    const html = renderMarkdown(written).html
    expect(html.match(/<pre class="hljs">/g)).toHaveLength(found.length)
    expect(html.match(/<aside class="wiki-callout /g)).toHaveLength(4)
    // A fence of four backticks in the block asks for five around it, and six around that.
    const nested = writeOutSynced(containers[5]!, () => '````text\nplain\n````')
    expect(nested.split('\n').filter((line) => line.startsWith('``````'))).toHaveLength(2)
    expect(renderMarkdown(nested).html.match(/<aside class="wiki-callout /g)).toHaveLength(2)
  })

  test('leave a reference in tabs that a heading of the block would cut apart', () => {
    const written = writeOutSynced(content, () => '## Heading\n\nwords')
    expect(extractSyncedContent(written).uses.map((use) => use.block)).toEqual(['in-tabs'])
  })
})
