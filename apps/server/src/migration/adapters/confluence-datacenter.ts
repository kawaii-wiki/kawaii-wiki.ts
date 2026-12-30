/**
 * Confluence Data Center (and Server) through its REST API, with a personal
 * access token or a user name and password. Only GET requests.
 * https://developer.atlassian.com/server/confluence/rest/
 */
import { err, ok, validationError } from '@kawaii-wiki/core'
import type { ConnectionAdapter, ConnectionContext, MigrationBatch, MigrationFinding, MigrationInventory } from '../adapter.ts'
import { MigrationSourceError } from '../errors.ts'
import { type Entry, inBatches } from '../confluence/batch.ts'
import { contentItems, type EmitSettings } from '../confluence/emit.ts'
import type { Attachment, Comment, ContentNode, PageData, Space } from '../confluence/model.ts'
import {
  after, createRestClient, cursorPages, decodeCursor, encodeCursor, jsonOf, listOf, numberOr, offsetPages, parseSiteUrl,
  textOr, unknownAnswer, type Auth, type Json, type ListPage, type RestClient,
} from '../confluence/rest.ts'
import { capabilities, countFinding, countNodes, inventory, parseJiraUrl, parseSpaceKeys } from '../confluence/shared.ts'
import { createContentTree, type ContentTree } from '../confluence/tree.ts'
import { dataCenterSupport, versionFindings } from '../confluence/versions.ts'

const AUTH = ['token', 'basic'] as const
const API = '/rest/api'
const CONTENT = `${API}/content`
const NAMES = 100
const TEXTS = 10
const RESTRICTIONS = 'restrictions.read.restrictions.user,restrictions.read.restrictions.group'
const TYPES = ['page', 'blogpost'] as const

interface Options {
  readonly base: string
  readonly spaces: readonly string[]
  readonly auth: (typeof AUTH)[number]
  readonly username?: string
  readonly allowUntested: boolean
  readonly jiraUrl?: string
}

type Context = ConnectionContext<Options>

const clientFor = ({ http, options, secrets }: Context): RestClient => {
  const secret = secrets.token ?? ''
  const auth: Auth = options.auth === 'basic' ? { kind: 'basic', user: options.username ?? '', secret } : { kind: 'bearer', token: secret }
  return createRestClient(http, options.base, auth)
}

/** Null when the server does not say; older than 9.2 it may not. */
const serverVersion = async (client: RestClient): Promise<string | undefined> =>
  textOr((await client.get(`${API}/server-information`, {}, [404]))?.version)?.slice(0, 40)

/** A list of all content of a space: by cursor where the server has it, else by position. */
interface Listing {
  readonly space: Space
  /** Null for the list that holds every type. */
  readonly type: (typeof TYPES)[number] | null
}

const contentPages = (
  client: RestClient, { space, type }: Listing, expand: string, size: number, from: string | null,
): AsyncGenerator<ListPage> =>
  type === null
    ? cursorPages(client, `${CONTENT}/scan`, { spaceKey: space.key, expand, limit: String(size), status: 'current' }, from)
    : offsetPages(client, CONTENT, { spaceKey: space.key, type, expand, status: 'current' }, size, Number(from ?? 0))

/** Whether the server lists content by cursor; 7.x before 7.18 does not. */
const hasScan = async (client: RestClient, space: Space): Promise<boolean> =>
  (await client.get(`${CONTENT}/scan`, { spaceKey: space.key, limit: '1' }, [404])) !== null

const listingsOf = async (client: RestClient, spaces: readonly Space[]): Promise<Listing[]> => {
  const scans = spaces.length > 0 && await hasScan(client, spaces[0]!)
  return spaces.flatMap((space): Listing[] => (scans ? [{ space, type: null }] : TYPES.map((type) => ({ space, type }))))
}

/** True or false by the restrictions that came with the content; undefined when none came. */
const restrictedIn = (restrictions: unknown): boolean | undefined => {
  const lists = jsonOf(jsonOf(jsonOf(restrictions).read).restrictions)
  const user = jsonOf(lists.user).results
  const group = jsonOf(lists.group).results
  return Array.isArray(user) && Array.isArray(group) ? user.length > 0 || group.length > 0 : undefined
}

const nodeOf = (result: Json, type: (typeof TYPES)[number], spaceKey: string, base: string): ContentNode => {
  const id = textOr(result.id)
  const title = textOr(result.title)
  if (!id || title === undefined) throw unknownAnswer()
  const webui = textOr(jsonOf(result._links).webui)
  return {
    id,
    type,
    title,
    spaceKey,
    parentId: textOr(listOf(result.ancestors).at(-1)?.id),
    position: numberOr(jsonOf(result.extensions).position),
    day: type === 'blogpost' ? textOr(jsonOf(result.history).createdDate)?.slice(0, 10) : undefined,
    url: webui?.startsWith('/') ? `${base}${webui}` : undefined,
  }
}

const typeOf = (result: Json): (typeof TYPES)[number] | null => (result.type === 'page' || result.type === 'blogpost' ? result.type : null)

interface Site {
  readonly tree: ContentTree
  readonly listings: readonly Listing[]
  readonly missing: readonly string[]
  /** Pages whose restrictions could not be read, and count as restricted. */
  readonly unknownRestrictions: number
}

const readSite = async (client: RestClient, context: Context): Promise<Site> => {
  const { options, signal } = context
  const spaces: Space[] = []
  const missing: string[] = []
  for (const key of [...options.spaces].sort((a, b) => a.localeCompare(b, 'en'))) {
    const space = await client.get(`${API}/space/${encodeURIComponent(key)}`, { expand: 'homepage' }, [404])
    if (!space) missing.push(key)
    else spaces.push({ key: textOr(space.key) ?? key, name: textOr(space.name) ?? key, homeId: textOr(jsonOf(space.homepage).id) })
  }
  const listings = await listingsOf(client, spaces)
  const nodes = new Map<string, ContentNode>()
  const above = new Map<string, readonly string[]>()
  let unknownRestrictions = 0
  for (const listing of listings) {
    const expand = `ancestors,extensions.position,history,${RESTRICTIONS}`
    for await (const page of contentPages(client, listing, expand, NAMES, null)) {
      for (const result of page.results) {
        signal.throwIfAborted()
        const type = typeOf(result)
        if (!type) continue
        const node = nodeOf(result, type, listing.space.key, options.base)
        let restricted = restrictedIn(result.restrictions)
        if (restricted === undefined) {
          const answer = await client.get(`${CONTENT}/${encodeURIComponent(node.id)}/restriction/byOperation`, { expand: RESTRICTIONS }, [403, 404])
          restricted = restrictedIn(answer)
          if (restricted === undefined) unknownRestrictions += 1
        }
        // Without the list of its ancestors, a page may lie below a restricted one.
        if (type === 'page' && restricted === false && !Array.isArray(result.ancestors)) {
          restricted = undefined
          unknownRestrictions += 1
        }
        // What cannot be known is treated as restricted.
        nodes.set(node.id, { ...node, restricted: restricted ?? true })
        above.set(node.id, listOf(result.ancestors).map((ancestor) => textOr(ancestor.id) ?? ''))
      }
    }
  }
  // Each ancestor is asked, not only the parent: one that the lists did not give may hide what is below it.
  for (const [id, ancestors] of above) {
    const node = nodes.get(id)!
    if (!node.restricted && ancestors.some((ancestor) => nodes.get(ancestor)?.restricted !== false)) nodes.set(id, { ...node, restricted: true })
  }
  return { tree: createContentTree(spaces, [...nodes.values()]), listings, missing, unknownRestrictions }
}

const attachmentsOf = async (client: RestClient, options: Options, node: ContentNode): Promise<Attachment[]> => {
  const found: Attachment[] = []
  const path = `${CONTENT}/${encodeURIComponent(node.id)}/child/attachment`
  for await (const page of offsetPages(client, path, { expand: 'version,metadata,extensions' }, NAMES)) {
    for (const file of page.results) {
      const title = textOr(file.title)
      const download = textOr(jsonOf(file._links).download)
      if (!title || !download) throw unknownAnswer()
      const version = jsonOf(file.version)
      const by = jsonOf(version.by)
      const webui = textOr(jsonOf(file._links).webui)
      found.push({
        id: textOr(file.id),
        pageId: node.id,
        title,
        mediaType: textOr(jsonOf(file.metadata).mediaType) ?? textOr(jsonOf(file.extensions).mediaType),
        size: numberOr(jsonOf(file.extensions).fileSize),
        version: numberOr(version.number),
        comment: textOr(jsonOf(file.metadata).comment) ?? textOr(jsonOf(file.extensions).comment),
        creatorId: textOr(by.userKey) ?? textOr(by.username),
        createdAt: textOr(version.when),
        url: webui?.startsWith('/') ? `${options.base}${webui}` : undefined,
        load: (maxBytes) => client.bytes(download, maxBytes),
      })
    }
  }
  return found
}

const commentsOf = async (client: RestClient, node: ContentNode): Promise<Comment[]> => {
  const found: Comment[] = []
  const path = `${CONTENT}/${encodeURIComponent(node.id)}/child/comment`
  const expand = 'extensions.inlineProperties,extensions.resolution,extensions.location,history,ancestors'
  for await (const page of offsetPages(client, path, { expand, depth: 'all' }, NAMES)) {
    for (const comment of page.results) {
      const extensions = jsonOf(comment.extensions)
      const inline = jsonOf(extensions.inlineProperties)
      const history = jsonOf(comment.history)
      found.push({
        id: textOr(comment.id) ?? '',
        kind: extensions.location === 'inline' ? 'inline' : 'footer',
        parentId: textOr(listOf(comment.ancestors).at(-1)?.id),
        authorId: textOr(jsonOf(history.createdBy).userKey) ?? textOr(jsonOf(history.createdBy).username),
        createdAt: textOr(history.createdDate),
        resolved: jsonOf(extensions.resolution).status === 'resolved' || extensions.location === 'resolved',
        markerRef: textOr(inline.markerRef),
        originalSelection: textOr(inline.originalSelection),
      })
    }
  }
  return found
}

const propertiesOf = async (client: RestClient, node: ContentNode): Promise<Record<string, string>> => {
  const properties: Array<[string, string]> = []
  for await (const page of offsetPages(client, `${CONTENT}/${encodeURIComponent(node.id)}/property`, { expand: 'version' }, NAMES)) {
    for (const property of page.results) {
      const key = textOr(property.key)
      if (key) properties.push([key, typeof property.value === 'string' ? property.value : JSON.stringify(property.value ?? null)])
    }
  }
  return Object.fromEntries(properties)
}

/** Names of people whom pages mention by key or user name. */
const createPeople = (client: RestClient) => {
  const names = new Map<string, string>()
  const asked = new Set<string>()
  return {
    async learn(body: string): Promise<void> {
      for (const [, attribute, id] of body.matchAll(/ri:(userkey|username)="([^"<>&]{1,255})"/g)) {
        if (!id || asked.has(id)) continue
        asked.add(id)
        const user = await client.get(`${API}/user`, { [attribute === 'userkey' ? 'key' : 'username']: id }, [400, 401, 403, 404])
        const name = textOr(user?.displayName)
        if (name) names.set(id, name)
      }
    },
    nameOf: (id: string) => names.get(id),
  }
}

const refuseUnknownVersion = async (client: RestClient, options: Options): Promise<void> => {
  if (!options.allowUntested && dataCenterSupport(await serverVersion(client)) === 'unsupported') {
    throw new MigrationSourceError('version-unsupported', 'The version of the source is not one that this importer was made for.')
  }
}

async function* entries(context: Context, cursor: string | null): AsyncGenerator<Entry> {
  const { options, limits, signal } = context
  const client = clientFor(context)
  await refuseUnknownVersion(client, options)
  const site = await readSite(client, context)
  const people = createPeople(client)
  const settings: EmitSettings = { tree: site.tree, limits, base: options.base, jiraUrl: options.jiraUrl, userName: people.nameOf }
  const start = decodeCursor(cursor)

  const dataOf = async (node: ContentNode, result: Json): Promise<PageData> => {
    const value = jsonOf(jsonOf(result.body).storage).value
    const history = jsonOf(result.history)
    const version = jsonOf(result.version)
    const author = jsonOf(history.createdBy)
    if (typeof value === 'string') await people.learn(value)
    return {
      body: typeof value === 'string' && value ? { format: 'storage', value } : null,
      authorId: textOr(author.userKey) ?? textOr(author.username),
      author: textOr(author.displayName),
      createdAt: textOr(history.createdDate),
      updatedAt: textOr(version.when),
      version: numberOr(version.number),
      labels: listOf(jsonOf(jsonOf(result.metadata).labels).results)
        .filter((label) => label.prefix !== 'my').flatMap((label) => textOr(label.name) ?? []),
      properties: await propertiesOf(client, node),
      comments: await commentsOf(client, node),
      attachments: await attachmentsOf(client, options, node),
    }
  }

  for (let at = start.list; at < site.listings.length; at += 1) {
    const resumed = at === start.list
    const expand = 'body.storage,version,history,metadata.labels'
    for await (const page of contentPages(client, site.listings[at]!, expand, TEXTS, resumed ? start.page : null)) {
      for (const result of after(page.results, resumed && page.cursor === start.page ? start.last : '')) {
        signal.throwIfAborted()
        const node = site.tree.byId(textOr(result.id) ?? '')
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
}

async function* read(context: Context, cursor: string | null): AsyncGenerator<MigrationBatch> {
  yield* inBatches(entries(context, cursor), context.signal)
}

const preflight = async (context: Context): Promise<MigrationInventory> => {
  const { options, limits, signal } = context
  const client = clientFor(context)
  const version = await serverVersion(client)
  const site = await readSite(client, context)
  const { pages, unsupported, restricted } = countNodes(site.tree)
  let assets = 0
  let bytes = 0
  for (const node of site.tree.nodes) {
    signal.throwIfAborted()
    // Counting more than a job may bring would only take requests.
    if (assets > limits.items) break
    const files = await attachmentsOf(client, options, node)
    assets += new Set(files.map(({ title }) => title)).size
    bytes += files.reduce((sum, file) => sum + (file.size ?? 0), 0)
  }
  const findings: MigrationFinding[] = [
    ...versionFindings(version, options.allowUntested),
    ...(site.missing.length ? [{ severity: 'blocker' as const, code: 'space-missing', message: `The account finds no space with this key: ${site.missing.join(', ')}` }] : []),
    ...(client.deprecated ? [{ severity: 'warning' as const, code: 'api-deprecated', message: 'The source says that the API this importer reads is going to be removed.' }] : []),
    ...countFinding('warning', 'restrictions-unknown', 'The restrictions of some pages could not be read. They count as restricted.', site.unknownRestrictions),
    { severity: 'info', code: 'history-skipped', message: 'Only the current version of each page is imported.' },
    { severity: 'info', code: 'comments-skipped', message: 'Comments are counted in the report and not imported.' },
    {
      severity: 'info',
      ...(site.listings.every(({ type }) => type === null)
        ? { code: 'paging-cursor', message: 'The server lists content by cursor.' }
        : { code: 'paging-position', message: 'The server lists content by position only.' }),
    },
  ]
  return inventory({ pages, assets, unsupported, bytes }, limits, findings, restricted, {
    sourceId: `confluence:${options.base}`,
    sourceVersion: `Confluence ${version ?? 'of an unknown version'}, REST API`,
  })
}

export const confluenceDataCenterAdapter: ConnectionAdapter<Options> = {
  id: 'confluence-datacenter',
  version: 1,
  input: 'connection',
  fields: [
    { name: 'baseUrl', kind: 'url', required: true },
    { name: 'spaces', kind: 'text', required: true },
    { name: 'auth', kind: 'choice', choices: AUTH },
    { name: 'username', kind: 'text' },
    { name: 'token', kind: 'secret', required: true },
    { name: 'allowUntested', kind: 'flag' },
    { name: 'jiraUrl', kind: 'url' },
  ],
  capabilities: capabilities({ whiteboards: 'none' }),
  parseOptions: (values) => {
    const base = parseSiteUrl(values.baseUrl)
    if (!base.ok) return base
    const spaces = parseSpaceKeys(values.spaces, true)
    if (!spaces.ok) return spaces
    const jiraUrl = parseJiraUrl(values.jiraUrl)
    if (!jiraUrl.ok) return jiraUrl
    const auth = values.auth === 'basic' ? 'basic' : 'token'
    const username = String(values.username ?? '').trim()
    if (auth === 'basic' && !username) return err(validationError('Enter the user name', 'username'))
    return ok({
      base: base.value, spaces: spaces.value, auth, username: username || undefined,
      allowUntested: values.allowUntested === true, jiraUrl: jiraUrl.value,
    })
  },
  preflight,
  read,
}
