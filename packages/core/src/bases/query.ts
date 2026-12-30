/**
 * Filters, sorting, grouping and totals. They are evaluated here and not in SQL, so that SQLite,
 * libSQL, PostgreSQL and MySQL cannot disagree about collation, empty values or time zones.
 */
import { type AppError, validationError } from '../errors.ts'
import { err, ok, type Result } from '../result.ts'
import { addDays, addMonths, dayOf, daysOf, isDay, startOf, weekdayOf } from './dates.ts'
import { type BaseProperty, type BaseRow, type DateValue, type Json, TITLE_PROPERTY, isComputedType } from './model.ts'
import type { FormulaType } from './formula/types.ts'
import { addDecimals } from './formula/values.ts'
import { computedText, optionsOf } from './values.ts'

/** `nodes` counts conditions and the groups around them: an empty group costs time for every row too. */
export const QUERY_LIMITS = { depth: 4, conditions: 50, nodes: 100, sorts: 10, valueLength: 2_000, values: 100 } as const

export type Condition = { readonly property: string; readonly operator: string; readonly value?: Json }
export type Filter = Condition | { readonly and: readonly Filter[] } | { readonly or: readonly Filter[] }
export type Sort = { readonly property: string; readonly direction: 'asc' | 'desc' }

export interface QueryContext {
  readonly now: number
  /** The reader's time zone: decides which day "today" is, and on which day a time falls. */
  readonly timeZone: string
  /** Stands for "me" in conditions on people. */
  readonly userId: string | null
}

type Kind = 'text' | 'number' | 'option' | 'list' | 'checkbox' | 'date'

/** What a type is compared as, or undefined for a type that cannot be queried. */
export const kindOf = (type: string): Kind | undefined => {
  switch (type) {
    case 'title': case 'text': case 'long_text': case 'url': case 'email': case 'phone': return 'text'
    case 'number': return 'number'
    case 'select': case 'status': return 'option'
    case 'multi_select': case 'person': case 'file': case 'page': case 'relation': case 'created_by': case 'updated_by': return 'list'
    case 'checkbox': return 'checkbox'
    case 'date': case 'created_at': case 'updated_at': return 'date'
    default: return undefined
  }
}

/** What a formula or a rollup comes to. */
export const resultTypeOf = (property: Pick<BaseProperty, 'type' | 'config'>): FormulaType =>
  (property.type === 'rollup' ? property.config.rollup?.result : property.config.formula?.result) ?? 'any'

/** What a formula reads from a property, or null when it cannot. */
export const formulaTypeOf = (property: Pick<BaseProperty, 'type' | 'config'>): FormulaType | null => {
  if (isComputedType(property.type)) return resultTypeOf(property)
  switch (kindOf(property.type)) {
    case 'text': case 'option': return 'text'
    case 'number': return 'number'
    case 'checkbox': return 'checkbox'
    case 'date': return 'date'
    case 'list': return 'list:text'
    default: return null
  }
}

/** A property as filters, sorting, grouping and totals see it: a computed one is what it comes to, and a list of it is text. */
export const queryable = (property: BaseProperty): BaseProperty => {
  if (!isComputedType(property.type)) return property
  const result = resultTypeOf(property)
  return { ...property, type: result === 'number' || result === 'checkbox' || result === 'date' ? result : 'text' }
}

/** The value of a computed cell, as a property of the type `queryable` gives it holds one. */
export const queryValue = (type: string, value: Json): Json => {
  if (value === null) return null
  if (type === 'number') return typeof value === 'number' ? value : null
  if (type === 'checkbox') return value === true ? true : null
  if (type === 'date') return typeof value === 'object' && !Array.isArray(value) && typeof (value as { start?: unknown }).start === 'string' ? value : null
  return computedText(value) || null
}

export const OPERATORS = {
  text: ['is', 'is_not', 'contains', 'not_contains', 'starts_with', 'ends_with', 'empty', 'not_empty'],
  number: ['is', 'is_not', 'gt', 'gte', 'lt', 'lte', 'empty', 'not_empty'],
  option: ['is', 'is_not', 'any_of', 'none_of', 'empty', 'not_empty'],
  list: ['contains', 'not_contains', 'any_of', 'none_of', 'all_of', 'empty', 'not_empty'],
  checkbox: ['is'],
  date: ['is', 'before', 'after', 'on_or_before', 'on_or_after', 'between', 'within', 'empty', 'not_empty'],
} as const satisfies Record<Kind, readonly string[]>

export const DATE_WINDOWS = [
  'today', 'yesterday', 'tomorrow', 'this_week', 'last_week', 'next_week',
  'this_month', 'last_month', 'next_month', 'past_7_days', 'past_30_days', 'next_7_days', 'next_30_days',
] as const
export type DateWindow = (typeof DATE_WINDOWS)[number]

/** The first and last day of a period. Weeks begin on Monday. */
export const windowDays = (window: DateWindow, today: string): readonly [string, string] => {
  const week = (offset: number): readonly [string, string] => {
    const monday = addDays(today, offset * 7 - weekdayOf(today))
    return [monday, addDays(monday, 6)]
  }
  const month = (offset: number): readonly [string, string] => {
    const first = addMonths(`${today.slice(0, 7)}-01`, offset)
    return [first, addDays(addMonths(first, 1), -1)]
  }
  switch (window) {
    case 'today': return [today, today]
    case 'yesterday': return [addDays(today, -1), addDays(today, -1)]
    case 'tomorrow': return [addDays(today, 1), addDays(today, 1)]
    case 'this_week': return week(0)
    case 'last_week': return week(-1)
    case 'next_week': return week(1)
    case 'this_month': return month(0)
    case 'last_month': return month(-1)
    case 'next_month': return month(1)
    case 'past_7_days': return [addDays(today, -7), today]
    case 'past_30_days': return [addDays(today, -30), today]
    case 'next_7_days': return [today, addDays(today, 7)]
    case 'next_30_days': return [today, addDays(today, 30)]
  }
}

/** The value of any property of a row, stored or derived. */
export const valueOf = (row: BaseRow, property: BaseProperty): Json => {
  switch (property.type) {
    case 'title': return row.title || null
    case 'created_at': return row.createdAt
    case 'updated_at': return row.updatedAt
    case 'created_by': return row.createdBy === null ? null : [row.createdBy]
    case 'updated_by': return row.updatedBy === null ? null : [row.updatedBy]
    default: return row.values[property.id] ?? null
  }
}

const propertyFinder = (properties: readonly BaseProperty[]): ((id: string) => BaseProperty | undefined) => {
  const byId = new Map([TITLE_PROPERTY, ...properties].map((property) => [property.id, queryable(property)]))
  return (id) => byId.get(id)
}

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

const refuse = (error: AppError): Result<never, AppError> => err({ ...error, field: 'filter' })

const isShortText = (value: unknown): value is string => typeof value === 'string' && value.length <= QUERY_LIMITS.valueLength

/** What a condition may need instead of the value it has. The web app has a translation for each. */
export const FILTER_EXPECTATIONS = ['a value', 'a list of values', 'a number', 'yes or no', 'a known period', 'two days', 'a day such as 2026-12-29'] as const

/** Whether the value fits the operator. Returns what is expected instead, if not. */
const expectedValue = (kind: Kind, operator: string, value: unknown): (typeof FILTER_EXPECTATIONS)[number] | null => {
  if (operator === 'empty' || operator === 'not_empty') return null
  if (kind === 'checkbox') return typeof value === 'boolean' ? null : 'yes or no'
  if (kind === 'number') return typeof value === 'number' && Number.isFinite(value) ? null : 'a number'
  if (kind === 'date') {
    if (operator === 'within') return (DATE_WINDOWS as readonly unknown[]).includes(value) ? null : 'a known period'
    if (operator === 'between') {
      return Array.isArray(value) && value.length === 2 && value.every((day) => typeof day === 'string' && isDay(day)) ? null : 'two days'
    }
    return typeof value === 'string' && isDay(value) ? null : 'a day such as 2026-12-29'
  }
  if (['any_of', 'none_of', 'all_of'].includes(operator)) {
    return Array.isArray(value) && value.length > 0 && value.length <= QUERY_LIMITS.values && value.every(isShortText) ? null : 'a list of values'
  }
  return isShortText(value) && value !== '' ? null : 'a value'
}

/** Checks a filter from outside and rejects what is malformed or too large to evaluate for every row. */
export const parseFilter = (input: unknown, properties: readonly BaseProperty[]): Result<Filter | null, AppError> => {
  if (input === null || input === undefined) return ok(null)
  const find = propertyFinder(properties)
  let conditions = 0
  let nodes = 0
  const parse = (node: unknown, depth: number): Result<Filter, AppError> => {
    if (depth > QUERY_LIMITS.depth) return refuse(validationError('The filter is nested too deeply'))
    nodes += 1
    if (nodes > QUERY_LIMITS.nodes) return refuse(validationError('The filter has too many conditions'))
    if (!isObject(node)) return refuse(validationError('The filter is malformed'))
    const joiner = Array.isArray(node.and) ? 'and' : Array.isArray(node.or) ? 'or' : null
    if (joiner) {
      const parts: Filter[] = []
      for (const child of node[joiner] as unknown[]) {
        const part = parse(child, depth + 1)
        if (!part.ok) return part
        parts.push(part.value)
      }
      return ok(joiner === 'and' ? { and: parts } : { or: parts })
    }
    conditions += 1
    if (conditions > QUERY_LIMITS.conditions) return refuse(validationError('The filter has too many conditions'))
    const property = typeof node.property === 'string' ? find(node.property) : undefined
    if (!property) return refuse(validationError('The filter names a property that does not exist'))
    const kind = kindOf(property.type)
    const operator = node.operator
    if (!kind || typeof operator !== 'string' || !(OPERATORS[kind] as readonly string[]).includes(operator)) {
      return refuse(validationError(`"${property.name}" cannot be filtered like this`))
    }
    const expected = expectedValue(kind, operator, node.value)
    if (expected) return refuse(validationError(`The filter on "${property.name}" needs ${expected}`))
    const condition = { property: property.id, operator }
    return ok(operator === 'empty' || operator === 'not_empty' ? condition : { ...condition, value: node.value as Json })
  }
  return parse(input, 0)
}

export const parseSorts = (input: unknown, properties: readonly BaseProperty[]): Result<Sort[], AppError> => {
  if (input === null || input === undefined) return ok([])
  if (!Array.isArray(input) || input.length > QUERY_LIMITS.sorts) return err(validationError('Sort by at most 10 properties', 'sort'))
  const find = propertyFinder(properties)
  const sorts: Sort[] = []
  for (const candidate of input) {
    const property = isObject(candidate) && typeof candidate.property === 'string' ? find(candidate.property) : undefined
    if (!property || !kindOf(property.type)) return err(validationError('The sort order names a property that cannot be sorted', 'sort'))
    if (sorts.some((sort) => sort.property === property.id)) continue
    sorts.push({ property: property.id, direction: (candidate as Record<string, unknown>).direction === 'desc' ? 'desc' : 'asc' })
  }
  return ok(sorts)
}

/** Text is compared without regard to case and to full or half width. */
const fold = (text: string): string => text.normalize('NFKC').toLowerCase()

const matchesText = (text: string | null, operator: string, wanted: string): boolean => {
  const value = fold(text ?? '')
  const search = fold(wanted)
  switch (operator) {
    case 'is': return value === search
    case 'is_not': return value !== search
    case 'contains': return value.includes(search)
    case 'not_contains': return !value.includes(search)
    case 'starts_with': return value.startsWith(search)
    default: return value.endsWith(search)
  }
}

const matchesNumber = (value: number | null, operator: string, wanted: number): boolean => {
  if (value === null) return operator === 'is_not'
  switch (operator) {
    case 'is': return value === wanted
    case 'is_not': return value !== wanted
    case 'gt': return value > wanted
    case 'gte': return value >= wanted
    case 'lt': return value < wanted
    default: return value <= wanted
  }
}

const matchesList = (values: readonly string[], operator: string, wanted: readonly string[]): boolean => {
  switch (operator) {
    case 'is': case 'contains': case 'any_of': return wanted.some((item) => values.includes(item))
    case 'is_not': case 'not_contains': case 'none_of': return !wanted.some((item) => values.includes(item))
    default: return wanted.every((item) => values.includes(item))
  }
}

const daysOfValue = (value: Json, timeZone: string): readonly [string, string] => {
  if (typeof value !== 'number') return daysOf(value as unknown as DateValue, timeZone)
  const day = dayOf(value, timeZone)
  return [day, day]
}

const matchesDate = (value: Json, operator: string, wanted: Json, context: QueryContext): boolean => {
  if (value === null) return false
  const [first, last] = daysOfValue(value, context.timeZone)
  // A range of days meets a period when they overlap.
  const overlaps = ([from, to]: readonly [string, string]): boolean => first <= to && last >= from
  if (operator === 'within') return overlaps(windowDays(wanted as DateWindow, dayOf(context.now, context.timeZone)))
  if (operator === 'between') return overlaps([...(wanted as string[])].sort() as [string, string])
  const day = wanted as string
  switch (operator) {
    case 'is': return overlaps([day, day])
    case 'before': return first < day
    case 'after': return last > day
    case 'on_or_before': return first <= day
    default: return last >= day
  }
}

/** Turns a checked filter into a test for rows. "Is not" and the like also accept rows without a value. */
export const compileFilter = (
  filter: Filter | null,
  properties: readonly BaseProperty[],
  context: QueryContext,
): ((row: BaseRow) => boolean) => {
  if (!filter) return () => true
  if ('and' in filter) {
    const parts = filter.and.map((part) => compileFilter(part, properties, context))
    return (row) => parts.every((part) => part(row))
  }
  if ('or' in filter) {
    const parts = filter.or.map((part) => compileFilter(part, properties, context))
    return parts.length ? (row) => parts.some((part) => part(row)) : () => true
  }
  const property = propertyFinder(properties)(filter.property)
  const kind = property && kindOf(property.type)
  if (!property || !kind) return () => false
  const { operator, value: wanted = null } = filter
  const isEmpty = (row: BaseRow): boolean => valueOf(row, property) === null
  if (operator === 'empty') return isEmpty
  if (operator === 'not_empty') return (row) => !isEmpty(row)
  switch (kind) {
    case 'text': return (row) => matchesText(valueOf(row, property) as string | null, operator, wanted as string)
    case 'number': return (row) => matchesNumber(valueOf(row, property) as number | null, operator, wanted as number)
    case 'checkbox': return (row) => (valueOf(row, property) === true) === wanted
    case 'date': return (row) => matchesDate(valueOf(row, property), operator, wanted, context)
    case 'option':
    case 'list': {
      const list = (Array.isArray(wanted) ? wanted as string[] : [wanted as string]).map((id) => id === 'me' ? context.userId ?? 'me' : id)
      return (row) => {
        const value = valueOf(row, property)
        return matchesList(value === null ? [] : Array.isArray(value) ? value as string[] : [value as string], operator, list)
      }
    }
  }
}

/** The properties a query has to know of every row. */
export const propertiesInFilter = (filter: Filter | null): string[] => {
  if (!filter) return []
  if ('and' in filter) return filter.and.flatMap(propertiesInFilter)
  if ('or' in filter) return filter.or.flatMap(propertiesInFilter)
  return [filter.property]
}

/** Whether a property, stored or computed, is a date. */
export const isDateProperty = (property: BaseProperty): boolean => kindOf(queryable(property).type) === 'date'

/** The days that a calendar or a timeline shows. With `end`, a row lasts from the one date to the other. */
export interface DateRange {
  readonly property: string
  readonly end?: string
  readonly from: string
  readonly to: string
}

/** The condition for the rows that touch a range of days. */
export const rangeFilter = (input: unknown, properties: readonly BaseProperty[]): Result<Filter, AppError> => {
  const refused = err(validationError('The range of dates is malformed', 'range'))
  if (!isObject(input)) return refused
  const { property, end, from, to } = input
  const isDateId = (id: unknown): id is string => properties.some((known) => known.id === id && isDateProperty(known))
  if (!isDateId(property) || (end !== undefined && !isDateId(end))) return refused
  if (typeof from !== 'string' || typeof to !== 'string' || !isDay(from) || !isDay(to) || from > to) return refused
  const starts: Filter = { property, operator: 'between', value: [from, to] }
  if (end === undefined) return ok(starts)
  // A row that began before the range is in it while it lasts.
  return ok({ or: [starts, { and: [{ property, operator: 'on_or_before', value: to }, { property: end, operator: 'on_or_after', value: from }] }] })
}

export type SortKey = readonly (string | number | null)[]

const collator = new Intl.Collator('ja', { numeric: true, sensitivity: 'base' })

/** What a row is sorted by. A cursor carries it, so that the next page starts at the right place even if the row is gone. */
export const compileSortKey = (
  sorts: readonly Sort[],
  properties: readonly BaseProperty[],
  context: QueryContext,
  names: (type: string, id: string) => string = (_type, id) => id,
): ((row: BaseRow) => SortKey) => {
  const find = propertyFinder(properties)
  const parts = sorts.map((sort) => {
    const property = find(sort.property)
    const kind = property && kindOf(property.type)
    if (!property || !kind) return () => null
    const order = new Map(optionsOf(property).map((option, index) => [option.id, index]))
    return (row: BaseRow): string | number | null => {
      const value = valueOf(row, property)
      if (kind === 'checkbox') return value === true ? 1 : 0
      if (value === null) return null
      if (kind === 'text') return fold((value as string).slice(0, 200))
      if (kind === 'number') return value as number
      if (kind === 'date') return typeof value === 'number' ? value : startOf(value as unknown as DateValue, context.timeZone)
      if (kind === 'option') return order.get(value as string) ?? null
      if (property.type === 'multi_select') return order.get((value as string[])[0]!) ?? null
      return fold((value as string[]).map((id) => names(property.type, id)).join(', ').slice(0, 200))
    }
  })
  return (row) => parts.map((part) => part(row))
}

export interface SortedPlace {
  readonly key: SortKey
  readonly position: string
  readonly id: string
}

const comparePlain = (one: string, other: string): number => one < other ? -1 : one > other ? 1 : 0

/** A total order: no two rows are equal, so pages neither repeat nor skip one. Rows without a value come last. */
export const comparePlaces = (sorts: readonly Sort[]) => (one: SortedPlace, other: SortedPlace): number => {
  for (let index = 0; index < sorts.length; index += 1) {
    const a = one.key[index] ?? null
    const b = other.key[index] ?? null
    if (a === b) continue
    if (a === null) return 1
    if (b === null) return -1
    const order = typeof a === 'number' && typeof b === 'number'
      ? a - b
      : collator.compare(String(a), String(b)) || comparePlain(String(a), String(b))
    if (order !== 0) return sorts[index]!.direction === 'desc' ? -order : order
  }
  return comparePlain(one.position, other.position) || comparePlain(one.id, other.id)
}

export const AGGREGATES = [
  'count', 'count_values', 'count_unique', 'count_empty', 'percent_empty', 'percent_not_empty',
  'sum', 'average', 'median', 'min', 'max', 'range', 'earliest', 'latest', 'checked', 'unchecked', 'percent_checked',
] as const
export type AggregateFunction = (typeof AGGREGATES)[number]
export type Aggregate = { readonly property: string; readonly function: AggregateFunction }

export const aggregatesFor = (type: string): readonly AggregateFunction[] => {
  const kind = kindOf(type)
  if (!kind) return ['count']
  if (kind === 'checkbox') return ['count', 'checked', 'unchecked', 'percent_checked']
  const common = ['count', 'count_values', 'count_unique', 'count_empty', 'percent_empty', 'percent_not_empty'] as const
  if (kind === 'number') return [...common, 'sum', 'average', 'median', 'min', 'max', 'range']
  if (kind === 'date') return [...common, 'earliest', 'latest']
  return common
}

export const parseAggregates = (input: unknown, properties: readonly BaseProperty[]): Result<Aggregate[], AppError> => {
  if (input === null || input === undefined) return ok([])
  const find = propertyFinder(properties)
  if (!Array.isArray(input) || input.length > 100) return err(validationError('The totals are malformed', 'aggregates'))
  const aggregates: Aggregate[] = []
  for (const candidate of input) {
    const property = isObject(candidate) && typeof candidate.property === 'string' ? find(candidate.property) : undefined
    const wanted = property && aggregatesFor(property.type).find((name) => name === (candidate as Record<string, unknown>).function)
    if (!property || !wanted) return err(validationError('The totals are malformed', 'aggregates'))
    aggregates.push({ property: property.id, function: wanted })
  }
  return ok(aggregates)
}

/** A total over rows. Without a value to compute it from it is `null`. Dates come back as a day. */
export const aggregate = (
  { function: name, property: id }: Aggregate,
  rows: readonly BaseRow[],
  properties: readonly BaseProperty[],
  context: QueryContext,
): number | string | null => {
  if (name === 'count') return rows.length
  const property = propertyFinder(properties)(id)
  if (!property) return null
  const values = rows.map((row) => valueOf(row, property)).filter((value) => value !== null)
  const share = (part: number): number | null => rows.length ? part / rows.length : null
  switch (name) {
    case 'count_values': return values.reduce<number>((count, value) => count + (Array.isArray(value) ? value.length : 1), 0)
    case 'count_unique': return new Set(values.flatMap((value) => Array.isArray(value) ? value as Json[] : [value]).map((value) => typeof value === 'string' ? fold(value) : JSON.stringify(value))).size
    case 'count_empty': return rows.length - values.length
    case 'percent_empty': return share(rows.length - values.length)
    case 'percent_not_empty': return share(values.length)
    case 'checked': return values.length
    case 'unchecked': return rows.length - values.length
    case 'percent_checked': return share(values.length)
  }
  if (!values.length) return null
  if (name === 'earliest' || name === 'latest') {
    const days = values.map((value) => daysOfValue(value, context.timeZone)[name === 'earliest' ? 0 : 1]).sort()
    return (name === 'earliest' ? days[0] : days.at(-1)) ?? null
  }
  const numbers = (values as number[]).toSorted((a, b) => a - b)
  const middle = Math.floor(numbers.length / 2)
  switch (name) {
    case 'sum': return addDecimals(numbers)
    case 'average': return addDecimals(numbers) / numbers.length
    case 'median': return numbers.length % 2 ? numbers[middle]! : addDecimals([numbers[middle - 1]!, numbers[middle]!]) / 2
    case 'min': return numbers[0]!
    case 'max': return numbers.at(-1)!
    case 'range': return addDecimals([numbers.at(-1)!, -numbers[0]!])
  }
}

/** Whether rows can be grouped by this type, for example into the columns of a board. */
export const isGroupable = (type: string): boolean =>
  ['select', 'status', 'multi_select', 'person', 'checkbox', 'created_by', 'updated_by', 'date', 'created_at', 'updated_at'].includes(type)

/** How much of the calendar one group of dates covers. */
export const DATE_INTERVALS = ['day', 'week', 'month', 'year'] as const
export type DateInterval = (typeof DATE_INTERVALS)[number]

/** The first day of the interval that a day is in. Weeks begin on Monday. */
export const intervalStart = (day: string, interval: DateInterval): string => {
  switch (interval) {
    case 'day': return day
    case 'week': return addDays(day, -weekdayOf(day))
    case 'month': return `${day.slice(0, 7)}-01`
    case 'year': return `${day.slice(0, 4)}-01-01`
  }
}

/** The groups a row belongs to. `null` is the group without a value. Dates are grouped by the day their interval starts on. */
export const groupKeysOf = (row: BaseRow, property: BaseProperty, context: QueryContext, interval: DateInterval = 'day'): (string | null)[] => {
  const value = valueOf(row, property)
  if (property.type === 'checkbox') return [value === true ? 'true' : 'false']
  if (value === null) return [null]
  if (kindOf(property.type) === 'date') return [intervalStart(daysOfValue(value, context.timeZone)[0], interval)]
  return Array.isArray(value) ? value as string[] : [value as string]
}
