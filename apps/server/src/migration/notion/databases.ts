/**
 * What stands on the page that a database becomes, until issue #488 makes a
 * Base of it: its description and a table of its rows. A row is a page of its
 * own below it. Who may see a row is not known, so its values are copied into
 * the table only when an administrator said that everyone may see every page;
 * without that the table is a list of the rows.
 */
import type { Block, Cell, Inline } from '../confluence/ir.ts'
import { linkTo, type Note, pageReference, paragraphOf, textOf } from './model.ts'

/** A table of more rows is not one that anybody reads. All rows are pages in any case. */
export const TABLE_ROWS = 500
const MAX_COLUMNS = 40

export interface DatabaseRow {
  /** The page of the row, when it has one. */
  readonly pageId?: string
  readonly title: string
  /** By column, without the title. Left out: not to be copied here. */
  readonly values?: ReadonlyArray<readonly Inline[]>
}

export interface DatabaseTable {
  /** The name of the data source, shown when a database has more than one. */
  readonly name?: string
  readonly titleColumn: string
  /** Names of the columns, without the title. */
  readonly columns: readonly string[]
  readonly rows: readonly DatabaseRow[]
}

const cell = (words: readonly Inline[], header = false): Cell => ({
  header, colspan: 1, rowspan: 1, blocks: words.length ? [paragraphOf(words)] : [],
})

const nameOf = (row: DatabaseRow): Inline[] => {
  const title = textOf(row.title || 'Untitled')
  return row.pageId ? [linkTo(pageReference(row.pageId), [title])] : [title]
}

const tableBlocks = ({ titleColumn, columns, rows }: DatabaseTable, note: Note): Block[] => {
  if (!rows.length) return [paragraphOf([textOf('It has no rows.')])]
  const shown = rows.slice(0, TABLE_ROWS)
  if (shown.length < rows.length) {
    note('lossy', 'notion-table-cut', `Only the first ${TABLE_ROWS} rows are listed in the table of the database; every row is a page below it.`)
  }
  if (!shown.some((row) => row.values)) {
    return [{ t: 'list', ordered: false, start: 1, items: shown.map((row) => ({ blocks: [paragraphOf(nameOf(row))] })) }]
  }
  const width = Math.min(columns.length, MAX_COLUMNS)
  if (width < columns.length) note('lossy', 'notion-columns-cut', `Only the first ${MAX_COLUMNS} properties are in the table of the database.`)
  return [{
    t: 'table',
    rows: [
      [cell([textOf(titleColumn)], true), ...columns.slice(0, width).map((name) => cell([textOf(name)], true))],
      ...shown.map((row) => [cell(nameOf(row)), ...Array.from({ length: width }, (_, column) => cell(row.values?.[column] ?? []))]),
    ],
  }]
}

export const databaseBlocks = (description: readonly Inline[], tables: readonly DatabaseTable[], note: Note): Block[] => {
  note('lossy', 'notion-database', 'A database became a page that lists its rows; its views, filters and property types are not kept.')
  return [
    ...(description.length ? [paragraphOf(description)] : []),
    paragraphOf([textOf('This was a database in Notion. Its rows are the pages below this one.')]),
    ...tables.flatMap((table) => [
      ...(tables.length > 1 && table.name ? [{ t: 'heading', level: 2, c: [textOf(table.name)] } as const] : []),
      ...tableBlocks(table, note),
    ]),
  ]
}
