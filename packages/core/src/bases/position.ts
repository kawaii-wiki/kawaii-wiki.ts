/**
 * Positions of rows and columns: strings that sort by themselves, so that moving one entry writes one
 * record. Only digits and lower-case letters occur, which every database puts in the same order.
 */
const DIGITS = '0123456789abcdefghijklmnopqrstuvwxyz'
const BASE = DIGITS.length

const digit = (text: string, index: number, missing: number): number =>
  index < text.length ? DIGITS.indexOf(text[index]!) : missing

export const isPosition = (value: string): boolean => /^[0-9a-z]{0,199}[1-9a-z]$/.test(value)

const increment = (digits: string): string | null => {
  let at = digits.length - 1
  while (at >= 0 && digits[at] === 'z') at -= 1
  return at < 0 ? null : digits.slice(0, at) + DIGITS[DIGITS.indexOf(digits[at]!) + 1]! + '0'.repeat(digits.length - at - 1)
}

/**
 * A position behind `low` for an entry that is added at the end. It counts up, and the more `z`s a
 * position begins with, the more digits are counted, so that 100,000 entries stay a few characters long.
 */
const behind = (low: string): string => {
  let full = 0
  while (low[full] === 'z') full += 1
  let count = increment(low.slice(full, full + full + 1).padEnd(full + 1, '0'))
  // A position never ends in 0.
  if (count?.endsWith('0')) count = increment(count)
  return count === null || count.startsWith('z') ? `${'z'.repeat(full + 1)}${'0'.repeat(full + 1)}1` : 'z'.repeat(full) + count
}

/** A position after `before` and in front of `after`. `null` stands for the start or the end. */
export const positionBetween = (before: string | null, after: string | null): string => {
  if (before !== null && after === null) return behind(before)
  const low = before ?? ''
  if (after !== null && low >= after) throw new RangeError(`No position between "${low}" and "${after}"`)
  let result = ''
  let bounded = after !== null
  for (let index = 0; ; index += 1) {
    const from = digit(low, index, 0)
    const to = bounded ? digit(after!, index, 0) : BASE
    if (to - from > 1) {
      // Lists mostly grow at their ends: step there by one, instead of halving what is left each time.
      const step = before === null ? after === null ? 1 : to - from - 1 : Math.floor((to - from) / 2)
      return result + DIGITS[from + step]!
    }
    result += DIGITS[from]!
    if (from < to) bounded = false
  }
}

/** Positions for many new entries in a row. */
export const positionsAfter = (before: string | null, count: number): string[] => {
  const width = Math.max(1, Math.ceil(Math.log(count + 1) / Math.log(BASE)))
  const start = positionBetween(before, null)
  return Array.from({ length: count }, (_, index) =>
    start + (index + 1).toString(BASE).padStart(width, '0') + '1')
}
