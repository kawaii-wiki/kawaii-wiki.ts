/** Moves anchors along with an edit, while both the old and the new text are at hand. */
import type { ContentBlock } from './blocks.ts'
import { anchorAt, findAnchor, findWords, findWordsIn, MAX_ANCHOR_TEXT, type AnchorPlace, type CommentAnchor, type TextRange } from './resolve.ts'
import { createSimilarity, keptElements, type Similarity } from './similarity.ts'

/** For blocks between the same neighbours, where little speaks for another match. */
const ALIKE_IN_PLACE = 0.25
const ALIKE_ELSEWHERE = 0.6
/** Fewer characters in a row are left over by chance, except where two make a word. */
const TELLING_RUN = /^(?:[\s\S]{3,}|[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]{2})$/u
/** A page that was rewritten as a whole has too many pairs to look at. */
const MAX_COMPARISONS = 250_000

const contentOf = ({ kind, text }: ContentBlock): string => `${kind}\n${text}`

/** The blocks between two that stayed, on both sides of an edit. */
interface Gap {
  readonly before: number[]
  readonly after: number[]
}

const gapsOf = (kept: readonly number[], afterLength: number): Gap[] => {
  const gaps: Gap[] = []
  let before: number[] = []
  let next = 0
  const close = (end: number): void => {
    const after = Array.from({ length: end - next }, (_, index) => next + index)
    if (before.length || after.length) gaps.push({ before, after })
    before = []
    next = end + 1
  }
  kept.forEach((target, index) => {
    if (target < 0) before.push(index)
    else close(target)
  })
  close(afterLength)
  return gaps
}

interface Candidate {
  readonly from: number
  readonly to: number
  readonly score: number
}

/** Which block of the new page each block of the old page has become, or -1. */
export const matchBlocks = (
  before: readonly ContentBlock[],
  after: readonly ContentBlock[],
  alike: Similarity = createSimilarity(),
): number[] => {
  const matches = keptElements(before.map(contentOf), after.map(contentOf))
  const taken = new Set(matches.filter((target) => target >= 0))
  const free = (candidate: Candidate): boolean => matches[candidate.from]! < 0 && !taken.has(candidate.to)
  const take = ({ from, to }: Candidate): void => {
    matches[from] = to
    taken.add(to)
  }
  const takeBest = (candidates: readonly Candidate[]): void => {
    for (const candidate of [...candidates].sort((a, b) => b.score - a.score)) if (free(candidate)) take(candidate)
  }
  const compare = (from: readonly number[], to: readonly number[], least: number): Candidate[] =>
    from.length * to.length > MAX_COMPARISONS ? [] : from.flatMap((old) => to.flatMap((fresh) => {
      const score = alike(before[old]!.text, after[fresh]!.text, least)
      return score >= least ? [{ from: old, to: fresh, score }] : []
    }))
  const openOnes = (indexes: readonly number[]): number[] => indexes.filter((index) => matches[index]! < 0)
  const freeOnes = (indexes: readonly number[]): number[] => indexes.filter((index) => !taken.has(index))
  const gaps = gapsOf(matches, after.length)
  const removed = gaps.flatMap((gap) => gap.before)
  const added = gaps.flatMap((gap) => gap.after)

  const addedContents = new Map<string, number[]>()
  for (const index of added) {
    const content = contentOf(after[index]!)
    addedContents.set(content, [...(addedContents.get(content) ?? []), index])
  }
  for (const from of removed) {
    const to = addedContents.get(contentOf(before[from]!))?.shift()
    if (to !== undefined) take({ from, to, score: 1 })
  }
  for (const gap of gaps) takeBest(compare(openOnes(gap.before), freeOnes(gap.after), ALIKE_IN_PLACE))
  takeBest(compare(openOnes(removed), freeOnes(added), ALIKE_ELSEWHERE))
  // One heading for another at the same place is a new name for the same section.
  for (const gap of gaps) {
    const [from, ...moreBefore] = openOnes(gap.before).filter((index) => before[index]!.kind === 'heading')
    const [to, ...moreAfter] = freeOnes(gap.after).filter((index) => after[index]!.kind === 'heading')
    if (from !== undefined && to !== undefined && !moreBefore.length && !moreAfter.length) take({ from, to, score: 0 })
  }
  // Paragraphs that were joined: all of the old one is in the new one.
  for (const from of openOnes(removed)) {
    const { text } = before[from]!
    if (text.length < 12) continue
    const to = added.find((index) => after[index]!.text.includes(text))
    if (to !== undefined) matches[from] = to
  }
  return matches
}

/** Drops the characters that stayed only by chance, such as one `e` of a word that was replaced. */
const withoutChance = (text: string, kept: readonly number[]): number[] => {
  const result = [...kept]
  let start = 0
  for (let index = 1; index <= kept.length; index += 1) {
    if (index < kept.length && kept[index]! >= 0 && kept[index] === kept[index - 1]! + 1) continue
    if (!TELLING_RUN.test(text.slice(start, index))) result.fill(-1, start, index)
    start = index
  }
  return result
}

/** Where a range of the old text is in the new text, or null when little of it is left. */
export const followRange = (before: string, after: string, range: TextRange): TextRange | null => {
  const length = range.end - range.start
  const kept = withoutChance(before, keptElements(before, after))
  const left = kept.slice(range.start, range.end).filter((target) => target >= 0).length
  if (left * 2 < length) return null
  const start = kept[range.start]! >= 0
    ? kept[range.start]!
    : (kept.slice(0, range.start).findLast((target) => target >= 0) ?? -1) + 1
  const end = kept[range.end - 1]! >= 0
    ? kept[range.end - 1]! + 1
    : kept.slice(range.end).find((target) => target >= 0) ?? after.length
  const mostlySame = (2 * left) / (length + end - start) >= 0.4
  return start < end && end - start <= MAX_ANCHOR_TEXT && mostlySame ? { start, end } : null
}

/** Words that are gone are remembered, because they may come back. */
const moveTo = (anchor: CommentAnchor, place: AnchorPlace): CommentAnchor => {
  const { exact, prefix, suffix, quote } = anchor
  return { ...anchorAt(place, quote), ...(exact && !place.range ? { exact, prefix, suffix } : {}) }
}

const followPlace = (
  anchor: CommentAnchor,
  place: AnchorPlace,
  block: ContentBlock,
  changed: readonly ContentBlock[],
): CommentAnchor => {
  const range = place.range
    ? followRange(place.block.text, block.text, place.range)
    : findWords(block.text, anchor)?.range ?? null
  // The words may be in the other half of a block that was split.
  return moveTo(anchor, (range ? null : findWordsIn(changed, anchor, 0.3)) ?? { block, range })
}

export const sameAnchor = (left: CommentAnchor, right: CommentAnchor): boolean =>
  (Object.keys(left) as Array<keyof CommentAnchor>).every((key) => left[key] === right[key])

/** The anchors after an edit, in the same order. Those that did not change are the same objects. */
export const followAnchors = (
  anchors: readonly CommentAnchor[],
  before: readonly ContentBlock[],
  after: readonly ContentBlock[],
): CommentAnchor[] => {
  if (!anchors.length) return []
  const alike = createSimilarity()
  const matches = matchBlocks(before, after, alike)
  const known = new Set(before.map(contentOf))
  const changed = after.filter((block) => !known.has(contentOf(block)))
  return anchors.map((anchor) => {
    const place = findAnchor(anchor, before, alike)
    const target = place ? matches[place.block.position] ?? -1 : -1
    const followed = place && target >= 0
      ? followPlace(anchor, place, after[target]!, changed)
      : bringBack(anchor, after, alike)
    return sameAnchor(anchor, followed) ? anchor : followed
  })
}

/** The block is gone. Its words may be in another one, and an undone deletion returns all of it. */
const bringBack = (anchor: CommentAnchor, after: readonly ContentBlock[], alike: Similarity): CommentAnchor => {
  const place = findAnchor({ ...anchor, lost: true }, after, alike)
  return place ? moveTo(anchor, place) : { ...anchor, lost: true }
}
