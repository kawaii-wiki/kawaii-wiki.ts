/** The settings of a view: what it shows of a Base, and in which order. */
import type { AppError } from '../errors.ts'
import { validationError } from '../errors.ts'
import { err, ok, type Result } from '../result.ts'
import { type FormConfig, FORM_LIMITS, parseForm, readForm } from './forms.ts'
import { type BaseProperty, TITLE_PROPERTY } from './model.ts'
import {
  type Aggregate, type DateInterval, type Filter, type Sort,
  DATE_INTERVALS, QUERY_LIMITS, isDateProperty, isGroupable, parseAggregates, parseFilter, parseSorts, queryable,
} from './query.ts'

export const VIEW_TYPES = ['table', 'board', 'list', 'gallery', 'calendar', 'timeline', 'chart', 'form'] as const
export type ViewType = (typeof VIEW_TYPES)[number]
export const isViewType = (type: string): type is ViewType => (VIEW_TYPES as readonly string[]).includes(type)

/** How a chart draws its groups. */
export const CHART_TYPES = ['bar', 'column', 'line'] as const
export type ChartType = (typeof CHART_TYPES)[number]

export interface ViewColumn {
  readonly property: string
  readonly hidden?: boolean
  /** In CSS pixels. */
  readonly width?: number
}

export interface ViewConfig {
  readonly filter?: Filter
  readonly sorts?: readonly Sort[]
  /** Groups, and groups within them. */
  readonly groupBy?: readonly string[]
  readonly aggregates?: readonly Aggregate[]
  /** Properties in the order they are shown. Those that are not listed follow, as in the Base. */
  readonly columns?: readonly ViewColumn[]
  /** Calendar and timeline: the date that places a row. */
  readonly date?: string
  /** Timeline: another date, at which a row ends. */
  readonly endDate?: string
  /** Gallery: the file property whose first image covers a card. */
  readonly cover?: string
  /** Chart: the shape that the groups are drawn in. */
  readonly chart?: ChartType
  /** How long the groups of a date are. */
  readonly groupDates?: DateInterval
  /** Form: what it asks for. */
  readonly form?: FormConfig
}

export const GROUP_LEVELS = 2

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

export const parseGroupBy = (input: unknown, properties: readonly BaseProperty[]): Result<string[], AppError> => {
  if (input === null || input === undefined) return ok([])
  const refused = err(validationError('The groups name a property that cannot group rows', 'groupBy'))
  if (!Array.isArray(input) || input.length > GROUP_LEVELS || new Set(input).size !== input.length) return refused
  const known = input.every((id) => properties.some((property) => property.id === id && property.type !== 'relation' && isGroupable(queryable(property).type)))
  return known ? ok(input as string[]) : refused
}

const parseColumn = (input: unknown, properties: readonly BaseProperty[]): ViewColumn | null => {
  if (!isObject(input) || ![TITLE_PROPERTY, ...properties].some(({ id }) => id === input.property)) return null
  const { property, hidden, width } = input
  return {
    property: property as string,
    ...(hidden === true && property !== TITLE_PROPERTY.id ? { hidden: true } : {}),
    ...(typeof width === 'number' && Number.isFinite(width) ? { width: Math.round(Math.min(Math.max(width, 60), 1_000)) } : {}),
  }
}

const uniqueColumns = (columns: readonly ViewColumn[]): ViewColumn[] =>
  columns.filter(({ property }, index) => columns.findIndex((column) => column.property === property) === index)

type Layout = Pick<ViewConfig, 'date' | 'endDate' | 'cover' | 'chart' | 'groupDates'>
const LAYOUT_KEYS = ['date', 'endDate', 'cover', 'chart', 'groupDates'] as const

const layoutOf = (config: ViewConfig | Record<string, unknown>): Layout =>
  Object.fromEntries(LAYOUT_KEYS.flatMap((key) => config[key] === undefined ? [] : [[key, config[key]]])) as Layout

/** Whether one of the settings that a layout has of its own fits the properties. */
const fitsLayout = (key: (typeof LAYOUT_KEYS)[number], value: unknown, properties: readonly BaseProperty[]): boolean => {
  if (key === 'chart') return (CHART_TYPES as readonly unknown[]).includes(value)
  if (key === 'groupDates') return (DATE_INTERVALS as readonly unknown[]).includes(value)
  return properties.some((property) => property.id === value && (key === 'cover' ? property.type === 'file' : isDateProperty(property)))
}

const parseLayout = (input: Record<string, unknown>, properties: readonly BaseProperty[]): Result<Layout, AppError> => {
  const given = LAYOUT_KEYS.filter((key) => input[key] !== undefined && input[key] !== null)
  if (!given.every((key) => fitsLayout(key, input[key], properties))) return err(validationError('The view names a property that it cannot use', 'config'))
  return ok(Object.fromEntries(given.map((key) => [key, input[key]])) as Layout)
}

/** Checks the settings from outside. */
export const parseViewConfig = (input: unknown, properties: readonly BaseProperty[]): Result<ViewConfig, AppError> => {
  if (!isObject(input)) return err(validationError('The settings of the view are malformed', 'config'))
  const filter = parseFilter(input.filter, properties)
  if (!filter.ok) return filter
  const sorts = parseSorts(input.sorts, properties)
  if (!sorts.ok) return sorts
  const groupBy = parseGroupBy(input.groupBy, properties)
  if (!groupBy.ok) return groupBy
  const aggregates = parseAggregates(input.aggregates, properties)
  if (!aggregates.ok) return aggregates
  const columns = Array.isArray(input.columns) ? input.columns.map((column) => parseColumn(column, properties)) : []
  if (columns.includes(null)) return err(validationError('The columns name a property that does not exist', 'columns'))
  const layout = parseLayout(input, properties)
  if (!layout.ok) return layout
  const form = input.form === undefined || input.form === null ? null : parseForm(input.form, properties)
  if (form && !form.ok) return form
  return ok({
    ...layout.value,
    ...(form ? { form: form.value } : {}),
    ...(filter.value ? { filter: filter.value } : {}),
    ...(sorts.value.length ? { sorts: sorts.value } : {}),
    ...(groupBy.value.length ? { groupBy: groupBy.value } : {}),
    ...(aggregates.value.length ? { aggregates: aggregates.value } : {}),
    ...(columns.length ? { columns: uniqueColumns(columns as ViewColumn[]) } : {}),
  })
}

const pruneFilter = (node: unknown, properties: readonly BaseProperty[]): unknown => {
  if (!isObject(node)) return null
  const joiner = Array.isArray(node.and) ? 'and' : Array.isArray(node.or) ? 'or' : null
  if (!joiner) return parseFilter(node, properties).ok ? node : null
  const parts = (node[joiner] as unknown[]).map((part) => pruneFilter(part, properties)).filter((part) => part !== null)
  return parts.length ? { [joiner]: parts } : null
}

/**
 * Reads stored settings. Properties are deleted and change their type after a view was saved, so
 * whatever no longer fits is left out, and the rest of the view keeps working.
 */
export const readViewConfig = (stored: unknown, properties: readonly BaseProperty[]): ViewConfig => {
  if (!isObject(stored)) return {}
  const list = (key: string): unknown[] => Array.isArray(stored[key]) ? stored[key] as unknown[] : []
  const parsed = parseViewConfig({
    filter: pruneFilter(stored.filter, properties),
    sorts: list('sorts').filter((sort) => parseSorts([sort], properties).ok),
    groupBy: list('groupBy').filter((id) => parseGroupBy([id], properties).ok),
    aggregates: list('aggregates').filter((item) => parseAggregates([item], properties).ok),
    columns: list('columns').filter((column) => parseColumn(column, properties)),
    ...Object.fromEntries(LAYOUT_KEYS.filter((key) => fitsLayout(key, stored[key], properties)).map((key) => [key, stored[key]])),
  }, properties)
  const config = parsed.ok ? parsed.value : {}
  return stored.form === undefined || stored.form === null ? config : { ...config, form: readForm(stored.form, properties) }
}

/** The conditions of a filter that are about these properties, in the groups that they are in. */
const conditionsOn = (filter: Filter, wanted: (property: string) => boolean): Filter | null => {
  if ('and' in filter) {
    const and = filter.and.flatMap((part) => conditionsOn(part, wanted) ?? [])
    return and.length ? { and } : null
  }
  if ('or' in filter) {
    const or = filter.or.flatMap((part) => conditionsOn(part, wanted) ?? [])
    return or.length ? { or } : null
  }
  return wanted(filter.property) ? filter : null
}

const partsOf = (filter: Filter): readonly Filter[] => 'and' in filter ? filter.and : 'or' in filter ? filter.or : [filter]

const sameFilter = (one: Filter | null | undefined, other: Filter | null | undefined): boolean => JSON.stringify(one ?? null) === JSON.stringify(other ?? null)

const keepConditions = (stored: Filter | undefined, sent: Filter | undefined, unseen: ReadonlySet<string>): Filter | undefined => {
  if (!stored) return sent
  const shown = (property: string): boolean => !unseen.has(property)
  // A filter that comes back as it was given out stays as it is stored.
  if (sameFilter(conditionsOn(stored, shown), sent)) return stored
  const joiner = 'or' in stored ? 'or' : 'and'
  const parts = sent === undefined ? [] : joiner in sent ? [...partsOf(sent)] : [sent]
  let added = false
  for (const part of partsOf(stored)) {
    const own = conditionsOn(part, (property) => unseen.has(property))
    if (!own) continue
    // A group that the sender left alone comes back whole. Of one that they changed, only their part of it is replaced.
    const rest = conditionsOn(part, shown)
    const at = rest ? parts.findIndex((other) => sameFilter(other, rest)) : -1
    if (at >= 0) parts[at] = part
    else parts.push(own)
    added = true
  }
  if (!added) return sent
  if (parts.length === 1 && !(sent && joiner in sent)) return parts[0]
  return joiner === 'and' ? { and: parts } : { or: parts }
}

/** Puts the entries to keep back into a list, each behind those that it followed, as long as there is room. */
const reinsert = <T>(sent: readonly T[], stored: readonly T[], key: (entry: T) => string, keep: (entry: T) => boolean, room: number): T[] => {
  const result = [...sent]
  stored.forEach((entry, index) => {
    if (!keep(entry) || result.length >= room) return
    const before = new Set(stored.slice(0, index).map(key))
    result.splice(result.findLastIndex((other) => before.has(key(other))) + 1, 0, entry)
  })
  return result
}

const sameList = (one: readonly string[], other: readonly string[]): boolean => JSON.stringify(one) === JSON.stringify(other)

/** Grouping that comes back as it was given out, without the unseen levels, stays as it is stored. */
const keepGroups = (stored: readonly string[] | undefined, sent: readonly string[] | undefined, unseen: ReadonlySet<string>): readonly string[] | undefined =>
  stored?.some((id) => unseen.has(id)) && sameList(stored.filter((id) => !unseen.has(id)), sent ?? []) ? stored : sent

/** The dates that place rows and the files that cover cards: an unseen one stays until another is chosen. */
const keepPlaces = (stored: ViewConfig, unseen: ReadonlySet<string>): Partial<Layout> =>
  Object.fromEntries((['date', 'endDate', 'cover'] as const).flatMap((key) => {
    const value = stored[key]
    return value !== undefined && unseen.has(value) ? [[key, value]] : []
  }))

/** A form keeps what it asks about unseen columns: whoever saves it did not see the question. */
const keepQuestions = (stored: FormConfig | undefined, sent: FormConfig, unseen: ReadonlySet<string>): FormConfig => {
  if (!stored) return sent
  const fields = reinsert(sent.fields, stored.fields, ({ property }) => property, ({ property }) => unseen.has(property), FORM_LIMITS.fields)
  const respondent = sent.respondent ?? (stored.respondent !== undefined && unseen.has(stored.respondent) ? stored.respondent : undefined)
  return { ...sent, fields, ...(respondent ? { respondent } : {}) }
}

/**
 * The settings to store when they are saved by somebody who is not shown every property: what was sent,
 * and what the stored settings say about the `unseen` ones, which the sender could not mean to take out.
 */
export const keepUnseen = (stored: ViewConfig, sent: ViewConfig, unseen: ReadonlySet<string>): ViewConfig => {
  const keep = ({ property }: { readonly property: string }): boolean => unseen.has(property)
  const filter = keepConditions(stored.filter, sent.filter, unseen)
  const sorts = reinsert(sent.sorts ?? [], stored.sorts ?? [], ({ property }) => property, keep, QUERY_LIMITS.sorts)
  const aggregates = reinsert(sent.aggregates ?? [], stored.aggregates ?? [], (entry) => `${entry.property} ${entry.function}`, keep, 100)
  const columns = reinsert(sent.columns ?? [], stored.columns ?? [], ({ property }) => property, keep, Number.POSITIVE_INFINITY)
  const groupBy = keepGroups(stored.groupBy, sent.groupBy, unseen)
  return {
    ...(filter ? { filter } : {}),
    ...(sorts.length ? { sorts } : {}),
    ...(groupBy ? { groupBy } : {}),
    ...keepPlaces(stored, unseen),
    ...layoutOf(sent),
    ...(sent.form ? { form: keepQuestions(stored.form, sent.form, unseen) } : {}),
    ...(aggregates.length ? { aggregates } : {}),
    ...(columns.length ? { columns } : {}),
  }
}

// ── The properties on the page of a row ──────────────────────────────────────

/** Which properties the page and the panel of a row show, and in what order. Hiding one there is not a permission. */
export interface RowLayoutEntry {
  readonly property: string
  readonly hidden: boolean
}

/** The properties in the order of a layout. Those that it does not name, such as new ones, are shown after the others. */
export const orderRowProperties = <T extends { readonly id: string }>(
  properties: readonly T[], layout: readonly RowLayoutEntry[],
): { readonly property: T; readonly hidden: boolean }[] => {
  const known = new Map(properties.map((property) => [property.id, property]))
  const named = new Set<string>()
  const first = layout.flatMap(({ property, hidden }) => {
    const found = known.get(property)
    if (!found || named.has(property)) return []
    named.add(property)
    return [{ property: found, hidden }]
  })
  return [...first, ...properties.filter(({ id }) => !named.has(id)).map((property) => ({ property, hidden: false }))]
}

/** A stored layout. Whatever is not an entry is left out. */
export const readRowLayout = (stored: unknown): RowLayoutEntry[] => (Array.isArray(stored) ? stored : [])
  .flatMap((entry) => isObject(entry) && typeof entry.property === 'string' ? [{ property: entry.property, hidden: entry.hidden === true }] : [])

/** Checks a layout from outside, against the properties that the sender is shown. */
export const parseRowLayout = (input: unknown, properties: readonly BaseProperty[]): Result<RowLayoutEntry[], AppError> => {
  const malformed = (): Result<never, AppError> => err(validationError('The arrangement of the properties is malformed', 'rowLayout'))
  // It names each property once at most.
  if (!Array.isArray(input) || input.length > properties.length) return malformed()
  const known = new Set(properties.map(({ id }) => id))
  const layout: RowLayoutEntry[] = []
  for (const entry of input) {
    if (!isObject(entry) || typeof entry.property !== 'string' || (entry.hidden !== undefined && typeof entry.hidden !== 'boolean')) return malformed()
    if (!known.delete(entry.property)) return err(validationError('The arrangement names a property twice, or one that does not exist', 'rowLayout'))
    layout.push({ property: entry.property, hidden: entry.hidden === true })
  }
  return ok(layout)
}

/**
 * The layout to store when `sent` is saved by somebody who is not shown every property: the `unseen`
 * ones keep their places and whether they are hidden. Empty where it says no more than the Base does
 * by itself, so that the pages of rows go on following the order of its properties.
 */
export const savedRowLayout = (
  stored: readonly RowLayoutEntry[], sent: readonly RowLayoutEntry[], all: readonly BaseProperty[], unseen: ReadonlySet<string>,
): RowLayoutEntry[] => {
  const before = orderRowProperties(all, stored).map(({ property, hidden }) => ({ property: property.id, hidden }))
  const rest = orderRowProperties(all.filter(({ id }) => !unseen.has(id)), sent).map(({ property, hidden }) => ({ property: property.id, hidden }))
  const kept = reinsert(rest, before, ({ property }) => property, ({ property }) => unseen.has(property), Number.POSITIVE_INFINITY)
  return kept.every(({ property, hidden }, index) => !hidden && property === all[index]?.id) ? [] : kept
}
