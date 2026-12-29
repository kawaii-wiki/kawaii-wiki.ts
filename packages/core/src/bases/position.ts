/**
 * Positions of rows and columns: strings that sort by themselves, so that moving one entry writes one
 * record. Only digits and lower-case letters occur, which every database puts in the same order.
 */
const DIGITS = '0123456789abcdefghijklmnopqrstuvwxyz'
const BASE = DIGITS.length

const digit = (text: string, index: number, missing: number): number =>
  index < text.length ? DIGITS.indexOf(text[index]!) : missing

export const isPosition = (value: string): boolean => /^[0-9a-z]{0,199}[1-9a-z]$/.test(value)

/** A position after `before` and in front of `after`. `null` stands for the start or the end. */
export const positionBetween = (before: string | null, after: string | null): string => {
  const low = before ?? ''
  if (after !== null && low >= after) throw new RangeError(`No position between "${low}" and "${after}"`)
  let result = ''
  let bounded = after !== null
  for (let index = 0; ; index += 1) {
    const from = digit(low, index, 0)
    const to = bounded ? digit(after!, index, 0) : BASE
    if (to - from > 1) {
      // Lists mostly grow at their ends: step there by one, instead of halving what is left each time.
      const step = after === null ? 1 : before === null ? to - from - 1 : Math.floor((to - from) / 2)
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
