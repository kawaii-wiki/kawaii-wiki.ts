import { describe, expect, test } from 'bun:test'
import {
  type BaseProperty,
  type BaseRow,
  type Filter,
  type Json,
  type QueryContext,
  AGGREGATES,
  DATE_WINDOWS,
  EDITABLE_PROPERTY_TYPES,
  OPERATORS,
  PROPERTY_TYPES,
  aggregate,
  comparePlaces,
  compileFilter,
  compileSortKey,
  daysOf,
  groupKeysOf,
  instantOf,
  isActionType,
  isComputedType,
  kindOf,
  parseAggregates,
  parseConfig,
  parseFilter,
  parseSorts,
  parseValue,
  parseViewConfig,
  planConversion,
  readViewConfig,
  valueText,
  windowDays,
} from './index.ts'

const options = [
  { id: 'o1', name: 'Fish', color: 'blue' as const },
  { id: 'o2', name: 'Bug', color: 'green' as const },
  { id: 'o3', name: 'Shell', color: 'gray' as const },
]
const property = (type: string, config: BaseProperty['config'] = {}): BaseProperty => ({
  id: type,
  name: type,
  type,
  config: ['select', 'status', 'multi_select'].includes(type) ? { options, ...config } : config,
})
const properties = PROPERTY_TYPES.map((type) => property(type))
const row = (values: Record<string, Json> = {}, more: Partial<BaseRow> = {}): BaseRow => ({
  id: 'r1', title: 'Row', position: '1', createdAt: 0, createdBy: null, updatedAt: 0, updatedBy: null, values, ...more,
})
// 2026-12-29 is a Tuesday. In Tokyo it is already the 30th at this moment.
const context: QueryContext = { now: Date.parse('2026-12-29T16:00:00Z'), timeZone: 'Asia/Tokyo', userId: 'u1' }
const accepts = (type: string, value: Json): Json | string => {
  const result = parseValue(property(type), value)
  return result.ok ? result.value : 'refused'
}

describe('values', () => {
  test.each<[string, Json, Json | string]>([
    ['text', '  a\r\nb ', 'a\nb'],
    ['text', '   ', null],
    ['text', 5, 'refused'],
    ['long_text', 'x'.repeat(50_001), 'refused'],
    ['number', -0, 0],
    ['number', 1.5, 1.5],
    ['number', '1', 'refused'],
    ['number', '', null],
    ['select', 'o1', 'o1'],
    ['select', 'gone', 'refused'],
    ['status', 'o2', 'o2'],
    ['multi_select', ['o2', 'o1', 'o2'], ['o2', 'o1']],
    ['multi_select', [], null],
    ['multi_select', ['o1', 'gone'], 'refused'],
    ['date', '2026-02-28', { start: '2026-02-28' }],
    ['date', '2026-02-29', 'refused'],
    ['date', { start: '2026-12-29', end: '2026-12-31' }, { start: '2026-12-29', end: '2026-12-31' }],
    ['date', { start: '2026-12-29', end: '2026-12-29' }, { start: '2026-12-29' }],
    ['date', { start: '2026-12-29', end: '2026-12-28' }, 'refused'],
    ['date', { start: '2026-12-29T09:30', timeZone: 'Asia/Tokyo' }, { start: '2026-12-29T09:30', timeZone: 'Asia/Tokyo' }],
    ['date', { start: '2026-12-29T09:30' }, 'refused'],
    ['date', { start: '2026-12-29T09:30', timeZone: 'Mars/Base' }, 'refused'],
    ['person', 'u1', ['u1']],
    ['person', ['u1', 'u2'], ['u1', 'u2']],
    ['file', ['a1'], ['a1']],
    ['page', [''], 'refused'],
    ['checkbox', true, true],
    ['checkbox', false, null],
    ['checkbox', 'yes', 'refused'],
    ['url', 'https://example.com/a?b=c', 'https://example.com/a?b=c'],
    ['url', 'javascript:alert(1)', 'refused'],
    ['email', 'a@example.com', 'a@example.com'],
    ['email', 'example.com', 'refused'],
    ['phone', '+81 3-1234-5678', '+81 3-1234-5678'],
    ['phone', 'call me', 'refused'],
    ['created_at', 5, 'refused'],
    ['hologram', 'x', 'refused'],
  ])('%s: %j becomes %j', (type, input, expected) => {
    expect(accepts(type, input)).toEqual(expected)
  })

  test('a canonical value stays as it is', () => {
    const samples: Record<(typeof EDITABLE_PROPERTY_TYPES)[number], Json> = {
      text: 'a', long_text: 'a\nb', number: 1.25, select: 'o1', status: 'o2', multi_select: ['o3', 'o1'],
      date: { start: '2026-12-29T23:59', end: '2026-12-30T00:10', timeZone: 'America/New_York' },
      person: ['u1'], file: ['a1'], page: ['p1'], checkbox: true, url: 'https://example.com/', email: 'a@example.com', phone: '110',
    }
    for (const type of EDITABLE_PROPERTY_TYPES) {
      expect(accepts(type, JSON.parse(JSON.stringify(samples[type])) as Json)).toEqual(samples[type])
    }
  })

  test('a single choice refuses a second entry', () => {
    expect(parseValue(property('person', { multiple: false }), ['u1', 'u2']).ok).toBe(false)
  })

  test('settings keep what the type uses, and defaults are checked', () => {
    expect(parseConfig(property('number'), { numberFormat: 'currency', currency: 'EUR', precision: 2, options: [] })).toEqual({
      ok: true, value: { numberFormat: 'currency', currency: 'EUR', precision: 2 },
    })
    expect(parseConfig(property('select'), { options: [{ id: 'a', name: 'A' }], default: 'b' }).ok).toBe(false)
    expect(parseConfig(property('select'), { options: [{ id: 'a', name: 'A' }, { id: 'b', name: 'A' }] }).ok).toBe(false)
    expect(parseConfig(property('status'), { options: [{ id: 'a', name: 'A', color: 'mauve', group: 'done' }], default: 'a' })).toEqual({
      ok: true, value: { options: [{ id: 'a', name: 'A', color: 'gray', group: 'done' }], default: 'a' },
    })
  })
})

describe('dates', () => {
  test('a wall-clock time keeps its meaning in another time zone', () => {
    expect(instantOf('2026-12-29T09:30', 'Asia/Tokyo')).toBe(Date.parse('2026-12-29T00:30:00Z'))
    // New York: the clock goes from 2:00 to 3:00 on 2026-03-08, and back from 2:00 to 1:00 on 2026-11-01.
    expect(instantOf('2026-03-08T02:30', 'America/New_York')).toBe(Date.parse('2026-03-08T07:30:00Z'))
    expect(instantOf('2026-11-01T01:30', 'America/New_York')).toBe(Date.parse('2026-11-01T05:30:00Z'))
    expect(daysOf({ start: '2026-12-29T20:00', timeZone: 'America/New_York' }, 'Asia/Tokyo')).toEqual(['2026-12-30', '2026-12-30'])
    expect(daysOf({ start: '2026-12-29' }, 'America/New_York')).toEqual(['2026-12-29', '2026-12-29'])
  })

  test.each<[(typeof DATE_WINDOWS)[number], string, string]>([
    ['today', '2026-12-30', '2026-12-30'],
    ['yesterday', '2026-12-29', '2026-12-29'],
    ['tomorrow', '2026-12-31', '2026-12-31'],
    ['this_week', '2026-12-28', '2027-01-03'],
    ['last_week', '2026-12-21', '2026-12-27'],
    ['next_week', '2027-01-04', '2027-01-10'],
    ['this_month', '2026-12-01', '2026-12-31'],
    ['last_month', '2026-11-01', '2026-11-30'],
    ['next_month', '2027-01-01', '2027-01-31'],
    ['past_7_days', '2026-12-23', '2026-12-30'],
    ['past_30_days', '2026-11-30', '2026-12-30'],
    ['next_7_days', '2026-12-30', '2027-01-06'],
    ['next_30_days', '2026-12-30', '2027-01-29'],
  ])('%s runs from %s to %s', (window, first, last) => {
    expect(windowDays(window, '2026-12-30')).toEqual([first, last])
  })
})

/** For every operator of every kind: a value that matches, one that does not, and whether an empty cell does. */
const truth: [type: string, operator: string, wanted: Json, matches: Json, differs: Json, empty: boolean][] = [
  ['text', 'is', 'ｆｉｓｈ', 'Fish', 'Fishing', false],
  ['text', 'is_not', 'fish', 'Fishing', 'FISH', true],
  ['text', 'contains', 'さかな', '黒いさかな', '貝', false],
  ['text', 'not_contains', 'fish', 'Bug', 'Goldfish', true],
  ['text', 'starts_with', 'gold', 'Goldfish', 'Old gold', false],
  ['text', 'ends_with', 'FISH', 'Goldfish', 'Fishing', false],
  ['text', 'empty', null, null, 'x', true],
  ['text', 'not_empty', null, 'x', null, false],
  ['number', 'is', 2, 2, 3, false],
  ['number', 'is_not', 2, 3, 2, true],
  ['number', 'gt', 2, 3, 2, false],
  ['number', 'gte', 2, 2, 1, false],
  ['number', 'lt', 2, 1, 2, false],
  ['number', 'lte', 2, 2, 3, false],
  ['number', 'empty', null, null, 0, true],
  ['number', 'not_empty', null, 0, null, false],
  ['select', 'is', 'o1', 'o1', 'o2', false],
  ['select', 'is_not', 'o1', 'o2', 'o1', true],
  ['select', 'any_of', ['o1', 'o2'], 'o2', 'o3', false],
  ['select', 'none_of', ['o1', 'o2'], 'o3', 'o2', true],
  ['select', 'empty', null, null, 'o1', true],
  ['select', 'not_empty', null, 'o1', null, false],
  ['multi_select', 'contains', 'o1', ['o1', 'o2'], ['o2'], false],
  ['multi_select', 'not_contains', 'o1', ['o2'], ['o2', 'o1'], true],
  ['multi_select', 'any_of', ['o1', 'o3'], ['o3'], ['o2'], false],
  ['multi_select', 'none_of', ['o1', 'o3'], ['o2'], ['o2', 'o3'], true],
  ['multi_select', 'all_of', ['o1', 'o3'], ['o3', 'o2', 'o1'], ['o1'], false],
  ['multi_select', 'empty', null, null, ['o1'], true],
  ['multi_select', 'not_empty', null, ['o1'], null, false],
  ['checkbox', 'is', true, true, null, false],
  ['checkbox', 'is', false, null, true, true],
  ['date', 'is', '2026-12-30', { start: '2026-12-29', end: '2026-12-31' }, { start: '2026-12-29' }, false],
  ['date', 'before', '2026-12-30', { start: '2026-12-29' }, { start: '2026-12-30' }, false],
  ['date', 'after', '2026-12-30', { start: '2026-12-31' }, { start: '2026-12-30' }, false],
  ['date', 'on_or_before', '2026-12-30', { start: '2026-12-30' }, { start: '2026-12-31' }, false],
  ['date', 'on_or_after', '2026-12-30', { start: '2026-12-30' }, { start: '2026-12-29' }, false],
  ['date', 'between', ['2026-12-31', '2026-12-29'], { start: '2026-12-29T20:00', timeZone: 'America/New_York' }, { start: '2027-01-01' }, false],
  ['date', 'within', 'today', { start: '2026-12-30' }, { start: '2026-12-29' }, false],
  ['date', 'empty', null, null, { start: '2026-12-29' }, true],
  ['date', 'not_empty', null, { start: '2026-12-29' }, null, false],
]

const holds = (type: string, operator: string, wanted: Json, value: Json): boolean => {
  const parsed = parseFilter({ property: type, operator, value: wanted }, properties)
  if (!parsed.ok) throw new Error(parsed.error.message)
  return compileFilter(parsed.value, properties, context)(row(value === null ? {} : { [type]: value }))
}

describe('filters', () => {
  test.each(truth)('%s %s %j', (type, operator, wanted, matches, differs, empty) => {
    expect(holds(type, operator, wanted, matches)).toBe(true)
    expect(holds(type, operator, wanted, differs)).toBe(false)
    expect(holds(type, operator, wanted, null)).toBe(empty)
  })

  test('the table above has every operator, and every type has a kind', () => {
    const covered = new Set(truth.map(([type, operator]) => `${kindOf(type)} ${operator}`))
    for (const [kind, operators] of Object.entries(OPERATORS)) for (const operator of operators) expect(covered).toContain(`${kind} ${operator}`)
    // A computed property is compared as what it comes to, and a button holds nothing.
    for (const type of PROPERTY_TYPES.filter((type) => !isComputedType(type) && !isActionType(type))) expect(kindOf(type)).toBeDefined()
  })

  test('types of one kind behave alike', () => {
    for (const type of ['url', 'email', 'phone', 'long_text']) expect(holds(type, 'contains', 'a', 'cat')).toBe(true)
    for (const type of ['person', 'file', 'page']) expect(holds(type, 'contains', 'x1', ['x1'])).toBe(true)
    expect(holds('status', 'is', 'o1', 'o1')).toBe(true)
    expect(holds('person', 'contains', 'me', ['u1'])).toBe(true)
  })

  test('what follows from the row can be filtered too', () => {
    const matches = (filter: Filter, more: Partial<BaseRow>): boolean => compileFilter(filter, properties, context)(row({}, more))
    expect(matches({ property: 'title', operator: 'contains', value: 'row' }, {})).toBe(true)
    expect(matches({ property: 'created_at', operator: 'within', value: 'today' }, { createdAt: Date.parse('2026-12-29T15:00:00Z') })).toBe(true)
    expect(matches({ property: 'created_at', operator: 'within', value: 'today' }, { createdAt: Date.parse('2026-12-29T14:59:00Z') })).toBe(false)
    expect(matches({ property: 'updated_by', operator: 'contains', value: 'me' }, { updatedBy: 'u1' })).toBe(true)
  })

  test('groups combine', () => {
    const filter = parseFilter({
      and: [
        { property: 'number', operator: 'gt', value: 1 },
        { or: [{ property: 'select', operator: 'is', value: 'o1' }, { property: 'text', operator: 'empty' }] },
      ],
    }, properties)
    if (!filter.ok) throw new Error(filter.error.message)
    const matches = compileFilter(filter.value, properties, context)
    expect(matches(row({ number: 2, select: 'o1', text: 'x' }))).toBe(true)
    expect(matches(row({ number: 2 }))).toBe(true)
    expect(matches(row({ number: 2, text: 'x' }))).toBe(false)
    expect(matches(row({ number: 1, select: 'o1' }))).toBe(false)
  })

  test('a malformed or oversized filter is refused', () => {
    const nested = (depth: number): Json => depth === 0 ? { property: 'number', operator: 'is', value: 1 } : { and: [nested(depth - 1)] }
    const refused: Json[] = [
      'x', 5, [], {}, { and: 'x' }, { and: [null] },
      { property: 'gone', operator: 'is', value: 'x' },
      { property: 'text', operator: 'gt', value: 'x' },
      { property: 'text', operator: 'constructor', value: 'x' },
      { property: 'text', operator: 'contains', value: 'x'.repeat(2_001) },
      { property: 'text', operator: 'contains', value: { $ne: 1 } },
      { property: 'number', operator: 'gt', value: '1; DROP TABLE pages' },
      { property: 'date', operator: 'is', value: '2026-13-01' },
      { property: 'date', operator: 'between', value: ['2026-12-01'] },
      { property: 'date', operator: 'within', value: 'someday' },
      { property: 'select', operator: 'any_of', value: [] },
      nested(5),
      { or: Array.from({ length: 51 }, () => ({ property: 'number', operator: 'is', value: 1 })) },
    ]
    for (const filter of refused) expect(parseFilter(filter, properties).ok).toBe(false)
    expect(parseFilter(nested(4), properties).ok).toBe(true)
  })
})

describe('sorting', () => {
  const order = (sorts: unknown, rows: readonly BaseRow[]): string[] => {
    const parsed = parseSorts(sorts, properties)
    if (!parsed.ok) throw new Error(parsed.error.message)
    const keyOf = compileSortKey(parsed.value, properties, context)
    const compare = comparePlaces(parsed.value)
    return rows.map(({ id, position, ...rest }) => ({ id, position, key: keyOf({ id, position, ...rest }) })).toSorted(compare).map(({ id }) => id)
  }
  const make = (id: string, values: Record<string, Json>, position = id): BaseRow => row(values, { id, position })

  test('rows without a value come last in both directions', () => {
    const rows = [make('a', {}), make('b', { number: 2 }), make('c', { number: 10 })]
    expect(order([{ property: 'number' }], rows)).toEqual(['b', 'c', 'a'])
    expect(order([{ property: 'number', direction: 'desc' }], rows)).toEqual(['c', 'b', 'a'])
  })

  test('options sort in their own order, text with numbers by size, and people by name', () => {
    expect(order([{ property: 'select' }], [make('a', { select: 'o3' }), make('b', { select: 'o1' }), make('c', { select: 'o2' })])).toEqual(['b', 'c', 'a'])
    expect(order([{ property: 'text' }], [make('a', { text: 'Item 10' }), make('b', { text: 'item 9' }), make('c', { text: 'あいう' })])).toEqual(['b', 'a', 'c'])
  })

  test('later keys and then the position decide between equal rows', () => {
    const rows = [make('a', { number: 1, checkbox: true }, '3'), make('b', { number: 1 }, '2'), make('c', { number: 1 }, '1')]
    expect(order([{ property: 'number' }, { property: 'checkbox', direction: 'desc' }], rows)).toEqual(['a', 'c', 'b'])
  })

  test('at most ten keys, each of a known property', () => {
    expect(parseSorts(Array.from({ length: 11 }, () => ({ property: 'text' })), properties).ok).toBe(false)
    expect(parseSorts([{ property: 'gone' }], properties).ok).toBe(false)
  })
})

describe('totals and groups', () => {
  const rows = [
    row({ number: 0.1, text: 'A', checkbox: true, multi_select: ['o1', 'o2'], date: { start: '2026-12-01', end: '2026-12-05' } }),
    row({ number: 0.2, text: 'a', multi_select: ['o1'], date: { start: '2026-12-03' } }),
    row({ number: 3 }),
    row({}),
  ]
  test.each<[string, (typeof AGGREGATES)[number], number | string | null]>([
    ['title', 'count', 4],
    ['number', 'count_values', 3],
    ['multi_select', 'count_values', 3],
    ['text', 'count_unique', 1],
    ['multi_select', 'count_unique', 2],
    ['number', 'count_empty', 1],
    ['number', 'percent_empty', 0.25],
    ['number', 'percent_not_empty', 0.75],
    ['number', 'sum', 3.3],
    ['number', 'average', 1.1],
    ['number', 'median', 0.2],
    ['number', 'min', 0.1],
    ['number', 'max', 3],
    ['number', 'range', 2.9],
    ['date', 'earliest', '2026-12-01'],
    ['date', 'latest', '2026-12-05'],
    ['checkbox', 'checked', 1],
    ['checkbox', 'unchecked', 3],
    ['checkbox', 'percent_checked', 0.25],
  ])('%s %s is %j', (id, name, expected) => {
    const parsed = parseAggregates([{ property: id, function: name }], properties)
    if (!parsed.ok) throw new Error(parsed.error.message)
    const result = aggregate(parsed.value[0]!, rows, properties, context)
    if (typeof expected === 'number') expect(result).toBeCloseTo(expected, 10)
    else expect(result).toBe(expected)
  })

  test('there is no total without values, and none that makes no sense', () => {
    expect(aggregate({ property: 'number', function: 'sum' }, [], properties, context)).toBeNull()
    expect(aggregate({ property: 'number', function: 'percent_empty' }, [], properties, context)).toBeNull()
    expect(parseAggregates([{ property: 'text', function: 'sum' }], properties).ok).toBe(false)
  })

  test('a row can be in several groups', () => {
    const keys = (type: string, value: Json): (string | null)[] => groupKeysOf(row(value === null ? {} : { [type]: value }), property(type), context)
    expect(keys('multi_select', ['o1', 'o2'])).toEqual(['o1', 'o2'])
    expect(keys('select', null)).toEqual([null])
    expect(keys('checkbox', null)).toEqual(['false'])
    expect(keys('date', { start: '2026-12-29T20:00', timeZone: 'America/New_York' })).toEqual(['2026-12-30'])
  })
})

describe('changing a type', () => {
  let ids = 0
  const convert = (from: BaseProperty, type: string, ...values: Json[]) => {
    const plan = planConversion(from, { type }, values.map((value, index) => ({ rowId: `r${index}`, value })), () => `new${ids += 1}`)
    if (!plan.ok) throw new Error(plan.error.message)
    return { values: plan.value.values.map(({ value }) => value), failures: plan.value.failures, config: plan.value.config }
  }

  test('says which cells cannot follow', () => {
    expect(convert(property('text'), 'number', '１,２00', '¥300', 'many')).toMatchObject({
      values: [1200, 300], failures: [{ rowId: 'r2', text: 'many' }],
    })
    expect(convert(property('text'), 'date', '2026/1/5', '2026年12月29日', 'soon')).toMatchObject({
      values: [{ start: '2026-01-05' }, { start: '2026-12-29' }], failures: [{ rowId: 'r2', text: 'soon' }],
    })
    expect(convert(property('text'), 'url', 'https://example.com', 'example')).toMatchObject({ values: ['https://example.com'], failures: [{ text: 'example' }] })
  })

  test('a cell that the new type cannot hold in full is listed, not cut down', () => {
    expect(convert(property('text'), 'checkbox', 'yes', 'no', 'maybe')).toMatchObject({ values: [true], failures: [{ rowId: 'r2', text: 'maybe' }] })
    expect(convert(property('number'), 'checkbox', 1, 0, 5)).toMatchObject({ values: [true], failures: [{ rowId: 'r2', text: '5' }] })
    expect(convert(property('text'), 'date', '2026-03-01 and later', '2026-03-01/2026-03-04')).toMatchObject({
      values: [{ start: '2026-03-01', end: '2026-03-04' }], failures: [{ rowId: 'r0' }],
    })
    expect(convert(property('text'), 'number', '1 2', '3,5', '¥1,200', '50%')).toMatchObject({ values: [1200, 50], failures: [{ text: '1 2' }, { text: '3,5' }] })
    for (const type of ['person', 'page', 'file']) expect(convert(property('text'), type, 'tanaka')).toMatchObject({ values: [], failures: [{ text: 'tanaka' }] })
    const found = planConversion(property('text'), { type: 'person' }, [{ rowId: 'a', value: 'Ana, Ben' }, { rowId: 'b', value: 'Ana, Nobody' }], () => 'x', {}, {
      person: (name) => ({ Ana: 'u1', Ben: 'u2' } as Record<string, string>)[name],
    })
    expect(found).toMatchObject({ ok: true, value: { values: [{ rowId: 'a', value: ['u1', 'u2'] }], failures: [{ rowId: 'b' }] } })
    const unnamed = planConversion(property('person'), { type: 'text' }, [{ rowId: 'a', value: ['gone'] }], () => 'x', { person: () => undefined })
    expect(unnamed).toMatchObject({ ok: true, value: { values: [], failures: [{ rowId: 'a' }] } })
  })

  test('texts become options, and options keep their identity', () => {
    const toSelect = convert(property('text'), 'select', 'Red', 'Blue', 'Red')
    expect(toSelect.values[0]).toBe(toSelect.values[2]!)
    expect(toSelect.config.options!.map(({ name }) => name)).toEqual(['Red', 'Blue'])
    expect(convert(property('select'), 'multi_select', 'o2')).toMatchObject({ values: [['o2']], failures: [] })
    expect(convert(property('multi_select'), 'select', ['o1'], ['o1', 'o2'])).toMatchObject({ values: ['o1'], failures: [{ rowId: 'r1', text: 'Fish, Bug' }] })
    expect(convert(property('select'), 'text', 'o2')).toMatchObject({ values: ['Bug'] })
  })

  test('any value can become text, and an unknown type cannot be changed', () => {
    for (const [type, value] of [['number', 5], ['date', { start: '2026-12-29' }], ['checkbox', true], ['person', ['u1']]] as const) {
      expect(convert(property(type), 'text', value as Json).failures).toEqual([])
    }
    expect(planConversion(property('hologram'), { type: 'text' }, [], () => 'x').ok).toBe(false)
    expect(planConversion(property('text'), { type: 'created_at' }, [], () => 'x').ok).toBe(false)
    expect(valueText(property('hologram'), { deep: [1] })).toBe('{"deep":[1]}')
  })
})

describe('the settings of a view', () => {
  const list: BaseProperty[] = [
    { id: 'n', name: 'N', type: 'number', config: {} },
    { id: 's', name: 'S', type: 'select', config: { options: [{ id: 'a', name: 'A', color: 'gray' }] } },
    { id: 't', name: 'T', type: 'text', config: {} },
  ]
  const full = {
    filter: { and: [{ property: 'n', operator: 'gt', value: 1 }, { or: [{ property: 's', operator: 'any_of', value: ['a'] }] }] },
    sorts: [{ property: 'n', direction: 'desc' }, { property: 'title', direction: 'asc' }],
    groupBy: ['s'],
    aggregates: [{ property: 'n', function: 'sum' }],
    columns: [{ property: 'n', width: 120 }, { property: 's', hidden: true }],
  }

  test('are kept, and empty parts left out', () => {
    expect(parseViewConfig(full, list)).toEqual({ ok: true, value: full } as never)
    expect(parseViewConfig({ filter: null, sorts: [], other: 1 }, list)).toEqual({ ok: true, value: {} })
    expect(parseViewConfig({ columns: [{ property: 'n', width: 5 }, { property: 'n' }, { property: 'title', hidden: true, width: 9_999 }] }, list))
      .toEqual({ ok: true, value: { columns: [{ property: 'n', width: 60 }, { property: 'title', width: 1_000 }] } })
  })

  test('are refused as a whole when a part does not fit', () => {
    for (const wrong of [null, [], { filter: 1 }, { sorts: [{ property: 'x' }] }, { groupBy: ['t'] }, { groupBy: ['s', 's'] }, { aggregates: [{ property: 't', function: 'sum' }] }, { columns: [{ property: 'x' }] }]) {
      expect(parseViewConfig(wrong, list).ok).toBe(false)
    }
  })

  test('lose only what names a deleted property when they are read again', () => {
    expect(readViewConfig(full, list)).toEqual(full as never)
    expect(readViewConfig(full, list.filter(({ id }) => id !== 'n'))).toEqual({
      filter: { and: [{ or: [{ property: 's', operator: 'any_of', value: ['a'] }] }] },
      sorts: [{ property: 'title', direction: 'asc' }], groupBy: ['s'], columns: [{ property: 's', hidden: true }],
    } as never)
    expect(readViewConfig(full, [])).toEqual({ sorts: [{ property: 'title', direction: 'asc' }] } as never)
    expect(readViewConfig('broken', list)).toEqual({})
  })
})

test('new settings of the same type keep what still fits', () => {
  const from: BaseProperty = { id: 'm', name: 'M', type: 'multi_select', config: { options: [{ id: 'a', name: 'A', color: 'gray' }, { id: 'b', name: 'B', color: 'gray' }] } }
  const cells = [{ rowId: '1', value: ['a'] }, { rowId: '2', value: ['a', 'b'] }, { rowId: '3', value: ['b'] }]
  const plan = planConversion(from, { type: 'multi_select', config: { options: [{ id: 'a', name: 'New name' }] } }, cells, () => 'x')
  expect(plan).toMatchObject({ ok: true, value: {
    values: [{ rowId: '1', value: ['a'] }, { rowId: '2', value: ['a'] }],
    failures: [{ rowId: '2', text: 'A, B' }, { rowId: '3', text: 'B' }],
  } })
  const people: BaseProperty = { id: 'p', name: 'P', type: 'person', config: {} }
  expect(planConversion(people, { type: 'person', config: { multiple: false } }, [{ rowId: '1', value: ['u', 'v'] }], () => 'x'))
    .toMatchObject({ ok: true, value: { values: [{ rowId: '1', value: ['u'] }], failures: [{ rowId: '1' }] } })
})
