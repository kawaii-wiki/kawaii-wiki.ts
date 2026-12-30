/** The CSV files of a Notion export: one for each database, with a header of property names. */

export interface CsvTable {
  readonly header: readonly string[]
  readonly rows: ReadonlyArray<readonly string[]>
  /** Rows or columns beyond the limits were left out. */
  readonly cut: boolean
}

const MAX_ROWS = 20_000
const MAX_COLUMNS = 200
const MAX_CELL = 20_000

/** RFC 4180: cells in quotes may hold commas, quotes (doubled) and line breaks. */
export const parseCsv = (text: string): CsvTable => {
  const source = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text
  const records: string[][] = []
  let record: string[] = []
  let cell = ''
  let quoted = false
  let cut = false
  const endCell = (): void => {
    if (record.length < MAX_COLUMNS) record.push(cell.slice(0, MAX_CELL))
    else cut = true
    cell = ''
  }
  const endRecord = (): void => {
    endCell()
    if (records.length <= MAX_ROWS) records.push(record)
    else cut = true
    record = []
  }
  for (let at = 0; at < source.length; at += 1) {
    const char = source[at]!
    if (quoted) {
      if (char !== '"') {
        if (cell.length < MAX_CELL) cell += char
      } else if (source[at + 1] === '"') {
        cell += '"'
        at += 1
      } else quoted = false
      continue
    }
    if (char === '"' && !cell) quoted = true
    else if (char === ',') endCell()
    else if (char === '\n') endRecord()
    else if (char !== '\r' && cell.length < MAX_CELL) cell += char
  }
  if (cell || record.length) endRecord()
  const [header = [], ...rows] = records
  return { header, rows: rows.filter((row) => row.some(Boolean)), cut }
}
