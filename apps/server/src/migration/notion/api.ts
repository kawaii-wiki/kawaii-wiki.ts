/**
 * Reads single pages and databases through the Notion API: what stands on
 * them, what is below them, their files and their comments. `walk.ts` decides
 * which are read and in which order.
 *
 * Nothing here depends on what was read before, apart from caches of names, so
 * a reading that goes on after an interruption gives the same pages.
 */
import type { MigrationIssue, SourceCell, SourceComment, SourcePerson, SourceRow, SourceView, SourceOpaque } from '../adapter.ts'
import { commentText } from '../confluence/comment-text.ts'
import type { Block } from '../confluence/ir.ts'
import { safeUrl } from '../confluence/urls.ts'
import { MigrationSourceError } from '../errors.ts'
import type { MigrationHttp } from '../source-http.ts'
import { type BlockContext, type BlockNode, blocksOf, emojiOf, isSigned } from './blocks.ts'
import { isJson, type Json, jsonOf, listOf, NOTION_VERSION, type NotionClient, stringOf } from './client.ts'
import { databaseBlocks } from './databases.ts'
import { notionAddress, notionId, unsigned } from './ids.ts'
import { createNotes, fileReference, type NotionBase, type NotionFile, type NotionPage, paragraphOf, textOf } from './model.ts'
import { type PropertyContext, propertyValue, shownText } from './properties.ts'
import { plainText, richText } from './rich-text.ts'
import { MARKER } from './sent.ts'
import { baseIdOf, type CellContext, cellOf, columnsIssue, issuesOfViews, propertyKey, schemaOf, viewOf } from './schema.ts'

/** More blocks than this make one page that nothing can show. */
const MAX_BLOCKS = 20_000
const MAX_BLOCK_DEPTH = 40
/** A property of a page answers with this many parts at most; the rest has to be asked for. */
const PROPERTY_PARTS = 25
const MAX_PARENTS = 100
/** A Base has no more views than this. */
const MAX_VIEWS = 100
const MAX_TEMPLATE_PAGES = 10

export interface NodeRef {
  readonly id: string
  readonly kind: 'page' | 'database'
  readonly title: string
}

/** Where a page stands in the import. */
export interface Place {
  readonly parentId?: string
  readonly trail: readonly string[]
  readonly rank: number
  readonly top: string
}

export interface NotionNode {
  readonly title: string
  /** Pages and databases below it, in the order of the source. */
  readonly children: readonly NodeRef[]
  page(place: Place): Promise<NotionPage>
}

/** What the search of Notion says of one page or database. */
export interface Found extends NodeRef {
  readonly createdTime: string
  readonly parent: Json
}

export interface ReaderSettings {
  readonly allPagesOpen: boolean
  readonly signal: AbortSignal
}

export const titleOfPage = (page: Json): string => {
  const title = Object.values(jsonOf(page.properties)).find((property) => jsonOf(property).type === 'title')
  return plainText(jsonOf(title).title).trim()
}

const isMissing = [403, 404] as const
const dateOf = (value: unknown): string | undefined => stringOf(value) || undefined

export const createNotionReader = (
  client: NotionClient, http: MigrationHttp, settings: ReaderSettings, titles: ReadonlyMap<string, string>,
) => {
  const { signal, allPagesOpen } = settings

  // --- people ---------------------------------------------------------------

  const names = new Map<string, string>()
  const asked = new Set<string>()
  let usersRefused = false
  let commentsRefused = false

  const learn = async (users: readonly unknown[]): Promise<void> => {
    for (const user of users) {
      const id = notionId(jsonOf(user).id)
      if (!id) continue
      const name = stringOf(jsonOf(user).name)
      if (name) names.set(id, name)
      if (names.has(id) || asked.has(id) || usersRefused) continue
      asked.add(id)
      // 403 says that the connection may not look people up at all; 404 is about this one.
      const answer = await client.get(`/users/${id}`, [404]).catch((error: unknown) => {
        if (!(error instanceof MigrationSourceError) || error.code !== 'source-forbidden') throw error
        usersRefused = true
        return null
      })
      const found = stringOf(answer?.name)
      if (found) names.set(id, found)
    }
  }

  const nameOf = (user: unknown): string => {
    const id = notionId(jsonOf(user).id)
    return (id && names.get(id)) || stringOf(jsonOf(user).name) || ''
  }

  const personOf = (user: unknown): SourcePerson | undefined => {
    const id = notionId(jsonOf(user).id)
    if (!id) return undefined
    const name = nameOf(user)
    return { key: id, ...(name ? { name } : {}) }
  }

  // --- blocks ---------------------------------------------------------------

  interface Reading {
    readonly pageId: string
    readonly children: NodeRef[]
    count: number
    cut: boolean
  }

  /** The page that a block stands on. */
  const pageOfBlock = async (block: Json): Promise<string | null> => {
    let parent = jsonOf(block.parent)
    for (let step = 0; step < MAX_PARENTS; step += 1) {
      if (parent.type !== 'block_id') return notionId(parent[stringOf(parent.type)])
      const id = notionId(parent.block_id)
      const above = id ? await client.get(`/blocks/${id}`, isMissing) : null
      if (!above) return null
      parent = jsonOf(above.parent)
    }
    return null
  }

  /** The blocks below a block or page. `below` is false in a copy, whose pages stand below the page of the original. */
  const readBlocks = async (id: string, reading: Reading, depth: number, below: boolean): Promise<BlockNode[]> => {
    signal.throwIfAborted()
    if (reading.cut) return []
    const found = await client.list(`/blocks/${id}/children`, {}, isMissing)
    const blocks: BlockNode[] = []
    for (const block of (found ?? []).flatMap(({ results }) => results)) {
      reading.count += 1
      if (reading.count > MAX_BLOCKS || depth > MAX_BLOCK_DEPTH) {
        reading.cut = true
        break
      }
      blocks.push(await readBlock(block, reading, depth, below))
    }
    return blocks
  }

  const readBlock = async (block: Json, reading: Reading, depth: number, below: boolean): Promise<BlockNode> => {
    const id = notionId(block.id)
    const type = stringOf(block.type)
    if (!id || !type) throw new MigrationSourceError('api-unknown', 'Notion answered in a way that this importer does not know. It may use another version of the API.')
    const data = jsonOf(block[type])
    const node = (children: readonly BlockNode[], synced?: BlockNode['synced']): BlockNode =>
      ({ id, type, data, children, ...(synced ? { synced } : {}) })

    if (type === 'child_page' || type === 'child_database') {
      if (below) reading.children.push({ id, kind: type === 'child_page' ? 'page' : 'database', title: stringOf(data.title) })
      return node([])
    }
    const original = type === 'synced_block' ? notionId(jsonOf(data.synced_from).block_id) : null
    if (original) {
      const source = await client.get(`/blocks/${original}`, isMissing)
      const pageId = source ? await pageOfBlock(source) : null
      if (!source || !pageId) return node([], { state: 'unavailable' })
      // Its text stays on the page of the original: whoever reads this one reads it with their rights for that one.
      return node([], { state: 'reference', pageId, block: original })
    }
    if (type === 'meeting_notes') {
      const sections = jsonOf(data.children)
      const parts: BlockNode[] = []
      for (const [name, key] of [['Summary', 'summary_block_id'], ['Notes', 'notes_block_id'], ['Transcript', 'transcript_block_id']] as const) {
        const section = notionId(sections[key])
        const content = section ? await readBlocks(section, reading, depth + 1, below) : []
        if (!content.length) continue
        parts.push({ id: section!, type: 'heading_3', data: { rich_text: [{ type: 'text', text: { content: name }, plain_text: name }] }, children: [] }, ...content)
      }
      return node(parts)
    }
    return node(
      block.has_children === true ? await readBlocks(id, reading, depth + 1, below) : [],
      // An original of synced content: other blocks name it by its id.
      type === 'synced_block' && !data.synced_from ? { state: 'source' } : undefined,
    )
  }

  // --- files ----------------------------------------------------------------

  const download = async (url: string, maxBytes: number): Promise<{ status: number; body: Uint8Array }> => {
    // A file address of Notion is signed. The token of the job does not go there.
    if (!url.startsWith('https:')) return { status: 0, body: new Uint8Array() }
    const response = await http.get(url, { maxBytes })
    return { status: response.status, body: response.bytes }
  }

  const fileOf = (
    externalId: string, name: string, url: string, position: string, again: () => Promise<string>, embedded = false,
  ): NotionFile => {
    const plain = unsigned(url)
    // Name, place and answer, without words that a translation of the sentence could not reach.
    const unavailable = (reason: string): MigrationSourceError =>
      new MigrationSourceError('notion-file-unavailable', `Notion did not give a file: “${name.slice(0, 200)} · ${position} · ${reason}”.`)
    // Whoever writes a page chooses what an embed shows: an address there that does not
    // answer is a file that did not come, and does not hold up the job.
    const fetched = (address: string, maxBytes: number) => download(address, maxBytes).catch((error: unknown) => {
      if (embedded && error instanceof MigrationSourceError && error.retryable) throw unavailable('URL ✕')
      throw error
    })
    return {
      externalId,
      filename: name,
      ...(plain ? { url: plain } : {}),
      metadata: { position },
      load: async (maxBytes) => {
        let answer = await fetched(url, maxBytes)
        // The address works for an hour. The object is asked for again, for a new one.
        if (answer.status !== 200) {
          const fresh = await again()
          // An embed may show another address by now: it has to be one of Notion's as well.
          if (fresh && (!embedded || isSigned(fresh))) answer = await fetched(fresh, maxBytes)
        }
        if (answer.status === 200) return answer.body
        throw unavailable(answer.status ? `HTTP ${answer.status}` : 'URL ✕')
      },
    }
  }

  const fileUrl = (value: unknown): string => stringOf(jsonOf(jsonOf(value)[stringOf(jsonOf(value).type)]).url)

  const blockFileUrl = async (blockId: string): Promise<string> => {
    const block = await client.get(`/blocks/${blockId}`, isMissing)
    const data = jsonOf(block?.[stringOf(block?.type)])
    return stringOf(data.url) || fileUrl(data)
  }

  // --- what a page has besides its blocks ------------------------------------

  /** Files and people, shared by pages and databases. */
  const createPageParts = (id: string) => {
    const notes = createNotes()
    const files: NotionFile[] = []
    const added = new Set<string>()
    const add = (file: NotionFile): void => {
      if (added.has(file.externalId)) return
      added.add(file.externalId)
      files.push(file)
    }
    const block: BlockContext = {
      pageId: id,
      note: notes.note,
      titleOf: (other) => titles.get(other),
      hosted: ({ blockId, name, url, embedded }) => {
        const externalId = `notion-file:${blockId}`
        add(fileOf(externalId, name, url, notionAddress(id, blockId), () => blockFileUrl(blockId), embedded))
        return fileReference(externalId, id, blockId)
      },
    }
    /** A file of a property of this page, taken into the import once. */
    const propertyFile = (propertyId: string, name: string, url: string, index: number): string => {
      const path = unsigned(url)?.replace(/^https?:\/\/[^/]+/, '') ?? String(index)
      const externalId = `notion-file:${id}/property/${path}`.slice(0, 1_000)
      add(fileOf(externalId, name, url, notionAddress(id), async () => {
        const page = await client.get(`/pages/${id}`, isMissing)
        const property = Object.values(jsonOf(page?.properties)).map(jsonOf).find((value) => value.id === propertyId)
        return fileUrl(listOf(property?.files)[index])
      }))
      return externalId
    }
    const properties: PropertyContext = {
      note: notes.note,
      person: nameOf,
      titleOf: (other) => titles.get(other),
      computed: allPagesOpen,
      hosted: (propertyId, name, url, index) => fileReference(propertyFile(propertyId, name, url, index), id),
    }
    const decoration = (object: Json): { icon?: string; cover?: string } => {
      const icon = jsonOf(object.icon)
      const emoji = emojiOf(icon)
      if (!emoji && icon.type) notes.note('lossy', 'notion-icon-dropped', 'An icon that is a picture is left out; only emoji become icons.')
      const cover = jsonOf(object.cover)
      const url = fileUrl(cover)
      let shown: string | undefined
      if (url && cover.type === 'external') shown = safeUrl(url) ?? undefined
      else if (url) {
        const externalId = `notion-file:${id}/cover`
        const name = unsigned(url)?.split('/').at(-1) || 'cover'
        add(fileOf(externalId, name, url, notionAddress(id), async () => {
          const again = await client.get(`/${object.object === 'database' ? 'databases' : 'pages'}/${id}`, isMissing)
          return fileUrl(again?.cover)
        }))
        shown = fileReference(externalId, id)
      }
      return { ...(emoji && emoji.length <= 16 ? { icon: emoji } : {}), ...(shown ? { cover: shown } : {}) }
    }
    return { notes, files, block, properties, propertyFile, decoration }
  }

  const commentsOf = async (pageId: string): Promise<SourceComment[]> => {
    if (commentsRefused) return []
    const found = await client.list('/comments', { block_id: pageId }, [404]).catch((error: unknown) => {
      if (!(error instanceof MigrationSourceError) || error.code !== 'source-forbidden') throw error
      commentsRefused = true
      return null
    })
    const comments = (found ?? []).flatMap(({ results }) => results)
    await learn(comments.map((comment) => comment.created_by))
    const roots = new Map<string, string>()
    return comments.flatMap((comment) => {
      const key = notionId(comment.id)
      if (!key) return []
      const thread = stringOf(comment.discussion_id)
      const root = roots.get(thread)
      if (!root) roots.set(thread, key)
      const words = richText(comment.rich_text, () => {})
      const attached = listOf(comment.attachments).length
      const body = commentText([paragraphOf(words), ...(attached ? [paragraphOf([textOf(`(Attached in Notion: ${attached})`)])] : [])])
      const author = personOf(comment.created_by)
        ?? (stringOf(jsonOf(comment.display_name).resolved_name) ? { key: '', name: stringOf(jsonOf(comment.display_name).resolved_name) } : undefined)
      return [{
        key,
        ...(root ? { parentKey: root } : {}),
        ...(author ? { author } : {}),
        createdAt: dateOf(comment.created_time),
        updatedAt: dateOf(comment.last_edited_time),
        body,
      }]
    })
  }

  // --- properties -------------------------------------------------------------

  const peopleIn = (properties: Json): unknown[] => Object.values(properties).flatMap((value) => {
    const property = jsonOf(value)
    if (property.type === 'people') return listOf(property.people)
    if (property.type === 'created_by' || property.type === 'last_edited_by') return [property[property.type]]
    return []
  })

  const decodeSafely = (value: string): string => {
    try {
      return decodeURIComponent(value)
    } catch {
      return value
    }
  }

  /** A property with all of its parts. The page itself gives only the first ones. */
  const wholeProperty = async (pageId: string, property: Json): Promise<Json> => {
    const type = stringOf(property.type)
    const given = property[type]
    if (!['relation', 'people', 'rich_text', 'title'].includes(type) || !Array.isArray(given)) return property
    if (property.has_more !== true && given.length < PROPERTY_PARTS) return property
    const id = stringOf(property.id)
    const found = await client.list(`/pages/${pageId}/properties/${encodeURIComponent(decodeSafely(id))}`, {}, isMissing)
    if (!found) return property
    return { ...property, [type]: found.flatMap(({ results }) => results).map((item) => item[type]).filter(isJson), has_more: false }
  }

  const propertyList = async (
    pageId: string, properties: Json, context: PropertyContext, only?: string,
  ): Promise<Block[]> => {
    const items: Array<{ blocks: Block[] }> = []
    for (const [name, value] of Object.entries(properties)) {
      if (jsonOf(value).type === 'title' || (only && jsonOf(value).type !== only)) continue
      const words = propertyValue(await wholeProperty(pageId, jsonOf(value)), context)
      if (words.length) items.push({ blocks: [paragraphOf([{ t: 'mark', m: 'strong', c: [textOf(name)] }, textOf(': '), ...words])] })
    }
    return items.length ? [{ t: 'list', ordered: false, start: 1, items }, { t: 'rule' }] : []
  }

  /** The values of a row for the cells of its Base. */
  const rowValues = async (
    pageId: string, properties: Json, parts: ReturnType<typeof createPageParts>,
  ): Promise<Record<string, SourceCell | null>> => {
    const context: CellContext = {
      person: personOf,
      hosted: parts.propertyFile,
      text: (property) => shownText(propertyValue(property, parts.properties)),
      computed: allPagesOpen,
    }
    const values: [string, SourceCell | null][] = []
    for (const value of Object.values(properties)) {
      const property = jsonOf(value)
      if (property.type === 'title') continue
      if (property.type === 'files' && listOf(property.files).some((file) => file.type === 'external')) {
        parts.notes.note('lossy', 'notion-file-external', 'A link in a files property is no file of this wiki; it stays in the text of the page.')
      }
      if ((property.type === 'formula' || property.type === 'rollup') && !allPagesOpen) {
        parts.notes.note('lossy', 'notion-computed-omitted', 'Formulas and rollups are computed from other pages, so their values are not copied.')
      }
      const cell = cellOf(await wholeProperty(pageId, property), context)
      if (cell !== undefined) values.push([propertyKey(stringOf(property.id)), cell])
    }
    return Object.fromEntries(values)
  }

  // --- pages ------------------------------------------------------------------

  const unread = (ref: NodeRef, code: string, message: string): NotionNode => ({
    title: ref.title,
    children: [],
    page: async (place) => ({
      id: ref.id, title: ref.title || 'Untitled', url: notionAddress(ref.id), ...place,
      blocks: [], issues: [], files: [], problem: { code, message },
    }),
  })

  const provenanceOf = async (object: Json): Promise<NotionPage['provenance']> => {
    await learn([object.created_by, object.last_edited_by])
    const author = personOf(object.created_by)
    const editor = personOf(object.last_edited_by)
    return {
      createdAt: dateOf(object.created_time),
      updatedAt: dateOf(object.last_edited_time),
      ...(author ? { author } : {}),
      ...(editor ? { editor } : {}),
    }
  }

  /** Null for a page in the trash of Notion: it is not imported. */
  const readPage = async (ref: NodeRef): Promise<NotionNode | null> => {
    const page = await client.get(`/pages/${ref.id}`, isMissing)
    if (!page) return unread(ref, 'notion-page-unreadable', 'Notion does not give this page. It may not be shared with the connection of the token.')
    if (page.in_trash === true) return null
    const title = titleOfPage(page) || ref.title || 'Untitled'
    const reading: Reading = { pageId: ref.id, children: [], count: 0, cut: false }
    const blocks = await readBlocks(ref.id, reading, 0, true)
    if (reading.cut) return { ...unread({ ...ref, title }, 'too-complex', 'The page has too many elements to be read.'), children: reading.children }

    return {
      title,
      children: reading.children,
      page: async (place) => {
        const parts = createPageParts(ref.id)
        const properties = jsonOf(page.properties)
        await learn(peopleIn(properties))
        const parent = jsonOf(page.parent)
        const isRow = ['data_source_id', 'database_id'].includes(stringOf(parent.type))
        // A row whose database comes with it has its values in the cells of the Base. Only its files stay in
        // its text, so that they are kept as the files of a page are.
        const dataSource = notionId(parent.data_source_id)
        const isInBase = Boolean(dataSource) && notionId(parent.database_id) === place.parentId
        const row: SourceRow | undefined = isInBase
          ? { base: baseIdOf(dataSource!), values: await rowValues(ref.id, properties, parts) }
          : undefined
        const head = isRow ? await propertyList(ref.id, properties, parts.properties, isInBase ? 'files' : undefined) : []
        const written = [...head, ...blocksOf(blocks, parts.block)]
        const comments = await commentsOf(ref.id)
        const decoration = parts.decoration(page)
        return {
          id: ref.id,
          title,
          url: stringOf(page.url) || notionAddress(ref.id),
          ...place,
          blocks: written,
          issues: parts.notes.list() satisfies MigrationIssue[],
          files: parts.files,
          ...decoration,
          ...(page.is_archived === true ? { status: 'outdated' as const } : {}),
          provenance: await provenanceOf(page),
          comments,
          metadata: { notionKind: 'page' },
          ...(row ? { row } : {}),
        }
      },
    }
  }

  // --- databases --------------------------------------------------------------

  /** One data source of a database: what becomes a Base. */
  interface DataSource {
    readonly id: string
    readonly name: string
    readonly described: Json
    /** The name of the property that holds the titles of the rows. */
    readonly titleColumn: string
    rows: number
  }

  /**
   * The rows of a data source, with their names only. `titleId` is the id of that property:
   * `title` in what was made in Notion, another one in a synced database.
   */
  const readRows = async (dataSourceId: string, titleId: string): Promise<{ rows: Json[]; cut: boolean }> => {
    const query = new URLSearchParams([['filter_properties', decodeSafely(titleId)]])
    const found = await client.search(`/data_sources/${dataSourceId}/query?${query}`, {
      sorts: [{ timestamp: 'created_time', direction: 'ascending' }], archive_status: 'all',
    })
    return {
      rows: found.flatMap(({ results }) => results).filter((row) => row.object === 'page' && row.in_trash !== true),
      cut: found.some(({ answer }) => jsonOf(answer.request_status).type === 'incomplete'),
    }
  }

  /** How many templates a data source has; they are not imported. */
  const templatesOf = async (dataSourceId: string): Promise<number> => {
    let count = 0
    let cursor = ''
    for (let pages = 0; pages < MAX_TEMPLATE_PAGES; pages += 1) {
      const answer = await client.get(`/data_sources/${dataSourceId}/templates`, [400, ...isMissing], cursor ? { start_cursor: cursor } : {})
      if (!answer) break
      count += listOf(answer.templates).length
      cursor = answer.has_more === true ? stringOf(answer.next_cursor) : ''
      if (!cursor) break
    }
    return count
  }

  /** The saved views of a database, or null when Notion does not give them. */
  const viewsOf = async (databaseId: string): Promise<{ readonly views: Json[]; readonly unread: number } | null> => {
    const found = await client.list('/views', { database_id: databaseId }, [400, ...isMissing])
    if (!found) return null
    const listed = found.flatMap(({ results }) => results)
    const views: Json[] = []
    let unread = Math.max(0, listed.length - MAX_VIEWS)
    for (const { id } of listed.slice(0, MAX_VIEWS)) {
      const viewId = notionId(id)
      const view = viewId ? await client.get(`/views/${viewId}`, [400, ...isMissing]) : null
      // A view that the connection may not see comes without its settings.
      if (view && typeof view.configuration === 'object') views.push(view)
      else unread += 1
    }
    return { views, unread }
  }

  const basesOf = async (database: string, title: string, sources: readonly DataSource[]): Promise<NotionBase[]> => {
    if (!sources.length) return []
    const saved = await viewsOf(database)
    const bases: NotionBase[] = []
    for (const source of sources) {
      const notes = createNotes()
      const schema = schemaOf(source.described, { allPagesOpen }, notes.note)
      const views: SourceView[] = []
      const opaque: SourceOpaque[] = [...schema.opaque]
      for (const view of saved?.views ?? []) {
        if ((notionId(view.data_source_id) ?? sources[0]!.id) !== source.id) continue
        const made = viewOf(view, schema)
        if ('view' in made) views.push(made.view)
        else opaque.push(made.opaque)
      }
      if (!saved || saved.unread) {
        notes.note('lossy', 'notion-views-unreadable', saved
          ? 'Notion does not give all views of this database, so some are not imported.'
          : 'Notion does not give the views of this database, so none are imported.')
      }
      const templates = await templatesOf(source.id)
      if (templates) notes.note('unsupported', 'notion-templates', 'The templates of this database are not imported.')
      const name = (sources.length > 1 ? source.name : title).trim() || title
      bases.push({
        externalId: baseIdOf(source.id),
        title: name,
        url: notionAddress(database),
        properties: schema.properties,
        views,
        opaque,
        rows: source.rows,
        templates,
        metadata: { notionDataSourceId: source.id, notionDatabaseId: database, notionVersion: NOTION_VERSION },
        issues: [columnsIssue(source.rows, source.titleColumn, schema.properties), ...notes.list(), ...issuesOfViews(views, opaque)],
      })
    }
    return bases
  }

  const readDatabase = async (ref: NodeRef): Promise<NotionNode | null> => {
    const database = await client.get(`/databases/${ref.id}`, [400, ...isMissing])
    if (!database) {
      return unread(ref, 'notion-page-unreadable',
        'Notion does not give this database. It may be a view of a database that stands elsewhere, or it is not shared with the connection of the token.')
    }
    if (database.in_trash === true) return null
    const title = plainText(database.title).trim() || ref.title || 'Database'

    const sources: DataSource[] = []
    const children: NodeRef[] = []
    let cut = false
    let unreadSources = 0
    for (const source of listOf(database.data_sources)) {
      const id = notionId(source.id)
      const described = id ? await client.get(`/data_sources/${id}`, isMissing) : null
      if (!id || !described) {
        unreadSources += 1
        continue
      }
      const [titleColumn, titleProperty] = Object.entries(jsonOf(described.properties)).find(([, value]) => jsonOf(value).type === 'title') ?? ['Name', {}]
      const found = await readRows(id, stringOf(jsonOf(titleProperty).id) || 'title')
      cut ||= found.cut
      let rows = 0
      for (const row of found.rows) {
        const pageId = notionId(row.id)
        if (!pageId) continue
        rows += 1
        children.push({ id: pageId, kind: 'page', title: titleOfPage(row) || 'Untitled' })
      }
      sources.push({ id, name: stringOf(source.name), described, titleColumn, rows })
    }

    return {
      title,
      children,
      page: async (place) => {
        const parts = createPageParts(ref.id)
        if (cut) parts.notes.note('lossy', 'notion-query-cut', 'Notion gives only the first 10000 rows of a database. The others are missing.')
        if (unreadSources) parts.notes.note('lossy', 'notion-source-unreadable', 'A data source of this database could not be read.')
        // Not the line by which a database that was sent from a wiki is found again.
        const described = listOf(database.description).filter((part) => !MARKER.test(stringOf(part.plain_text)))
        const blocks = databaseBlocks(richText(described, parts.notes.note))
        const decoration = parts.decoration(database)
        const bases = await basesOf(ref.id, title, sources)
        return {
          id: ref.id,
          title,
          url: stringOf(database.url) || notionAddress(ref.id),
          ...place,
          blocks,
          issues: parts.notes.list(),
          files: parts.files,
          ...decoration,
          provenance: await provenanceOf(database),
          metadata: { notionKind: 'database', dataSources: sources.length },
          bases,
        }
      },
    }
  }

  return {
    read: (ref: NodeRef): Promise<NotionNode | null> => (ref.kind === 'database' ? readDatabase(ref) : readPage(ref)),
    /** What the connection of the token may not read at all. */
    get refused(): { readonly users: boolean; readonly comments: boolean } {
      return { users: usersRefused, comments: commentsRefused }
    },
  }
}

export type NotionReader = ReturnType<typeof createNotionReader>
