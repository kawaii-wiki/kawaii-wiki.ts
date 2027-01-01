/**
 * Sends the rows of a Base to a database below a page of Notion, and reads them
 * back. Nothing is kept here about what was sent: the database says which Base
 * it holds, and each of its rows which row, so that sending again, or going on
 * after an interruption, adds only what is not there.
 */
import { notionId } from '../migration/notion/ids.ts'
import { type Json, jsonOf, listOf, stringOf } from '../migration/notion/client.ts'
import { MARKER, MARKER_COLUMN, MARKER_PREFIX } from '../migration/notion/sent.ts'
import type { BaseProperty } from '@kawaii-wiki/core'
import { type NotionSendClient, NotionSendError } from './client.ts'
import { canonical, cellOf, type Column, type Lookups, richText, type SendRow } from './columns.ts'

/** A Base as the sender reads it. */
export interface Snapshot {
  readonly baseId: string
  readonly name: string
  readonly description: string
  readonly properties: ReadonlyMap<string, BaseProperty>
  readonly rows: readonly SendRow[]
  /** The text of the page of a row, or null when the sender may no longer read it. */
  content(row: SendRow): Promise<string | null>
}

export interface Database {
  readonly databaseId: string
  readonly sourceId: string
  readonly url: string
}

export interface SendProgress {
  readonly phase: 'reading' | 'rows' | 'links' | 'checking'
  readonly done: number
  readonly total: number
}

export interface SendReport {
  readonly url: string
  /** Rows of the Base that the sender may read. */
  readonly rows: number
  readonly added: number
  readonly alreadyThere: number
  /** Rows whose columns read back from Notion as they are here. */
  readonly matching: number
  /** With the page in Notion, so that the two can be looked at side by side. */
  readonly differing: ReadonlyArray<{ readonly title: string; readonly columns: readonly string[]; readonly url: string }>
  readonly differingCount: number
  readonly missing: readonly string[]
  readonly missingCount: number
  /** Rows of the database that are not among the rows that the sender may read. */
  readonly extra: number
  readonly textNotSent: readonly string[]
  readonly textNotSentCount: number
  /** Links to rows that are not in Notion. */
  readonly unlinked: number
  /** Columns that the database, made before, does not take. */
  readonly columnsNotSent: readonly string[]
}

const LISTED = 50
export const NO_MARKER = `The database made before has no text column “${MARKER_COLUMN}” any more, so its rows cannot be matched. Delete or move it in Notion, and send again.`
const MAX_MARKDOWN = 400_000

/** The databases of this wiki below a page, by the id of their Base. */
export const findDatabases = async (client: NotionSendClient, parentId: string): Promise<Map<string, Database>> => {
  const found = new Map<string, Database>()
  const children = await client.list(`/blocks/${parentId}/children`) ?? []
  for (const block of children.flatMap(({ results }) => results)) {
    if (block.type !== 'child_database' || block.in_trash === true) continue
    const id = notionId(block.id)
    // A linked view of a database elsewhere cannot be read as one.
    const database = id ? await client.get(`/databases/${id}`, [400, 403, 404]) : null
    if (!database || database.in_trash === true) continue
    const base = MARKER.exec(listOf(database.description).map((part) => stringOf(part.plain_text)).join(''))?.[1]
    const sourceId = notionId(listOf(database.data_sources)[0]?.id)
    if (base && sourceId && !found.has(base)) found.set(base, { databaseId: id!, sourceId, url: stringOf(database.url) })
  }
  return found
}

interface SentRow {
  readonly pageId: string
  readonly properties: Json
}

const decoded = (value: string): string => {
  try {
    return decodeURIComponent(value)
  } catch {
    return value
  }
}

const schemaOfSource = async (client: NotionSendClient, sourceId: string): Promise<Json> => {
  const source = await client.get(`/data_sources/${sourceId}`)
  return jsonOf(source?.properties)
}

/** The rows of a database by the id of the row here, with the columns asked for. */
export const readSent = async (
  client: NotionSendClient, sourceId: string, schema: Json, names: readonly string[],
): Promise<{ rows: Map<string, SentRow>; others: number }> => {
  const query = new URLSearchParams([MARKER_COLUMN, ...names].flatMap((name) => {
    const id = stringOf(jsonOf(schema[name]).id)
    return id ? [['filter_properties', decoded(id)]] : []
  }))
  const lists = await client.search(`/data_sources/${sourceId}/query?${query}`, {})
  if (lists.some(({ answer }) => jsonOf(answer.request_status).type === 'incomplete')) {
    throw new NotionSendError('invalid', 'The database in Notion has more rows than one query gives, so what is there cannot be told.')
  }
  const rows = new Map<string, SentRow>()
  let others = 0
  for (const page of lists.flatMap(({ results }) => results)) {
    if (page.object !== 'page' || page.in_trash === true) continue
    const pageId = notionId(page.id)
    const properties = jsonOf(page.properties)
    const rowId = listOf(jsonOf(properties[MARKER_COLUMN]).rich_text).map((part) => stringOf(part.plain_text)).join('')
    if (!pageId || !rowId || rows.has(rowId)) others += 1
    else rows.set(rowId, { pageId, properties })
  }
  return { rows, others }
}

/** A page holds only the first 25 pages of a relation; the rest is asked for. */
const whole = async (client: NotionSendClient, row: SentRow, name: string): Promise<Record<string, unknown>> => {
  const property = jsonOf(row.properties[name])
  if (property.has_more !== true) return property
  const items = await client.list(`/pages/${row.pageId}/properties/${encodeURIComponent(decoded(stringOf(property.id)))}`) ?? []
  return { relation: items.flatMap(({ results }) => results).map((item) => jsonOf(item.relation)) }
}

/**
 * The text of a page as Notion takes Markdown. Notion cannot fetch a picture
 * that needs a sign-in, and a link within the wiki needs its whole address.
 */
export const markdownFor = (content: string, origin: string): string => {
  let fence = ''
  return content.split('\n').map((line) => {
    const marker = /^\s*(`{3,}|~{3,})/.exec(line)?.[1]
    if (marker && (!fence || marker.startsWith(fence))) fence = fence ? '' : marker
    if (fence || marker) return line
    return line
      .replace(/!\[([^\][]*)\]\((?!https?:\/\/)[^)[]*\)/g, (_, alt: string) => (alt ? `(image: ${alt})` : '(image)'))
      .replace(/(\]\()(\/(?!\/))/g, `$1${origin}$2`)
  }).join('\n').slice(0, MAX_MARKDOWN).toWellFormed()
}

export interface SendInput {
  readonly client: NotionSendClient
  readonly parentId: string
  readonly snapshot: Snapshot
  readonly columns: readonly Column[]
  readonly lookups: Lookups
  readonly progress: (at: SendProgress) => void
  /** Told as soon as the database is there. */
  readonly found?: (url: string) => void
  /** How long to wait for rows that a query does not show yet. */
  readonly settle: () => Promise<void>
}

const createDatabase = async ({ client, parentId, snapshot, columns }: SendInput): Promise<Database> => {
  const properties = Object.fromEntries([
    ...columns.filter(({ kind }) => kind !== 'relation').map(({ name, kind, config }) => [name, { [kind]: config }]),
    [MARKER_COLUMN, { rich_text: {} }],
  ])
  const made = await client.write('POST', '/databases', {
    parent: { type: 'page_id', page_id: parentId },
    title: richText([{ text: snapshot.name }]).items,
    description: [
      ...richText(snapshot.description ? [{ text: `${snapshot.description.slice(0, 1_500)}\n` }] : []).items,
      { type: 'text', text: { content: `${MARKER_PREFIX}${snapshot.baseId}` } },
    ],
    initial_data_source: { properties },
  })
  const databaseId = notionId(made.id)
  const database = databaseId ? await client.get(`/databases/${databaseId}`) : null
  const sourceId = notionId(listOf(database?.data_sources)[0]?.id)
  if (!databaseId || !sourceId) throw new NotionSendError('unavailable', 'Notion did not say what it made.')
  return { databaseId, sourceId, url: stringOf(database?.url) }
}

/** The value of a relation with the pages of Notion in place of the rows here. */
const linked = (value: Record<string, unknown> | null, pages: ReadonlyMap<string, SentRow | string>) => {
  const wanted = listOf(value?.relation).map((item) => stringOf(item.id))
  const ids = wanted.flatMap((id) => {
    const page = pages.get(id)
    return page ? [typeof page === 'string' ? page : page.pageId] : []
  })
  return { value: ids.length ? { relation: ids.map((id) => ({ id })) } : null, missing: wanted.length - ids.length }
}

export const sendToNotion = async (input: SendInput): Promise<SendReport> => {
  const { client, parentId, snapshot, lookups, progress } = input
  const { rows } = snapshot
  progress({ phase: 'reading', done: 0, total: rows.length })

  const databases = await findDatabases(client, parentId)
  const database = databases.get(snapshot.baseId) ?? await createDatabase(input)
  input.found?.(database.url)
  let schema = await schemaOfSource(client, database.sourceId)
  if (jsonOf(schema[MARKER_COLUMN]).type !== 'rich_text') {
    throw new NotionSendError('invalid', NO_MARKER)
  }
  // Relations need the data source that they point at, which is there only now.
  const added = input.columns.filter((column) => column.kind === 'relation' && !schema[column.name])
  if (added.length) {
    await client.write('PATCH', `/data_sources/${database.sourceId}`, {
      properties: Object.fromEntries(added.map(({ name, target }) => [name, {
        relation: {
          data_source_id: target === snapshot.baseId ? database.sourceId : databases.get(target!)!.sourceId,
          type: 'single_property', single_property: {},
        },
      }])),
    })
    schema = await schemaOfSource(client, database.sourceId)
  }

  // A title may have been renamed in Notion; every other column is matched by its name.
  const titleName = Object.entries(schema).find(([, property]) => jsonOf(property).type === 'title')?.[0]
  const fitting = input.columns.map((column) => (column.kind === 'title' && titleName ? { ...column, name: titleName } : column))
  const columns = fitting.filter(({ name, kind }) => jsonOf(schema[name]).type === kind)
  const names = columns.map(({ name }) => name)
  const relations = columns.filter(({ kind }) => kind === 'relation')

  const others = new Map<string, Map<string, SentRow>>()
  for (const { target } of relations) {
    if (target === snapshot.baseId || others.has(target!)) continue
    const other = databases.get(target!)!
    others.set(target!, (await readSent(client, other.sourceId, await schemaOfSource(client, other.sourceId), [])).rows)
  }

  const before = (await readSent(client, database.sourceId, schema, names)).rows
  const own = new Map<string, SentRow | string>(before)
  const pagesOf = (column: Column) => (column.target === snapshot.baseId ? own : others.get(column.target!)!)

  const cells = (row: SendRow) => columns.map((column) => ({
    column, cell: cellOf(column, snapshot.properties.get(column.property), row, lookups),
  }))

  const fresh = rows.filter((row) => !before.has(row.id))
  const textNotSent: string[] = []
  /** What a new row was given in its relations. */
  const given = new Map<string, Record<string, unknown>>()
  let created = 0
  for (const [index, row] of fresh.entries()) {
    progress({ phase: 'rows', done: index, total: fresh.length })
    const content = await snapshot.content(row)
    // Not to be read any more: nothing of it goes.
    if (content === null) continue
    const properties: Record<string, unknown> = { [MARKER_COLUMN]: { rich_text: richText([{ text: row.id }]).items } }
    for (const { column, cell } of cells(row)) {
      // Links within this database wait until all its rows are there.
      if (column.kind === 'relation' && column.target === snapshot.baseId) continue
      const value = column.kind === 'relation' ? linked(cell.value, pagesOf(column)).value : cell.value
      if (value) properties[column.name] = value
    }
    given.set(row.id, properties)
    const parent = { type: 'data_source_id', data_source_id: database.sourceId }
    const markdown = markdownFor(content, lookups.origin)
    let page: Json
    try {
      page = await client.write('POST', '/pages', { parent, properties, ...(markdown.trim() ? { markdown, markdown_version: 'v2' } : {}) })
    } catch (error) {
      // Text that Notion does not take must not keep the row from going.
      if (!(error instanceof NotionSendError && error.code === 'invalid' && markdown.trim())) throw error
      page = await client.write('POST', '/pages', { parent, properties })
      textNotSent.push(row.title)
    }
    const pageId = notionId(page.id)
    if (pageId) own.set(row.id, pageId)
    created += 1
  }

  let unlinked = 0
  const links: Array<{ pageId: string; properties: Record<string, unknown> }> = []
  for (const row of rows) {
    const page = own.get(row.id)
    if (!page) continue
    const properties: Record<string, unknown> = {}
    for (const { column, cell } of cells(row)) {
      if (column.kind !== 'relation') continue
      const { value, missing } = linked(cell.value, pagesOf(column))
      unlinked += missing
      const now = typeof page === 'string' ? given.get(row.id)?.[column.name] : await whole(client, page, column.name)
      // Only where Notion has none: what somebody changed there stays.
      if (value && canonical('relation', now as Record<string, unknown> | undefined) === '') properties[column.name] = value
    }
    if (Object.keys(properties).length) links.push({ pageId: typeof page === 'string' ? page : page.pageId, properties })
  }
  for (const [index, { pageId, properties }] of links.entries()) {
    progress({ phase: 'links', done: index, total: links.length })
    await client.write('PATCH', `/pages/${pageId}`, { properties })
  }

  progress({ phase: 'checking', done: 0, total: rows.length })
  let after = await readSent(client, database.sourceId, schema, names)
  if (rows.some((row) => !after.rows.has(row.id))) {
    await input.settle()
    after = await readSent(client, database.sourceId, schema, names)
  }
  const differing: Array<{ title: string; columns: string[]; url: string }> = []
  const missing: string[] = []
  let matching = 0
  for (const [index, row] of rows.entries()) {
    progress({ phase: 'checking', done: index, total: rows.length })
    const page = after.rows.get(row.id)
    if (!page) {
      missing.push(row.title)
      continue
    }
    const wrong: string[] = []
    for (const { column, cell } of cells(row)) {
      const expected = column.kind === 'relation' ? linked(cell.value, pagesOf(column)).value : cell.value
      const found = column.kind === 'relation' ? await whole(client, page, column.name) : jsonOf(page.properties[column.name])
      if (canonical(column.kind, expected) !== canonical(column.kind, found)) wrong.push(column.name)
    }
    if (wrong.length) differing.push({ title: row.title, columns: wrong, url: `https://www.notion.so/${page.pageId.replaceAll('-', '')}` })
    else matching += 1
  }
  const ids = new Set(rows.map(({ id }) => id))
  return {
    url: database.url,
    rows: rows.length,
    added: created,
    alreadyThere: rows.filter((row) => before.has(row.id)).length,
    matching,
    differing: differing.slice(0, LISTED),
    differingCount: differing.length,
    missing: missing.slice(0, LISTED),
    missingCount: missing.length,
    extra: after.others + [...after.rows.keys()].filter((id) => !ids.has(id)).length,
    textNotSent: textNotSent.slice(0, LISTED),
    textNotSentCount: textNotSent.length,
    unlinked,
    columnsNotSent: fitting.filter((column) => !columns.includes(column)).map(({ name }) => name),
  }
}
