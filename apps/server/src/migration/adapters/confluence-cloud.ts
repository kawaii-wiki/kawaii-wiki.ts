/**
 * Confluence Cloud through REST API v2 (files and names of people through the
 * two requests of v1 that v2 has no place for, neither of them deprecated).
 * Only GET requests.
 * https://developer.atlassian.com/cloud/confluence/rest/v2/intro/
 */
import { err, ok, validationError } from '@kawaii-wiki/core'
import type { ConnectionAdapter, ConnectionContext, MigrationBatch, MigrationFinding, MigrationInventory, MigrationItem } from '../adapter.ts'
import { type Entry, inBatches } from '../confluence/batch.ts'
import { contentItems, isUnsupported, unsupportedItem, type EmitSettings } from '../confluence/emit.ts'
import { lookup, PAGE_TYPES, type Attachment, type Comment, type ContentNode, type ContentType, type PageData, type Space } from '../confluence/model.ts'
import {
  after, allResults, createRestClient, cursorPages, decodeCursor, encodeCursor, jsonOf, listOf, numberOr, parseSiteUrl,
  textOr, unknownAnswer, type Auth, type Json, type RestClient,
} from '../confluence/rest.ts'
import { capabilities, countFinding, countNodes, inventory, parseJiraUrl, parseSpaceKeys } from '../confluence/shared.ts'
import { createContentTree, type ContentTree } from '../confluence/tree.ts'

const AUTH = ['api-token', 'bearer'] as const
const BODY_FORMATS = ['storage', 'atlas_doc_format'] as const
const API = '/api/v2'
/** The largest page of a list of names, and of a list with texts. */
const NAMES = '250'
const TEXTS = '10'
const DESCENDANT_DEPTH = 10
const USERS_PER_REQUEST = 100
const MAX_DISCOVERED = 100_000

interface Options {
  /** The address of the site up to `/wiki`, which links in pages begin with. */
  readonly site: string
  readonly spaces: readonly string[]
  readonly auth: (typeof AUTH)[number]
  readonly email?: string
  readonly cloudId?: string
  readonly bodyFormat: (typeof BODY_FORMATS)[number]
  readonly customContentTypes: readonly string[]
  readonly jiraUrl?: string
}

type Context = ConnectionContext<Options>

const clientFor = ({ http, options, secrets }: Context): RestClient => {
  const token = secrets.token ?? ''
  const auth: Auth = options.auth === 'bearer' ? { kind: 'bearer', token } : { kind: 'basic', user: options.email ?? '', secret: token }
  // OAuth and scoped API tokens go through the gateway of Atlassian, not the address of the site.
  const base = options.auth === 'bearer' ? `https://api.atlassian.com/ex/confluence/${options.cloudId}/wiki` : options.site
  return createRestClient(http, base, auth)
}

interface SiteSpace extends Space {
  readonly id: string
}

interface Site {
  readonly tree: ContentTree
  readonly spaces: readonly SiteSpace[]
  readonly missing: readonly string[]
  /** Nodes whose restrictions could not be read, and count as restricted. */
  readonly unknownRestrictions: number
}

const TYPES: Readonly<Record<string, ContentType>> = {
  page: 'page', folder: 'folder', whiteboard: 'whiteboard', database: 'database', embed: 'embed',
}

const webAddress = (options: Options, links: unknown): string | undefined => {
  const path = textOr(jsonOf(links).webui)
  return path?.startsWith('/') ? `${options.site}${path}` : undefined
}

const pageNode = (result: Json, spaceKey: string, options: Options, type: ContentType): ContentNode => {
  const id = textOr(result.id)
  const title = textOr(result.title)
  if (!id || title === undefined) throw unknownAnswer()
  return {
    id,
    type: type === 'page' && result.subtype === 'live' ? 'live' : type,
    title,
    spaceKey,
    parentId: textOr(result.parentId),
    position: numberOr(result.position) ?? numberOr(result.childPosition),
    day: type === 'blogpost' ? textOr(result.createdAt)?.slice(0, 10) : undefined,
    archived: result.status === 'archived',
    url: webAddress(options, result._links),
  }
}

/** What stands in the tree below the home page of a space, besides pages: folders, whiteboards and the like. */
const discover = async (client: RestClient, context: Context, space: SiteSpace, nodes: Map<string, ContentNode>): Promise<void> => {
  const rest: Array<{ type: string; id: string }> = space.homeId ? [{ type: 'page', id: space.homeId }] : []
  const queued = new Set(rest.map(({ id }) => id))
  for (let at = 0; at < rest.length && nodes.size < MAX_DISCOVERED; at += 1) {
    const { type, id } = rest[at]!
    for await (const page of cursorPages(client, `${API}/${type}s/${encodeURIComponent(id)}/descendants`, { depth: String(DESCENDANT_DEPTH), limit: NAMES })) {
      for (const result of page.results) {
        context.signal.throwIfAborted()
        const found = lookup(TYPES, textOr(result.type) ?? '')
        const childId = textOr(result.id)
        if (!found || !childId) continue
        // The answer ends at this depth; go on from there.
        if (numberOr(result.depth) === DESCENDANT_DEPTH && !queued.has(childId) && queued.size < MAX_DISCOVERED) {
          queued.add(childId)
          rest.push({ type: found, id: childId })
        }
        if (found !== 'page' && !nodes.has(childId)) nodes.set(childId, pageNode(result, space.key, context.options, found))
      }
    }
  }
  // Parents that are not below the home page, such as a folder at the top.
  const unknown = [...nodes.values()]
  for (let at = 0; at < unknown.length && nodes.size < MAX_DISCOVERED; at += 1) {
    const node = unknown[at]!
    if (!node.parentId || nodes.has(node.parentId) || node.spaceKey !== space.key) continue
    for (const type of ['folder', 'whiteboard', 'database', 'embed'] as const) {
      const answer = await client.get(`${API}/${type}s/${encodeURIComponent(node.parentId)}`, {}, [400, 404])
      if (!answer) continue
      const parent = pageNode(answer, space.key, context.options, type)
      nodes.set(parent.id, parent)
      unknown.push(parent)
      break
    }
  }
}

/** Where the API says who may view a node. Smart links and contents of apps have no such place. */
const STATE_LISTS: Partial<Record<ContentType, string>> = {
  page: 'pages', live: 'pages', blogpost: 'blogposts', folder: 'folders', whiteboard: 'whiteboards', database: 'databases',
}

/** The pages and everything above them: what decides who may see a page. */
const deciding = (nodes: ReadonlyMap<string, ContentNode>): ReadonlySet<string> => {
  const found = new Set<string>()
  for (const node of nodes.values()) {
    if (!PAGE_TYPES.has(node.type)) continue
    for (let next: ContentNode | undefined = node; next && !found.has(next.id); next = next.parentId === undefined ? undefined : nodes.get(next.parentId)) {
      found.add(next.id)
    }
  }
  return found
}

/**
 * Marks what not everyone may view. The API gives the state of one node without
 * what it inherits, so each of them is asked, folders and whiteboards too: their
 * titles stand in lists of pages. What cannot be asked counts as restricted.
 * Returns how many of the nodes that decide about a page could not be asked.
 */
const markRestricted = async (client: RestClient, context: Context, nodes: Map<string, ContentNode>): Promise<number> => {
  const needed = deciding(nodes)
  let unknown = 0
  for (const node of nodes.values()) {
    context.signal.throwIfAborted()
    const list = STATE_LISTS[node.type]
    const answer = list ? await client.get(`${API}/${list}/${encodeURIComponent(node.id)}/restriction-state`, {}, [403, 404]) : null
    const state = textOr(answer?.state)
    if (state === 'OPEN' || state === 'EDIT_RESTRICTED') continue
    if (state !== 'VIEW_RESTRICTED' && needed.has(node.id)) unknown += 1
    nodes.set(node.id, { ...node, restricted: true })
  }
  return unknown
}

const listPath = (space: SiteSpace, list: 'pages' | 'blogposts'): string => `${API}/spaces/${encodeURIComponent(space.id)}/${list}`

const readSite = async (client: RestClient, context: Context): Promise<Site> => {
  const { options, signal } = context
  const found = await allResults(client, `${API}/spaces`, { keys: options.spaces.join(','), limit: NAMES })
  const spaces = found.map((space): SiteSpace => {
    const id = textOr(space.id)
    const key = textOr(space.key)
    if (!id || !key) throw unknownAnswer()
    return { id, key, name: textOr(space.name) ?? key, homeId: textOr(space.homepageId) }
  }).sort((a, b) => a.key.localeCompare(b.key, 'en'))
  const have = new Set(spaces.map(({ key }) => key.toLowerCase()))

  const nodes = new Map<string, ContentNode>()
  for (const space of spaces) {
    for (const [list, type] of [['pages', 'page'], ['blogposts', 'blogpost']] as const) {
      for await (const page of cursorPages(client, listPath(space, list), { limit: NAMES, sort: 'id' })) {
        signal.throwIfAborted()
        for (const result of page.results) {
          const node = pageNode(result, space.key, options, type)
          nodes.set(node.id, node)
        }
      }
    }
    await discover(client, context, space, nodes)
    for (const customType of options.customContentTypes) {
      for await (const page of cursorPages(client, `${API}/spaces/${encodeURIComponent(space.id)}/custom-content`, { type: customType, limit: NAMES })) {
        signal.throwIfAborted()
        for (const result of page.results) {
          const node = pageNode(result, space.key, options, 'custom')
          if (!nodes.has(node.id)) nodes.set(node.id, node)
        }
      }
    }
  }
  const unknownRestrictions = await markRestricted(client, context, nodes)
  return {
    spaces,
    tree: createContentTree(spaces, [...nodes.values()]),
    missing: options.spaces.filter((key) => !have.has(key.toLowerCase())),
    unknownRestrictions,
  }
}

const contentPath = (node: ContentNode): string =>
  `${API}/${node.type === 'blogpost' ? 'blogposts' : 'pages'}/${encodeURIComponent(node.id)}`

const attachmentsOf = async (client: RestClient, options: Options, node: ContentNode): Promise<Attachment[]> =>
  (await allResults(client, `${contentPath(node)}/attachments`, { limit: NAMES })).map((file) => {
    const id = textOr(file.id)
    const title = textOr(file.title)
    if (!id || !title) throw unknownAnswer()
    const version = jsonOf(file.version)
    const link = textOr(file.webuiLink)
    return {
      id,
      pageId: node.id,
      title,
      mediaType: textOr(file.mediaType),
      fileId: textOr(file.fileId),
      size: numberOr(file.fileSize),
      version: numberOr(version.number),
      comment: textOr(file.comment),
      creatorId: textOr(version.authorId),
      createdAt: textOr(version.createdAt) ?? textOr(file.createdAt),
      url: link?.startsWith('/') ? `${options.site}${link}` : undefined,
      load: (maxBytes) =>
        client.bytes(`/rest/api/content/${encodeURIComponent(node.id)}/child/attachment/${encodeURIComponent(id)}/download`, maxBytes),
    }
  })

const commentsOf = async (client: RestClient, node: ContentNode): Promise<Comment[]> => {
  const read = async (kind: 'footer' | 'inline'): Promise<Comment[]> =>
    (await allResults(client, `${contentPath(node)}/${kind}-comments`, { limit: NAMES })).map((comment) => {
      const properties = jsonOf(comment.properties)
      const version = jsonOf(comment.version)
      return {
        id: textOr(comment.id) ?? '',
        kind,
        authorId: textOr(version.authorId),
        createdAt: textOr(version.createdAt),
        resolved: comment.resolutionStatus === 'resolved',
        markerRef: textOr(properties.inlineMarkerRef) ?? textOr(properties['inline-marker-ref']),
        originalSelection: textOr(properties.inlineOriginalSelection) ?? textOr(properties['inline-original-selection']),
      }
    })
  return [...await read('footer'), ...await read('inline')]
}

/** Names for the account ids that pages mention. Without permission to look people up, there are none. */
const createPeople = (client: RestClient) => {
  const names = new Map<string, string>()
  const asked = new Set<string>()
  let refused = false
  return {
    async learn(ids: readonly string[]): Promise<void> {
      const fresh = [...new Set(ids)].filter((id) => id && !asked.has(id))
      for (let at = 0; at < fresh.length && !refused; at += USERS_PER_REQUEST) {
        const some = fresh.slice(at, at + USERS_PER_REQUEST)
        for (const id of some) asked.add(id)
        const answer = await client.get('/rest/api/user/bulk', { accountId: some }, [400, 401, 403, 404])
        if (!answer) refused = true
        for (const user of listOf(answer?.results)) {
          const id = textOr(user.accountId)
          const name = textOr(user.displayName) ?? textOr(user.publicName)
          if (id && name) names.set(id, name)
        }
      }
    },
    nameOf: (id: string) => names.get(id),
  }
}

const mentionedIn = (body: string): string[] =>
  [...body.matchAll(/ri:account-id="([^"<>]{1,128})"/g)].map((match) => match[1]!)

const listsOf = (site: Site): Array<{ space: SiteSpace; list: 'pages' | 'blogposts' }> =>
  site.spaces.flatMap((space) => [{ space, list: 'pages' as const }, { space, list: 'blogposts' as const }])

async function* entries(context: Context, cursor: string | null): AsyncGenerator<Entry> {
  const { options, limits, signal } = context
  const client = clientFor(context)
  const site = await readSite(client, context)
  const people = createPeople(client)
  const settings: EmitSettings = { tree: site.tree, limits, base: options.site, jiraUrl: options.jiraUrl, userName: people.nameOf }
  const lists = listsOf(site)
  const start = decodeCursor(cursor)

  const dataOf = async (node: ContentNode, result: Json): Promise<PageData> => {
    const written = jsonOf(jsonOf(result.body)[options.bodyFormat]).value
    const value = typeof written === 'string' ? written : null
    const version = jsonOf(result.version)
    const authorId = textOr(result.authorId)
    await people.learn([...(authorId ? [authorId] : []), ...(value ? mentionedIn(value) : [])])
    const labels = await allResults(client, `${contentPath(node)}/labels`, { limit: NAMES })
    const properties = await allResults(client, `${contentPath(node)}/properties`, { limit: NAMES })
    return {
      // An empty page has an empty text, and ADF without one has none.
      body: value ? { format: options.bodyFormat === 'storage' ? 'storage' : 'adf', value } : null,
      authorId,
      author: authorId ? people.nameOf(authorId) : undefined,
      ownerId: textOr(result.ownerId),
      createdAt: textOr(result.createdAt),
      updatedAt: textOr(version.createdAt),
      version: numberOr(version.number),
      labels: labels.filter((label) => label.prefix !== 'my').flatMap((label) => textOr(label.name) ?? []),
      properties: Object.fromEntries(properties.flatMap((property) => {
        const key = textOr(property.key)
        return key ? [[key, typeof property.value === 'string' ? property.value : JSON.stringify(property.value ?? null)]] : []
      })),
      comments: await commentsOf(client, node),
      attachments: await attachmentsOf(client, options, node),
    }
  }

  for (let at = start.list; at < lists.length; at += 1) {
    const { space, list } = lists[at]!
    const resumed = at === start.list
    const query = { limit: TEXTS, sort: 'id', 'body-format': options.bodyFormat }
    for await (const page of cursorPages(client, listPath(space, list), query, resumed ? start.page : null)) {
      for (const result of after(page.results, resumed && page.cursor === start.page ? start.last : '')) {
        signal.throwIfAborted()
        const node = site.tree.byId(textOr(result.id) ?? '')
        // Made after the tree was read: the next import brings it.
        if (!node) continue
        const data = await dataOf(node, result)
        yield {
          items: () => contentItems(node, data, settings),
          size: data.body && data.body.format !== 'html' ? data.body.value.length : 0,
          cursor: encodeCursor({ list: at, page: page.cursor, last: node.id }),
        }
      }
    }
  }

  const others = site.tree.nodes.filter(isUnsupported).sort((a, b) => a.id.localeCompare(b.id, 'en'))
  const done = start.list === lists.length ? others.findIndex((node) => node.id === start.last) : -1
  for (const node of others.slice(done + 1)) {
    yield { items: (): MigrationItem[] => [unsupportedItem(node)], size: 0, cursor: encodeCursor({ list: lists.length, page: null, last: node.id }) }
  }
}

async function* read(context: Context, cursor: string | null): AsyncGenerator<MigrationBatch> {
  yield* inBatches(entries(context, cursor), context.signal)
}

const preflight = async (context: Context): Promise<MigrationInventory> => {
  const { options, limits, signal } = context
  const client = clientFor(context)
  const site = await readSite(client, context)
  const { pages, unsupported } = countNodes(site.tree)
  let assets = 0
  let bytes = 0
  let restricted = 0
  for (const node of site.tree.nodes.filter(({ type }) => PAGE_TYPES.has(type))) {
    signal.throwIfAborted()
    if (site.tree.isRestricted(node)) restricted += 1
    // Counting more than a job may bring would only take requests.
    if (assets > limits.items) continue
    const files = await attachmentsOf(client, options, node)
    assets += new Set(files.map(({ title }) => title)).size
    bytes += files.reduce((sum, file) => sum + (file.size ?? 0), 0)
  }
  const findings: MigrationFinding[] = [
    ...(site.missing.length ? [{ severity: 'blocker' as const, code: 'space-missing', message: `The account finds no space with this key: ${site.missing.join(', ')}` }] : []),
    ...(client.deprecated ? [{ severity: 'warning' as const, code: 'api-deprecated', message: 'The source says that the API this importer reads is going to be removed.' }] : []),
    ...countFinding('warning', 'restrictions-unknown', 'The restrictions of some pages could not be read. They count as restricted.', site.unknownRestrictions),
    { severity: 'info', code: 'history-skipped', message: 'Only the current version of each page is imported.' },
    { severity: 'info', code: 'comments-skipped', message: 'Comments are counted in the report and not imported.' },
    { severity: 'info', code: 'api-capability', message: `Reading REST API v2 with pages as ${options.bodyFormat === 'storage' ? 'storage format' : 'ADF'}.` },
  ]
  return inventory({ pages, assets, unsupported, bytes }, limits, findings, restricted, {
    sourceId: `confluence:${options.site}`,
    sourceVersion: 'Confluence Cloud, REST API v2',
  })
}

export const confluenceCloudAdapter: ConnectionAdapter<Options> = {
  id: 'confluence-cloud',
  version: 1,
  input: 'connection',
  fields: [
    { name: 'baseUrl', kind: 'url', required: true },
    { name: 'spaces', kind: 'text', required: true },
    { name: 'auth', kind: 'choice', choices: AUTH },
    { name: 'email', kind: 'text' },
    { name: 'cloudId', kind: 'text' },
    { name: 'token', kind: 'secret', required: true },
    { name: 'bodyFormat', kind: 'choice', choices: BODY_FORMATS },
    { name: 'customContentTypes', kind: 'text' },
    { name: 'jiraUrl', kind: 'url' },
  ],
  capabilities: capabilities({}),
  parseOptions: (values) => {
    const given = parseSiteUrl(values.baseUrl)
    if (!given.ok) return given
    if (!given.value.startsWith('https:')) return err(validationError('The address of Confluence Cloud must start with https://', 'baseUrl'))
    const spaces = parseSpaceKeys(values.spaces, true)
    if (!spaces.ok) return spaces
    const jiraUrl = parseJiraUrl(values.jiraUrl)
    if (!jiraUrl.ok) return jiraUrl
    const auth = values.auth === 'bearer' ? 'bearer' : 'api-token'
    const email = String(values.email ?? '').trim()
    const cloudId = String(values.cloudId ?? '').trim()
    if (auth === 'api-token' && !email) return err(validationError('Enter the email address that the API token belongs to', 'email'))
    if (auth === 'bearer' && !/^[A-Za-z0-9-]{8,64}$/.test(cloudId)) return err(validationError('Enter the cloud ID of the site', 'cloudId'))
    const customContentTypes = String(values.customContentTypes ?? '').split(/[\s,]+/).filter(Boolean)
    if (customContentTypes.length > 20 || customContentTypes.some((type) => type.length > 255)) {
      return err(validationError('Enter at most 20 types of app content', 'customContentTypes'))
    }
    const site = given.value.endsWith('/wiki') ? given.value : `${given.value}/wiki`
    return ok({
      site, spaces: spaces.value, auth, email: email || undefined, cloudId: cloudId || undefined,
      bodyFormat: values.bodyFormat === 'atlas_doc_format' ? 'atlas_doc_format' : 'storage',
      customContentTypes, jiraUrl: jiraUrl.value,
    })
  },
  preflight,
  read,
}
