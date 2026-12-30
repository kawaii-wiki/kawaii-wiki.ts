/** Makes a page of the import of each page and database of a Notion export. */
import { posix } from 'node:path'
import type { SourceCell, SourceRow } from '../adapter.ts'
import type { Block } from '../confluence/ir.ts'
import { MigrationSourceError } from '../errors.ts'
import { databaseBlocks } from './databases.ts'
import { type ExportNode, type ExportPlan, isTable, textIn } from './export-files.ts'
import { type ExportSchema, exportCell, exportSchema, linkedIn } from './export-schema.ts'
import { parseHtmlPage } from './html.ts'
import { notionAddress } from './ids.ts'
import { parseMarkdownPage } from './markdown.ts'
import { createNotes, fileReference, type NotionBase, type NotionFile, type NotionPage, type Note, pageReference, paragraphOf, textOf } from './model.ts'
import type { PageFile, PageFileContext } from './page-file.ts'
import { baseIdOf } from './schema.ts'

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

export interface ExportSettings {
  readonly allPagesOpen: boolean
  /** The database or page that each page of the export stands on. */
  readonly parents: ReadonlyMap<string, ExportNode>
  /** How many rows of each database have a page. */
  readonly rows: ReadonlyMap<string, number>
  readonly schemas: Map<string, ExportSchema>
}

export const exportSettings = (plan: ExportPlan, allPagesOpen: boolean): ExportSettings => {
  const parents = new Map<string, ExportNode>()
  const rows = new Map<string, number>()
  for (const { node, parent } of plan.order) {
    if (!parent) continue
    parents.set(node.id, parent)
    if (isTable(parent)) rows.set(parent.id, (rows.get(parent.id) ?? 0) + 1)
  }
  return { allPagesOpen, parents, rows, schemas: new Map() }
}

const schemaFor = async (plan: ExportPlan, database: ExportNode, settings: ExportSettings): Promise<ExportSchema> => {
  const known = settings.schemas.get(database.id)
  if (known) return known
  const schema = await exportSchema(plan, database, settings.parents)
  settings.schemas.set(database.id, schema)
  return schema
}

/** The Base that a database becomes. An export holds no views of it. */
const exportBase = async (
  plan: ExportPlan, node: ExportNode, title: string, settings: ExportSettings,
): Promise<NotionBase> => {
  const schema = await schemaFor(plan, node, settings)
  const notes = createNotes()
  notes.note('lossy', 'notion-export-types',
    'A Notion export does not say what kind each property is. Numbers, checkboxes, days, addresses and relations are recognized from the values; the rest is text.')
  notes.note('unsupported', 'notion-export-views', 'A Notion export holds no views of a database, so none are imported.')
  if (schema.cut) notes.note('lossy', 'notion-csv-cut', 'The table of this database is too large to be read whole.')
  if (schema.columnsLeftOut) notes.note('lossy', 'notion-properties-cut', 'Only the first 200 properties of a database fit a Base.')
  if (schema.rows > (settings.rows.get(node.id) ?? 0)) {
    notes.note('lossy', 'notion-rows-without-page', 'Some rows of the table have no page in the export and are not imported.')
  }
  return {
    externalId: baseIdOf(node.id),
    title,
    url: notionAddress(node.id),
    properties: schema.properties,
    views: [],
    opaque: [],
    rows: schema.rows,
    metadata: { notionDatabaseId: node.id },
    issues: notes.list(),
  }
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
    // The database of a row, when it comes with it as a Base.
    const database = parent && isTable(parent) && !parent.problem ? parent : undefined
    const schema = database ? await schemaFor(plan, database, settings) : undefined
    const headers = schema?.headers ?? (parent && isTable(parent) ? (await schemaFor(plan, parent, settings)).headers : [])
    const reading = readingOf(plan, node, notes.note, headers, settings.allPagesOpen)
    const file = await parsePage(plan, node, reading.context)

    let row: SourceRow | undefined
    let listed = file.properties
    if (database && schema) {
      const shown = new Map(file.properties.map(({ name, value }) => [name, value]))
      const omitted = new Set(file.omitted)
      const values = schema.columns.flatMap(({ header, key, type }): [string, SourceCell | null][] => {
        if (omitted.has(header)) return []
        const value = shown.get(header)
        const cell = value ? exportCell(type, value) : null
        return cell === undefined ? [] : [[key, cell]]
      })
      row = { base: baseIdOf(database.id), values: Object.fromEntries(values) }
      // The values stand in the cells of the Base. Files stay in the text, so that they are kept as those of a page are.
      listed = file.properties.filter(({ value }) => linkedIn(value, 'asset').length)
    }

    const head: Block[] = listed.length
      ? [
          {
            t: 'list', ordered: false, start: 1,
            items: listed.map(({ name, value }) => ({
              blocks: [paragraphOf([{ t: 'mark', m: 'strong', c: [textOf(name)] }, textOf(': '), ...value])],
            })),
          },
          { t: 'rule' },
        ]
      : []
    const title = file.title || node.title || 'Untitled'
    const blocks: Block[] = [...head, ...file.blocks]
    if (isTable(node)) blocks.push(...databaseBlocks([]))
    const bases = isTable(node) ? [await exportBase(plan, node, title, settings)] : []
    const cover = file.cover ? reading.context.image(file.cover.src) : null
    return {
      ...place,
      title,
      blocks,
      issues: notes.list(),
      files: reading.files,
      ...(file.icon ? { icon: file.icon } : {}),
      ...(cover ? { cover } : {}),
      ...(cover && file.cover?.position ? { coverPosition: file.cover.position } : {}),
      metadata: { notionKind: isTable(node) ? 'database' : 'page' },
      ...(bases.length ? { bases } : {}),
      ...(row ? { row } : {}),
    }
  } catch (error) {
    if (!(error instanceof MigrationSourceError) || error.retryable) throw error
    return failed(error.code, error.message)
  }
}
