/** Finds the place that a comment is about on a page as it is now. */
import type { BlockKind, ContentBlock } from './blocks.ts'
import { plainTextOf } from './markup.ts'
import { COMPARED_LENGTH, createSimilarity, type Similarity } from './similarity.ts'

/** What is remembered of a place: enough to find it again after the page changed. */
export interface CommentAnchor {
  readonly blockId: string
  readonly kind: BlockKind
  /** The words as they were when somebody commented on them. It never changes. */
  readonly quote: string
  /** The words the comment is on now, or '' for all of the block. */
  readonly exact: string
  /** What stands before and after `exact` in the block. */
  readonly prefix: string
  readonly suffix: string
  /** The beginning of the block. */
  readonly blockText: string
  readonly position: number
  /** Somebody took the place out of the page. Only the very same words bring it back, not similar ones. */
  readonly lost: boolean
}

export const ANCHOR_STATES = ['attached', 'changed', 'detached'] as const
/**
 * `changed`: the words are not the same as when the comment was written.
 * `detached`: the place is not on the page any more.
 */
export type AnchorState = (typeof ANCHOR_STATES)[number]

export interface TextRange {
  readonly start: number
  readonly end: number
}

export interface AnchorPlace {
  readonly block: ContentBlock
  /** The words within `block.text`, or null when the comment is on all of it or the words are gone. */
  readonly range: TextRange | null
}

export const MAX_ANCHOR_TEXT = COMPARED_LENGTH
const CONTEXT_LENGTH = 60
/** Shorter words appear everywhere, so on their own they do not identify a place. */
const TELLING_LENGTH = 12
/** As many characters around the words speak for the same place as well as more would. */
const TELLING_CONTEXT = 40
const ALIKE = 0.6
const CLEARLY_BETTER = 0.1

const isLowSurrogate = (text: string, index: number): boolean => {
  const code = text.charCodeAt(index)
  return code >= 0xdc00 && code <= 0xdfff
}
/** The nearest place that does not cut a character in two. */
const whole = (text: string, index: number, step: -1 | 1): number =>
  index > 0 && index < text.length && isLowSurrogate(text, index) ? index + step : index

const beginningOf = (text: string): string => text.slice(0, whole(text, MAX_ANCHOR_TEXT, -1))

export const anchorAt = (place: AnchorPlace, quote?: string): CommentAnchor => {
  const { block, range } = place
  const { text } = block
  const start = range ? whole(text, range.start, -1) : 0
  const end = range ? whole(text, Math.min(range.end, start + MAX_ANCHOR_TEXT), 1) : 0
  const exact = text.slice(start, end)
  return {
    blockId: block.id,
    kind: block.kind,
    quote: quote ?? (exact || beginningOf(text)),
    exact,
    prefix: exact && text.slice(whole(text, Math.max(0, start - CONTEXT_LENGTH), 1), start),
    suffix: exact && text.slice(end, whole(text, Math.min(text.length, end + CONTEXT_LENGTH), -1)),
    blockText: beginningOf(text),
    position: block.position,
    lost: false,
  }
}

/** Words that are gone are remembered, because they may come back. */
export const moveAnchorTo = (anchor: CommentAnchor, place: AnchorPlace): CommentAnchor => {
  const { exact, prefix, suffix, quote } = anchor
  return { ...anchorAt(place, quote), ...(exact && !place.range ? { exact, prefix, suffix } : {}) }
}

const sharedEnd = (left: string, right: string): number => {
  let length = 0
  while (length < left.length && length < right.length && left.at(-1 - length) === right.at(-1 - length)) length += 1
  return length
}
const sharedStart = (left: string, right: string): number => {
  let length = 0
  while (length < left.length && length < right.length && left[length] === right[length]) length += 1
  return length
}

type Words = Pick<CommentAnchor, 'exact' | 'prefix' | 'suffix'>

interface FoundWords {
  readonly range: TextRange
  /** How much of the text around them is the same, from 0 to 1. */
  readonly context: number
}

/** All spellings that writing tools exchange for each other have one form here. */
const PLAIN_FORMS: Readonly<Record<string, string>> = {
  '‘': "'", '’': "'", '‚': "'", '“': '"', '”': '"', '„': '"', '«': '"', '»': '"',
  '–': '-', '—': '-', '‑': '-', '−': '-', '…': '...', '\u00a0': ' ',
}
const plainForm = (character: string): string => PLAIN_FORMS[character] ?? character.normalize('NFKC').toLowerCase()

const folded = (text: string): { readonly text: string; readonly origins: number[] } => {
  let result = ''
  const origins: number[] = []
  for (let index = 0; index < text.length; index += 1) {
    const form = plainForm(text[index]!)
    if (form === '-' && result.endsWith('-')) continue
    result += form
    for (let part = 0; part < form.length; part += 1) origins.push(index)
  }
  return { text: result, origins }
}

const findExactWords = (text: string, words: Words): FoundWords | null => {
  let best: FoundWords | null = null
  let mostSame = 0
  const around = words.prefix.length + words.suffix.length
  for (let start = text.indexOf(words.exact); start >= 0; start = text.indexOf(words.exact, start + 1)) {
    const end = start + words.exact.length
    const same = sharedEnd(text.slice(Math.max(0, start - words.prefix.length), start), words.prefix)
      + sharedStart(text.slice(end, end + words.suffix.length), words.suffix)
    // Nothing around them is a context, too: that of a text which is all there is in its block.
    const context = around ? Math.min(1, same / Math.min(around, TELLING_CONTEXT)) : text === words.exact ? 1 : 0
    // Sentences from one template need all of what is around them to be told apart.
    if (!best || context > best.context || (context === best.context && same > mostSame)) {
      best = { range: { start, end }, context }
      mostSame = same
    }
  }
  return best
}

export const findWords = (text: string, words: Words): FoundWords | null => {
  if (!words.exact) return null
  const exact = findExactWords(text, words)
  if (exact) return exact
  const plain = folded(text)
  const found = findExactWords(plain.text, {
    exact: folded(words.exact).text, prefix: folded(words.prefix).text, suffix: folded(words.suffix).text,
  })
  return found && {
    context: found.context,
    range: { start: plain.origins[found.range.start]!, end: plain.origins[found.range.end - 1]! + 1 },
  }
}

const nearest = <T>(items: readonly T[], position: (item: T) => number, wanted: number): T | undefined =>
  items.reduce<T | undefined>((best, item) =>
    best === undefined || Math.abs(position(item) - wanted) < Math.abs(position(best) - wanted) ? item : best, undefined)

/** Ids that somebody chose, or that links use, stay with a block whatever it says. */
const isLastingId = (anchor: CommentAnchor): boolean =>
  anchor.kind === 'heading' || !/^[a-z-]+-[\da-f]{6}(?:-\d+)?$/.test(anchor.blockId)

const placeIn = (block: ContentBlock, anchor: CommentAnchor): AnchorPlace =>
  ({ block, range: findWords(block.text, anchor)?.range ?? null })

const unchangedBlock = (anchor: CommentAnchor, blocks: readonly ContentBlock[]): ContentBlock | undefined => {
  const same = blocks.filter((block) => beginningOf(block.text) === anchor.blockText
    && (block.kind === anchor.kind || block.text.length >= TELLING_LENGTH))
  const position = (block: ContentBlock): number => block.position
  return same.find((block) => block.id === anchor.blockId)
    ?? nearest(same.filter((block) => block.kind === anchor.kind), position, anchor.position)
    ?? nearest(same, position, anchor.position)
}

/** Its words in another block, as after a paragraph was split or joined with the next one. */
export const findWordsIn = (
  blocks: readonly ContentBlock[],
  anchor: Words & Pick<CommentAnchor, 'position'>,
  needed = anchor.exact.length >= TELLING_LENGTH ? 0.3 : 0.7,
): AnchorPlace | null => {
  if (!anchor.exact) return null
  const found = blocks.flatMap((block) => {
    const words = findWords(block.text, anchor)
    return words && words.context >= needed ? [{ block, words }] : []
  })
  const best = Math.max(...found.map(({ words }) => words.context))
  const match = nearest(found.filter(({ words }) => words.context === best), ({ block }) => block.position, anchor.position)
  return match ? { block: match.block, range: match.words.range } : null
}

/** A place as somebody names it who reads the page. */
export interface NamedPlace {
  readonly blockId: string
  /** The selected words, or nothing for the whole block. */
  readonly exact?: string
  readonly prefix?: string
  readonly suffix?: string
}

export const findPlace = (blocks: readonly ContentBlock[], named: NamedPlace): AnchorPlace | null => {
  const block = blocks.find(({ id }) => id === named.blockId)
  const words = {
    exact: plainTextOf(named.exact ?? '').text.slice(0, MAX_ANCHOR_TEXT),
    prefix: named.prefix ?? '',
    suffix: named.suffix ?? '',
  }
  if (!words.exact) return block ? { block, range: null } : null
  const range = block && findWords(block.text, words)?.range
  // Somebody may have edited the block since the page was read, and with it the id. Then what
  // stands around the words has to agree, if it is known what that was.
  const needed = words.prefix || words.suffix ? undefined : 0
  return range ? { block, range } : findWordsIn(blocks, { ...words, position: block?.position ?? 0 }, needed)
}

const similarBlock = (anchor: CommentAnchor, blocks: readonly ContentBlock[], alike: Similarity): ContentBlock | undefined => {
  const [best, second] = blocks
    .filter((block) => block.kind === anchor.kind)
    .map((block) => ({ block, score: alike(anchor.blockText, block.text, ALIKE) }))
    .filter(({ score }) => score >= ALIKE)
    .sort((a, b) => b.score - a.score)
  // Rows made from one template are all alike. Better no place than the wrong one.
  return best && second && best.score - second.score < CLEARLY_BETTER ? undefined : best?.block
}

export const findAnchor = (
  anchor: CommentAnchor,
  blocks: readonly ContentBlock[],
  alike: Similarity = createSimilarity(),
): AnchorPlace | null => {
  const unchanged = unchangedBlock(anchor, blocks)
  if (unchanged) return placeIn(unchanged, anchor)

  const named = isLastingId(anchor) ? blocks.find((block) => block.id === anchor.blockId && block.kind === anchor.kind) : undefined
  if (named && (!anchor.exact || findWords(named.text, anchor))) return placeIn(named, anchor)

  const moved = findWordsIn(blocks, anchor)
  if (moved) return moved
  if (named) return placeIn(named, anchor)
  if (anchor.lost) return null
  const similar = similarBlock(anchor, blocks, alike)
  return similar ? placeIn(similar, anchor) : null
}

const textAt = ({ block, range }: AnchorPlace): string =>
  range ? block.text.slice(range.start, range.end) : beginningOf(block.text)

export const anchorStateAt = (anchor: CommentAnchor, place: AnchorPlace | null): AnchorState => {
  if (!place) return 'detached'
  if (anchor.exact && !place.range) return 'changed'
  return folded(textAt(place)).text === folded(anchor.quote).text ? 'attached' : 'changed'
}

export interface LocatedAnchor {
  readonly place: AnchorPlace | null
  /** Names the place as it is now, or as it was last while it is not there. */
  readonly anchor: CommentAnchor
  readonly state: AnchorState
}

export const locateAnchor = (anchor: CommentAnchor, blocks: readonly ContentBlock[]): LocatedAnchor => {
  const place = findAnchor(anchor, blocks)
  return { place, anchor: place ? moveAnchorTo(anchor, place) : anchor, state: anchorStateAt(anchor, place) }
}
