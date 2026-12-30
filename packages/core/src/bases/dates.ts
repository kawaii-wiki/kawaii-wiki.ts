import type { DateValue } from './model.ts'

const DAY = /^(\d{4})-(\d{2})-(\d{2})$/
const MINUTE = /^(\d{4}-\d{2}-\d{2})T([01]\d|2[0-3]):([0-5]\d)$/
const DAY_MS = 86_400_000

const formatters = new Map<string, Intl.DateTimeFormat | null>()
const formatterFor = (timeZone: string): Intl.DateTimeFormat | null => {
  let formatter = formatters.get(timeZone)
  if (formatter === undefined) {
    try {
      formatter = new Intl.DateTimeFormat('en-US', {
        timeZone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit',
      })
    } catch {
      formatter = null
    }
    formatters.set(timeZone, formatter)
  }
  return formatter
}

export const isTimeZone = (value: string): boolean => value.length <= 64 && formatterFor(value) !== null

export const isDay = (value: string): boolean => {
  const match = DAY.exec(value)
  if (!match) return false
  const date = new Date(`${value}T00:00:00Z`)
  return !Number.isNaN(date.getTime()) && date.toISOString().startsWith(value)
}

export const isDateTime = (value: string): boolean => {
  const match = MINUTE.exec(value)
  return match !== null && isDay(match[1]!)
}

/** How far the zone's clock is ahead of UTC at this instant. */
const offsetAt = (instant: number, timeZone: string): number => {
  const parts = Object.fromEntries(formatterFor(timeZone)!.formatToParts(instant).map(({ type, value }) => [type, Number(value)]))
  const wall = Date.UTC(parts.year!, parts.month! - 1, parts.day!, parts.hour!, parts.minute!, parts.second!)
  return wall - Math.floor(instant / 1000) * 1000
}

/**
 * The instant a wall-clock time names. A time the clock skips in spring moves on by the skipped hour,
 * and of a time that comes twice in autumn the first is meant.
 */
export const instantOf = (wallClock: string, timeZone: string): number => {
  const wall = Date.parse(`${wallClock.length === 10 ? `${wallClock}T00:00` : wallClock}:00Z`)
  const offsets = [offsetAt(wall - DAY_MS, timeZone), offsetAt(wall + DAY_MS, timeZone)] as const
  for (const offset of offsets) if (offsetAt(wall - offset, timeZone) === offset) return wall - offset
  return wall - offsets[0]
}

/** What a clock in the zone shows at an instant, to the minute. */
export const wallClockOf = (instant: number, timeZone: string): string =>
  new Date(instant + offsetAt(instant, timeZone)).toISOString().slice(0, 16)

/** The calendar day of an instant in a time zone. */
export const dayOf = (instant: number, timeZone: string): string =>
  new Date(instant + offsetAt(instant, timeZone)).toISOString().slice(0, 10)

export const addDays = (day: string, days: number): string =>
  new Date(Date.parse(`${day}T00:00:00Z`) + days * DAY_MS).toISOString().slice(0, 10)

/** 0 is Monday. */
export const weekdayOf = (day: string): number => (new Date(`${day}T00:00:00Z`).getUTCDay() + 6) % 7

const lastDayOfMonth = (year: number, month: number): number => new Date(Date.UTC(year, month + 1, 0)).getUTCDate()

export const addMonths = (day: string, months: number): string => {
  const [year, month, date] = day.split('-').map(Number) as [number, number, number]
  const target = new Date(Date.UTC(year, month - 1 + months, 1))
  target.setUTCDate(Math.min(date, lastDayOfMonth(target.getUTCFullYear(), target.getUTCMonth())))
  return target.toISOString().slice(0, 10)
}

/** The first and last day a date covers, as seen from a time zone. A date without a time is the same day everywhere. */
export const daysOf = (value: DateValue, timeZone: string): readonly [string, string] => {
  const day = (point: string): string => value.timeZone && point.length > 10 ? dayOf(instantOf(point, value.timeZone), timeZone) : point.slice(0, 10)
  const start = day(value.start)
  return [start, value.end ? day(value.end) : start]
}

/** For sorting: when the date begins, as seen from a time zone. */
export const startOf = (value: DateValue, timeZone: string): number =>
  instantOf(value.start, value.start.length > 10 ? value.timeZone ?? timeZone : timeZone)
