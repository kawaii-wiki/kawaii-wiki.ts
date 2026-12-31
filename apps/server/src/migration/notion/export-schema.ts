/**
 * The properties of a database as an export tells them. An export gives the
 * names of the properties and what every row shows for them, not what kind each
 * one is. Numbers, checkboxes, days, addresses and relations are recognized
 * from the values. A few short values that repeat become a selection, only where
 * everyone may see every row: its options show what stands on the rows.
 * Everything else is text.
 */
import type { SourceCell, SourceProperty } from '../adapter.ts'
import type { Inline } from '../confluence/ir.ts'
import { referencesIn } from '../references.ts'
import { parseCsv } from './csv.ts'
import { type ExportNode, type ExportPlan, textIn } from './export-files.ts'
import { relationsOf } from './markdown.ts'
import { shownText } from './properties.ts'
import { baseIdOf, MAX_PROPERTIES, nameIn } from './schema.ts'

type ColumnType = 'long_text' | 'number' | 'checkbox' | 'date' | 'url' | 'email' | 'relation' | 'select'

export interface ExportColumn {
  /** As the header of the table and the rows have it. */
  readonly header: string
  readonly key: string
  readonly type: ColumnType
}

export interface ExportSchema {
  readonly columns: readonly ExportColumn[]
  readonly properties: readonly SourceProperty[]
  /** The names in the header of the table, without the title. */
  readonly headers: readonly string[]
  /** The name of the column whose values are the titles of the rows. */
  readonly titleColumn: string
  /** How many rows the table has. */
  readonly rows: number
  /** The table or its header was longer than is read. */
  readonly cut: boolean
  readonly columnsLeftOut: number
}

const MONTHS = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december']
const LONG_DAY = /^([A-Za-z]{3,9}) (\d{1,2}), (\d{4})$/
// Year first: `2026-12-30`, `2026/12/30` and `2026年12月30日`. Other forms with numbers only do not say which is the month.
const YEAR_FIRST = /^(\d{4})(?:-(\d{2})-(\d{2})|\/(\d{1,2})\/(\d{1,2})|年(\d{1,2})月(\d{1,2})日)$/
// Not a number: what has leading zeros, or more digits than a number keeps.
const NUMBER = /^-?(?:0|[1-9]\d{0,2}(?:,\d{3}){1,4}|[1-9]\d{0,14})(?:\.\d{1,10})?$/
const URL_VALUE = /^https?:\/\/\S+$/
const EMAIL = /^[^\s@]+@[^\s@.]+(?:\.[^\s@.]+)+$/
const CHECKED = new Set(['Yes', '☑'])
const UNCHECKED = new Set(['No', '☐'])

const MAX_CHOICES = 20
const MAX_CHOICE_LENGTH = 40

/** The options of a column that holds a few short values again and again, or null. */
const choicesOf = (values: readonly string[]): string[] | null => {
  const found = new Set<string>()
  for (const value of values) {
    // A list of several values is not taken apart: a comma may belong to one.
    if (value.length > MAX_CHOICE_LENGTH || /[,\n]/.test(value)) return null
    found.add(value)
    if (found.size > MAX_CHOICES) return null
  }
  return found.size > 1 && values.length >= 3 * found.size ? [...found] : null
}

const dayOf = (text: string): string | null => {
  const numbers = YEAR_FIRST.exec(text)
  const long = numbers ? null : LONG_DAY.exec(text)
  const month = long ? MONTHS.indexOf(long[1]!.toLowerCase()) + 1 : Number(numbers?.[2] ?? numbers?.[4] ?? numbers?.[6])
  const day = Number(long ? long[2] : numbers?.[3] ?? numbers?.[5] ?? numbers?.[7])
  const year = Number(long ? long[3] : numbers?.[1])
  if (!month || !day || !year) return null
  const date = new Date(Date.UTC(year, month - 1, day))
  return date.getUTCMonth() === month - 1 && date.getUTCDate() === day ? date.toISOString().slice(0, 10) : null
}

/** A day, or a span of days. A time of day says nothing about its time zone here, so it stays text. */
const daysOf = (text: string): { start: string; end?: string } | null => {
  const parts = text.split('→').map((part) => dayOf(part.trim()))
  if (parts.length > 2 || parts.some((part) => part === null)) return null
  return { start: parts[0]!, ...(parts[1] ? { end: parts[1] } : {}) }
}

const FITS: ReadonlyArray<readonly [Exclude<ColumnType, 'long_text' | 'relation' | 'select'>, (value: string) => boolean]> = [
  ['checkbox', (value) => CHECKED.has(value) || UNCHECKED.has(value)],
  ['number', (value) => NUMBER.test(value)],
  ['date', (value) => daysOf(value) !== null],
  ['url', (value) => URL_VALUE.test(value)],
  ['email', (value) => EMAIL.test(value)],
]

/** The database whose rows every value of a column names, when they are all of one. */
const relatedDatabase = (
  plan: ExportPlan, database: ExportNode, values: readonly string[], parents: ReadonlyMap<string, ExportNode>,
): string | null => {
  let target: string | null = null
  for (const value of values) {
    let other = false
    const related = relationsOf(value, {
      link: (href) => {
        const found = plan.resolve(href, database.dir)
        const holder = found?.kind === 'page' ? parents.get(found.id) : undefined
        if (!holder?.csv || (target && holder.id !== target)) other = true
        else target = holder.id
        return null
      },
    })
    if (!related || other) return null
  }
  return target
}

/** `parents` says which database or page each page of the export stands on. */
export const exportSchema = async (
  plan: ExportPlan, database: ExportNode, parents: ReadonlyMap<string, ExportNode>, allPagesOpen: boolean,
): Promise<ExportSchema> => {
  const csv = parseCsv(await textIn(plan.files, database.csv!))
  const headers = csv.header.slice(1)
  const taken = new Set<string>()
  const seen = new Set<string>()
  const columns: ExportColumn[] = []
  const properties: SourceProperty[] = []
  let columnsLeftOut = 0
  for (const [index, header] of headers.entries()) {
    if (!header || seen.has(header)) continue
    seen.add(header)
    if (properties.length >= MAX_PROPERTIES) {
      columnsLeftOut += 1
      continue
    }
    const name = nameIn(header, taken)
    const key = `column:${header.slice(0, 200)}`
    const values = csv.rows.map((row) => (row[index + 1] ?? '').trim()).filter(Boolean)
    const target = values.length ? relatedDatabase(plan, database, values, parents) : null
    const fit = target || !values.length ? undefined : FITS.find(([, fits]) => values.every(fits))?.[0]
    const choices = target || fit || !allPagesOpen ? null : choicesOf(values)
    const type: ColumnType = target ? 'relation' : fit ?? (choices ? 'select' : 'long_text')
    columns.push({ header, key, type })
    properties.push({
      key, name, type,
      // An option is known by its name, so that its value also fits where the column is text.
      ...(choices ? { options: choices.map((choice) => ({ key: choice, name: choice })), optionsFromRows: true } : {}),
      ...(type === 'number' ? { numberFormat: values.some((value) => value.includes(',')) ? 'comma' as const : 'plain' as const } : {}),
      ...(target ? { relation: { base: baseIdOf(target) } } : {}),
    })
  }
  return { columns, properties, headers, titleColumn: csv.header[0] ?? '', rows: csv.rows.length, cut: csv.cut, columnsLeftOut }
}

/** The pages that the links in a value lead to, and the files. */
export const linkedIn = (inlines: readonly Inline[], kind: 'page' | 'asset'): string[] => inlines.flatMap((inline) => {
  if (inline.t === 'link') {
    return [...referencesIn(inline.href).filter((reference) => reference.kind === kind).map((reference) => reference.externalId), ...linkedIn(inline.c, kind)]
  }
  if (inline.t === 'image') return referencesIn(inline.src).filter((reference) => reference.kind === kind).map((reference) => reference.externalId)
  return inline.t === 'mark' ? linkedIn(inline.c, kind) : []
})

/**
 * What a row shows for a column as the value of its cell. Null is an empty
 * cell; a value that is not of the kind of its column is given as it is, for the
 * platform to report; undefined leaves the cell as it is.
 */
export const exportCell = (type: ColumnType, value: readonly Inline[]): SourceCell | null | undefined => {
  const text = shownText(value).trim()
  if (!text) return null
  if (type === 'relation') {
    const pages = linkedIn(value, 'page')
    return pages.length ? pages : undefined
  }
  if (type === 'checkbox') return CHECKED.has(text) ? true : UNCHECKED.has(text) ? null : text
  if (type === 'number') return NUMBER.test(text) ? Number(text.replaceAll(',', '')) : text
  if (type === 'date') return daysOf(text) ?? text
  return text
}
