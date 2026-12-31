/** What the list, gallery, calendar, timeline and chart views need to know about a Base and its rows. */
import {
  type BaseProperty,
  type DateInterval,
  type Json,
  type RowLayoutEntry,
  type ViewConfig,
  type ViewType,
  optionsOf,
  orderRowProperties,
  addDays,
  addMonths,
  dayOf,
  daysOf,
  isDateProperty,
  weekdayOf,
} from '@kawaii-wiki/core'
import type { BaseRowView } from './api'
import { type MessageKey, activeLocale } from './i18n'
import { dateOf, orderedColumns, valueIn } from './bases'

export const viewTypeLabels: Readonly<Record<ViewType, MessageKey>> = {
  table: 'baseTable', board: 'baseBoard', list: 'baseList', gallery: 'baseGallery', calendar: 'baseCalendar', timeline: 'baseTimeline', chart: 'baseChart',
  form: 'baseViewForm',
}

export const intervalLabels: Readonly<Record<DateInterval, MessageKey>> = { day: 'baseByDay', week: 'baseByWeek', month: 'baseByMonth', year: 'baseByYear' }

export const dateProperties = (properties: readonly BaseProperty[]): BaseProperty[] => properties.filter(isDateProperty)

/** The date that places a row: the one of the view, or else the first that the Base has. */
export const layoutDate = (config: ViewConfig, properties: readonly BaseProperty[]): BaseProperty | undefined => {
  const dates = dateProperties(properties)
  return dates.find(({ id }) => id === config.date) ?? dates.find(({ type }) => type === 'date') ?? dates[0]
}
export const layoutEndDate = (config: ViewConfig, properties: readonly BaseProperty[]): BaseProperty | undefined =>
  dateProperties(properties).find(({ id }) => id === config.endDate)

export const today = (timeZone: string): string => dayOf(Date.now(), timeZone)

export const browserTimeZone = (): string => Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'

export interface DayRange {
  readonly from: string
  readonly to: string
}

const monthStart = (day: string): string => `${day.slice(0, 7)}-01`

/** The weeks, from Monday, that show the month of a day. */
export const monthWeeks = (day: string): string[][] => {
  const first = monthStart(day)
  const after = addMonths(first, 1)
  const weeks: string[][] = []
  for (let monday = addDays(first, -weekdayOf(first)); monday < after; monday = addDays(monday, 7)) {
    weeks.push(Array.from({ length: 7 }, (_, index) => addDays(monday, index)))
  }
  return weeks
}

export const calendarRange = (day: string): DayRange => {
  const weeks = monthWeeks(day)
  return { from: weeks[0]![0]!, to: weeks.at(-1)![6]! }
}

export type TimelineSpan = 'month' | 'quarter' | 'year'
const SPAN_MONTHS: Readonly<Record<TimelineSpan, number>> = { month: 1, quarter: 3, year: 12 }
export const timelineStep = (span: TimelineSpan): number => SPAN_MONTHS[span]

/** The weeks that a timeline shows at its closest. */
const TIMELINE_WEEKS = 5

/** At its closest, from the week before that of the day: what is overdue and what comes next are both there. */
export const timelineRange = (day: string, span: TimelineSpan): DayRange => {
  if (span === 'month') {
    const from = addDays(day, -weekdayOf(day) - 7)
    return { from, to: addDays(from, TIMELINE_WEEKS * 7 - 1) }
  }
  const month = Number(day.slice(5, 7))
  const first = span === 'quarter' ? `${day.slice(0, 4)}-${String(month - ((month - 1) % 3)).padStart(2, '0')}-01`
    : `${day.slice(0, 4)}-01-01`
  return { from: first, to: addDays(addMonths(first, SPAN_MONTHS[span]), -1) }
}

/** The number of days from one day to another. */
export const daysBetween = (from: string, to: string): number => Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000)

/** A day, or a run of days, as the reader writes dates. */
export const daysText = ({ from, to }: DayRange): string => {
  const format = (day: string): string => new Intl.DateTimeFormat(activeLocale(), { dateStyle: 'medium', timeZone: 'UTC' }).format(new Date(`${day}T00:00:00Z`))
  return from === to ? format(from) : `${format(from)} – ${format(to)}`
}

/** How many days an arrow key with Shift moves something: a day to the side, a week up or down. */
export const keyDays = (event: KeyboardEvent): number | null => {
  if (!event.shiftKey || event.altKey || event.ctrlKey || event.metaKey) return null
  return ({ ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7 } as Partial<Record<string, number>>)[event.key] ?? null
}

/** The first and last day of the date in a cell, as the reader sees them. */
const cellDays = (value: Json, timeZone: string): readonly [string, string] | null => {
  if (typeof value === 'number') {
    const day = dayOf(value, timeZone)
    return [day, day]
  }
  const date = dateOf(value)
  return date && daysOf(date, timeZone)
}

/** The days that a row covers: those of its date, or from its date to its end date. `null`: it has no date. */
export const rowDays = (row: BaseRowView, date: BaseProperty, end: BaseProperty | undefined, timeZone: string): DayRange | null => {
  const starts = cellDays(valueIn(row, date), timeZone)
  if (!starts) return null
  const ends = end ? cellDays(valueIn(row, end), timeZone) : null
  const to = ends ? ends[1] : starts[1]
  return { from: starts[0], to: to < starts[0] ? starts[0] : to }
}

/** Where a row of one or several days lies in one week of a calendar. */
export interface WeekBar<T> {
  readonly item: T
  /** The first day of the week that it is on, and over how many it lies. */
  readonly column: number
  readonly length: number
  /** The line, from 0. No two bars of one line share a day. */
  readonly lane: number
  /** Whether it goes on before the first, or after the last, of these days. */
  readonly before: boolean
  readonly after: boolean
}

/**
 * Lays what lasts some days into the lines of a week: by the day it begins on there, the longer first,
 * each on the first line that is free. What begins together and lasts as long keeps the order it came in.
 */
export const weekBars = <T>(items: readonly { readonly item: T; readonly days: DayRange }[], week: readonly string[]): WeekBar<T>[] => {
  const first = week[0]!
  const last = week[week.length - 1]!
  const found = items.flatMap(({ item, days }) => {
    if (days.to < first || days.from > last) return []
    const column = days.from < first ? 0 : daysBetween(first, days.from)
    const length = daysBetween(first, days.to > last ? last : days.to) - column + 1
    return [{ item, column, length, before: days.from < first, after: days.to > last }]
  }).sort((one, other) => one.column - other.column || other.length - one.length)
  /** The first column of each line that nothing lies on yet. */
  const free: number[] = []
  return found.map((bar) => {
    const lane = free.findIndex((column) => column <= bar.column)
    const taken = lane < 0 ? free.length : lane
    free[taken] = bar.column + bar.length
    return { ...bar, lane: taken }
  })
}

/** Days without the year, as long as they are near enough to today for it to be clear. */
export const shortDays = ({ from, to }: DayRange, now: string): string => {
  const format = (day: string): string => new Intl.DateTimeFormat(activeLocale(), {
    month: 'numeric', day: 'numeric', ...(Math.abs(daysBetween(now, day)) > 180 ? { year: 'numeric' as const } : {}), timeZone: 'UTC',
  }).format(new Date(`${day}T00:00:00Z`))
  return from === to ? format(from) : `${format(from)} – ${format(to)}`
}

/** Whether the status of a row is one of those that finish it. */
export const isFinished = (row: BaseRowView, status: BaseProperty | undefined): boolean =>
  status?.type === 'status' && optionsOf(status).some(({ id, group }) => group === 'done' && id === row.values[status.id])

/** Past its last day and not finished. Only a status property tells what is finished. */
export const isLate = (row: BaseRowView, days: DayRange, status: BaseProperty | undefined, now: string): boolean =>
  status?.type === 'status' && days.to < now && !isFinished(row, status)

/** The properties that a view puts first, in its order of them: its columns, or else as the page of a row shows them. */
export const forwardProperties = (properties: readonly BaseProperty[], config: ViewConfig, layout: readonly RowLayoutEntry[] = []): BaseProperty[] =>
  (config.columns?.length ? orderedColumns(properties, config) : orderRowProperties(properties, layout)).filter(({ hidden }) => !hidden).map(({ property }) => property)

/**
 * What a calendar and a timeline tell of a row besides its title: its state, and who has it. These are
 * the first status and the first person of the properties that the view puts first. A Base without a
 * status property may keep it in a choice that says so by its name.
 */
export const glanceProperties = (shown: readonly BaseProperty[]): { status?: BaseProperty; person?: BaseProperty } => ({
  status: shown.find(({ type }) => type === 'status')
    ?? shown.find(({ type, name }) => type === 'select' && /status|^state$|ステータス|状態|進捗/i.test(name.trim())),
  person: shown.find(({ type }) => type === 'person'),
})

export interface NestedRow {
  readonly row: BaseRowView
  readonly depth: number
}

/**
 * Rows with their sub-items below them, in the order of the view among siblings. A row whose parent is not
 * shown stands at the top. Rows that lead back to each other are shown once each.
 */
export const nestRows = (rows: readonly BaseRowView[], parent: string | undefined): NestedRow[] => {
  if (!parent) return rows.map((row) => ({ row, depth: 0 }))
  const shown = new Set(rows.map(({ id }) => id))
  const children = new Map<string, BaseRowView[]>()
  const roots: BaseRowView[] = []
  for (const row of rows) {
    const up = (row.values[parent] as readonly string[] | undefined)?.[0]
    if (up === undefined || up === row.id || !shown.has(up)) {
      roots.push(row)
      continue
    }
    const siblings = children.get(up)
    if (siblings) siblings.push(row)
    else children.set(up, [row])
  }
  const nested: NestedRow[] = []
  const placed = new Set<string>()
  const place = (start: BaseRowView): void => {
    // A list instead of recursion, which a long chain would take too deep.
    const open: NestedRow[] = [{ row: start, depth: 0 }]
    while (open.length) {
      const { row, depth } = open.pop()!
      if (placed.has(row.id)) continue
      placed.add(row.id)
      nested.push({ row, depth })
      const below = children.get(row.id) ?? []
      for (let index = below.length - 1; index >= 0; index -= 1) open.push({ row: below[index]!, depth: depth + 1 })
    }
  }
  roots.forEach(place)
  // What leads in a ring has no top; it follows.
  for (const row of rows) if (!placed.has(row.id)) place(row)
  return nested
}

/** The property that names the parent of a row, or what a row waits for. */
export const storingRole = (properties: readonly BaseProperty[], role: 'subitems' | 'dependencies'): BaseProperty | undefined =>
  properties.find(({ type, config }) => type === 'relation' && config.relation?.role === role && config.relation.inverseOf === undefined)
