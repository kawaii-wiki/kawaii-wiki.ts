/** The settings of a view: what it shows of a Base, and in which order. */
import type { AppError } from '../errors.ts'
import { validationError } from '../errors.ts'
import { err, ok, type Result } from '../result.ts'
import { type BaseProperty, TITLE_PROPERTY } from './model.ts'
import { type Aggregate, type Filter, type Sort, isGroupable, parseAggregates, parseFilter, parseSorts, queryable } from './query.ts'

export const VIEW_TYPES = ['table', 'board'] as const
export type ViewType = (typeof VIEW_TYPES)[number]
export const isViewType = (type: string): type is ViewType => (VIEW_TYPES as readonly string[]).includes(type)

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
  return ok({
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
  }, properties)
  return parsed.ok ? parsed.value : {}
}
