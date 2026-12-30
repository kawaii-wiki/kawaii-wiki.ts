/**
 * Inline comments of Confluence. Its storage format marks the words of a comment with
 * `<ac:inline-comment-marker ac:ref="…">`, and the comment itself refers to that `ref`.
 */
import { readBlocks, type BlockDraft, type BlockRules, type ContentBlock } from './blocks.ts'
import { attributeOf, plainTextOf, type PlainText } from './markup.ts'
import { anchorAt, findAnchor, type CommentAnchor } from './resolve.ts'

export interface InlineCommentMarker {
  /** `inlineMarkerRef` in the properties of the comment. */
  readonly ref: string
  /** The place in the page as Confluence has it. */
  readonly anchor: CommentAnchor
}

const MARKER = 'ac:inline-comment-marker'
/** They hold settings or file names, not words of the page. */
const SETTINGS = new Set(['ac:parameter', 'ac:placeholder', 'ac:task-id', 'ac:task-status', 'ac:task-uuid'])
const CODE_MACROS = new Set(['code', 'noformat'])
/** Macros that only arrange other content. */
const FRAMES = new Set(['expand', 'excerpt', 'section', 'column', 'details'])

const STORAGE_RULES: BlockRules = {
  begins({ name, attributes }) {
    if (/^h[1-6]$/.test(name)) return { kind: 'heading', prefix: 'h', whole: true }
    if (name === 'p') return { kind: 'paragraph', prefix: 'p', whole: true }
    if (name === 'li' || name === 'ac:task') return { kind: 'list-item', prefix: 'li', whole: false }
    if (name === 'pre') return { kind: 'code', prefix: 'code', whole: true }
    if (name === 'table') return { kind: 'table', prefix: 'table', whole: true }
    if (name !== 'ac:structured-macro') return null
    const macro = attributeOf(attributes, 'ac:name') ?? ''
    if (FRAMES.has(macro)) return null
    return CODE_MACROS.has(macro)
      ? { kind: 'code', prefix: 'code', whole: true }
      : { kind: 'embed', prefix: 'macro', whole: true }
  },
  parts: (name) => ['ul', 'ol', 'blockquote', 'ac:task-list', 'ac:layout', 'ac:layout-section', 'ac:layout-cell', 'div'].includes(name),
  picture({ name, attributes }) {
    if (name === 'ac:image') return attributeOf(attributes, 'ac:alt')
    return name === 'ri:attachment' ? attributeOf(attributes, 'ri:filename') : null
  },
  hides: ({ name }) => SETTINGS.has(name),
}

interface MarkedWords {
  readonly block: BlockDraft
  readonly start: number
  end: number
}

/** The place of a position in the raw text among its characters without extra spaces. */
const plainPosition = (origins: readonly number[], raw: number): number => {
  // The origins only grow, so the first one that is far enough is found by halves.
  let low = 0
  let high = origins.length
  while (low < high) {
    const middle = (low + high) >> 1
    if (origins[middle]! < raw) low = middle + 1
    else high = middle
  }
  return Math.min(low, origins.length - 1)
}

export const readInlineCommentMarkers = (storage: string): InlineCommentMarker[] => {
  const marked = new Map<string, MarkedWords>()
  const open: string[] = []
  const drafts = readBlocks(storage, {
    ...STORAGE_RULES,
    onTag(tag, block) {
      if (tag.name !== MARKER) return
      if (tag.closing) {
        const words = marked.get(open.pop() ?? '')
        if (words && words.block === block) words.end = block.raw.length
        return
      }
      const ref = attributeOf(tag.attributes, 'ac:ref') ?? ''
      if (!tag.empty) open.push(ref)
      // Confluence closes a marker before bold text and opens it again within. The ref stays the same.
      if (ref && block && !marked.has(ref)) marked.set(ref, { block, start: block.raw.length, end: block.raw.length })
    },
  })
  // Once for each block: a long one can hold thousands of markers.
  const positions = new Map(drafts.map((draft, position) => [draft, position]))
  const read = new Map<BlockDraft, PlainText>()
  return [...marked].map(([ref, { block, start, end }]) => {
    const plain = read.get(block) ?? plainTextOf(block.raw)
    read.set(block, plain)
    const { text: words, origins } = plain
    const text = words || (block.image ?? '')
    const range = { start: plainPosition(origins, start), end: plainPosition(origins, end) }
    const position = positions.get(block) ?? -1
    return {
      ref,
      anchor: anchorAt({
        block: { id: '', kind: block.kind, text, position, line: null },
        range: range.start < range.end ? range : null,
      }),
    }
  })
}

/**
 * The anchors of all inline comments of a page, by their `ref`. `blocks` are those of the page
 * after it was converted to Markdown and rendered. A comment whose words are not in there keeps
 * them as its quote, and is shown as detached.
 */
export const confluenceCommentAnchors = (storage: string, blocks: readonly ContentBlock[]): Map<string, CommentAnchor> =>
  new Map(readInlineCommentMarkers(storage).map(({ ref, anchor }) => {
    const place = findAnchor(anchor, blocks)
    return [ref, place && (place.range || !anchor.exact) ? anchorAt(place, anchor.quote) : { ...anchor, lost: true }]
  }))
