/**
 * What changes in a row when it is moved along the days of a calendar or a timeline, or when one of
 * its ends is. Days are those of the reader; a time of day stays as it was written.
 *
 * A row covers the days of its date, or from its date to the date in a second property (`end`). A
 * date that is filled in by itself, such as the day a row was made, does not move.
 */
import { type BaseProperty, type DateValue, type Json, addDays, daysOf } from '@kawaii-wiki/core'
import type { BaseRowView } from './api'
import { dateOf, valueIn } from './bases'
import { daysBetween, rowDays } from './baseLayouts'

export type DateValues = Record<string, Json>
export type DateEdge = 'start' | 'end'

export const canMoveDates = (row: BaseRowView, date: BaseProperty): boolean => row.canEdit && date.type === 'date'

const shiftPoint = (point: string, days: number): string => `${addDays(point.slice(0, 10), days)}${point.slice(10)}`

const shiftDate = (value: DateValue, days: number): DateValue =>
  ({ ...value, start: shiftPoint(value.start, days), ...(value.end ? { end: shiftPoint(value.end, days) } : {}) })

/** An end is kept only when it says more than the start, and never before it. */
const spanning = (value: DateValue, start: string, end: string | undefined): DateValue => {
  const { end: _, ...rest } = value
  return { ...rest, start, ...(end && end > start ? { end } : {}) }
}

const stored = (value: DateValue): Json => value as unknown as Json

/** The whole row some days later, or earlier. `null`: nothing changes. */
export const movedDates = (row: BaseRowView, date: BaseProperty, end: BaseProperty | undefined, days: number): DateValues | null => {
  const value = dateOf(valueIn(row, date))
  if (!value || !days || !canMoveDates(row, date)) return null
  const values: DateValues = { [date.id]: stored(shiftDate(value, days)) }
  const last = end && end.type === 'date' && end.id !== date.id ? dateOf(valueIn(row, end)) : null
  if (end && last) values[end.id] = stored(shiftDate(last, days))
  return values
}

/**
 * The first or the last day of the row some days later, or earlier, the other one staying. An end
 * that would pass the other one stops there.
 */
export const resizedDates = (
  row: BaseRowView, date: BaseProperty, end: BaseProperty | undefined, edge: DateEdge, days: number, timeZone: string,
): DateValues | null => {
  const value = dateOf(valueIn(row, date))
  const covered = rowDays(row, date, end, timeZone)
  if (!value || !covered || !canMoveDates(row, date)) return null
  const length = daysBetween(covered.from, covered.to)
  const by = edge === 'start' ? Math.min(days, length) : Math.max(days, -length)
  if (!by) return null
  const second = end && end.id !== date.id ? end : undefined

  if (edge === 'start') {
    const start = shiftPoint(value.start, by)
    // A row of one day that is drawn out to the left now ends where it was.
    const stop = second ? value.end : value.end ?? value.start
    const values: DateValues = { [date.id]: stored(spanning(value, start, stop && stop < start ? start : stop)) }
    // With a second property the last day is there, and may have to be written so that it stays.
    const after = rowDays({ ...row, values: { ...row.values, ...values } }, date, end, timeZone)
    if (second?.type === 'date' && after?.to !== covered.to) values[second.id] = { start: covered.to }
    return values
  }

  if (!second) {
    const stop = shiftPoint(value.end ?? value.start, by)
    return { [date.id]: stored(spanning(value, value.start, stop < value.start ? value.start : stop)) }
  }
  if (second.type !== 'date') return null
  const last = dateOf(valueIn(row, second))
  // No last day yet, or one before the first: it is written anew, after the last day that is shown.
  if (!last || daysOf(last, timeZone)[1] < covered.from) return { [second.id]: { start: addDays(covered.to, by) } }
  const stop = shiftPoint(last.end ?? last.start, by)
  return { [second.id]: stored(last.end ? spanning(last, last.start < stop ? last.start : stop, stop) : { ...last, start: stop }) }
}

/** The row on exactly these days, as chosen in a dialog. */
export const datesOnDays = (
  row: BaseRowView, date: BaseProperty, end: BaseProperty | undefined, from: string, to: string, timeZone: string,
): DateValues | null => {
  const covered = rowDays(row, date, end, timeZone)
  if (!covered || to < from) return null
  const moved = movedDates(row, date, end, daysBetween(covered.from, from))
  const there: BaseRowView = moved ? { ...row, values: { ...row.values, ...moved } } : row
  const lastNow = rowDays(there, date, end, timeZone)!.to
  const resized = resizedDates(there, date, end, 'end', daysBetween(lastNow, to), timeZone)
  return moved || resized ? { ...moved, ...resized } : null
}
