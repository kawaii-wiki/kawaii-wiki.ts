import { describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { renderMarkdown } from '../markdown.ts'
import { listBlocks } from './blocks.ts'
import { confluenceCommentAnchors, readInlineCommentMarkers } from './confluence.ts'
import { anchorStateAt, findAnchor } from './resolve.ts'

const fixture = (name: string): string => readFileSync(join(import.meta.dir, 'fixtures', name), 'utf8')
const storage = fixture('confluence-page.xml')
const blocks = listBlocks(renderMarkdown(fixture('confluence-page.md')).html)

describe('inline comments of Confluence', () => {
  test('the marked words are read from the storage format', () => {
    const markers = readInlineCommentMarkers(storage).map(({ ref, anchor }) => [ref.slice(0, 2), anchor.kind, anchor.exact])
    expect(markers).toEqual([
      ['11', 'heading', 'checklist'],
      ['22', 'paragraph', 'release on Friday'],
      ['33', 'list-item', 'everybody'],
      ['44', 'list-item', 'it’s short…'],
      ['55', 'embed', 'rebuilt every hour'],
      ['66', 'table', 'five minutes'],
      ['77', 'paragraph', 'This sentence did not survive the conversion to Markdown.'],
      ['88', 'paragraph', ''],
      ['99', 'paragraph', 'all of this part counts'],
      ['aa', 'paragraph', 'this part'],
      ['bb', 'paragraph', 'spans two'],
    ])
  })

  test('each comes to the same words of the converted page, or stays with its quote', () => {
    const anchors = confluenceCommentAnchors(storage, blocks)
    const placed = [...anchors].map(([ref, anchor]) => {
      const place = findAnchor(anchor, blocks)
      const words = place?.range && place.block.text.slice(place.range.start, place.range.end)
      return [ref.slice(0, 2), anchorStateAt(anchor, place), place?.block.kind ?? null, words ?? anchor.quote]
    })
    expect(placed).toEqual([
      ['11', 'attached', 'heading', 'checklist'],
      ['22', 'attached', 'paragraph', 'release on Friday'],
      ['33', 'attached', 'list-item', 'everybody'],
      ['44', 'attached', 'list-item', 'it’s short…'],
      ['55', 'attached', 'embed', 'rebuilt every hour'],
      ['66', 'attached', 'table', 'five minutes'],
      ['77', 'detached', null, 'This sentence did not survive the conversion to Markdown.'],
      ['88', 'attached', 'paragraph', 'Diagram'],
      ['99', 'attached', 'paragraph', 'all of this part counts'],
      ['aa', 'attached', 'paragraph', 'this part'],
      ['bb', 'attached', 'paragraph', 'spans two'],
    ])
    expect(findAnchor(anchors.get('33333333-aaaa-4000-8000-000000000003')!, blocks)!.block.text).toBe('Thank everybody')
  })

  test('settings of macros are not quoted, and a page without markers has none', () => {
    expect(JSON.stringify(readInlineCommentMarkers(storage))).not.toContain('hidden settings')
    expect(confluenceCommentAnchors('<p>Text</p>', blocks).size).toBe(0)
    expect(confluenceCommentAnchors('<p>broken <ac:inline-comment-marker ac:ref="x">text', blocks).size).toBe(1)
  })
})

describe('a storage format that is made to be slow', () => {
  const quickly = (storage: string): number => {
    const started = performance.now()
    readInlineCommentMarkers(storage)
    return performance.now() - started
  }

  test('thousands of markers in one long paragraph are read in one pass', () => {
    const marks = Array.from({ length: 2_000 }, (_, at) => `<ac:inline-comment-marker ac:ref="r${at}">x</ac:inline-comment-marker>`).join('')
    const storage = `<p>${'word '.repeat(100_000)}${marks}</p>`
    expect(quickly(storage)).toBeLessThan(5_000)
    expect(readInlineCommentMarkers(storage).at(-1)!.anchor).toMatchObject({ exact: 'x' })
  })

  test('openings that nobody ends, and ends without a beginning, are read in one pass', () => {
    for (const piece of ['<!--', '<![CDATA[', '<p x="', '<a ']) expect(quickly(piece.repeat(50_000))).toBeLessThan(5_000)
    expect(quickly('<x>'.repeat(30_000) + '</y>'.repeat(30_000))).toBeLessThan(5_000)
  })
})
