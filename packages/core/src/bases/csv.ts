/** Rows of a Base as CSV: what a cell says in a file, and what a cell of a file means here. */
import { type AppError, validationError } from '../errors.ts'
import { err, ok, type Result } from '../result.ts'
import { dayOf, instantOf, isDateTime, isDay, isTimeZone } from './dates.ts'
import { type BaseProperty, type DateValue, type Json, isEditableType } from './model.ts'
import { type Expectation, VALUE_LIMITS, expectationFor, optionsOf, parseValue, valueText } from './values.ts'

export const CSV_LIMITS = {
  characters: 20_000_000,
  columns: 250,
  rows: 10_000,
  /** Rows that are created with one request. */
  batch: 100,
} as const

export const CSV_DELIMITERS = [',', ';', '\t'] as const
export type CsvDelimiter = (typeof CSV_DELIMITERS)[number]

export interface CsvTable {
  readonly delimiter: CsvDelimiter
  readonly header: readonly string[]
  readonly rows: readonly (readonly string[])[]
}

const BYTE_ORDER_MARK = '\uFEFF'

/** The delimiter that is used most in the first line, outside of quotes. */
export const detectDelimiter = (text: string): CsvDelimiter => {
  const counts = new Map<string, number>()
  let quoted = false
  for (const character of text) {
    if (character === '"') quoted = !quoted
    else if (quoted) continue
    else if (character === '\n' || character === '\r') break
    else counts.set(character, (counts.get(character) ?? 0) + 1)
  }
  return CSV_DELIMITERS.reduce((best, item) => (counts.get(item) ?? 0) > (counts.get(best) ?? 0) ? item : best)
}

/** Splits CSV as RFC 4180 describes it, with any line ending. Empty lines are left out, and short lines are filled up. */
export const parseCsv = (input: string, chosen?: CsvDelimiter): Result<CsvTable, AppError> => {
  if (input.length > CSV_LIMITS.characters) return err(validationError('The CSV file is too large; split it and import the parts', 'csv'))
  const text = input.startsWith(BYTE_ORDER_MARK) ? input.slice(1) : input
  const delimiter = chosen ?? detectDelimiter(text)
  const records: string[][] = []
  let record: string[] = []
  let at = 0
  const endRecord = (): void => {
    if (record.length > 1 || record[0] !== '') records.push(record)
    record = []
  }
  while (at < text.length) {
    let cell = ''
    if (text[at] === '"') {
      for (at += 1; ;) {
        const end = text.indexOf('"', at)
        if (end < 0) return err(validationError('A quoted cell of the CSV file has no end', 'csv'))
        cell += text.slice(at, end)
        at = end + 1
        if (text[at] !== '"') break
        cell += '"'
        at += 1
      }
    }
    const start = at
    while (at < text.length && text[at] !== delimiter && text[at] !== '\n' && text[at] !== '\r') at += 1
    record.push(cell + text.slice(start, at))
    if (record.length > CSV_LIMITS.columns) return err(validationError('The CSV file has too many columns', 'csv'))
    if (text[at] === delimiter) {
      at += 1
      if (at < text.length) continue
      record.push('')
    } else if (text[at] === '\r' && text[at + 1] === '\n') {
      at += 2
    } else {
      at += 1
    }
    endRecord()
    if (records.length > CSV_LIMITS.rows + 1) return err(validationError('The CSV file has more than 10,000 rows; split it and import the parts', 'csv'))
  }
  const [header, ...rows] = records
  if (!header) return err(validationError('The CSV file is empty', 'csv'))
  const width = Math.max(...records.map(({ length }) => length))
  const fill = (cells: readonly string[]): string[] => Array.from({ length: width }, (_, index) => cells[index] ?? '')
  return ok({ delimiter, header: fill(header).map((name) => name.trim()), rows: rows.map(fill) })
}

/** With the mark at the start, spreadsheet programs read the file as UTF-8. */
export const formatCsv = (records: readonly (readonly string[])[]): string =>
  BYTE_ORDER_MARK + records.map((cells) => cells.map((cell) => /[",;\t\r\n]|^\s|\s$/.test(cell) ? `"${cell.replaceAll('"', '""')}"` : cell).join(',')).join('\r\n') + '\r\n'

/** Spreadsheet programs run a cell that begins like this as a formula. An apostrophe in front keeps it text. */
const LIKE_FORMULA = /^'*[=+\-@\t\r]/
const protect = (text: string): string => LIKE_FORMULA.test(text) ? `'${text}` : text
const unprotect = (text: string): string => text.startsWith("'") && LIKE_FORMULA.test(text) ? text.slice(1) : text

/** What a file cannot carry, so that reading it again gives less than there was. */
export const csvLoss = (type: string): 'name-only' | 'not-read' | null =>
  type === 'person' ? 'name-only' : type === 'file' || !isEditableType(type) ? 'not-read' : null

/** What ids stand for in a file. Whatever the reader may not see is left out. */
export interface CsvNames {
  readonly person: (id: string) => string | undefined
  readonly file: (id: string) => string | undefined
  /** Pages are named by their path, which tells them apart. */
  readonly page: (id: string) => string | undefined
}

export const csvTitle = protect

export const csvCell = (property: BaseProperty, value: Json | undefined, names: CsvNames): string => {
  if (value === null || value === undefined) return ''
  const find = property.type === 'file' || property.type === 'page' ? names[property.type]
    : property.type === 'relation' ? names.page
      : ['person', 'created_by', 'updated_by'].includes(property.type) ? names.person : null
  if (find && Array.isArray(value)) return protect((value as readonly string[]).flatMap((id) => find(id) ?? []).join(', '))
  const text = valueText(property, value)
  return property.type === 'number' || typeof value === 'number' ? text : protect(text)
}

export const DATE_ORDERS = ['ymd', 'dmy', 'mdy'] as const
export type DateOrder = (typeof DATE_ORDERS)[number]

export interface CsvFormat {
  /** Which part is which in a day such as 03/04/2026. */
  readonly dateOrder: DateOrder
  readonly decimal: '.' | ','
  /** Of times that do not name one. */
  readonly timeZone: string
}

/** What names in a file stand for here. */
export interface CsvLookup {
  /** Everybody with this name. */
  readonly people: (name: string) => readonly string[]
  /** The pages with this path or, if there is none, with this title. */
  readonly pages: (name: string) => readonly string[]
}

export interface CsvReading {
  readonly value: Json
  /** Names of options that the property does not have yet. They are not in the value. */
  readonly newOptions: readonly string[]
}

const TRUE_WORDS = ['true', 'yes', 'y', '1', 'x', '✓', '✔', '☑', 'checked', 'はい', '済']
const FALSE_WORDS = ['false', 'no', 'n', '0', '-', '☐', 'unchecked', 'いいえ', '未']

const readNumber = (text: string, decimal: '.' | ','): number | null => {
  const plain = text.normalize('NFKC').replace(/[\s'¥$€£%]/g, '').replace(/^\((.*)\)$/, '-$1').replace('−', '-')
  const grouped = decimal === ',' ? /^([+-]?\d{1,3})((?:\.\d{3})+)(,\d+)?$/ : /^([+-]?\d{1,3})((?:,\d{3})+)(\.\d+)?$/
  const digits = grouped.test(plain) ? plain.replaceAll(decimal === ',' ? '.' : ',', '') : plain
  const number = decimal === ',' ? digits.replace(',', '.') : digits
  return /^[+-]?(\d+(\.\d*)?|\.\d+)(e[+-]?\d+)?$/i.test(number) && Number.isFinite(Number(number)) ? Number(number) : null
}

const pad = (part: string): string => part.padStart(2, '0')

/** `2026-12-29`, `2026/12/29`, `2026年12月29日`, `29.12.2026`, each also with a time. */
const readMoment = (input: string, order: DateOrder): string | null => {
  const [, first, second, third, rest] = /^(\d{1,4})\s*[-/.年]\s*(\d{1,2})\s*[-/.月]\s*(\d{1,4})(?:\s*日)?(.*)$/.exec(input.normalize('NFKC').trim()) ?? []
  if (!first || !second || !third) return null
  const [year, month, day] = first.length === 4 ? [first, second, third] : order === 'mdy' ? [third, first, second] : [third, second, first]
  if (year.length !== 4 || day.length > 2) return null
  const date = `${year}-${pad(month)}-${pad(day)}`
  if (!isDay(date)) return null
  if (!rest?.trim()) return date
  const [, hour, minute, half] = /^[T\s]\s*(\d{1,2})[:時](\d{2})(?:分|:\d{2}(?:\.\d+)?)?\s*(am|pm)?$/i.exec(rest) ?? []
  if (!hour || !minute) return null
  const hours = half ? Number(hour) % 12 + (half.toLowerCase() === 'pm' ? 12 : 0) : Number(hour)
  const moment = `${date}T${pad(String(hours))}:${minute}`
  return isDateTime(moment) ? moment : null
}

const wallClock = (instant: number, timeZone: string): string => {
  const day = dayOf(instant, timeZone)
  const minutes = Math.floor((instant - instantOf(day, timeZone)) / 60_000)
  // Not midnight plus the minutes: a day on which the clocks change is shorter or longer.
  for (const shift of [0, -60, 60, -30, 30]) {
    const total = minutes + shift
    const wall = `${day}T${pad(String(Math.floor(total / 60)))}:${pad(String(total % 60))}`
    if (total >= 0 && isDateTime(wall) && instantOf(wall, timeZone) === Math.floor(instant / 60_000) * 60_000) return wall
  }
  return new Date(instant).toISOString().slice(0, 16)
}

const readDate = (text: string, { dateOrder, timeZone }: CsvFormat): DateValue | null => {
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:?\d{2})$/.test(text)) {
    const instant = Date.parse(text)
    return Number.isNaN(instant) ? null : { start: wallClock(instant, timeZone), timeZone }
  }
  // As `dateText` writes it: a range, and the time zone at the end.
  const [, moments, zone] = /^(.*\d)\s+([A-Z][\w+-]*(?:\/[\w+-]+)*)$/.exec(text) ?? []
  const named = zone !== undefined && isTimeZone(zone) ? zone : null
  const body = named ? moments! : text
  const range = /^(\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2})?)\/(\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2})?)$/.exec(body)
    ?? /^(.+?)\s+(?:-|–|—|→|~|〜|to)\s+(.+)$/.exec(body)
  const start = readMoment(range ? range[1]! : body, dateOrder)
  if (start === null) return null
  const end = range ? readMoment(range[2]!, dateOrder) : undefined
  if (end === null) return null
  return { start, ...(end === undefined ? {} : { end }), ...(start.length > 10 ? { timeZone: named ?? timeZone } : {}) }
}

/** Splits a list at its commas, but keeps a name together that itself contains one, if it is known. */
const splitNames = (text: string, isKnown: (name: string) => boolean): string[] => {
  const parts = text.split(/[,\n、]/)
  const separators = [...text.matchAll(/[,\n、]/g)].map(([separator]) => separator)
  const names: string[] = []
  for (let from = 0; from < parts.length;) {
    let to = parts.length
    const joined = (): string => parts.slice(from, to).map((part, index) => index ? separators[from + index - 1]! + part : part).join('').trim()
    while (to > from + 1 && !isKnown(joined())) to -= 1
    names.push(joined())
    from = to
  }
  return [...new Set(names.filter(Boolean))]
}

/** Reads a cell of a file as a value of the property, or says what the property needs instead. */
export const readCsvCell = (property: BaseProperty, cell: string, format: CsvFormat, lookup: CsvLookup): Result<CsvReading, Expectation> => {
  const text = unprotect(cell).trim()
  const checked = (input: unknown, newOptions: readonly string[] = []): Result<CsvReading, Expectation> => {
    const value = parseValue(property, input)
    return value.ok ? ok({ value: value.value, newOptions }) : err(expectationFor(property, value.error))
  }
  if (!text) return ok({ value: null, newOptions: [] })
  switch (property.type) {
    case 'number': {
      const number = readNumber(text, format.decimal)
      return number === null ? err('a number') : checked(number)
    }
    case 'checkbox': {
      const word = text.normalize('NFKC').toLowerCase()
      return TRUE_WORDS.includes(word) ? checked(true) : FALSE_WORDS.includes(word) ? checked(false) : err('yes or no')
    }
    case 'date': {
      const date = readDate(text, format)
      return date === null ? err('a date such as 2026-12-29, or a date and time with a time zone') : checked(date)
    }
    case 'select':
    case 'status':
    case 'multi_select': {
      const options = optionsOf(property)
      const find = (name: string): string | undefined => options.find((option) => option.name === name)?.id
      const names = property.type === 'multi_select' ? splitNames(text, (name) => find(name) !== undefined) : [text]
      if (names.some((name) => name.length > VALUE_LIMITS.optionName)) return err('option names of 1 to 100 characters')
      const known = names.flatMap((name) => find(name) ?? [])
      const newOptions = names.filter((name) => find(name) === undefined)
      return checked(property.type === 'multi_select' ? known : known[0] ?? null, newOptions)
    }
    case 'person':
    case 'page': {
      const find = property.type === 'person' ? lookup.people : lookup.pages
      const found = splitNames(text, (name) => find(name).length > 0).map(find)
      return found.every(({ length }) => length === 1) ? checked(found.flat()) : err(property.type === 'person' ? 'the names of people, each used by one person only' : 'the paths or titles of pages')
    }
    case 'file': return err('files that are chosen in the wiki')
    default: return checked(text)
  }
}

/** The property that a column is most likely about, by its name. */
export const guessCsvTarget = (header: string, properties: readonly BaseProperty[]): string | null => {
  const name = header.normalize('NFKC').trim().toLowerCase()
  return properties.find((property) => property.type !== 'file' && isEditableType(property.type) && property.name.normalize('NFKC').trim().toLowerCase() === name)?.id ?? null
}

/** The type that every value of a new column fits. */
export const guessCsvType = (cells: readonly string[], format: CsvFormat): 'text' | 'long_text' | 'number' | 'checkbox' | 'date' | 'url' | 'email' | 'select' => {
  const filled = cells.map((cell) => cell.trim()).filter(Boolean)
  if (!filled.length) return 'text'
  const nobody: CsvLookup = { people: () => [], pages: () => [] }
  const types = ['number', 'checkbox', 'date', 'url', 'email'] as const
  const fitting = types.find((type) => filled.every((cell) => readCsvCell({ id: type, name: type, type, config: {} }, cell, format, nobody).ok))
  if (fitting) return fitting
  if (filled.some((cell) => cell.length > 200 || cell.includes('\n'))) return 'long_text'
  const different = new Set(filled).size
  return filled.length >= 4 && different <= 20 && different <= filled.length / 2 ? 'select' : 'text'
}
