/** What the readers of one page file of an export, in Markdown or in HTML, take and give. */
import type { Block, Inline } from '../confluence/ir.ts'
import type { Note } from './model.ts'

export interface PageFileContext {
  readonly note: Note
  /** What a link of the file leads to: a reference to a page or file of the import, an address of the web, or null. */
  link(href: string): string | null
  /** The same for a picture. */
  image(src: string): string | null
  /** For a row of a database: the names of its properties, without the title. */
  readonly columns: readonly string[]
  /**
   * Whether everyone may see every page: only then are values copied that
   * Notion computes from other pages or keeps on them, as rows of a database.
   */
  readonly computed: boolean
  /** The file is the page of a database, which becomes a Base, so its own table of rows is left out. */
  readonly rowsListed?: boolean
}

export interface PageProperty {
  readonly name: string
  readonly value: readonly Inline[]
}

export interface PageFile {
  /** As the file says it: a file name is cut short. */
  readonly title?: string
  /** An emoji. */
  readonly icon?: string
  readonly cover?: { readonly src: string; readonly position?: string }
  readonly blocks: readonly Block[]
  readonly properties: readonly PageProperty[]
  /** The properties whose values are not copied. */
  readonly omitted?: readonly string[]
}
