/** Reads a CSV file in the browser and sends its rows to a Base, a part at a time. */
import {
  type BaseProperty,
  type CsvFormat,
  type CsvTable,
  type EditablePropertyType,
  CSV_LIMITS,
  EDITABLE_PROPERTY_TYPES,
  OPTION_COLORS,
  VALUE_LIMITS,
  guessCsvTarget,
  guessCsvType,
  optionsOf,
} from '@kawaii-wiki/core'
import { Api, ApiClientError, type BaseDetail, type CsvImportAnswer, type CsvProblem } from './api'
import { newId } from './bases'

export const ENCODINGS = ['utf-8', 'shift_jis', 'euc-jp', 'utf-16le', 'windows-1252'] as const
export type Encoding = (typeof ENCODINGS)[number]

/** Files do not say how they are encoded. UTF-8 has rules that other text hardly ever keeps by chance. */
export const detectEncoding = (bytes: Uint8Array): Encoding => {
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return 'utf-16le'
  try {
    new TextDecoder('utf-8', { fatal: true }).decode(bytes)
    return 'utf-8'
  } catch {
    return 'shift_jis'
  }
}
export const decode = (bytes: Uint8Array, encoding: Encoding): string => new TextDecoder(encoding).decode(bytes)

/** What a column becomes: nothing, the title, the text of the page, a property, or a new one of a type. */
export type ColumnTarget = '' | 'title' | 'content' | `property:${string}` | `new:${string}`
export const NEW_TYPES: readonly EditablePropertyType[] = EDITABLE_PROPERTY_TYPES.filter((type) => type !== 'file')

const TITLES = ['title', 'name', 'タイトル', '題名', '名前', '件名']

/** A first guess: columns that are called like a property go there, and the others become new ones. */
export const guessTargets = ({ header, rows }: CsvTable, properties: readonly BaseProperty[], format: CsvFormat): ColumnTarget[] => {
  const called = header.findIndex((name) => TITLES.includes(name.normalize('NFKC').toLowerCase()))
  const title = called >= 0 ? called : header.findIndex((name) => guessCsvTarget(name, properties) === null)
  const used = new Set<string>()
  return header.map((name, column): ColumnTarget => {
    if (column === (title < 0 ? 0 : title)) return 'title'
    const property = guessCsvTarget(name, properties)
    if (property !== null && !used.has(property)) {
      used.add(property)
      return `property:${property}`
    }
    const cells = rows.map((row) => row[column] ?? '')
    return cells.some((cell) => cell.trim()) ? `new:${guessCsvType(cells.slice(0, 1_000), format)}` : ''
  })
}

/** Names for new properties: what the file calls them, without repeating one that is there. */
export const newNames = (header: readonly string[], targets: readonly ColumnTarget[], properties: readonly BaseProperty[], unnamed: (number: number) => string): (string | null)[] => {
  const taken = new Set(properties.map(({ name }) => name))
  return header.map((name, column) => {
    if (!targets[column]?.startsWith('new:')) return null
    const base = (name || unnamed(column + 1)).slice(0, VALUE_LIMITS.propertyName - 5)
    let candidate = base
    for (let number = 2; taken.has(candidate); number += 1) candidate = `${base} ${number}`
    taken.add(candidate)
    return candidate
  })
}

export interface ImportPlan {
  readonly table: CsvTable
  readonly targets: readonly ColumnTarget[]
  readonly names: readonly (string | null)[]
  readonly format: CsvFormat
}

const copy = (rows: CsvTable['rows']): string[][] => rows.map((row) => [...row])

const planned = ({ targets, names }: ImportPlan) => targets.map((target, column) => {
  if (target === '') return null
  if (target === 'title' || target === 'content') return target
  const rest = target.slice(target.indexOf(':') + 1)
  return target.startsWith('new:') ? { name: names[column]!, type: rest } : rest
})

/** What would become of the file. Nothing changes. */
export const checkImport = (base: BaseDetail, plan: ImportPlan): Promise<CsvImportAnswer> =>
  Api.bases.importCsv(base.id, { columns: planned(plan), rows: copy(plan.table.rows), format: plan.format, dryRun: true })

const optionsNamed = (names: readonly string[], type: string, start = 0) => names.map((name, index) => ({
  id: newId(), name, color: OPTION_COLORS[(start + index) % OPTION_COLORS.length]!, ...(type === 'status' ? { group: 'todo' as const } : {}),
}))

/** Makes the properties and options that the rows need. */
const prepare = async (start: BaseDetail, plan: ImportPlan, newOptions: CsvImportAnswer['newOptions'], changed: (base: BaseDetail) => void) => {
  let base = start
  const columns: (string | null)[] = []
  for (const [column, target] of planned(plan).entries()) {
    const options = newOptions[column] ?? []
    if (target !== null && typeof target === 'object') {
      const hasOptions = ['select', 'status', 'multi_select'].includes(target.type)
      const added = await Api.bases.addProperty(base.id, {
        ...target, ...(hasOptions ? { config: { options: optionsNamed(options, target.type) } } : {}), expectedVersion: base.schemaVersion,
      })
      base = added.base
      columns.push(added.property.id)
      changed(base)
      continue
    }
    const property = base.properties.find(({ id }) => id === target)
    if (property && options.length) {
      const before = optionsOf(property)
      const config = { ...property.config, options: [...before, ...optionsNamed(options, property.type, before.length)] }
      base = (await Api.bases.updateProperty(base.id, property.id, { config, expectedVersion: base.schemaVersion })).base
      changed(base)
    }
    columns.push(target)
  }
  return columns
}

export interface ImportProgress {
  readonly done: number
  readonly created: number
  readonly skipped: number
  readonly problems: readonly CsvProblem[]
  readonly problemCount: number
}

const pause = (milliseconds: number): Promise<void> => new Promise((resolve) => { setTimeout(resolve, milliseconds) })

/**
 * Creates the rows. Each part has a name of its own on the server, so that one whose answer got lost
 * can be sent again without creating its rows twice.
 */
export const runImport = async (
  base: BaseDetail, plan: ImportPlan, newOptions: CsvImportAnswer['newOptions'],
  on: { readonly changed: (base: BaseDetail) => void; readonly progress: (progress: ImportProgress) => void; readonly stopped: () => boolean },
): Promise<ImportProgress> => {
  const columns = await prepare(base, plan, newOptions, on.changed)
  const importId = newId()
  const { rows } = plan.table
  let progress: ImportProgress = { done: 0, created: 0, skipped: 0, problems: [], problemCount: 0 }
  while (progress.done < rows.length && !on.stopped()) {
    const part = copy(rows.slice(progress.done, progress.done + CSV_LIMITS.batch))
    const body = { columns, rows: part, format: plan.format, importId, firstRow: progress.done + 1 }
    for (let attempt = 1; ; attempt += 1) {
      try {
        const answer = await Api.bases.importCsv(base.id, body)
        progress = {
          done: progress.done + part.length,
          created: progress.created + answer.created,
          skipped: progress.skipped + answer.skipped,
          problems: [...progress.problems, ...answer.problems],
          problemCount: progress.problemCount + answer.problemCount,
        }
        break
      } catch (cause) {
        const mayPass = cause instanceof ApiClientError && (cause.status === undefined || cause.status === 429 || cause.status >= 500)
        if (!mayPass || attempt >= 4) throw cause
        await pause(cause.status === 429 ? 20_000 : 1_000 * 2 ** attempt)
      }
    }
    on.progress(progress)
  }
  return progress
}
