/**
 * The functions of a formula. This list is all a formula can call: the type
 * check, the interpreter and the autocomplete of the editor read the same table.
 */
import {
  type FormulaDate, type FormulaType, type FormulaValue, type ScalarType,
  FormulaError, FORMULA_LIMITS, isDateValue, isEmptyValue, isListType, itemType, listOf,
} from './types.ts'
import {
  addToDate, bounded, compareValues, dateDifference, dateUnit, finite, parseDateText, parseNumber, sameValue, textOf, wallOf,
} from './values.ts'

export interface RunContext {
  readonly now: number
}

export type Parameter = ScalarType | 'list' | 'numbers' | 'unit'

export interface FormulaFunction {
  readonly name: string
  /** As the editor shows it. The words are the same in every language. */
  readonly signature: string
  readonly params: readonly Parameter[]
  /** How many of the last parameters may be left out. */
  readonly optional?: number
  /** What any further arguments must be. */
  readonly rest?: Parameter
  readonly returns: FormulaType | ((types: readonly FormulaType[]) => FormulaType)
  /** Without this, a function of an empty value is empty. */
  readonly takesEmpty?: true
  /** `run` is missing for the ones that decide which of their arguments to evaluate. */
  readonly run?: (args: readonly FormulaValue[], context: RunContext) => FormulaValue
}

const number = (value: FormulaValue): number => {
  if (typeof value !== 'number') throw new FormulaError('type')
  return value
}
const text = (value: FormulaValue): string => {
  if (typeof value !== 'string') throw new FormulaError('type')
  return value
}
const date = (value: FormulaValue): FormulaDate => {
  if (!isDateValue(value)) throw new FormulaError('type')
  return value
}
const list = (value: FormulaValue): readonly FormulaValue[] => {
  if (value === null) return []
  if (!Array.isArray(value)) throw new FormulaError('type')
  return value as readonly FormulaValue[]
}
const flat = (args: readonly FormulaValue[]): FormulaValue[] => {
  const all: FormulaValue[] = []
  for (const value of args) {
    for (const item of Array.isArray(value) ? value as readonly FormulaValue[] : [value]) {
      all.push(item)
      if (all.length > FORMULA_LIMITS.list) throw new FormulaError('limit')
    }
  }
  return all
}
const numbers = (args: readonly FormulaValue[]): number[] => flat(args).filter((value) => value !== null).map(number)

/** Half away from zero, on the decimal digits, so that 1.005 to two places is 1.01. */
const shift = (value: number, places: number): number => {
  const [mantissa, exponent = '0'] = String(value).split('e')
  return Number(`${mantissa}e${Number(exponent) + places}`)
}
const toPlaces = (value: number, places: number, round: (value: number) => number): number => {
  if (!Number.isInteger(places) || Math.abs(places) > 12) throw new FormulaError('invalid_number')
  return finite(shift(round(shift(value, places)), -places))
}
const halfAway = (value: number): number => Math.sign(value) * Math.round(Math.abs(value))

const total = (values: readonly number[]): number => {
  const places = Math.min(12, values.reduce((most, value) => Math.max(most, (/\.(\d+)$/.exec(String(value))?.[1] ?? '').length), 0))
  return finite(Number(values.reduce((sum, value) => sum + value, 0).toFixed(places)))
}
const mean = (args: readonly FormulaValue[]): number | null => {
  const values = numbers(args)
  return values.length ? finite(total(values) / values.length) : null
}
const median = (args: readonly FormulaValue[]): number | null => {
  const values = numbers(args).toSorted((one, other) => one - other)
  const middle = Math.floor(values.length / 2)
  if (!values.length) return null
  return values.length % 2 ? values[middle]! : finite(total([values[middle - 1]!, values[middle]!]) / 2)
}

const divide = (one: number, other: number): number => {
  if (other === 0) throw new FormulaError('divide_by_zero')
  return finite(one / other)
}
const modulo = (one: number, other: number): number => {
  if (other === 0) throw new FormulaError('divide_by_zero')
  return finite(one % other)
}

const unit = (value: FormulaValue) => {
  const found = dateUnit(text(value))
  if (!found) throw new FormulaError('invalid_date')
  return found
}

const part = (read: (wall: string) => number) => ([value]: readonly FormulaValue[]): number => read(wallOf(date(value!)))

const codePoints = (value: string): string[] => Array.from(value)

const index = (items: readonly FormulaValue[], at: number): FormulaValue => items.at(Math.trunc(at)) ?? null

const sorted = (items: readonly FormulaValue[]): FormulaValue[] => [
  ...items.filter((item) => item !== null).toSorted(compareValues), ...items.filter((item) => item === null),
]

const unique = (items: readonly FormulaValue[]): FormulaValue[] => {
  const seen = new Set<string>()
  return items.filter((item) => {
    const key = isDateValue(item) ? `d${item.start}/${item.end ?? ''}` : `${typeof item}${textOf(item)}`
    return !seen.has(key) && Boolean(seen.add(key))
  })
}

/** The one type all of these are, or `any` when they differ. */
const common = (types: readonly FormulaType[]): ScalarType => {
  const known = [...new Set(types.map(itemType).filter((type) => type !== 'any'))]
  return known.length === 1 ? known[0]! : 'any'
}

const sameList = ([type]: readonly FormulaType[]): FormulaType => listOf(type ?? 'any')
const oneItem = ([type]: readonly FormulaType[]): FormulaType => itemType(type ?? 'any')

const define = (definitions: readonly FormulaFunction[]): ReadonlyMap<string, FormulaFunction> =>
  new Map(definitions.map((definition) => [definition.name.toLowerCase(), definition]))

export const FORMULA_FUNCTIONS = define([
  // Choosing. These evaluate only the arguments they need.
  { name: 'if', signature: 'if(condition, then, else)', params: ['checkbox', 'any', 'any'], returns: 'any', takesEmpty: true },
  { name: 'ifs', signature: 'ifs(condition, value, …, else?)', params: ['checkbox', 'any'], rest: 'any', returns: 'any', takesEmpty: true },
  { name: 'and', signature: 'and(condition, …)', params: ['checkbox'], rest: 'checkbox', returns: 'checkbox', takesEmpty: true },
  { name: 'or', signature: 'or(condition, …)', params: ['checkbox'], rest: 'checkbox', returns: 'checkbox', takesEmpty: true },
  { name: 'empty', signature: 'empty(value)', params: ['any'], returns: 'checkbox', takesEmpty: true },
  { name: 'not', signature: 'not(condition)', params: ['checkbox'], returns: 'checkbox', takesEmpty: true, run: ([value]) => value !== true },
  { name: 'equal', signature: 'equal(a, b)', params: ['any', 'any'], returns: 'checkbox', takesEmpty: true, run: ([one, other]) => sameValue(one!, other!) },
  { name: 'unequal', signature: 'unequal(a, b)', params: ['any', 'any'], returns: 'checkbox', takesEmpty: true, run: ([one, other]) => !sameValue(one!, other!) },

  // Numbers.
  { name: 'add', signature: 'add(a, b)', params: ['number', 'number'], returns: 'number', run: ([a, b]) => finite(number(a!) + number(b!)) },
  { name: 'subtract', signature: 'subtract(a, b)', params: ['number', 'number'], returns: 'number', run: ([a, b]) => finite(number(a!) - number(b!)) },
  { name: 'multiply', signature: 'multiply(a, b)', params: ['number', 'number'], returns: 'number', run: ([a, b]) => finite(number(a!) * number(b!)) },
  { name: 'divide', signature: 'divide(a, b)', params: ['number', 'number'], returns: 'number', run: ([a, b]) => divide(number(a!), number(b!)) },
  { name: 'mod', signature: 'mod(a, b)', params: ['number', 'number'], returns: 'number', run: ([a, b]) => modulo(number(a!), number(b!)) },
  { name: 'pow', signature: 'pow(base, exponent)', params: ['number', 'number'], returns: 'number', run: ([a, b]) => finite(number(a!) ** number(b!)) },
  { name: 'sqrt', signature: 'sqrt(number)', params: ['number'], returns: 'number', run: ([a]) => finite(Math.sqrt(number(a!))) },
  { name: 'cbrt', signature: 'cbrt(number)', params: ['number'], returns: 'number', run: ([a]) => finite(Math.cbrt(number(a!))) },
  { name: 'abs', signature: 'abs(number)', params: ['number'], returns: 'number', run: ([a]) => Math.abs(number(a!)) },
  { name: 'sign', signature: 'sign(number)', params: ['number'], returns: 'number', run: ([a]) => Math.sign(number(a!)) },
  { name: 'round', signature: 'round(number, places?)', params: ['number', 'number'], optional: 1, returns: 'number', run: ([a, places]) => toPlaces(number(a!), places === undefined ? 0 : number(places), halfAway) },
  { name: 'floor', signature: 'floor(number)', params: ['number'], returns: 'number', run: ([a]) => Math.floor(number(a!)) || 0 },
  { name: 'ceil', signature: 'ceil(number)', params: ['number'], returns: 'number', run: ([a]) => Math.ceil(number(a!)) || 0 },
  { name: 'exp', signature: 'exp(number)', params: ['number'], returns: 'number', run: ([a]) => finite(Math.exp(number(a!))) },
  { name: 'ln', signature: 'ln(number)', params: ['number'], returns: 'number', run: ([a]) => finite(Math.log(number(a!))) },
  { name: 'log10', signature: 'log10(number)', params: ['number'], returns: 'number', run: ([a]) => finite(Math.log10(number(a!))) },
  { name: 'log2', signature: 'log2(number)', params: ['number'], returns: 'number', run: ([a]) => finite(Math.log2(number(a!))) },
  { name: 'pi', signature: 'pi()', params: [], returns: 'number', run: () => finite(Math.PI) },
  { name: 'e', signature: 'e()', params: [], returns: 'number', run: () => finite(Math.E) },
  { name: 'min', signature: 'min(number, …)', params: ['numbers'], rest: 'numbers', returns: 'number', takesEmpty: true, run: (args) => { const all = numbers(args); return all.length ? all.reduce((a, b) => Math.min(a, b)) : null } },
  { name: 'max', signature: 'max(number, …)', params: ['numbers'], rest: 'numbers', returns: 'number', takesEmpty: true, run: (args) => { const all = numbers(args); return all.length ? all.reduce((a, b) => Math.max(a, b)) : null } },
  { name: 'sum', signature: 'sum(number, …)', params: ['numbers'], rest: 'numbers', returns: 'number', takesEmpty: true, run: (args) => total(numbers(args)) },
  { name: 'mean', signature: 'mean(number, …)', params: ['numbers'], rest: 'numbers', returns: 'number', takesEmpty: true, run: mean },
  { name: 'average', signature: 'average(number, …)', params: ['numbers'], rest: 'numbers', returns: 'number', takesEmpty: true, run: mean },
  { name: 'median', signature: 'median(number, …)', params: ['numbers'], rest: 'numbers', returns: 'number', takesEmpty: true, run: median },

  // Text.
  {
    name: 'concat', signature: 'concat(value, …)', params: ['any'], rest: 'any', takesEmpty: true,
    returns: (types) => types.some(isListType) ? `list:${common(types)}` : 'text',
    run: (args) => args.some((value) => Array.isArray(value)) ? flat(args.filter((value) => value !== null)) : args.map(textOf).join(''),
  },
  { name: 'length', signature: 'length(text or list)', params: ['any'], returns: 'number', takesEmpty: true, run: ([value]) => Array.isArray(value) ? value.length : codePoints(textOf(value!)).length },
  { name: 'contains', signature: 'contains(text or list, part)', params: ['any', 'any'], returns: 'checkbox', takesEmpty: true, run: ([whole, wanted]) => Array.isArray(whole) ? (whole as readonly FormulaValue[]).some((item) => sameValue(item, wanted!)) : whole !== null && textOf(whole!).includes(textOf(wanted!)) },
  { name: 'lower', signature: 'lower(text)', params: ['text'], returns: 'text', run: ([value]) => text(value!).toLowerCase() },
  { name: 'upper', signature: 'upper(text)', params: ['text'], returns: 'text', run: ([value]) => text(value!).toUpperCase() },
  { name: 'trim', signature: 'trim(text)', params: ['text'], returns: 'text', run: ([value]) => text(value!).trim() },
  { name: 'substring', signature: 'substring(text, start, end?)', params: ['text', 'number', 'number'], optional: 1, returns: 'text', run: ([value, from, to]) => codePoints(text(value!)).slice(Math.max(0, Math.trunc(number(from!))), to === undefined ? undefined : Math.max(0, Math.trunc(number(to)))).join('') },
  {
    name: 'repeat', signature: 'repeat(text, times)', params: ['text', 'number'], returns: 'text',
    run: ([value, times]) => {
      const count = Math.max(0, Math.trunc(number(times!)))
      if (text(value!).length * count > FORMULA_LIMITS.text) throw new FormulaError('limit')
      return text(value!).repeat(count)
    },
  },
  // An empty separator is a separator too.
  { name: 'split', signature: 'split(text, separator)', params: ['text', 'text'], returns: 'list:text', takesEmpty: true, run: ([value, by]) => isEmptyValue(value!) ? null : text(value!).split(textOf(by!), FORMULA_LIMITS.list + 1) },
  { name: 'join', signature: 'join(list, separator)', params: ['list', 'text'], returns: 'text', takesEmpty: true, run: ([items, by]) => isEmptyValue(items!) ? null : list(items!).map(textOf).join(textOf(by!)) },

  // Conversion.
  {
    name: 'toNumber', signature: 'toNumber(value)', params: ['any'], returns: 'number',
    run: ([value]) => typeof value === 'number' ? value : typeof value === 'boolean' ? Number(value) : isDateValue(value!) ? value.start : parseNumber(textOf(value!)),
  },
  { name: 'toString', signature: 'toString(value)', params: ['any'], returns: 'text', takesEmpty: true, run: ([value]) => textOf(value!) },
  { name: 'format', signature: 'format(value)', params: ['any'], returns: 'text', takesEmpty: true, run: ([value]) => textOf(value!) },

  // Dates.
  { name: 'now', signature: 'now()', params: [], returns: 'date', run: (_, { now }) => ({ start: Math.floor(now / 60_000) * 60_000, timed: true, zone: 'UTC' }) },
  { name: 'today', signature: 'today()', params: [], returns: 'date', run: (_, { now }) => ({ start: Math.floor(now / 86_400_000) * 86_400_000, timed: false, zone: 'UTC' }) },
  { name: 'dateAdd', signature: 'dateAdd(date, amount, "days")', params: ['date', 'number', 'unit'], returns: 'date', run: ([value, amount, by]) => addToDate(date(value!), number(amount!), unit(by!)) },
  { name: 'dateSubtract', signature: 'dateSubtract(date, amount, "days")', params: ['date', 'number', 'unit'], returns: 'date', run: ([value, amount, by]) => addToDate(date(value!), -number(amount!), unit(by!)) },
  { name: 'dateBetween', signature: 'dateBetween(later, earlier, "days")', params: ['date', 'date', 'unit'], returns: 'number', run: ([one, other, by]) => dateDifference(date(one!), date(other!), unit(by!)) },
  { name: 'dateStart', signature: 'dateStart(date)', params: ['date'], returns: 'date', run: ([value]) => { const { end: _, ...start } = date(value!); return start } },
  { name: 'dateEnd', signature: 'dateEnd(date)', params: ['date'], returns: 'date', run: ([value]) => { const { end, ...rest } = date(value!); return { ...rest, start: end ?? rest.start } } },
  {
    name: 'dateRange', signature: 'dateRange(start, end)', params: ['date', 'date'], returns: 'date',
    run: ([one, other]) => {
      const start = date(one!)
      const end = date(other!)
      if (end.start < start.start) throw new FormulaError('invalid_date')
      return { ...start, timed: start.timed || end.timed, end: end.start }
    },
  },
  { name: 'year', signature: 'year(date)', params: ['date'], returns: 'number', run: part((wall) => Number(wall.slice(0, 4))) },
  { name: 'month', signature: 'month(date)', params: ['date'], returns: 'number', run: part((wall) => Number(wall.slice(5, 7))) },
  { name: 'date', signature: 'date(date)', params: ['date'], returns: 'number', run: part((wall) => Number(wall.slice(8, 10))) },
  /** 1 is Monday. */
  { name: 'day', signature: 'day(date)', params: ['date'], returns: 'number', run: part((wall) => (new Date(`${wall.slice(0, 10)}T00:00:00Z`).getUTCDay() + 6) % 7 + 1) },
  { name: 'hour', signature: 'hour(date)', params: ['date'], returns: 'number', run: part((wall) => Number(wall.slice(11, 13) || 0)) },
  { name: 'minute', signature: 'minute(date)', params: ['date'], returns: 'number', run: part((wall) => Number(wall.slice(14, 16) || 0)) },
  { name: 'timestamp', signature: 'timestamp(date)', params: ['date'], returns: 'number', run: ([value]) => date(value!).start },
  {
    name: 'fromTimestamp', signature: 'fromTimestamp(milliseconds)', params: ['number'], returns: 'date',
    run: ([value]) => {
      const start = number(value!)
      if (Math.abs(start) > 253_370_764_800_000) throw new FormulaError('invalid_date')
      return { start: Math.floor(start / 60_000) * 60_000, timed: true, zone: 'UTC' }
    },
  },
  { name: 'parseDate', signature: 'parseDate("2026-12-29")', params: ['text'], returns: 'date', run: ([value]) => parseDateText(text(value!)) },

  // Lists. Positions start at 0, and negative ones count from the end.
  { name: 'at', signature: 'at(list, position)', params: ['list', 'number'], returns: oneItem, run: ([items, at]) => index(list(items!), number(at!)) },
  { name: 'first', signature: 'first(list)', params: ['list'], returns: oneItem, run: ([items]) => index(list(items!), 0) },
  { name: 'last', signature: 'last(list)', params: ['list'], returns: oneItem, run: ([items]) => index(list(items!), -1) },
  { name: 'slice', signature: 'slice(list, start, end?)', params: ['list', 'number', 'number'], optional: 1, returns: sameList, run: ([items, from, to]) => list(items!).slice(Math.trunc(number(from!)), to === undefined ? undefined : Math.trunc(number(to))) },
  { name: 'unique', signature: 'unique(list)', params: ['list'], returns: sameList, run: ([items]) => unique(list(items!)) },
  { name: 'sort', signature: 'sort(list)', params: ['list'], returns: sameList, run: ([items]) => sorted(list(items!)) },
  { name: 'reverse', signature: 'reverse(list)', params: ['list'], returns: sameList, run: ([items]) => list(items!).toReversed() },
  { name: 'includes', signature: 'includes(list, value)', params: ['list', 'any'], returns: 'checkbox', takesEmpty: true, run: ([items, wanted]) => list(items!).some((item) => sameValue(item, wanted!)) },
])

/** Calls a function that evaluates all of its arguments. */
export const applyFunction = (definition: FormulaFunction, args: readonly FormulaValue[], context: RunContext): FormulaValue => {
  if (!definition.takesEmpty && args.some(isEmptyValue)) return null
  return bounded(definition.run!(args, context))
}
