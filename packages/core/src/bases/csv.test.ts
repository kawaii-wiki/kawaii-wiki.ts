import { describe, expect, test } from 'bun:test'
import {
  type BaseProperty,
  type CsvFormat,
  type CsvLookup,
  type Json,
  PROPERTY_TYPES,
  csvCell,
  csvLoss,
  detectDelimiter,
  formatCsv,
  guessCsvTarget,
  guessCsvType,
  parseCsv,
  readCsvCell,
} from '../index.ts'

const property = (type: string, config: BaseProperty['config'] = {}): BaseProperty => ({ id: type, name: type, type, config })
const options = [{ id: 'o1', name: 'Red', color: 'red' }, { id: 'o2', name: 'Blue, light', color: 'blue' }, { id: 'o3', name: '緑', color: 'green' }] as const
const format: CsvFormat = { dateOrder: 'ymd', decimal: '.', timeZone: 'Asia/Tokyo' }
const people: Record<string, string[]> = { Ada: ['u1'], 'Kim, Lee': ['u2'], Sam: ['u3', 'u4'] }
const pages: Record<string, string[]> = { 'docs/a': ['p1'], 'docs/b': ['p2'] }
const lookup: CsvLookup = { people: (name) => people[name] ?? [], pages: (name) => pages[name] ?? [] }
const names = {
  person: (id: string) => Object.keys(people).find((name) => people[name]!.includes(id)),
  page: (id: string) => Object.keys(pages).find((name) => pages[name]!.includes(id)),
  file: (id: string) => id === 'f1' ? 'plan.pdf' : undefined,
}
const read = (type: BaseProperty, cell: string, change: Partial<CsvFormat> = {}) => {
  const result = readCsvCell(type, cell, { ...format, ...change }, lookup)
  return result.ok ? result.value.value : { needs: result.error }
}

describe('CSV files', () => {
  test('are split at any delimiter and line ending, inside quotes at none', () => {
    const table = parseCsv('\uFEFF"Name";Note; Size \r\n"a;b";"say ""hi""\nthere";1\r\n\r\nshort\nlast;x;', undefined)
    expect(table).toEqual({ ok: true, value: {
      delimiter: ';', header: ['Name', 'Note', 'Size'], rows: [['a;b', 'say "hi"\nthere', '1'], ['short', '', ''], ['last', 'x', '']],
    } })
    expect(detectDelimiter('"a,b,c"\td\te\n1,2,3,4')).toBe('\t')
    expect(detectDelimiter('one column')).toBe(',')
  })

  test('that are empty, unfinished or too large are refused', () => {
    expect(parseCsv('')).toMatchObject({ ok: false })
    expect(parseCsv('\n\n')).toMatchObject({ ok: false })
    expect(parseCsv('a\n"open')).toMatchObject({ ok: false, error: { message: 'A quoted cell of the CSV file has no end' } })
    expect(parseCsv(`a\n${'x\n'.repeat(10_001)}`)).toMatchObject({ ok: false })
    expect(parseCsv(`a\n${'x\n'.repeat(10_000)}`)).toMatchObject({ ok: true })
    expect(parseCsv(','.repeat(300))).toMatchObject({ ok: false })
  })

  test('come back as they were written', () => {
    const records = [['Name', 'Note'], ['a "b"', ' spaces '], ['line\nbreak', 'a,b;c\td'], ['', '日本語']]
    const table = parseCsv(formatCsv(records))
    expect(table.ok && [table.value.header, ...table.value.rows]).toEqual(records)
  })
})

describe('cells', () => {
  const values: readonly [BaseProperty, Json][] = [
    [property('text'), '=SUM(A1:A9)'],
    [property('text'), "'=already"],
    [property('text'), "'quoted'"],
    [property('long_text'), 'one\ntwo'],
    [property('number'), -1234.5],
    [property('number'), 1e-7],
    [property('select', { options }), 'o2'],
    [property('status', { options }), 'o3'],
    [property('multi_select', { options }), ['o2', 'o1']],
    [property('date'), { start: '2026-12-29' }],
    [property('date'), { start: '2026-12-29', end: '2027-01-03' }],
    [property('date'), { start: '2026-12-29T09:30', timeZone: 'America/New_York' }],
    [property('date'), { start: '2026-12-29T09:30', end: '2026-12-29T10:00', timeZone: 'UTC' }],
    [property('person'), ['u2', 'u1']],
    [property('page'), ['p1', 'p2']],
    [property('checkbox'), true],
    [property('url'), 'https://example.com/a,b'],
    [property('email'), 'ada@example.com'],
    [property('phone'), '+81 3-1234-5678'],
  ]

  test.each(values)('%j keeps %j', (type, value) => {
    const file = parseCsv(formatCsv([['x', 'y'], [csvCell(type, value, names), '']]))
    expect(file.ok && read(type, file.value.rows[0]![0]!)).toEqual(value)
  })

  test('every type is either kept, or its loss is announced', () => {
    const kept = new Set(values.map(([{ type }]) => type))
    for (const type of PROPERTY_TYPES) expect({ type, known: kept.has(type) || csvLoss(type) !== null }).toEqual({ type, known: true })
    expect(csvLoss('from-the-future')).toBe('not-read')
  })

  test('nothing that a spreadsheet would run leaves the wiki', () => {
    for (const text of ['=1+1', '+1', '-1', '@x', '\tx']) expect(csvCell(property('text'), text, names)).toBe(`'${text}`)
    expect(csvCell(property('number'), -1, names)).toBe('-1')
  })

  test('what the reader may not see is left out', () => {
    expect(csvCell(property('page'), ['p1', 'hidden'], names)).toBe('docs/a')
    expect(csvCell(property('file'), ['f1', 'hidden'], names)).toBe('plan.pdf')
  })

  test('numbers are read as people write them', () => {
    const number = property('number')
    for (const [text, value] of [['1,234.5', 1234.5], ['¥1,200', 1200], ['12%', 12], ['１２３', 123], ['(5)', -5], ['1e3', 1000], ['.5', 0.5]] as const) expect(read(number, text)).toBe(value)
    expect(read(number, '1.234,5', { decimal: ',' })).toBe(1234.5)
    expect(read(number, '3,5', { decimal: ',' })).toBe(3.5)
    // Not 35: a decimal comma where a point is expected is a mistake, not a separator of thousands.
    for (const text of ['3,5', '1,23,456', 'abc', '1 or 2', '--1']) expect(read(number, text)).toEqual({ needs: 'a number' })
  })

  test('dates are read in the chosen order, and times in the chosen time zone', () => {
    const date = property('date')
    expect(read(date, '2026/1/5')).toEqual({ start: '2026-01-05' })
    expect(read(date, '2026年1月5日')).toEqual({ start: '2026-01-05' })
    expect(read(date, '03/04/2026', { dateOrder: 'dmy' })).toEqual({ start: '2026-04-03' })
    expect(read(date, '03/04/2026', { dateOrder: 'mdy' })).toEqual({ start: '2026-03-04' })
    expect(read(date, '4/3/2026 1:05 PM', { dateOrder: 'mdy' })).toEqual({ start: '2026-04-03T13:05', timeZone: 'Asia/Tokyo' })
    expect(read(date, '2026-12-29 09:30')).toEqual({ start: '2026-12-29T09:30', timeZone: 'Asia/Tokyo' })
    expect(read(date, '2026-12-29T23:30:00Z')).toEqual({ start: '2026-12-30T08:30', timeZone: 'Asia/Tokyo' })
    expect(read(date, '2026-07-01T00:15:00.000+02:00', { timeZone: 'Europe/Berlin' })).toEqual({ start: '2026-07-01T00:15', timeZone: 'Europe/Berlin' })
    // The day on which the clocks change.
    expect(read(date, '2026-03-29T10:00:00Z', { timeZone: 'Europe/Berlin' })).toEqual({ start: '2026-03-29T12:00', timeZone: 'Europe/Berlin' })
    expect(read(date, '2026-12-01 → 2026-12-03')).toEqual({ start: '2026-12-01', end: '2026-12-03' })
    for (const text of ['2026-02-30', '13/13/2026', 'tomorrow', '26-01-05', '2026-12-29 25:00']) expect(read(date, text)).toHaveProperty('needs')
    expect(read(date, '2026-12-05 to 2026-12-01')).toEqual({ needs: 'an end that is not before the start' })
  })

  test('unknown options are reported, unknown and ambiguous people are not guessed', () => {
    expect(readCsvCell(property('multi_select', { options }), 'Red, New, 緑', format, lookup)).toEqual({ ok: true, value: { value: ['o1', 'o3'], newOptions: ['New'] } })
    expect(readCsvCell(property('select', { options }), 'New, too', format, lookup)).toEqual({ ok: true, value: { value: null, newOptions: ['New, too'] } })
    for (const text of ['Nobody', 'Sam', 'Ada, Nobody']) expect(read(property('person'), text)).toHaveProperty('needs')
    expect(read(property('person', { multiple: false }), 'Ada, Kim, Lee')).toEqual({ needs: 'a single entry' })
    expect(read(property('checkbox'), 'maybe')).toEqual({ needs: 'yes or no' })
    expect(read(property('checkbox'), 'いいえ')).toBeNull()
    expect(read(property('url'), 'javascript:alert(1)')).toHaveProperty('needs')
  })
})

test('columns are matched by name, and new ones get a type that fits all their cells', () => {
  const properties = [property('text'), { ...property('number'), name: 'Ｐrice ' }, { ...property('file'), name: 'Files' }]
  expect(guessCsvTarget('price', properties)).toBe('number')
  expect(guessCsvTarget('files', properties)).toBeNull()
  const type = (...cells: string[]) => guessCsvType(cells, format)
  expect(type('1', '', '2.5')).toBe('number')
  expect(type('yes', 'no')).toBe('checkbox')
  expect(type('2026-01-01', '2026/02/01')).toBe('date')
  expect(type('https://example.com')).toBe('url')
  expect(type('a@example.com')).toBe('email')
  expect(type('red', 'blue', 'red', 'blue')).toBe('select')
  expect(type('one', 'two')).toBe('text')
  expect(type('one\ntwo')).toBe('long_text')
  expect(type('', '')).toBe('text')
})
