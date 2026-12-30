import { describe, expect, test } from 'bun:test'
import {
  type FormulaProperty, type FormulaValue,
  bindFormula, BudgetExhausted, checkFormula, compileFormula, completeFormula, dateValueOf, FORMULA_FUNCTIONS, FORMULA_LIMITS,
  FormulaError, formulaDateOf, showFormula, StepBudget,
} from './formula/index.ts'
import { aggregate } from './query.ts'
import { rollUp, rollupsFor, rollupType } from './rollup.ts'

const properties: FormulaProperty[] = [
  { id: 'title', name: 'Title', type: 'text' },
  { id: 'price', name: 'Price', type: 'number' },
  { id: 'qty', name: 'Qty', type: 'number' },
  { id: 'done', name: 'Done', type: 'checkbox' },
  { id: 'start', name: 'Start', type: 'date' },
  { id: 'end', name: 'End', type: 'date' },
  { id: 'note', name: 'Note', type: 'text' },
  { id: 'tags', name: 'Tags', type: 'list:text' },
  { id: 'amounts', name: 'Amounts', type: 'list:number' },
  { id: 'secret', name: 'Button', type: null },
]
const day = (start: string): FormulaValue => formulaDateOf({ start })
const row: Record<string, FormulaValue> = {
  title: 'Apples', price: 120, qty: 3, done: false, start: day('2026-01-31'), end: day('2026-03-01'),
  note: '  Fresh Fruit  ', tags: ['red', 'sweet'], amounts: [3, 1, 2],
}
const NOW = Date.parse('2026-12-29T21:30:45Z')

const run = (source: string, values: Record<string, FormulaValue> = row, budget = new StepBudget(1_000_000)): FormulaValue => {
  const bound = bindFormula(source, properties)
  if (!bound.ok) throw new Error(`${source}: ${JSON.stringify(bound.diagnostics)}`)
  return compileFormula(bound.formula, (id) => properties.find((property) => property.id === id))
    .run({ now: NOW, budget, property: (id) => values[id] ?? null })
}
const text = (source: string, values?: Record<string, FormulaValue>): unknown => {
  const value = run(source, values)
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? dateValueOf(value as never) : value
}
const failure = (source: string, values?: Record<string, FormulaValue>): string => {
  try {
    run(source, values)
  } catch (error) {
    if (error instanceof FormulaError) return error.code
    throw error
  }
  throw new Error(`${source} did not fail`)
}
const diagnostics = (source: string) => checkFormula(source, properties).diagnostics.map(({ code }) => code)

/** https://docmost.com/docs/user-guide/bases/formulas, as read on 2026-12-30. */
describe('the documented core of Docmost formulas', () => {
  test('property references and the examples of the documentation', () => {
    expect(text('prop("Price") * prop("Qty")')).toBe(360)
    expect(text('if(prop("Done"), "Complete", "In progress")')).toBe('In progress')
    expect(text('dateBetween(prop("End"), prop("Start"), "days")')).toBe(29)
  })

  test('operators', () => {
    expect(text('1 + 2 * 3 - 4 / 2')).toBe(5)
    expect(text('7 % 3')).toBe(1)
    expect([text('1 == 1'), text('1 != 1'), text('1 < 2'), text('1 > 2'), text('2 <= 2'), text('1 >= 2')]).toEqual([true, false, true, false, true, false])
    expect([text('true && false'), text('true || false'), text('!true')]).toEqual([false, true, false])
  })

  test('logic', () => {
    expect(text('if(prop("Price") > 100, "high", "low")')).toBe('high')
    expect(text('and(true, true, prop("Done"))')).toBe(false)
    expect(text('or(false, false, true)')).toBe(true)
  })

  test('math', () => {
    expect([text('round(1.005, 2)'), text('round(-2.5)'), text('round(1234, -2)')]).toEqual([1.01, -3, 1200])
    expect([text('floor(-1.5)'), text('ceil(1.2)'), text('abs(-4)')]).toEqual([-2, 2, 4])
    expect([text('min(3, 1, 2)'), text('max(3, 1, 2)')]).toEqual([1, 3])
    expect([text('mod(-7, 3)'), text('add(1, 2)'), text('subtract(5, 2)'), text('multiply(2, 4)'), text('divide(9, 2)')]).toEqual([-1, 3, 3, 8, 4.5])
    expect([text('pow(2, 10)'), text('sqrt(16)')]).toEqual([1024, 4])
    expect([text('sum(1, 2, 3)'), text('mean(1, 2)'), text('average(2, 4)'), text('median(5, 1, 3, 4)')]).toEqual([6, 1.5, 3, 3.5])
  })

  test('text', () => {
    expect(text('concat(prop("Title"), " x", prop("Qty"))')).toBe('Apples x3')
    expect([text('length(prop("Title"))'), text('contains(prop("Title"), "ppl")'), text('lower("AbC")'), text('upper("AbC")'), text('trim(prop("Note"))')])
      .toEqual([6, true, 'abc', 'ABC', 'Fresh Fruit'])
  })

  test('dates', () => {
    expect(text('now()')).toEqual({ start: '2026-12-29T21:30', timeZone: 'UTC' })
    // Midnight UTC, whatever the reader's time zone.
    expect(text('today()')).toEqual({ start: '2026-12-29' })
    expect(text('dateAdd(prop("Start"), 1, "months")')).toEqual({ start: '2026-02-28' })
    expect(text('dateAdd(prop("Start"), 2, "days")')).toEqual({ start: '2026-02-02' })
    expect(text('dateAdd(prop("Start"), 1, "years")')).toEqual({ start: '2027-01-31' })
    expect(text('dateAdd(prop("Start"), 90, "minutes")')).toEqual({ start: '2026-01-31T01:30', timeZone: 'UTC' })
    expect(text('dateBetween(prop("End"), prop("Start"), "hours")')).toBe(696)
    expect(text('dateBetween(prop("Start"), prop("End"), "minutes")')).toBe(-41_760)
  })

  test('empty and conversions', () => {
    expect([text('empty(prop("Price"))', {}), text('empty("")'), text('empty(1 / 0)'), text('empty(0)')]).toEqual([true, true, true, false])
    expect([text('toNumber("1,200.5")'), text('toNumber("abc")'), text('toNumber(prop("Done"))')]).toEqual([1200.5, null, 0])
    expect([text('toString(12.5)'), text('toString(prop("Start"))'), text('toString(prop("Tags"))')]).toEqual(['12.5', '2026-01-31', 'red, sweet'])
  })
})

describe('deterministic values', () => {
  test('decimals, empty values and dates do not depend on the reader', () => {
    expect(text('0.1 + 0.2')).toBe(0.3)
    expect(text('prop("Price") * prop("Qty")', { price: 2 })).toBeNull()
    expect(text('sum(prop("Price"), prop("Qty"), 1)', { price: 2 })).toBe(3)
    expect([text('prop("Price") == prop("Qty")', {}), text('prop("Price") > 1', {}), text('prop("Done") == false', { done: false })]).toEqual([true, false, true])
    expect(text('concat("a", prop("Note"))', {})).toBe('a')
    expect(text('"n: " + 1')).toBe('n: 1')
  })

  test('totals keep small numbers, however they are written', () => {
    expect(run('sum(0.0000001, 0.0000002)')).toBe(3e-7)
    expect(run('mean(0.00000015, 0.00000025)')).toBe(2e-7)
    expect(run('median(0.00000001, 0.00000003)')).toBe(2e-8)
    expect([rollUp('sum', [1e-7, 2e-7]), rollUp('average', [1e-13, 3e-13]), rollUp('range', [1e-7, 5e-7])]).toEqual([3e-7, 2e-13, 4e-7])
    expect(rollUp('sum', [1.5, 1e-7])).toBe(1.5000001)
    expect(aggregate({ property: 'n', function: 'sum' }, [1e-7, 2e-7].map((n) => ({ values: { n } })) as never, [{ id: 'n', name: 'n', type: 'number', config: {} }],
      { now: NOW, timeZone: 'UTC', userId: null })).toBe(3e-7)
  })

  test('a day of 23 hours is a day', () => {
    const spring = { start: formulaDateOf({ start: '2026-03-07T12:00', timeZone: 'America/New_York' }), end: formulaDateOf({ start: '2026-03-09T12:00', timeZone: 'America/New_York' }) }
    expect(text('dateBetween(prop("End"), prop("Start"), "days")', spring)).toBe(2)
    expect(text('dateBetween(prop("End"), prop("Start"), "hours")', spring)).toBe(47)
    expect(text('dateAdd(prop("Start"), 2, "days")', spring)).toEqual({ start: '2026-03-09T12:00', timeZone: 'America/New_York' })
  })

  test('parts of dates and lists', () => {
    expect([text('year(prop("Start"))'), text('month(prop("Start"))'), text('date(prop("Start"))'), text('day(prop("Start"))')]).toEqual([2026, 1, 31, 6])
    expect([text('sum(prop("Amounts"))'), text('sort(prop("Amounts"))'), text('first(prop("Tags"))'), text('at(prop("Tags"), -1)'), text('length(prop("Tags"))')])
      .toEqual([6, [1, 2, 3], 'red', 'sweet', 2])
    expect([text('unique(split("a,b,a", ","))'), text('join(prop("Tags"), "; ")'), text('includes(prop("Tags"), "red")')]).toEqual([['a', 'b'], 'red; sweet', true])
    expect(text('dateRange(prop("Start"), prop("End"))')).toEqual({ start: '2026-01-31', end: '2026-03-01' })
  })

  test('the syntax of Notion', () => {
    expect(text('prop("Title").upper().length()')).toBe(6)
    expect(text('prop("Price") > 100 and not prop("Done") ? 2 ^ 3 : -2 ^ 2')).toBe(8)
    expect(text('-2 ^ 2')).toBe(-4)
    expect(text('ifs(prop("Price") > 200, "a", prop("Price") > 100, "b", "c")')).toBe('b')
  })
})

describe('errors are values of one cell', () => {
  test('each has a code that says nothing about rows', () => {
    expect(failure('prop("Price") / (prop("Qty") - 3)')).toBe('divide_by_zero')
    expect(failure('mod(1, 0)')).toBe('divide_by_zero')
    expect(failure('sqrt(-1)')).toBe('invalid_number')
    expect(failure('pow(10, 1000)')).toBe('invalid_number')
    expect(failure('parseDate("soon")')).toBe('invalid_date')
    expect(failure('dateAdd(prop("Start"), 999999999, "years")')).toBe('invalid_date')
    expect(failure('dateRange(prop("End"), prop("Start"))')).toBe('invalid_date')
    expect(failure('repeat("abc", 100000)')).toBe('limit')
  })

  test('a branch that is not taken does not fail', () => {
    expect(text('if(true, 1, 1 / 0)')).toBe(1)
    expect(text('false && 1 / 0 > 0')).toBe(false)
  })

  test('a removed property, and a formula of a newer version', () => {
    const bound = bindFormula('prop("Price") + 1', properties)
    if (!bound.ok) throw new Error('not bound')
    const context = { now: NOW, budget: new StepBudget(1_000), property: () => 1 }
    const missing = compileFormula(bound.formula, () => undefined)
    expect(() => missing.run(context)).toThrow('missing_reference')
    const newer = compileFormula({ ...bound.formula, version: 2 }, (id) => properties.find((property) => property.id === id))
    expect(() => newer.run(context)).toThrow('unsupported')
  })
})

describe('diagnostics while editing', () => {
  test('syntax, names, arguments and types', () => {
    expect(diagnostics('prop("Price") +')).toEqual(['syntax'])
    expect(diagnostics('"open')).toEqual(['syntax'])
    expect(diagnostics('prop(Price)')).toEqual(['syntax'])
    expect(diagnostics('prop("Prise")')).toEqual(['unknown_property'])
    expect(diagnostics('prop("Button")')).toEqual(['unusable_property'])
    expect(diagnostics('eval("1")')).toEqual(['unknown_function'])
    expect(diagnostics('round()')).toEqual(['arguments'])
    expect(diagnostics('prop("Title") * 2')).toEqual(['type'])
    expect(diagnostics('if(prop("Done"), 1, "one")')).toEqual(['type'])
    expect(diagnostics('if(prop("Done"), prop("Price"), "")')).toEqual([])
    expect(diagnostics('dateAdd(prop("Start"), 1, "fortnights")')).toEqual(['unit'])
    expect(diagnostics('prop("Start") + 1')).toEqual(['type'])
  })

  test('the type of the result is inferred', () => {
    const type = (source: string) => checkFormula(source, properties).type
    expect([type('1 + 1'), type('"a" + 1'), type('1 < 2'), type('now()'), type('split("a", "")'), type('first(prop("Amounts"))'), type('concat(prop("Tags"), prop("Tags"))')])
      .toEqual(['number', 'text', 'checkbox', 'date', 'list:text', 'number', 'list:text'])
  })

  test('properties are kept by id, so that renaming one does not break a formula', () => {
    const bound = bindFormula('prop( "Price" ) * prop("Qty")', properties)
    if (!bound.ok) throw new Error('not bound')
    expect(bound.formula.expression).toBe('prop( "price" ) * prop("qty")')
    expect(showFormula(bound.formula, [{ id: 'price', name: 'Unit "price"' }])).toBe('prop( "Unit \\"price\\"" ) * prop("Qty")')
  })

  test('autocomplete offers properties and functions', () => {
    const inName = completeFormula('prop("Pr', 8, properties)
    expect(inName.options.map(({ label }) => label)).toEqual(['Price'])
    expect(`prop("Pr`.slice(0, inName.from) + inName.options[0]!.insert).toBe('prop("Price")')
    const word = completeFormula('1 + rou', 7, properties)
    expect(word.options.map(({ insert }) => insert)).toEqual(['round()'])
    expect(completeFormula('', 0, properties).options.some(({ label }) => label === 'Button')).toBe(false)
  })
})

describe('nothing in a formula is code, and all of it is bounded', () => {
  test('names of JavaScript are not functions or properties', () => {
    for (const source of ['constructor("return 1")', 'Function("x")', '__proto__()', 'globalThis.process()', '"".constructor.constructor("1")()']) {
      expect(checkFormula(source, properties).diagnostics.length).toBeGreaterThan(0)
    }
    expect([...FORMULA_FUNCTIONS.keys()]).not.toContain('constructor')
  })

  test('the source of the interpreter has no eval and no Function', async () => {
    for (const name of ['parse.ts', 'formula.ts', 'functions.ts', 'values.ts', 'complete.ts', 'types.ts']) {
      const code = await Bun.file(new URL(`./formula/${name}`, import.meta.url)).text()
      expect(code).not.toMatch(/\beval\s*\(|\bnew\s+Function\b|\bFunction\s*\(/)
    }
  })

  test('length, nesting and size', () => {
    expect(diagnostics('1'.repeat(FORMULA_LIMITS.source + 1))).toEqual(['too_long'])
    expect(diagnostics(`${'('.repeat(100)}1${')'.repeat(100)}`)).toEqual(['too_complex'])
    expect(diagnostics(`${'!'.repeat(100)}true`)).toEqual(['too_complex'])
    expect(diagnostics(`1${'+1'.repeat(500)}`)).toEqual(['too_complex'])
    expect(diagnostics(`${'1^'.repeat(100)}1`)).toEqual(['too_complex'])
    expect(diagnostics(`prop("Title")${'.lower()'.repeat(100)}`)).toEqual(['too_complex'])
  })

  test('the steps of a cell and of a request', () => {
    const long = `length(${Array.from({ length: 30 }, () => 'repeat(prop("Title"), 1000)').join(' + ')})`
    expect(['limit', 'none']).toContain((() => { try { run(long); return 'none' } catch (error) { return (error as FormulaError).code } })())
    expect(() => run('1 + 2 + 3 + 4', row, new StepBudget(3))).toThrow(BudgetExhausted)
    // empty() swallows the error of a cell, but not the end of a request.
    expect(() => run('empty(1 + 2 + 3 + 4)', row, new StepBudget(3))).toThrow(BudgetExhausted)
  })
})

describe('rollups', () => {
  const values: FormulaValue[] = [3, null, 1, 3]
  test('each function', () => {
    expect([rollUp('original', values), rollUp('list', values)]).toEqual([[3, 1, 3], [3, 1]])
    expect([rollUp('count', values), rollUp('count_values', values), rollUp('count_unique', values), rollUp('count_empty', values)]).toEqual([4, 3, 2, 1])
    expect([rollUp('percent_empty', values), rollUp('percent_not_empty', values)]).toEqual([0.25, 0.75])
    expect([rollUp('sum', values), rollUp('average', values), rollUp('median', values), rollUp('min', values), rollUp('max', values), rollUp('range', values)]).toEqual([7, 2.33333333333333, 3, 1, 3, 2])
    expect([rollUp('checked', [true, false, true]), rollUp('unchecked', [true, false, true]), rollUp('percent_checked', [true, false])]).toEqual([2, 1, 0.5])
    const dates = [day('2026-03-01'), day('2026-01-31'), null]
    const show = (value: FormulaValue) => dateValueOf(value as never)
    expect([show(rollUp('earliest', dates)), show(rollUp('latest', dates)), show(rollUp('date_range', dates))])
      .toEqual([{ start: '2026-01-31' }, { start: '2026-03-01' }, { start: '2026-01-31', end: '2026-03-01' }])
  })

  test('of nothing: counts are zero and totals are empty', () => {
    expect([rollUp('count', []), rollUp('sum', []), rollUp('average', []), rollUp('percent_empty', []), rollUp('original', []), rollUp('earliest', [])])
      .toEqual([0, null, null, null, null, null])
  })

  test('what can be rolled up, and what comes out', () => {
    expect(rollupsFor('number')).toContain('sum')
    expect(rollupsFor('text')).not.toContain('sum')
    expect([rollupType('original', 'number'), rollupType('count', 'text'), rollupType('latest', 'date'), rollupType('list', 'list:text')])
      .toEqual(['list:number', 'number', 'date', 'list:text'])
  })
})
