/**
 * Rollups: one value from the rows a relation links to. It is computed from the
 * linked rows the reader may see, and from no others.
 */
import { type FormulaDate, type FormulaType, type FormulaValue, FormulaError, FORMULA_LIMITS, isDateValue, isEmptyValue, itemType, listOf } from './formula/types.ts'
import { bounded, finite, sameValue, textOf } from './formula/values.ts'

export const ROLLUP_FUNCTIONS = [
  'original', 'list', 'count', 'count_values', 'count_unique', 'count_empty', 'percent_empty', 'percent_not_empty',
  'sum', 'average', 'median', 'min', 'max', 'range', 'earliest', 'latest', 'date_range', 'checked', 'unchecked', 'percent_checked',
] as const
export type RollupFunction = (typeof ROLLUP_FUNCTIONS)[number]

export const isRollupFunction = (name: unknown): name is RollupFunction => (ROLLUP_FUNCTIONS as readonly unknown[]).includes(name)

const OF_NUMBERS: readonly RollupFunction[] = ['sum', 'average', 'median', 'min', 'max', 'range']
const OF_DATES: readonly RollupFunction[] = ['earliest', 'latest', 'date_range']
const OF_CHECKBOXES: readonly RollupFunction[] = ['checked', 'unchecked', 'percent_checked']

/** What can be computed from a property whose values have this type. */
export const rollupsFor = (target: FormulaType): readonly RollupFunction[] => {
  const type = itemType(target)
  return ROLLUP_FUNCTIONS.filter((name) => {
    if (OF_NUMBERS.includes(name)) return type === 'number' || type === 'any'
    if (OF_DATES.includes(name)) return type === 'date' || type === 'any'
    if (OF_CHECKBOXES.includes(name)) return type === 'checkbox' || type === 'any'
    return true
  })
}

export const rollupType = (name: RollupFunction, target: FormulaType): FormulaType => {
  if (name === 'original' || name === 'list') return listOf(target)
  return OF_DATES.includes(name) ? 'date' : 'number'
}

const flat = (values: readonly FormulaValue[]): FormulaValue[] => values.flatMap((value) =>
  isEmptyValue(value) ? [] : Array.isArray(value) ? (value as readonly FormulaValue[]).filter((item) => !isEmptyValue(item)) : [value])

const distinct = (values: readonly FormulaValue[]): FormulaValue[] => {
  const seen = new Map<string, FormulaValue>()
  for (const value of values) {
    const key = `${typeof value} ${textOf(value)}`
    const found = seen.get(key)
    if (found === undefined || !sameValue(found, value)) seen.set(key, value)
  }
  return [...seen.values()]
}

const numbers = (values: readonly FormulaValue[]): number[] => flat(values).map((value) => {
  if (typeof value !== 'number') throw new FormulaError('type')
  return value
})

const dates = (values: readonly FormulaValue[]): FormulaDate[] => flat(values).map((value) => {
  if (!isDateValue(value)) throw new FormulaError('type')
  return value
})

const total = (values: readonly number[]): number => {
  const places = Math.min(12, values.reduce((most, value) => Math.max(most, (/\.(\d+)$/.exec(String(value))?.[1] ?? '').length), 0))
  return finite(Number(values.reduce((sum, value) => sum + value, 0).toFixed(places)))
}

/**
 * `values` holds the value of the rolled-up property of every linked row, in the
 * order of the rows. Totals of nothing are empty; counts of nothing are 0.
 */
export const rollUp = (name: RollupFunction, values: readonly FormulaValue[]): FormulaValue => {
  const rows = values.length
  const empty = values.filter(isEmptyValue).length
  const share = (part: number): number | null => rows ? finite(part / rows) : null
  switch (name) {
    case 'count': return rows
    case 'count_values': return flat(values).length
    case 'count_unique': return distinct(flat(values)).length
    case 'count_empty': return empty
    case 'percent_empty': return share(empty)
    case 'percent_not_empty': return share(rows - empty)
    case 'checked': return values.filter((value) => value === true).length
    case 'unchecked': return rows - values.filter((value) => value === true).length
    case 'percent_checked': return share(values.filter((value) => value === true).length)
    case 'original': case 'list': {
      const all = flat(values)
      if (all.length > FORMULA_LIMITS.list) throw new FormulaError('limit')
      const chosen = name === 'list' ? distinct(all) : all
      return chosen.length ? bounded(chosen) : null
    }
    case 'earliest': case 'latest': case 'date_range': {
      const found = dates(values)
      if (!found.length) return null
      const first = found.reduce((best, date) => date.start < best.start ? date : best)
      const last = found.reduce((best, date) => (date.end ?? date.start) > (best.end ?? best.start) ? date : best)
      if (name === 'earliest') return { start: first.start, timed: first.timed, zone: first.zone }
      const end = last.end ?? last.start
      if (name === 'latest') return { start: end, timed: last.timed, zone: last.zone }
      return { start: first.start, end, timed: first.timed || last.timed, zone: first.zone }
    }
    default: {
      const found = numbers(values).toSorted((one, other) => one - other)
      if (!found.length) return null
      const middle = Math.floor(found.length / 2)
      switch (name) {
        case 'sum': return total(found)
        case 'average': return finite(total(found) / found.length)
        case 'median': return found.length % 2 ? found[middle]! : finite(total([found[middle - 1]!, found[middle]!]) / 2)
        case 'min': return found[0]!
        case 'max': return found.at(-1)!
        case 'range': return total([found.at(-1)!, -found[0]!])
      }
    }
  }
}
