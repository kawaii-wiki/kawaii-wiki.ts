/** Makes a page of the import of each page and database of a Notion export. */
import { posix } from 'node:path'
import type { Block, Inline } from '../confluence/ir.ts'
import { safeUrl } from '../confluence/urls.ts'
import { MigrationSourceError } from '../errors.ts'
import { parseCsv } from './csv.ts'
import { databaseBlocks, type DatabaseTable, TABLE_ROWS } from './databases.ts'
import { type ExportNode, type ExportPlan, isTable, textIn } from './export-files.ts'
import { parseHtmlPage } from './html.ts'
import { notionAddress } from './ids.ts'
import { parseMarkdownPage, relationsOf } from './markdown.ts'
import { createNotes, fileReference, linkTo, type NotionFile, type NotionPage, type Note, pageReference, paragraphOf, textOf } from './model.ts'
import type { PageFile, PageFileContext } from './page-file.ts'

type Entry = ExportPlan['order'][number]

export const exportFile = (plan: ExportPlan, path: string): NotionFile => {
  const file = plan.files.get(path)!
  return {
    externalId: plan.assetId(path),
    filename: posix.basename(path),
    metadata: { position: path },
    load: (maxBytes) => file.archive.bytes(file.entry, maxBytes),
  }
}

/** A file that a page links to and that the export does not have. */
const missingFile = (node: ExportNode, path: string): NotionFile => {
  const message = `The export has no file that a page links to: “${path.slice(0, 500)} · ${node.title.slice(0, 200)}”.`
  return {
    externalId: `notion-file:${node.id}/missing/${path}`.slice(0, 1_000),
    filename: posix.basename(path),
    metadata: { position: path },
    problem: { code: 'notion-file-missing', message },
    load: async () => { throw new MigrationSourceError('notion-file-missing', message) },
  }
}

interface Reading {
  readonly files: NotionFile[]
  readonly context: PageFileContext
}

/** What the links of a page file lead to. Files that are not there are noted as missing. */
const readingOf = (
  plan: ExportPlan, node: ExportNode, note: Note, columns: readonly string[], computed: boolean,
): Reading => {
  const files: NotionFile[] = (plan.holds.get(node.id) ?? []).map((path) => exportFile(plan, path))
  const lost = new Set<string>()
  const fileTarget = (path: string): string => fileReference(plan.assetId(path), plan.holderOf(path) ?? node.id)
  const missing = (path: string): string => {
    const file = missingFile(node, path)
    if (!lost.has(file.externalId)) {
      lost.add(file.externalId)
      files.push(file)
    }
    return fileReference(file.externalId, node.id)
  }
  const broken = (href: string): null => {
    note('lossy', 'link-broken', `A link leads nowhere in this import: ${href.slice(0, 200)}`)
    return null
  }
  const link = (href: string): string | null => {
    const target = plan.resolve(href, node.dir)
    if (target?.kind === 'page') return pageReference(target.id)
    if (target?.kind === 'url') return target.url
    if (target?.kind === 'file') return fileTarget(target.path)
    // A name with an ending is a file that should be there; anything else is a link that leads nowhere.
    if (target?.kind === 'missing' && /\.[A-Za-z0-9]{1,8}$/.test(target.path)) return missing(target.path)
    return broken(href)
  }
  const image = (src: string): string | null => {
    const target = plan.resolve(src, node.dir)
    if (target?.kind === 'url') return /^https?:/.test(target.url) ? target.url : null
    if (target?.kind === 'file') return fileTarget(target.path)
    if (target?.kind === 'missing') return missing(target.path)
    note('lossy', 'link-unsafe', 'A link with an address that is not allowed was left as text.')
    return null
  }
  return { files, context: { note, link, image, columns, computed, rowsListed: isTable(node) } }
}

const parsePage = async (plan: ExportPlan, node: ExportNode, context: PageFileContext): Promise<PageFile> => {
  if (!node.page) return { blocks: [], properties: [] }
  const source = await textIn(plan.files, node.page)
  return /\.html?$/i.test(node.page) ? parseHtmlPage(source, context) : parseMarkdownPage(source, context)
}

/** The names of the properties of a database, without the title, as the header of its table has them. */
const columnsOf = async (plan: ExportPlan, database: ExportNode | undefined, known: Map<string, readonly string[]>): Promise<readonly string[]> => {
  if (!database?.csv) return []
  const found = known.get(database.id)
  if (found) return found
  const columns = parseCsv((await textIn(plan.files, database.csv)).split(/\r?\n/, 1)[0] ?? '').header.slice(1)
  known.set(database.id, columns)
  return columns
}

const cellWords = (value: string, link: (href: string) => string | null): Inline[] => {
  if (!value) return []
  const related = relationsOf(value, { link })
  if (related) return related
  const url = /^https?:\/\/\S+$/.test(value) ? safeUrl(value) : null
  if (url) return [linkTo(url, [textOf(value)])]
  // A cell of several lines stands in one.
  return [textOf(/[\r\n]/.test(value) ? value.split(/[\r\n]+/).map((line) => line.trim()).filter(Boolean).join(' ') : value)]
}

export interface ExportSettings {
  readonly allPagesOpen: boolean
  /** The rows of each database, in the order of the plan. */
  readonly rows: ReadonlyMap<string, readonly Entry[]>
  readonly columns: Map<string, readonly string[]>
}

export const rowsOf = (plan: ExportPlan): ReadonlyMap<string, readonly Entry[]> => {
  const rows = new Map<string, Entry[]>()
  for (const entry of plan.order) {
    if (!entry.parent || !isTable(entry.parent)) continue
    const found = rows.get(entry.parent.id)
    if (found) found.push(entry)
    else rows.set(entry.parent.id, [entry])
  }
  return rows
}

const tableOf = async (
  plan: ExportPlan, node: ExportNode, settings: ExportSettings, note: Note, link: (href: string) => string | null,
): Promise<DatabaseTable> => {
  const csv = parseCsv(await textIn(plan.files, node.csv!))
  if (csv.cut) note('lossy', 'notion-csv-cut', 'The table of this database is too large to be read whole.')
  const [titleColumn = 'Name', ...columns] = csv.header
  // Rows are matched to their pages by title; pages with the same title in turn.
  const pages = new Map<string, Entry[]>()
  for (const entry of settings.rows.get(node.id) ?? []) {
    const found = pages.get(entry.node.title)
    if (found) found.push(entry)
    else pages.set(entry.node.title, [entry])
  }
  const used = new Map<string, number>()
  const rows = csv.rows.map((row, index) => {
    const title = (row[0] ?? '').trim()
    const at = used.get(title) ?? 0
    used.set(title, at + 1)
    const page = pages.get(title)?.[at]
    const values = settings.allPagesOpen && index < TABLE_ROWS
      ? { values: columns.map((_, column) => cellWords(row[column + 1] ?? '', link)) }
      : {}
    return { ...(page ? { pageId: page.node.id } : {}), title, ...values }
  })
  const listed = new Set(rows.flatMap(({ pageId }) => pageId ?? []))
  const unlisted = (settings.rows.get(node.id) ?? []).filter((entry) => !listed.has(entry.node.id))
  // The first column of a view need not hold the names: it is shown only as the name of a row's own page.
  const listedRows = settings.allPagesOpen ? rows : rows.filter(({ pageId }) => pageId)
  if (!settings.allPagesOpen && rows.length && (columns.length || listedRows.length < rows.length)) {
    note('lossy', 'notion-database-values-omitted',
      'Who may see the rows is not known, so their values are on the rows only, not in the table of the database.')
  }
  return { titleColumn, columns, rows: [...listedRows, ...unlisted.map((entry) => ({ pageId: entry.node.id, title: entry.node.title }))] }
}

export const exportPage = async (plan: ExportPlan, entry: Entry, settings: ExportSettings): Promise<NotionPage> => {
  const { node, parent, trail, rank, top } = entry
  const place = {
    id: node.id, url: notionAddress(node.id), ...(parent ? { parentId: parent.id } : {}), trail, rank, top,
  }
  const failed = (code: string, message: string): NotionPage =>
    ({ ...place, title: node.title || 'Untitled', blocks: [], issues: [], files: [], problem: { code, message } })
  if (node.problem) return failed(node.problem.code, node.problem.message)

  try {
    const notes = createNotes()
    const isRow = Boolean(parent && isTable(parent))
    const columns = isRow ? await columnsOf(plan, parent, settings.columns) : []
    const reading = readingOf(plan, node, notes.note, columns, settings.allPagesOpen)
    const file = await parsePage(plan, node, reading.context)

    const head: Block[] = file.properties.length
      ? [
          {
            t: 'list', ordered: false, start: 1,
            items: file.properties.map(({ name, value }) => ({
              blocks: [paragraphOf([{ t: 'mark', m: 'strong', c: [textOf(name)] }, textOf(': '), ...value])],
            })),
          },
          { t: 'rule' },
        ]
      : []
    const blocks: Block[] = [...head, ...file.blocks]
    if (isTable(node)) {
      const table = await tableOf(plan, node, settings, notes.note, reading.context.link)
      blocks.push(...databaseBlocks([], [table], notes.note))
    }
    const cover = file.cover ? reading.context.image(file.cover.src) : null
    return {
      ...place,
      title: file.title || node.title || 'Untitled',
      blocks,
      issues: notes.list(),
      files: reading.files,
      ...(file.icon ? { icon: file.icon } : {}),
      ...(cover ? { cover } : {}),
      ...(cover && file.cover?.position ? { coverPosition: file.cover.position } : {}),
      metadata: { notionKind: isTable(node) ? 'database' : 'page' },
    }
  } catch (error) {
    if (!(error instanceof MigrationSourceError) || error.retryable) throw error
    return failed(error.code, error.message)
  }
}
