/**
 * Works out relations, formulas and rollups when they are read.
 *
 * Nothing computed is stored. A value is made for one reader, from the rows that
 * this reader may see and from no others: a linked row that is hidden is not
 * linked, is not counted, and is not added up. That is also why a changed,
 * deleted or restored row is taken into account the next time anything is read.
 */
import {
  type BaseProperty,
  type DateValue,
  type FormulaErrorCode,
  type FormulaProperty,
  type FormulaType,
  type FormulaValue,
  type Json,
  type Principal,
  type PropertyConfig,
  BudgetExhausted,
  compileFormula,
  dateValueOf,
  FormulaError,
  formulaDateOf,
  formulaRefs,
  formulaText,
  formulaTypeOf,
  isComputedType,
  isEditableType,
  optionsOf,
  rollUp,
  rollupType,
  StepBudget,
  TITLE_PROPERTY,
} from '@kawaii-wiki/core'
import type { BasePropertyRecord, BaseRepository, BaseRowEntry, LinkedPage } from '../repositories/bases.ts'
import type { AssetService } from './assets.ts'
import { areSides } from './base-rows.ts'
import type { PageAccessService } from './page-access.ts'

export const COMPUTE_LIMITS = {
  /** Formulas and rollups that build on one another. */
  depth: 8,
  /** Steps of all the formulas of one request. */
  steps: 5_000_000,
  /** Links that one request follows. */
  links: 200_000,
  /** Queries that compute at once, how many more may wait for a turn, and for how long. */
  running: 4,
  waiting: 32,
  waitMilliseconds: 10_000,
} as const

export type ComputeLimits = Partial<Record<keyof typeof COMPUTE_LIMITS, number>>

export const toProperty = ({ id, name, type, config }: BasePropertyRecord): BaseProperty =>
  ({ id, name, type, config: JSON.parse(config) as PropertyConfig })

export const isComputed = (type: string): boolean => type === 'relation' || isComputedType(type)

export interface ComputedRow {
  /** What has a value, as rows carry it: ids of linked rows, numbers, texts, dates and lists. */
  readonly values: Readonly<Record<string, Json>>
  readonly errors: Readonly<Record<string, FormulaErrorCode>>
}

type Cell =
  | { readonly value: Json; readonly formula: FormulaValue; readonly error?: undefined }
  | { readonly error: FormulaErrorCode }

type Column = Map<string, Cell>

interface Schema {
  readonly baseId: string
  /** Whether this reader may see the Base, and so its rows. */
  readonly visible: boolean
  readonly properties: readonly BaseProperty[]
  readonly byId: ReadonlyMap<string, BaseProperty>
}

const schemaOf = (baseId: string, visible: boolean, properties: readonly BaseProperty[]): Schema =>
  ({ baseId, visible, properties, byId: new Map([TITLE_PROPERTY, ...properties].map((property) => [property.id, property])) })

/** A value of a formula as a cell carries it. */
const toJson = (value: FormulaValue): Json => {
  if (value === null || value === '' || value === false) return null
  if (typeof value !== 'object') return value
  if (!Array.isArray(value)) return dateValueOf(value as Exclude<FormulaValue, null | number | string | boolean | readonly FormulaValue[]>) as unknown as Json
  const items = (value as readonly FormulaValue[]).map((item) =>
    typeof item === 'number' || typeof item === 'string' || typeof item === 'boolean' ? item : formulaText(item))
  return items.length ? items : null
}

const cellOf = (formula: FormulaValue): Cell => ({ value: toJson(formula), formula })

const failed = (error: unknown): Cell => {
  if (error instanceof FormulaError) return { error: error.code }
  throw error
}

const everyRow = (entries: readonly BaseRowEntry[], cell: Cell): Column => new Map(entries.map(({ id }) => [id, cell]))

export interface ComputerOptions {
  readonly repository: BaseRepository
  readonly access: Pick<PageAccessService, 'canSee' | 'visible'>
  readonly assets: Pick<AssetService, 'findVisible'>
  readonly users: () => Promise<readonly { readonly id: string; readonly name: string }[]>
  readonly limits?: ComputeLimits
}

export interface SessionOptions {
  readonly now?: number
  /** Throws when the request has run for too long. */
  readonly checkTime?: () => void
}

/** The computations of one request for one reader. What it has worked out once, it keeps. */
export const createComputation = (
  { repository, access, assets, users, limits: given = {} }: ComputerOptions,
  principal: Principal | null,
  { now = Date.now(), checkTime = () => undefined }: SessionOptions = {},
) => {
  const limits = { ...COMPUTE_LIMITS, ...given }
  const budget = new StepBudget(limits.steps)
  const links = new StepBudget(limits.links)
  const schemas = new Map<string, Promise<Schema | null>>()
  const columns = new Map<string, Column>()
  const nodes = new Map<string, { cycle: boolean; depth: number }>()
  const types = new Map<string, Promise<FormulaType | null>>()
  /** Rows that were looked up: the entry, or null for one that this reader cannot see. */
  const rows = new Map<string, BaseRowEntry | null>()
  const cells = new Map<string, Record<string, Json>>()
  const wholeColumns = new Map<string, Promise<Map<string, Json>>>()
  const titles = new Map<string, string>()
  let people: Promise<Map<string, string>> | null = null

  const load = (baseId: string): Promise<Schema | null> => {
    let schema = schemas.get(baseId)
    if (!schema) {
      schema = (async () => {
        const base = await repository.find(baseId)
        if (!base) return null
        const [home] = await repository.findPages([base.pageId]) as (LinkedPage | undefined)[]
        const visible = home?.lifecycle === 'active' && await access.canSee(principal, home)
        return schemaOf(baseId, visible, (await repository.listProperties(baseId)).map(toProperty))
      })()
      schemas.set(baseId, schema)
    }
    return schema
  }

  /** Takes these as the properties of a Base that the reader has open, or as they are about to be. */
  const define = (baseId: string, properties: readonly BaseProperty[]): void => {
    schemas.set(baseId, Promise.resolve(schemaOf(baseId, true, properties)))
    nodes.clear()
    types.clear()
    columns.clear()
  }

  // ── What depends on what ───────────────────────────────────────────────────

  const dependencies = async (baseId: string, propertyId: string): Promise<readonly (readonly [string, string])[]> => {
    const schema = await load(baseId)
    const property = schema?.byId.get(propertyId)
    if (property?.type === 'formula' && property.config.formula) {
      return formulaRefs(property.config.formula).filter((id) => id !== TITLE_PROPERTY.id).map((id) => [baseId, id] as const)
    }
    if (property?.type !== 'rollup' || !property.config.rollup) return []
    const { relation, target } = property.config.rollup
    const through = schema!.byId.get(relation)?.config.relation
    return [[baseId, relation], ...(through && target !== TITLE_PROPERTY.id ? [[through.base, target] as const] : [])]
  }

  interface Node { readonly key: string; readonly computed: boolean; readonly next: readonly string[] }

  /** Everything that a property builds on, as far as it is not decided yet. */
  const reachedFrom = async (baseId: string, propertyId: string): Promise<Map<string, Node>> => {
    const found = new Map<string, Node>()
    const open: (readonly [string, string])[] = [[baseId, propertyId]]
    while (open.length) {
      const [base, id] = open.pop()!
      const key = `${base}/${id}`
      if (found.has(key) || nodes.has(key)) continue
      const property = (await load(base))?.byId.get(id)
      const next = await dependencies(base, id)
      found.set(key, { key, computed: property !== undefined && isComputedType(property.type), next: next.map(([other, on]) => `${other}/${on}`) })
      open.push(...next)
    }
    return found
  }

  /**
   * Which of these build on themselves, and how deeply the others are built. One walk over all of them,
   * which finds the loops (Tarjan's strongly connected components) and finishes what is built on first.
   */
  const solve = (graph: ReadonlyMap<string, Node>): void => {
    const index = new Map<string, number>()
    const low = new Map<string, number>()
    const stack: string[] = []
    const stacked = new Set<string>()
    for (const root of graph.keys()) {
      if (index.has(root)) continue
      // A list instead of recursion, which a long chain would take too deep.
      const path: { readonly node: Node; at: number }[] = []
      const enter = (key: string): void => {
        index.set(key, index.size)
        low.set(key, index.get(key)!)
        stack.push(key)
        stacked.add(key)
        path.push({ node: graph.get(key)!, at: 0 })
      }
      enter(root)
      while (path.length) {
        const step = path.at(-1)!
        const { key, next, computed } = step.node
        if (step.at < next.length) {
          const other = next[step.at]!
          step.at += 1
          if (!nodes.has(other) && !index.has(other)) enter(other)
          else if (stacked.has(other)) low.set(key, Math.min(low.get(key)!, index.get(other)!))
          continue
        }
        path.pop()
        const parent = path.at(-1)?.node.key
        if (parent !== undefined) low.set(parent, Math.min(low.get(parent)!, low.get(key)!))
        if (low.get(key) !== index.get(key)) continue
        const members = stack.splice(stack.lastIndexOf(key))
        for (const member of members) stacked.delete(member)
        const cycle = members.length > 1 || next.includes(key)
        const below = cycle || !computed ? 0 : next.reduce((most, other) => Math.max(most, nodes.get(other)!.depth), 0) + 1
        for (const member of members) nodes.set(member, { cycle, depth: below })
      }
    }
  }

  /** One at a time, so that what one call has decided is not walked again by the next. */
  let solving: Promise<unknown> = Promise.resolve()

  /** Decided from the properties alone, so that it does not matter which cell is asked for first. */
  const analyze = async (baseId: string, propertyId: string): Promise<{ cycle: boolean; depth: number }> => {
    const key = `${baseId}/${propertyId}`
    if (!nodes.has(key)) {
      const next = solving.then(async () => solve(await reachedFrom(baseId, propertyId)))
      solving = next.catch(() => undefined)
      await next
    }
    return nodes.get(key)!
  }

  const typeOf = (baseId: string, propertyId: string): Promise<FormulaType | null> => {
    const key = `${baseId}/${propertyId}`
    let type = types.get(key)
    if (!type) {
      type = (async () => {
        const schema = await load(baseId)
        const property = schema?.byId.get(propertyId)
        if (!property) return null
        if (!isComputedType(property.type)) return formulaTypeOf(property)
        const { cycle, depth } = await analyze(baseId, propertyId)
        if (cycle || depth > limits.depth) return 'any'
        if (property.type === 'formula') return (await compile(schema!, property))?.type ?? 'any'
        const rollup = property.config.rollup
        const through = rollup && schema!.byId.get(rollup.relation)?.config.relation
        if (!rollup || !through) return rollup?.result ?? 'any'
        const target = rollup.target === TITLE_PROPERTY.id ? 'text' : await typeOf(through.base, rollup.target)
        return target ? rollupType(rollup.function, target) : rollup.result
      })()
      types.set(key, type)
    }
    return type
  }

  const compile = async (schema: Schema, property: BaseProperty) => {
    const stored = property.config.formula
    if (!stored) return null
    const known = new Map<string, FormulaProperty>()
    for (const id of formulaRefs(stored)) {
      const referenced = schema.byId.get(id)
      if (referenced) known.set(id, { id, name: referenced.name, type: await typeOf(schema.baseId, id) })
    }
    return compileFormula(stored, (id) => known.get(id))
  }

  /** The properties with what their computed values come to now. */
  const typed = async (baseId: string): Promise<BaseProperty[]> => {
    const schema = await load(baseId)
    return await Promise.all((schema?.properties ?? []).map(async (property) => {
      if (!isComputedType(property.type)) return property
      const result = await typeOf(baseId, property.id) ?? 'any'
      const { config } = property
      if (config.formula) return { ...property, config: { ...config, formula: { ...config.formula, result } } }
      return config.rollup ? { ...property, config: { ...config, rollup: { ...config.rollup, result } } } : property
    }))
  }

  // ── Reading ────────────────────────────────────────────────────────────────

  const personNames = (): Promise<Map<string, string>> => people ??= users().then((all) => new Map(all.map(({ id, name }) => [id, name])))

  /** The cells of one property: row by row for a few rows, and the whole column for many. */
  const cellsOf = async (propertyId: string, entries: readonly BaseRowEntry[]): Promise<(rowId: string) => Json | undefined> => {
    let whole = wholeColumns.get(propertyId)
    if (!whole && entries.length > 2_000) {
      whole = repository.cellsOfProperties([propertyId]).then((found) => new Map(found.map(({ rowId, value }) => [rowId, JSON.parse(value) as Json])))
      wholeColumns.set(propertyId, whole)
    }
    if (whole) {
      const values = await whole
      return (rowId) => values.get(rowId)
    }
    const missing = entries.filter(({ id }) => !cells.has(id)).map(({ id }) => id)
    for (const id of missing) cells.set(id, {})
    for (const cell of missing.length ? await repository.cellsOfRows(missing) : []) cells.get(cell.rowId)![cell.propertyId] = JSON.parse(cell.value) as Json
    return (rowId) => cells.get(rowId)?.[propertyId]
  }

  /** The rows with these ids that this reader may see. */
  const visibleRows = async (ids: readonly string[]): Promise<void> => {
    const missing = ids.filter((id) => !rows.has(id))
    if (!missing.length) return
    for (const id of missing) rows.set(id, null)
    const found = (await repository.findRows(missing)).filter(({ lifecycle }) => lifecycle === 'active')
    for (const entry of await access.visible(principal, found)) rows.set(entry.id, entry)
  }

  const storedColumn = async (property: BaseProperty, entries: readonly BaseRowEntry[]): Promise<Column> => {
    const column: Column = new Map()
    let cell: (rowId: string) => Json | undefined = () => undefined
    const put = (read: (entry: BaseRowEntry, raw: Json | undefined) => FormulaValue): Column => {
      for (const entry of entries) {
        try {
          const formula = read(entry, cell(entry.id))
          column.set(entry.id, { value: null, formula })
        } catch (error) {
          column.set(entry.id, failed(error))
        }
      }
      return column
    }
    if (property.type === 'title') return put(({ title }) => title || null)
    if (property.type === 'created_at') return put((entry) => ({ start: entry.pageCreatedAt, timed: true, zone: 'UTC' }))
    if (property.type === 'updated_at') return put((entry) => ({ start: Math.max(entry.updatedAt, entry.pageUpdatedAt), timed: true, zone: 'UTC' }))
    if (property.type === 'created_by' || property.type === 'updated_by') {
      const names = await personNames()
      return put((entry) => [names.get((property.type === 'created_by' ? entry.authorId : entry.updatedBy) ?? '')].filter((name) => name !== undefined))
    }
    // A type from a newer version has no meaning here.
    if (!isEditableType(property.type)) return put(() => null)
    cell = await cellsOf(property.id, entries)
    const idsOfAll = (): string[] => [...new Set(entries.flatMap(({ id }) => (cell(id) ?? []) as string[]))]
    const named = (names: ReadonlyMap<string, string>) => put((_, raw) => ((raw ?? []) as string[]).flatMap((id) => names.get(id) ?? []))
    switch (property.type) {
      case 'person': return named(await personNames())
      case 'file': return named(new Map((await assets.findVisible(idsOfAll(), principal)).map(({ id, filename }) => [id, filename])))
      case 'page': {
        const linked = (await repository.findPages(idsOfAll())).filter(({ lifecycle }) => lifecycle === 'active')
        return named(new Map((await access.visible(principal, linked)).map(({ id, title }) => [id, title])))
      }
      case 'select':
      case 'status':
      case 'multi_select': {
        const names = new Map(optionsOf(property).map(({ id, name }) => [id, name]))
        return put((_, raw) => property.type === 'multi_select'
          ? ((raw ?? []) as string[]).flatMap((id) => names.get(id) ?? [])
          : names.get(raw as string) ?? null)
      }
      case 'checkbox': return put((_, raw) => raw === true)
      case 'date': return put((_, raw) => raw === undefined ? null : formulaDateOf(raw as unknown as DateValue))
      default: return put((_, raw) => (raw ?? null) as number | string | null)
    }
  }

  /** The linked rows this reader may see, in the order of their own Base. */
  const relationColumn = async (schema: Schema, property: BaseProperty, entries: readonly BaseRowEntry[]): Promise<Column> => {
    const relation = property.config.relation
    const none = () => everyRow(entries, { value: null, formula: [] })
    const target = relation ? await load(relation.base) : null
    if (!relation || !target?.visible) return none()
    const ids = entries.map(({ id }) => id)
    let pairs: (readonly [string, string])[]
    if (relation.inverseOf) {
      // The links are stored by the property on the other side, which has to lead here.
      const source = target.byId.get(relation.inverseOf)
      if (!source || !areSides(schema.baseId, property, source)) return none()
      pairs = (await repository.listBackLinks([source.id], ids)).map(({ rowId, targetId }) => [targetId, rowId] as const)
    } else {
      pairs = (await repository.listLinks([property.id], ids)).map(({ rowId, targetId }) => [rowId, targetId] as const)
    }
    links.spend(pairs.length)
    await visibleRows([...new Set(pairs.map(([, linked]) => linked))])
    const byRow = new Map<string, BaseRowEntry[]>()
    for (const [rowId, linkedId] of pairs) {
      const linked = rows.get(linkedId)
      if (linked?.baseId !== relation.base) continue
      titles.set(linked.id, linked.title)
      const list = byRow.get(rowId)
      if (list) list.push(linked)
      else byRow.set(rowId, [linked])
    }
    const order = (one: BaseRowEntry, other: BaseRowEntry): number =>
      one.position < other.position ? -1 : one.position > other.position ? 1 : one.id < other.id ? -1 : 1
    return new Map(entries.map(({ id }) => {
      const linked = (byRow.get(id) ?? []).sort(order)
      return [id, { value: linked.length ? linked.map((row) => row.id) : null, formula: linked.map((row) => row.title) }]
    }))
  }

  const formulaColumn = async (schema: Schema, property: BaseProperty, entries: readonly BaseRowEntry[]): Promise<Column> => {
    const compiled = await compile(schema, property)
    if (!compiled) return everyRow(entries, { error: 'unsupported' })
    const inputs = new Map<string, Column>()
    for (const id of compiled.refs) inputs.set(id, await column(schema.baseId, id, entries))
    const result: Column = new Map()
    for (const [index, { id }] of entries.entries()) {
      if (index % 500 === 499) await pause()
      try {
        result.set(id, cellOf(compiled.run({
          now,
          budget,
          property: (ref) => {
            const cell = inputs.get(ref)?.get(id)
            if (!cell) throw new FormulaError('missing_reference')
            if (cell.error !== undefined) throw new FormulaError(cell.error)
            return cell.formula
          },
        })))
      } catch (error) {
        result.set(id, failed(error))
      }
    }
    return result
  }

  const rollupColumn = async (schema: Schema, property: BaseProperty, entries: readonly BaseRowEntry[]): Promise<Column> => {
    const rollup = property.config.rollup
    const through = rollup && schema.byId.get(rollup.relation)
    if (!rollup || through?.type !== 'relation' || !through.config.relation) return everyRow(entries, { error: 'missing_reference' })
    const targetBase = through.config.relation.base
    const target = await load(targetBase)
    // The same for every reader, whether or not they may see the other Base.
    if (!target?.byId.has(rollup.target)) return everyRow(entries, { error: 'missing_reference' })
    const linked = await column(schema.baseId, through.id, entries)
    const idsOf = (rowId: string): readonly string[] => (linked.get(rowId) as { value: Json } | undefined)?.value as string[] | null ?? []
    const all = [...new Set(entries.flatMap(({ id }) => idsOf(id)))]
    const values = all.length ? await column(targetBase, rollup.target, all.map((id) => rows.get(id)!)) : new Map<string, Cell>()
    const result: Column = new Map()
    for (const [index, { id }] of entries.entries()) {
      if (index % 500 === 499) await pause()
      const found = idsOf(id).map((rowId) => values.get(rowId)!)
      // Counting the rows does not need their values.
      const error = rollup.function === 'count' ? undefined : found.find((cell) => cell.error !== undefined)?.error
      if (error !== undefined) {
        result.set(id, { error })
        continue
      }
      try {
        budget.spend(1 + found.length)
        result.set(id, cellOf(rollUp(rollup.function, found.map((cell) => cell.error === undefined ? cell.formula : null))))
      } catch (thrown) {
        result.set(id, failed(thrown))
      }
    }
    return result
  }

  /** Lets other requests have their turn, and stops one that has run too long. */
  const pause = async (): Promise<void> => {
    checkTime()
    await Bun.sleep(0)
  }

  const column = async (baseId: string, propertyId: string, entries: readonly BaseRowEntry[]): Promise<Column> => {
    const key = `${baseId}/${propertyId}`
    const known = columns.get(key) ?? new Map<string, Cell>()
    columns.set(key, known)
    const missing = entries.filter(({ id }) => !known.has(id))
    if (!missing.length) return known
    checkTime()
    const schema = await load(baseId)
    const property = schema?.byId.get(propertyId)
    let computed: Column
    if (!schema || !property) computed = everyRow(missing, { error: 'missing_reference' })
    else if (isComputedType(property.type)) {
      const { cycle, depth } = await analyze(baseId, propertyId)
      if (cycle || depth > limits.depth) computed = everyRow(missing, { error: cycle ? 'cycle' : 'limit' })
      else computed = property.type === 'formula' ? await formulaColumn(schema, property, missing) : await rollupColumn(schema, property, missing)
    } else if (property.type === 'relation') computed = await relationColumn(schema, property, missing)
    else computed = await storedColumn(property, missing)
    for (const [rowId, cell] of computed) known.set(rowId, cell)
    return known
  }

  /**
   * The relations, formulas and rollups of rows that the reader can see. `lenient` is for showing
   * what was just written: it reports cells that were too much work, rather than failing.
   */
  const compute = async (
    baseId: string, entries: readonly BaseRowEntry[], propertyIds: readonly string[], lenient = false,
  ): Promise<Map<string, ComputedRow>> => {
    for (const entry of entries) rows.set(entry.id, entry)
    const answer = new Map(entries.map(({ id }) => [id, { values: {} as Record<string, Json>, errors: {} as Record<string, FormulaErrorCode> }]))
    for (const propertyId of propertyIds) {
      let found: Column
      try {
        found = await column(baseId, propertyId, entries)
      } catch (error) {
        if (!lenient || !(error instanceof BudgetExhausted)) throw error
        found = everyRow(entries, { error: 'limit' })
      }
      for (const { id } of entries) {
        const cell = found.get(id)
        if (!cell) continue
        const row = answer.get(id)!
        if (cell.error !== undefined) row.errors[propertyId] = cell.error
        else if (cell.value !== null) row.values[propertyId] = cell.value
      }
    }
    return answer
  }

  return {
    define,
    load,
    typed,
    typeOf,
    analyze,
    compute,
    /** The title of a row that a relation led to, for sorting by it. */
    titleOf: (rowId: string): string | undefined => titles.get(rowId),
  }
}

export type Computation = ReturnType<typeof createComputation>

/**
 * Admits a few pieces of heavy work at a time. Others wait their turn, and when
 * too many wait already, or one has waited too long, it is turned away.
 */
export const createWorkGate = ({ running, waiting, milliseconds }: { running: number; waiting: number; milliseconds: number }) => {
  let active = 0
  const queue: (() => void)[] = []
  return async <T>(work: () => Promise<T>, busy: () => T): Promise<T> => {
    if (active < running) active += 1
    else {
      if (queue.length >= waiting) return busy()
      const admitted = await new Promise<boolean>((resolve) => {
        const timer = setTimeout(() => {
          queue.splice(queue.indexOf(admit), 1)
          resolve(false)
        }, milliseconds)
        const admit = (): void => {
          clearTimeout(timer)
          resolve(true)
        }
        queue.push(admit)
      })
      if (!admitted) return busy()
    }
    try {
      return await work()
    } finally {
      // The turn passes to the next in line, or is given back.
      const next = queue.shift()
      if (next) next()
      else active -= 1
    }
  }
}
