/**
 * Runs queries over the rows of a Base.
 *
 * SQL only fetches; `@kawaii-wiki/core` decides what matches and in which order, so that every
 * database gives the same answer. Rows whose page the reader cannot see are dropped before anything
 * is filtered, counted or added up, so no number tells that they exist.
 */
import { createHash } from 'node:crypto'
import {
  type Aggregate,
  type AppError,
  type BaseProperty,
  type BaseRow,
  type DateInterval,
  type Filter,
  type Json,
  type Principal,
  type QueryContext,
  type Result,
  type Sort,
  type SortedPlace,
  type SortKey,
  TITLE_PROPERTY,
  BudgetExhausted,
  aggregate,
  comparePlaces,
  compileFilter,
  compileSortKey,
  err,
  groupKeysOf,
  isComputedType,
  isEditableType,
  kindOf,
  ok,
  optionsOf,
  propertiesInFilter,
  queryable,
  queryValue,
  validationError,
} from '@kawaii-wiki/core'
import type { BaseCell, BaseRepository, BaseRowEntry } from '../repositories/bases.ts'
import { type ComputedRow, isComputed } from './base-compute.ts'
import type { PageAccessService } from './page-access.ts'

export const BASE_QUERY_LIMITS = {
  /** Rows of one answer. */
  page: 200,
  /** Rows that a query with an order, groups or totals may look at. */
  rows: 50_000,
  /** Groups of one answer, those within others included. */
  groups: 200,
  /** Rows of all the groups of one answer together: each shows its first ones, and continues from there. */
  groupedRows: 1_000,
  milliseconds: 5_000,
} as const

export interface PreparedQuery {
  readonly baseId: string
  readonly properties: readonly BaseProperty[]
  readonly filter: Filter | null
  readonly sorts: readonly Sort[]
  readonly groupBy: readonly string[]
  readonly aggregates: readonly Aggregate[]
  /** How long the groups of a date are. Days, when not said. */
  readonly groupDates?: DateInterval
  /** Only the rows of this group, one key for each level of `groupBy`. */
  readonly group: readonly (string | null)[] | null
  readonly cursor: string | null
  readonly limit: number
  readonly count: boolean
  readonly context: QueryContext
  /** Works out relations, formulas and rollups of rows the reader can see. */
  readonly compute?: (entries: readonly BaseRowEntry[], propertyIds: readonly string[]) => Promise<Map<string, ComputedRow>>
}

export interface AggregateResult extends Aggregate {
  readonly value: number | string | null
}

export interface QueriedRow {
  readonly entry: BaseRowEntry
  readonly row: BaseRow
}

export interface RowGroup {
  /** The option, person or day that the rows have in common. `null`: they have none. */
  readonly key: string | null
  readonly total: number
  readonly aggregates: readonly AggregateResult[]
  readonly rows: readonly QueriedRow[]
  readonly cursor: string | null
  readonly groups?: readonly RowGroup[]
}

export interface QueryOutcome {
  readonly rows: readonly QueriedRow[]
  readonly cursor: string | null
  /** `null` when the query did not have to look at every row. Ask for it with `count`. */
  readonly total: number | null
  readonly aggregates: readonly AggregateResult[]
  readonly groups?: readonly RowGroup[]
  /** Groups that did not fit into the answer. */
  readonly moreGroups?: number
}

export const toBaseRow = (entry: BaseRowEntry, values: Readonly<Record<string, Json>>): BaseRow => {
  const byText = entry.pageUpdatedAt > entry.updatedAt
  return {
    id: entry.id,
    title: entry.title,
    position: entry.position,
    createdAt: entry.pageCreatedAt,
    createdBy: entry.authorId,
    updatedAt: byText ? entry.pageUpdatedAt : entry.updatedAt,
    updatedBy: entry.updatedBy,
    values,
  }
}

export const valuesByRow = (cells: readonly BaseCell[]): Map<string, Record<string, Json>> => {
  const values = new Map<string, Record<string, Json>>()
  for (const { rowId, propertyId, value } of cells) {
    const row = values.get(rowId) ?? {}
    row[propertyId] = JSON.parse(value) as Json
    values.set(rowId, row)
  }
  return values
}

/** Stops a query that keeps the server busy for too long. */
class QueryBudgetError extends Error {}

export const tooMuch = (): AppError =>
  validationError('This Base is too large for this query. A query reads at most 50,000 rows and runs for at most 5 seconds: remove the sort order, groups, or totals, or split the Base.', 'query')

const encodeCursor = (definition: string, { key, position, id }: SortedPlace): string =>
  Buffer.from(JSON.stringify([definition, key, position, id])).toString('base64url')

const decodeCursor = (definition: string, cursor: string): SortedPlace | null => {
  try {
    const [made, key, position, id] = JSON.parse(Buffer.from(cursor, 'base64url').toString()) as unknown[]
    if (made !== definition || !Array.isArray(key) || typeof position !== 'string' || typeof id !== 'string') return null
    if (!key.every((part) => part === null || typeof part === 'string' || typeof part === 'number')) return null
    return { key: key as SortKey, position, id }
  } catch {
    return null
  }
}

/** Adds what was computed to the stored values, as filters, sorting and totals compare it. */
const addComputed = async (query: PreparedQuery, entries: readonly BaseRowEntry[], values: Map<string, Record<string, Json>>, needed: Iterable<string>): Promise<void> => {
  const byId = new Map(query.properties.map((property) => [property.id, property]))
  const ids = [...new Set(needed)].filter((id) => isComputed(byId.get(id)?.type ?? ''))
  if (!ids.length || !query.compute) return
  const computed = await query.compute(entries, ids)
  for (const { id } of entries) {
    const row = values.get(id) ?? {}
    for (const propertyId of ids) {
      const property = byId.get(propertyId)!
      const value = computed.get(id)?.values[propertyId] ?? null
      row[propertyId] = isComputedType(property.type) ? queryValue(queryable(property).type, value) : value
    }
    values.set(id, row)
  }
}

/** The order of the groups: options as they are defined, everything else by its own order, no value last. */
const orderGroups = (keys: readonly (string | null)[], property: BaseProperty, nameOf: (type: string, id: string) => string): (string | null)[] => {
  const options = optionsOf(property).map(({ id }) => id)
  const known = property.type === 'checkbox' ? ['false', 'true'] : options
  const seen = new Set(keys)
  const others = [...seen].filter((key): key is string => key !== null && !known.includes(key))
  const isDay = kindOf(property.type) === 'date'
  others.sort((a, b) => isDay ? (a < b ? -1 : 1) : nameOf(property.type, a).localeCompare(nameOf(property.type, b), 'ja') || (a < b ? -1 : 1))
  // Options without rows are listed too: they are the empty columns of a board.
  return [...known, ...others, ...(seen.has(null) ? [null] : [])]
}

export const createBaseQueryEngine = (
  repository: BaseRepository,
  access: Pick<PageAccessService, 'visible'>,
  given: Partial<Record<keyof typeof BASE_QUERY_LIMITS, number>> = {},
) => {
  const limits = { ...BASE_QUERY_LIMITS, ...given }
  const visibleRows = async (principal: Principal | null, entries: readonly BaseRowEntry[]): Promise<BaseRowEntry[]> =>
    await access.visible(principal, entries.filter(({ lifecycle }) => lifecycle === 'active'))

  const withAllValues = async (entries: readonly BaseRowEntry[], query?: PreparedQuery, needed: Iterable<string> = []): Promise<QueriedRow[]> => {
    const values = valuesByRow(await repository.cellsOfRows(entries.map(({ id }) => id)))
    if (query) await addComputed(query, entries, values, needed)
    return entries.map((entry) => ({ entry, row: toBaseRow(entry, values.get(entry.id) ?? {}) }))
  }

  /** Without an order of its own, a query reads the rows in theirs, and stops as soon as the page is full. */
  const readInOrder = async (principal: Principal | null, query: PreparedQuery, definition: string, start: SortedPlace | null, checkTime: () => void): Promise<QueryOutcome> => {
    const matches = compileFilter(query.filter, query.properties, query.context)
    const found: QueriedRow[] = []
    let after: SortedPlace | null = start
    for (;;) {
      const batch = await repository.listRows(query.baseId, after, Math.min(Math.max(query.limit + 1, 200), 5_000))
      found.push(...(await withAllValues(await visibleRows(principal, batch), query, propertiesInFilter(query.filter))).filter(({ row }) => matches(row)))
      const last = batch.at(-1)
      if (!last || found.length > query.limit) break
      after = { key: [], position: last.position, id: last.id }
      checkTime()
    }
    const rows = found.slice(0, query.limit)
    const last = rows.at(-1)
    return {
      rows,
      cursor: last && found.length > query.limit ? encodeCursor(definition, { key: [], position: last.row.position, id: last.row.id }) : null,
      total: null,
      aggregates: [],
    }
  }

  const readAll = async (
    principal: Principal | null, query: PreparedQuery, definition: string, start: SortedPlace | null,
    names: (type: string, id: string) => string, checkTime: () => void,
  ): Promise<QueryOutcome> => {
    const { properties, sorts, context } = query
    const byId = new Map([TITLE_PROPERTY, ...properties].map((property) => [property.id, queryable(property)]))
    const needed = new Set([
      ...propertiesInFilter(query.filter), ...sorts.map(({ property }) => property),
      ...query.groupBy, ...query.aggregates.map(({ property }) => property),
    ])
    const entries: BaseRowEntry[] = []
    for (let after: BaseRowEntry | null = null; ;) {
      const batch: BaseRowEntry[] = await repository.listRows(query.baseId, after, 5_000)
      entries.push(...await visibleRows(principal, batch))
      if (entries.length > limits.rows) throw new QueryBudgetError()
      checkTime()
      if (batch.length < 5_000) break
      after = batch.at(-1)!
    }
    const typeOf = new Map(properties.map((property) => [property.id, property.type]))
    const values = valuesByRow(await repository.cellsOfProperties([...needed].filter((id) => isEditableType(typeOf.get(id) ?? ''))))
    await addComputed(query, entries, values, needed)
    checkTime()

    const matches = compileFilter(query.filter, properties, context)
    const keyOf = compileSortKey(sorts, properties, context, names)
    const compare = comparePlaces(sorts)
    interface Candidate extends SortedPlace { readonly entry: BaseRowEntry; readonly row: BaseRow }
    const all: Candidate[] = []
    for (const [index, entry] of entries.entries()) {
      if (index % 500 === 0) checkTime()
      const row = toBaseRow(entry, values.get(entry.id) ?? {})
      if (matches(row)) all.push({ entry, row, key: keyOf(row), position: row.position, id: row.id })
    }
    checkTime()
    if (sorts.length) all.sort(compare)
    checkTime()

    const totalsOf = (rows: readonly Candidate[]): AggregateResult[] => {
      const plain = rows.map(({ row }) => row)
      return query.aggregates.map((item) => {
        checkTime()
        return { ...item, value: aggregate(item, plain, properties, context) }
      })
    }
    const chosen: Candidate[] = []
    const pageOf = (rows: readonly Candidate[], from: SortedPlace | null, size = query.limit): { rows: Candidate[]; cursor: string | null } => {
      const rest = from ? rows.filter((row) => compare(row, from) > 0) : rows
      const page = rest.slice(0, size)
      chosen.push(...page)
      return { rows: page, cursor: rest.length > page.length && page.length ? encodeCursor(definition, page.at(-1)!) : null }
    }
    const inGroup = (rows: readonly Candidate[], level: number, key: string | null): Candidate[] => {
      const property = byId.get(query.groupBy[level]!)!
      return rows.filter(({ row }) => groupKeysOf(row, property, context, query.groupDates).includes(key))
    }

    type Draft = Omit<RowGroup, 'rows' | 'groups'> & { readonly rows: readonly Candidate[]; readonly groups?: readonly Draft[] }
    interface Branch { readonly key: string | null; readonly members: readonly Candidate[]; groups?: Branch[] }
    let room = limits.groups
    let moreGroups = 0
    const branchesOf = (rows: readonly Candidate[], level: number): Branch[] => {
      checkTime()
      const property = byId.get(query.groupBy[level]!)!
      const members = new Map<string | null, Candidate[]>()
      for (const candidate of rows) {
        for (const key of groupKeysOf(candidate.row, property, context, query.groupDates)) {
          const list = members.get(key)
          if (list) list.push(candidate)
          else members.set(key, [candidate])
        }
      }
      const keys = orderGroups([...members.keys()], property, names)
      const taken = keys.slice(0, room)
      room -= taken.length
      moreGroups += keys.length - taken.length
      return taken.map((key) => ({ key, members: members.get(key) ?? [] }))
    }
    /** All groups of one level are made before any of the next, so that none is left out for the sake of its neighbour's. */
    const groupsOf = (rows: readonly Candidate[]): Draft[] => {
      const top = branchesOf(rows, 0)
      let lowest = top
      for (let level = 1; level < query.groupBy.length; level += 1) {
        lowest = lowest.flatMap((branch) => branch.groups = branchesOf(branch.members, level))
      }
      const size = Math.max(1, Math.min(query.limit, Math.floor(limits.groupedRows / Math.max(1, lowest.length))))
      const draft = ({ key, members, groups }: Branch): Draft => {
        const totals = { key, total: members.length, aggregates: totalsOf(members) }
        return groups ? { ...totals, rows: [], cursor: null, groups: groups.map(draft) } : { ...totals, ...pageOf(members, null, size) }
      }
      return top.map(draft)
    }

    const grouped = query.groupBy.length > 0 && !query.group
    const selected = query.group ? query.group.reduce<readonly Candidate[]>((rows, key, level) => inGroup(rows, level, key), all) : all
    const groups = grouped ? groupsOf(all) : undefined
    const page = grouped ? { rows: [], cursor: null } : pageOf(selected, start)

    // Only now are all the values of the chosen rows read.
    const complete = new Map((await withAllValues([...new Set(chosen.map(({ entry }) => entry))])).map((item) => [item.entry.id, item]))
    const finish = (rows: readonly Candidate[]): QueriedRow[] => rows.map(({ id }) => complete.get(id)!)
    const finishGroup = ({ rows, groups: inner, ...group }: Draft): RowGroup =>
      ({ ...group, rows: finish(rows), ...(inner ? { groups: inner.map(finishGroup) } : {}) })
    return {
      rows: finish(page.rows),
      cursor: page.cursor,
      total: selected.length,
      aggregates: totalsOf(selected),
      ...(groups ? { groups: groups.map(finishGroup) } : {}),
      ...(moreGroups ? { moreGroups } : {}),
    }
  }

  return {
    async run(
      principal: Principal | null,
      query: PreparedQuery,
      names: () => Promise<(type: string, id: string) => string>,
    ): Promise<Result<QueryOutcome, AppError>> {
      const interval = query.groupDates && query.groupDates !== 'day' ? [query.groupDates] : []
      const definition = createHash('sha256').update(JSON.stringify([query.baseId, query.filter, query.sorts, query.context.timeZone, ...interval])).digest('base64url').slice(0, 12)
      const start = query.cursor === null ? null : decodeCursor(definition, query.cursor)
      if (query.cursor !== null && !start) return err(validationError('The cursor belongs to another query; start from the first page', 'cursor'))
      const deadline = Date.now() + limits.milliseconds
      const checkTime = (): void => { if (Date.now() > deadline) throw new QueryBudgetError() }
      const needsAll = query.sorts.length > 0 || query.groupBy.length > 0 || query.aggregates.length > 0 || query.count
      try {
        return ok(needsAll
          ? await readAll(principal, query, definition, start, await names(), checkTime)
          : await readInOrder(principal, query, definition, start, checkTime))
      } catch (error) {
        if (error instanceof QueryBudgetError || error instanceof BudgetExhausted) return err(tooMuch())
        throw error
      }
    },
    visibleRows,
    withAllValues,
  }
}

export type BaseQueryEngine = ReturnType<typeof createBaseQueryEngine>
