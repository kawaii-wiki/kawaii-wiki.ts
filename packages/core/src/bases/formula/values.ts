/** How formula values are written as text, compared and kept within their bounds. */
import { addDays, addMonths, instantOf, isDay, wallClockOf } from '../dates.ts'
import type { DateValue } from '../model.ts'
import { type FormulaDate, type FormulaValue, FormulaError, FORMULA_LIMITS, isDateValue, isEmptyValue } from './types.ts'

const DAY_MS = 86_400_000

/** Fifteen significant digits, so that 0.1 + 0.2 is 0.3 on every machine. */
export const finite = (number: number): number => {
  if (!Number.isFinite(number)) throw new FormulaError('invalid_number')
  return Number(number.toPrecision(15)) || 0
}

/** How many digits stand behind the point, however the number is written: `1.5e-7` has eight. */
const decimalPlaces = (value: number): number => {
  const [mantissa, exponent = '0'] = String(value).split('e')
  return Math.max(0, (mantissa!.split('.')[1] ?? '').length - Number(exponent))
}

/** Adds decimals without the noise of binary fractions: 0.1 + 0.2 is 0.3. */
export const addDecimals = (numbers: readonly number[]): number => {
  const places = numbers.reduce((most, value) => Math.max(most, decimalPlaces(value)), 0)
  const sum = numbers.reduce((one, other) => one + other, 0)
  // Rounding further out than this would take small numbers away with the noise.
  return places > 12 ? Number(sum.toPrecision(15)) : Number(sum.toFixed(places))
}

/** What a clock shows for a point of a date: `2026-12-29` or `2026-12-29T09:30`. */
export const wallOf = (date: FormulaDate, point: number = date.start): string =>
  date.timed ? wallClockOf(point, date.zone) : new Date(point).toISOString().slice(0, 10)

export const dateValueOf = (date: FormulaDate): DateValue => ({
  start: wallOf(date),
  ...(date.end === undefined || date.end === date.start ? {} : { end: wallOf(date, date.end) }),
  ...(date.timed ? { timeZone: date.zone } : {}),
})

export const formulaDateOf = (value: DateValue): FormulaDate => {
  const timed = value.start.length > 10
  const zone = timed ? value.timeZone ?? 'UTC' : 'UTC'
  const point = (wall: string): number => instantOf(wall, zone)
  return { start: point(value.start), ...(value.end ? { end: point(value.end) } : {}), timed, zone }
}

/** A value as text: the same for every reader, whatever their language and time zone. */
export const textOf = (value: FormulaValue): string => {
  if (value === null) return ''
  if (typeof value === 'string') return value
  if (typeof value === 'number' || typeof value === 'boolean') return String(value)
  if (Array.isArray(value)) return (value as readonly FormulaValue[]).map(textOf).join(', ')
  const { start, end, timeZone } = dateValueOf(value as FormulaDate)
  return `${end ? `${start}/${end}` : start}${timeZone ? ` ${timeZone}` : ''}`
}

export const sameValue = (one: FormulaValue, other: FormulaValue): boolean => {
  if (isEmptyValue(one) || isEmptyValue(other)) return isEmptyValue(one) && isEmptyValue(other)
  if (Array.isArray(one) || Array.isArray(other)) {
    return Array.isArray(one) && Array.isArray(other) && one.length === other.length && one.every((item, index) => sameValue(item, (other as readonly FormulaValue[])[index]!))
  }
  if (isDateValue(one) || isDateValue(other)) {
    return isDateValue(one) && isDateValue(other) && one.start === other.start && (one.end ?? one.start) === (other.end ?? other.start)
  }
  return one === other
}

/** Numbers, texts and dates have an order; anything else does not. Texts are ordered by their code units. */
export const compareValues = (one: FormulaValue, other: FormulaValue): number => {
  if (typeof one === 'number' && typeof other === 'number') return one - other
  if (typeof one === 'string' && typeof other === 'string') return one < other ? -1 : one > other ? 1 : 0
  if (isDateValue(one) && isDateValue(other)) return one.start - other.start
  throw new FormulaError('type')
}

/** Refuses what has grown too large, before it grows further. */
export const bounded = <T extends FormulaValue>(value: T): T => {
  if (typeof value === 'string' && value.length > FORMULA_LIMITS.text) throw new FormulaError('limit')
  if (Array.isArray(value) && value.length > FORMULA_LIMITS.list) throw new FormulaError('limit')
  return value
}

/** A text of digits as a number, whatever width they are written in. */
export const parseNumber = (text: string): number | null => {
  const clean = text.normalize('NFKC').replace(/[\s,]/g, '')
  if (!/^[+-]?(\d+(\.\d*)?|\.\d+)([eE][+-]?\d+)?$/.test(clean)) return null
  const number = Number(clean)
  return Number.isFinite(number) ? number : null
}

const UNITS = ['years', 'quarters', 'months', 'weeks', 'days', 'hours', 'minutes'] as const
export type DateUnit = (typeof UNITS)[number]

export const dateUnit = (text: string): DateUnit | undefined => UNITS.find((unit) => unit === text || unit.slice(0, -1) === text)

const MONTHS_IN: Partial<Record<DateUnit, number>> = { years: 12, quarters: 3, months: 1 }

const checked = (day: string): string => {
  if (!isDay(day)) throw new FormulaError('invalid_date')
  return day
}

/** Calendar units keep the time of day in the date's own zone; hours and minutes are a length of time. */
export const addToDate = (date: FormulaDate, amount: number, unit: DateUnit): FormulaDate => {
  const count = Math.trunc(amount)
  if (Math.abs(count) > 1_000_000) throw new FormulaError('invalid_date')
  if (unit === 'hours' || unit === 'minutes') {
    const by = count * (unit === 'hours' ? 3_600_000 : 60_000)
    const shifted = { ...date, timed: true, start: date.start + by, ...(date.end === undefined ? {} : { end: date.end + by }) }
    checked(new Date(shifted.start).toISOString().slice(0, 10))
    return shifted
  }
  const months = count * (MONTHS_IN[unit] ?? 0)
  const days = unit === 'weeks' ? count * 7 : unit === 'days' ? count : 0
  if (Math.abs(months) > 120_000 || Math.abs(days) > 3_660_000) throw new FormulaError('invalid_date')
  const move = (point: number): number => {
    const wall = wallOf(date, point)
    const day = checked(addDays(checked(months ? addMonths(wall.slice(0, 10), months) : wall.slice(0, 10)), days))
    return instantOf(`${day}${wall.slice(10)}`, date.zone)
  }
  return { ...date, start: move(date.start), ...(date.end === undefined ? {} : { end: move(date.end) }) }
}

/** `one - other` in whole units, rounded towards zero. */
export const dateDifference = (one: FormulaDate, other: FormulaDate, unit: DateUnit): number => {
  if (unit === 'hours' || unit === 'minutes') return Math.trunc((one.start - other.start) / (unit === 'hours' ? 3_600_000 : 60_000)) || 0
  // Days and longer are counted on one calendar, so that a day with 23 hours is still a day.
  const wall = wallOf(one)
  const otherWall = wallOf({ ...one, timed: one.timed || other.timed }, other.start)
  const size = MONTHS_IN[unit]
  if (size === undefined) {
    const days = (Date.parse(wall.length > 10 ? `${wall}Z` : wall) - Date.parse(otherWall.length > 10 ? `${otherWall}Z` : otherWall)) / DAY_MS
    return Math.trunc(unit === 'weeks' ? days / 7 : days) || 0
  }
  const month = (text: string): number => Number(text.slice(0, 4)) * 12 + Number(text.slice(5, 7))
  const rest = (text: string): string => `${text.slice(8, 10)}${text.slice(10) || 'T00:00'}`
  let months = month(wall) - month(otherWall)
  if (months > 0 && rest(wall) < rest(otherWall)) months -= 1
  else if (months < 0 && rest(wall) > rest(otherWall)) months += 1
  return Math.trunc(months / size) || 0
}

const ISO = /^(\d{4}-\d{2}-\d{2})(?:[T ]([01]\d|2[0-3]):([0-5]\d)(?::\d{2}(?:\.\d+)?)?(Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)?)?$/

/** An ISO date. A time without an offset is read as UTC. */
export const parseDateText = (text: string): FormulaDate => {
  const found = ISO.exec(text.trim())
  if (!found || !isDay(found[1]!)) throw new FormulaError('invalid_date')
  const [, day, hour, minute, offset] = found
  if (hour === undefined) return { start: Date.parse(`${day}T00:00:00Z`), timed: false, zone: 'UTC' }
  return { start: Date.parse(`${day}T${hour}:${minute}:00${offset ?? 'Z'}`), timed: true, zone: 'UTC' }
}
