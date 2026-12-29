/** How alike two texts are, and which characters of the one are left in the other. */

/** Longer texts are compared by their beginning. */
export const COMPARED_LENGTH = 2000

type Profile = ReadonlyMap<string, number>

/** Groups of three characters, which works for languages without spaces, too. */
const profileOf = (text: string): Profile => {
  const padded = ` ${text} `
  const profile = new Map<string, number>()
  for (let index = 0; index + 3 <= padded.length; index += 1) {
    const group = padded.slice(index, index + 3)
    profile.set(group, (profile.get(group) ?? 0) + 1)
  }
  return profile
}

/** From 0, nothing in common, to 1, the same. Below `least` it may answer 0 without a closer look. */
export type Similarity = (left: string, right: string, least?: number) => number

/** Remembers what it has seen, so use one for all comparisons on a page and then let it go. */
export const createSimilarity = (): Similarity => {
  const profiles = new Map<string, Profile>()
  const remembered = (text: string): Profile => {
    const profile = profiles.get(text) ?? profileOf(text)
    profiles.set(text, profile)
    return profile
  }
  return (left, right, least = 0) => {
    const a = left.slice(0, COMPARED_LENGTH).toLowerCase()
    const b = right.slice(0, COMPARED_LENGTH).toLowerCase()
    if (a === b) return 1
    const total = a.length + b.length
    if (!a || !b || (2 * Math.min(a.length, b.length)) / total < least) return 0
    const [few, many] = a.length < b.length ? [a, b] : [b, a]
    let shared = 0
    for (const [group, count] of remembered(few)) shared += Math.min(count, remembered(many).get(group) ?? 0)
    return (2 * shared) / total
  }
}

const MAX_CELLS = 1_000_000

/**
 * Pairs of equal elements in order, as many as possible: the longest common subsequence.
 * Returns null when both sides are too long to compare.
 */
const commonPairs = (left: readonly string[] | string, right: readonly string[] | string): Array<readonly [number, number]> | null => {
  const width = right.length + 1
  if (left.length * right.length > MAX_CELLS) return null
  const lengths = new Uint32Array((left.length + 1) * width)
  for (let i = left.length - 1; i >= 0; i -= 1) {
    for (let j = right.length - 1; j >= 0; j -= 1) {
      lengths[i * width + j] = left[i] === right[j]
        ? lengths[(i + 1) * width + j + 1]! + 1
        : Math.max(lengths[(i + 1) * width + j]!, lengths[i * width + j + 1]!)
    }
  }
  const pairs: Array<readonly [number, number]> = []
  let i = 0
  let j = 0
  while (i < left.length && j < right.length) {
    if (left[i] === right[j]) pairs.push([i++, j++])
    else if (lengths[(i + 1) * width + j]! >= lengths[i * width + j + 1]!) i += 1
    else j += 1
  }
  return pairs
}

/** For each element on the left the one it stayed on the right, or -1. */
export const keptElements = (left: readonly string[] | string, right: readonly string[] | string): number[] => {
  const kept = Array.from({ length: left.length }, () => -1)
  let start = 0
  while (start < left.length && start < right.length && left[start] === right[start]) {
    kept[start] = start
    start += 1
  }
  let leftEnd = left.length
  let rightEnd = right.length
  while (leftEnd > start && rightEnd > start && left[leftEnd - 1] === right[rightEnd - 1]) {
    leftEnd -= 1
    rightEnd -= 1
    kept[leftEnd] = rightEnd
  }
  const pairs = commonPairs(left.slice(start, leftEnd), right.slice(start, rightEnd)) ?? []
  for (const [i, j] of pairs) kept[start + i] = start + j
  return kept
}
