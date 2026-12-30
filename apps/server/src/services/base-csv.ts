/** Rows of a Base to and from CSV. The meaning of a cell is decided in `@kawaii-wiki/core`. */
import {
  type AppError,
  type BaseProperty,
  type CsvFormat,
  type CsvLookup,
  type CsvNames,
  type Json,
  type Result,
  CSV_LIMITS,
  DATE_ORDERS,
  TITLE_PROPERTY,
  csvCell,
  csvTitle,
  defaultConfig,
  err,
  formatCsv,
  isActionType,
  isEditableType,
  isTimeZone,
  ok,
  readCsvCell,
  valueOf,
  validationError,
} from '@kawaii-wiki/core'
import type { PageRecord } from '../repositories/pages.ts'
import type { QueriedRow } from './base-query.ts'

/** Problems of one import that are listed. All of them are counted. */
const LISTED_PROBLEMS = 200

export interface CsvImportInput {
  /** What each column is: `title`, `content`, the id of a property, or `null` for nothing. In a dry run also a property that is still to be made. */
  readonly columns: readonly (string | { readonly name: string; readonly type: string } | null)[]
  readonly rows: readonly (readonly string[])[]
  readonly format?: { readonly dateOrder?: string; readonly decimal?: string; readonly timeZone?: string }
  /** The place of the first of these rows in the file, for messages. */
  readonly firstRow?: number
  /** Names the import in the audit log, when it takes several requests. */
  readonly importId?: string
  readonly dryRun?: boolean
}

export interface CsvProblem {
  readonly row: number
  /** `null` when it is about the whole row. */
  readonly column: number | null
  readonly text: string
  readonly message: string
}

export interface CsvImportResult {
  /** Rows that were created or, in a dry run, would be. */
  readonly created: number
  /** Rows that are left out. A cell with a problem is left empty, and its row is created. */
  readonly skipped: number
  readonly problems: readonly CsvProblem[]
  readonly problemCount: number
  /** For each column, options that its property does not have yet. */
  readonly newOptions: readonly (readonly string[])[]
}

export interface CsvExport {
  readonly name: string
  readonly csv: string
  readonly rows: number
}

type ImportTarget = 'title' | 'content' | BaseProperty | null

export interface NewCsvRow {
  readonly title: string
  readonly content?: string
  readonly values: Readonly<Record<string, Json>>
}

const parseFormat = (input: CsvImportInput['format'] = {}, timeZone: string): Result<CsvFormat, AppError> => {
  const dateOrder = DATE_ORDERS.find((order) => order === (input.dateOrder ?? 'ymd'))
  const decimal = (['.', ','] as const).find((mark) => mark === (input.decimal ?? '.'))
  const zone = input.timeZone ?? timeZone
  if (!dateOrder || !decimal) return err(validationError('The format of the CSV file is not known', 'format'))
  if (!isTimeZone(zone)) return err(validationError('The time zone is not known', 'timeZone'))
  return ok({ dateOrder, decimal, timeZone: zone })
}

const parseTargets = (columns: CsvImportInput['columns'], properties: readonly BaseProperty[], dryRun: boolean): Result<ImportTarget[], AppError> => {
  const targets: ImportTarget[] = []
  for (const column of columns) {
    if (column === null || column === 'title' || column === 'content') {
      targets.push(column)
    } else if (typeof column === 'string') {
      const property = properties.find(({ id }) => id === column)
      if (!property) return err(validationError('A column belongs to a property that does not exist', 'columns'))
      if (!isEditableType(property.type) || property.type === 'file') return err(validationError(`"${property.name}" cannot be read from a file`, 'columns'))
      targets.push(property)
    } else {
      if (!dryRun) return err(validationError('Create the new properties before you import the rows', 'columns'))
      if (!isEditableType(column.type) || column.type === 'file') return err(validationError('This type of property is not known', 'type'))
      const config = defaultConfig(column.type, () => '')
      targets.push({ id: `new-${targets.length}`, name: column.name, type: column.type, config: { ...config, ...(config.options ? { options: [] } : {}) } })
    }
  }
  const used = targets.flatMap((target) => target === null ? [] : [typeof target === 'string' ? target : target.id])
  if (new Set(used).size !== used.length) return err(validationError('Two columns belong to the same property', 'columns'))
  if (!used.includes('title')) return err(validationError('Choose the column with the titles of the rows', 'columns'))
  return ok(targets)
}

export interface ImportLookup extends CsvLookup {
  /** Turns what the lookup found into the value that is stored. */
  readonly settle: (property: BaseProperty, value: Json) => Promise<Json>
}

export interface BaseCsvContext {
  readonly name: string
  readonly properties: readonly BaseProperty[]
  readonly timeZone: string
  /** Whether the properties stay as they are, so that no option can be added for an import. */
  readonly locked?: boolean
}

export const exportBaseCsv = (
  { name, properties }: BaseCsvContext, columns: readonly string[] | undefined, rows: readonly QueriedRow[], names: CsvNames,
): Result<CsvExport, AppError> => {
  // A button holds nothing that a file could say.
  const values = properties.filter(({ type }) => !isActionType(type))
  const chosen = columns === undefined
    ? [TITLE_PROPERTY, ...values]
    : [...new Set(['title', ...columns])].filter((id) => !properties.some((property) => property.id === id && isActionType(property.type)))
      .map((id) => id === 'title' ? TITLE_PROPERTY : values.find((property) => property.id === id))
  if (!chosen.every((property) => property !== undefined)) return err(validationError('A column belongs to a property that does not exist', 'columns'))
  return ok({
    name,
    rows: rows.length,
    csv: formatCsv([
      chosen.map((property) => csvTitle(property.name)),
      ...rows.map(({ row }) => chosen.map((property) => property.id === 'title' ? csvTitle(row.title) : csvCell(property, valueOf(row, property), names))),
    ]),
  })
}

/** Reads the rows of a file and hands each one that has a title to `create`. */
export const importBaseCsv = async (
  { properties, timeZone, locked = false }: BaseCsvContext,
  input: CsvImportInput,
  lookup: (types: ReadonlySet<string>) => Promise<ImportLookup>,
  create: (row: NewCsvRow) => Promise<Result<PageRecord, AppError>>,
): Promise<Result<CsvImportResult & { readonly pages: readonly PageRecord[] }, AppError>> => {
  const dryRun = input.dryRun === true
  if (input.rows.length > (dryRun ? CSV_LIMITS.rows : CSV_LIMITS.batch)) return err(validationError('Too many rows for one request', 'rows'))
  if (input.columns.length > CSV_LIMITS.columns) return err(validationError('The CSV file has too many columns', 'columns'))
  const format = parseFormat(input.format, timeZone)
  if (!format.ok) return format
  const parsed = parseTargets(input.columns, properties, dryRun)
  if (!parsed.ok) return parsed
  const targets = parsed.value
  const names = await lookup(new Set(targets.flatMap((target) => target && typeof target === 'object' ? [target.type] : [])))

  const problems: CsvProblem[] = []
  let problemCount = 0
  const complain = (problem: CsvProblem): void => {
    problemCount += 1
    if (problems.length < LISTED_PROBLEMS) problems.push({ ...problem, text: problem.text.slice(0, 200) })
  }
  const newOptions = targets.map(() => new Set<string>())
  const pages: PageRecord[] = []
  let created = 0
  const firstRow = input.firstRow ?? 1
  for (const [index, cells] of input.rows.entries()) {
    const row = firstRow + index
    // A dry run reads a whole file at once. Others get their turn in between.
    if (index % 500 === 499) await Bun.sleep(0)
    let title = ''
    let content: string | undefined
    const values: Record<string, Json> = {}
    for (const [column, target] of targets.entries()) {
      const cell = cells[column] ?? ''
      if (target === null) continue
      if (target === 'title') title = cell.replace(/\s+/g, ' ').trim().replace(/^'(?=[=+\-@])/, '')
      else if (target === 'content') content = cell
      else {
        const reading = readCsvCell(target, cell, format.value, names)
        if (!reading.ok) {
          complain({ row, column, text: cell, message: `"${target.name}" needs ${reading.error}` })
          continue
        }
        if (!locked) for (const name of reading.value.newOptions) newOptions[column]!.add(name)
        // Options are added before the rows are created, so one that is missing now was removed in the meantime.
        // A locked Base gets none, which the check says already.
        if ((!dryRun || locked) && reading.value.newOptions.length) complain({ row, column, text: cell, message: `"${target.name}" needs ${target.type === 'multi_select' ? 'some' : 'one'} of its options` })
        values[target.id] = dryRun ? reading.value.value : await names.settle(target, reading.value.value)
      }
    }
    if (!title) {
      complain({ row, column: targets.indexOf('title'), text: '', message: 'The row has no title' })
      continue
    }
    if (!dryRun) {
      const page = await create({ title, values, ...(content ? { content } : {}) })
      if (!page.ok) {
        complain({ row, column: null, text: title, message: page.error.message })
        continue
      }
      pages.push(page.value)
    }
    created += 1
  }
  return ok({ created, skipped: input.rows.length - created, problems, problemCount, newOptions: newOptions.map((options) => [...options]), pages })
}
