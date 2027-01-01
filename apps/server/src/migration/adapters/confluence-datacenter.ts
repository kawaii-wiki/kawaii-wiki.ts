/**
 * Confluence Data Center (and Server) through its REST API, with a personal
 * access token or a user name and password. Only GET requests.
 * https://developer.atlassian.com/server/confluence/rest/
 */
import { err, ok, validationError } from '@kawaii-wiki/core'
import type { ConnectionAdapter, ConnectionContext, MigrationBatch, MigrationFinding, MigrationInventory, SourcePrincipal } from '../adapter.ts'
import { MigrationSourceError } from '../errors.ts'
import { type Entry, inBatches } from '../confluence/batch.ts'
import { contentItems, namedAttachments, textSize, type EmitSettings } from '../confluence/emit.ts'
import {
  lookup, MAX_COMMENTS, type Attachment, type Comment, type ContentNode, type OwnRestriction, type PageData, type PageVersion, type Restriction,
  type Space,
} from '../confluence/model.ts'
import {
  after, createRestClient, cursorPages, decodeCursor, encodeCursor, jsonOf, listOf, numberOr, offsetPages, parseSiteUrl,
  textOr, unknownAnswer, type Auth, type Json, type ListPage, type RestClient,
} from '../confluence/rest.ts'
import {
  capabilities, countFinding, countNodes, inventory, MAX_HISTORY_CHARS, MAX_VERSIONS, parseJiraUrl, parseSpaceKeys, readersFinding,
  spaceRightsOf, type SpaceAllowance, type SpaceReaders,
} from '../confluence/shared.ts'
import { createContentTree, type ContentTree } from '../confluence/tree.ts'
import { dataCenterSupport, versionFindings } from '../confluence/versions.ts'

const AUTH = ['token', 'basic'] as const
const API = '/rest/api'
const CONTENT = `${API}/content`
const NAMES = 100
const TEXTS = 10
const RESTRICTIONS = 'restrictions.read.restrictions.user,restrictions.read.restrictions.group,'
  + 'restrictions.update.restrictions.user,restrictions.update.restrictions.group'
const TYPES = ['page', 'blogpost'] as const

interface Options {
  readonly base: string
  readonly spaces: readonly string[]
  readonly auth: (typeof AUTH)[number]
  readonly username?: string
  readonly allowUntested: boolean
  readonly jiraUrl?: string
  readonly history: boolean
}

type Context = ConnectionContext<Options>

const clientFor = ({ http, options, secrets }: Context): RestClient => {
  const secret = secrets.token ?? ''
  const auth: Auth = options.auth === 'basic' ? { kind: 'basic', user: options.username ?? '', secret } : { kind: 'bearer', token: secret }
  return createRestClient(http, options.base, auth)
}

/**
 * Server information came with Confluence 9. The servers before it, 7.19 and
 * 8.x, name their version in the manifest of application links. Undefined when
 * neither says.
 */
const serverVersion = async (client: RestClient): Promise<string | undefined> => {
  const found = await client.get(`${API}/server-information`, {}, [404])
    // A proxy or a sign-on page may answer the manifest with something else; the version is then not known.
    ?? await client.get('/rest/applinks/1.0/manifest', {}, [401, 403, 404]).catch((error: unknown) => {
      if (error instanceof MigrationSourceError && !error.retryable) return null
      throw error
    })
  return textOr(found?.version)?.slice(0, 40)
}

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

/** A person as answers of this API describe one. */
const personId = (user: unknown): string | undefined => textOr(jsonOf(user).userKey) ?? textOr(jsonOf(user).username)

/** Whom the restriction of one operation names; null when the answer does not say. */
const namedBy = (restrictions: unknown, operation: 'read' | 'update'): SourcePrincipal[] | null => {
  const lists = jsonOf(jsonOf(jsonOf(restrictions)[operation]).restrictions)
  const users = jsonOf(lists.user).results
  const groups = jsonOf(lists.group).results
  if (!Array.isArray(users) || !Array.isArray(groups)) return null
  return [
    ...listOf(users).flatMap((user): SourcePrincipal[] => {
      const key = personId(user)
      const name = textOr(user.displayName) ?? textOr(user.username)
      return key ? [{ kind: 'user', key, ...(name ? { name } : {}) }] : []
    }),
    ...listOf(groups).flatMap((group): SourcePrincipal[] => {
      const name = textOr(group.name)
      return name ? [{ kind: 'group', key: name, name }] : []
    }),
  ]
}

/** Who the view restrictions of a page name, for the report; nothing when it has none. */
const principalsOf = (view: readonly SourcePrincipal[] = []): Restriction | undefined => {
  const names = (kind: SourcePrincipal['kind']): string[] => view.flatMap((each) => (each.kind === kind ? each.name ?? each.key : []))
  return view.length ? { users: names('user'), groups: names('group') } : undefined
}

const typeOf = (result: Json): (typeof TYPES)[number] | null => (result.type === 'page' || result.type === 'blogpost' ? result.type : null)

interface Site {
  readonly tree: ContentTree
  readonly listings: readonly Listing[]
  readonly missing: readonly string[]
  /** Pages whose restrictions could not be read, and count as restricted. */
  readonly unknownRestrictions: number
  /** The restrictions of each page that has any itself, and null where they cannot be known. */
  readonly access: ReadonlyMap<string, OwnRestriction | null>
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
  const access = new Map<string, OwnRestriction | null>()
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
        let view = namedBy(result.restrictions, 'read')
        let edit = namedBy(result.restrictions, 'update')
        if (restricted === undefined || !edit) {
          const answer = await client.get(`${CONTENT}/${encodeURIComponent(node.id)}/restriction/byOperation`, { expand: RESTRICTIONS }, [403, 404])
          if (restricted === undefined) {
            restricted = restrictedIn(answer)
            view = namedBy(answer, 'read')
            if (restricted === undefined) unknownRestrictions += 1
          }
          edit ??= namedBy(answer, 'update')
        }
        // Without the list of its ancestors, a page may lie below a restricted one, and below more of them than
        // its own restriction says.
        if (type === 'page' && !Array.isArray(result.ancestors)) {
          if (restricted !== undefined) unknownRestrictions += 1
          restricted = undefined
        }
        // What cannot be known is treated as restricted.
        nodes.set(node.id, { ...node, restricted: restricted ?? true })
        if (restricted === undefined) access.set(node.id, null)
        // Where it cannot be said who may edit, nobody is named.
        else if (restricted || !edit || edit.length) {
          access.set(node.id, { ...(restricted ? { view: view ?? [] } : {}), ...(!edit || edit.length ? { edit: edit ?? [] } : {}) })
        }
        above.set(node.id, listOf(result.ancestors).map((ancestor) => textOr(ancestor.id) ?? ''))
      }
    }
  }
  // Each ancestor is asked, not only the parent: one that the lists did not give may hide what is below it.
  for (const [id, ancestors] of above) {
    const node = nodes.get(id)!
    if (!node.restricted && ancestors.some((ancestor) => nodes.get(ancestor)?.restricted !== false)) nodes.set(id, { ...node, restricted: true })
  }
  return { tree: createContentTree(spaces, [...nodes.values()]), listings, missing, unknownRestrictions, access }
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

/** Names of people whom pages mention by key or user name. */
const createPeople = (client: RestClient) => {
  const names = new Map<string, string>()
  const asked = new Set<string>()
  return {
    /** Keeps the name that came with an answer, and returns the id of the person. */
    note(user: unknown): string | undefined {
      const id = personId(user)
      const name = textOr(jsonOf(user).displayName)
      if (id && name) names.set(id, name)
      return id
    },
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

type People = ReturnType<typeof createPeople>

const commentsOf = async (client: RestClient, node: ContentNode, people: People): Promise<Comment[]> => {
  const found: Comment[] = []
  const path = `${CONTENT}/${encodeURIComponent(node.id)}/child/comment`
  const expand = 'body.storage,version,extensions.inlineProperties,extensions.resolution,extensions.location,history,ancestors'
  for await (const page of offsetPages(client, path, { expand, depth: 'all' }, NAMES)) {
    if (found.length >= MAX_COMMENTS) break
    for (const comment of page.results) {
      const extensions = jsonOf(comment.extensions)
      const inline = jsonOf(extensions.inlineProperties)
      const history = jsonOf(comment.history)
      const body = textOr(jsonOf(jsonOf(comment.body).storage).value)
      const markerRef = textOr(inline.markerRef)
      const originalSelection = textOr(inline.originalSelection)
      // A resolved comment is at the location “resolved”, whether it was inline or not.
      const isInline = extensions.location === 'inline' || markerRef !== undefined || originalSelection !== undefined
      if (body) await people.learn(body)
      const author = people.note(history.createdBy)
      found.push({
        id: textOr(comment.id) ?? '',
        kind: isInline ? 'inline' : 'footer',
        parentId: textOr(listOf(comment.ancestors).filter((above) => above.type === undefined || above.type === 'comment').at(-1)?.id),
        authorId: author,
        createdAt: textOr(history.createdDate),
        updatedAt: textOr(jsonOf(comment.version).when),
        resolved: jsonOf(extensions.resolution).status === 'resolved' || extensions.location === 'resolved',
        ...(body ? { body: { format: 'storage' as const, value: body } } : {}),
        markerRef,
        originalSelection,
      })
    }
  }
  return found
}

/** Versions before the current one, newest first, which the server gives one at a time. */
const versionsOf = async (client: RestClient, node: ContentNode, current: number, people: People): Promise<PageVersion[]> => {
  const found: PageVersion[] = []
  let left = MAX_HISTORY_CHARS
  for (let number = current - 1; number >= Math.max(1, current - MAX_VERSIONS) && left > 0; number -= 1) {
    const answer = await client.get(
      `${CONTENT}/${encodeURIComponent(node.id)}`,
      { status: 'historical', version: String(number), expand: 'body.storage,version' },
      [403, 404],
    )
    if (!answer) continue
    const version = jsonOf(answer.version)
    // A server that does not know these words answers with the current version.
    if (numberOr(version.number) !== number) break
    const body = jsonOf(jsonOf(answer.body).storage).value
    if (typeof body === 'string') await people.learn(body)
    left -= typeof body === 'string' ? body.length : 0
    found.push({
      version: number,
      title: textOr(answer.title) ?? node.title,
      body: typeof body === 'string' ? { format: 'storage', value: body } : null,
      authorId: people.note(version.by),
      createdAt: textOr(version.when),
    })
  }
  return found.reverse()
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
  const permissions = await readPermissions(client, options.spaces)
  /** The key as the pages have it, which may be written otherwise than the one that was typed. */
  const spaceKeyHere = (spaceKey: string): string =>
    site.tree.spaces.find((space) => space.key.toLowerCase() === spaceKey.toLowerCase())?.key ?? spaceKey
  // The report's list of readers has names only, so only groups can be connected from it.
  const readers = new Map(readersIn(permissions).map(({ spaceKey, groups }) =>
    [spaceKeyHere(spaceKey), groups.map((name): SourcePrincipal => ({ kind: 'group', key: name, name }))]))
  const rights = new Map(permissions.map(({ spaceKey, permissions: found }) =>
    [spaceKeyHere(spaceKey), spaceRightsOf(found.flatMap((permission) => allowanceOf(permission) ?? []))]))
  const settings: EmitSettings = {
    tree: site.tree, limits, base: options.base, jiraUrl: options.jiraUrl, userName: people.nameOf,
    restrictionsOf: (node) => site.access.get(node.id),
    spaceReaders: (key) => readers.get(key),
    spaceRights: (key) => rights.get(key),
  }
  const start = decodeCursor(cursor)

  const dataOf = async (node: ContentNode, result: Json): Promise<PageData> => {
    const value = jsonOf(jsonOf(result.body).storage).value
    const history = jsonOf(result.history)
    const version = jsonOf(result.version)
    const author = jsonOf(history.createdBy)
    if (typeof value === 'string') await people.learn(value)
    const number = numberOr(version.number)
    const restriction = principalsOf(site.access.get(node.id)?.view)
    return {
      body: typeof value === 'string' && value ? { format: 'storage', value } : null,
      authorId: people.note(author),
      author: textOr(author.displayName),
      editorId: people.note(version.by),
      createdAt: textOr(history.createdDate),
      updatedAt: textOr(version.when),
      version: number,
      labels: listOf(jsonOf(jsonOf(result.metadata).labels).results)
        .filter((label) => label.prefix !== 'my').flatMap((label) => textOr(label.name) ?? []),
      properties: await propertiesOf(client, node),
      comments: await commentsOf(client, node, people),
      ...(options.history ? { history: await versionsOf(client, node, number ?? 1, people) } : {}),
      ...(restriction ? { restriction } : {}),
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
          size: textSize(data),
          cursor: encodeCursor({ list: at, page: page.cursor, last: node.id }),
        }
      }
    }
  }
}

async function* read(context: Context, cursor: string | null): AsyncGenerator<MigrationBatch> {
  yield* inBatches(entries(context, cursor), context.signal)
}

/** The permissions that decide what a role here lets somebody do. */
const SPACE_OPERATIONS: Readonly<Record<string, SpaceAllowance['operation']>> = {
  'read/space': 'view', 'administer/space': 'admin', 'create/page': 'create', 'delete/page': 'delete', 'create/attachment': 'attach',
}

const allowanceOf = (permission: Json): SpaceAllowance | undefined => {
  const { operationKey, targetType } = jsonOf(permission.operation)
  const operation = lookup(SPACE_OPERATIONS, `${String(operationKey)}/${String(targetType)}`)
  if (!operation) return undefined
  const subject = jsonOf(permission.subject)
  if (subject.type === 'group') {
    const name = textOr(subject.name) ?? textOr(subject.displayName)
    return name ? { operation, principal: { kind: 'group', key: name, name } } : { operation, other: 'unnamed' }
  }
  if (subject.type === 'known' || subject.type === 'user') {
    const key = personId(subject)
    const name = textOr(subject.displayName)
    return key ? { operation, principal: { kind: 'user', key, ...(name ? { name } : {}) } } : { operation, other: 'unnamed' }
  }
  return { operation, other: subject.type === 'anonymous' ? 'anonymous' : 'unnamed' }
}

/** The permissions of each space. A server or an account that does not say leaves it out. */
const readPermissions = async (client: RestClient, keys: readonly string[]) => {
  const found: Array<{ spaceKey: string; permissions: Json[] }> = []
  for (const spaceKey of keys) {
    const permissions = await client.list(`${API}/space/${encodeURIComponent(spaceKey)}/permissions`, [400, 401, 403, 404, 405])
    if (permissions) found.push({ spaceKey, permissions })
  }
  return found
}

/** Who the server lets view each space, as the report counts them. */
const readersIn = (spaces: Awaited<ReturnType<typeof readPermissions>>): SpaceReaders[] =>
  spaces.map(({ spaceKey, permissions }) => {
    const views = permissions.filter((permission) => {
      const operation = jsonOf(permission.operation)
      return operation.operationKey === 'read' && operation.targetType === 'space'
    })
    const subjects = views.map((permission) => jsonOf(permission.subject))
    return {
      spaceKey,
      groups: subjects.flatMap((subject) => (subject.type === 'group' ? textOr(subject.displayName) ?? [] : [])),
      users: subjects.filter((subject) => subject.type === 'known' || subject.type === 'user').length,
      anonymous: subjects.some((subject) => subject.type === 'anonymous'),
    }
  })

const preflight = async (context: Context): Promise<MigrationInventory> => {
  const { options, limits, signal } = context
  const client = clientFor(context)
  const version = await serverVersion(client)
  const site = await readSite(client, context)
  const { pages, standIns, restricted } = countNodes(site.tree)
  let assets = 0
  let bytes = 0
  for (const node of site.tree.nodes) {
    signal.throwIfAborted()
    // Counting more than a job may bring would only take requests.
    if (assets > limits.items) break
    const files = await attachmentsOf(client, options, node)
    assets += namedAttachments(files).length
    bytes += files.reduce((sum, file) => sum + (file.size ?? 0), 0)
  }
  const readers = readersIn(await readPermissions(client, options.spaces))
  const findings: MigrationFinding[] = [
    ...versionFindings(version, options.allowUntested),
    ...(site.missing.length ? [{ severity: 'blocker' as const, code: 'space-missing', message: `The account finds no space with this key: ${site.missing.join(', ')}` }] : []),
    ...(client.deprecated ? [{ severity: 'warning' as const, code: 'api-deprecated', message: 'The source says that the API this importer reads is going to be removed.' }] : []),
    ...countFinding('warning', 'restrictions-unknown', 'The restrictions of some pages could not be read. They count as restricted.', site.unknownRestrictions),
    options.history
      ? { severity: 'info', code: 'history-capped', message: `Up to ${MAX_VERSIONS} earlier versions of each page are read, one request each.` }
      : { severity: 'info', code: 'history-skipped', message: 'Only the current version of each page is imported.' },
    ...readersFinding(readers),
    {
      severity: 'info',
      ...(site.listings.every(({ type }) => type === null)
        ? { code: 'paging-cursor', message: 'The server lists content by cursor.' }
        : { code: 'paging-position', message: 'The server lists content by position only.' }),
    },
  ]
  return inventory({ pages, standIns, assets, bytes }, limits, findings, restricted, {
    sourceId: `confluence:${options.base}`,
    sourceVersion: `Confluence ${version ?? 'of an unknown version'}, REST API`,
  })
}

export const confluenceDataCenterAdapter: ConnectionAdapter<Options> = {
  id: 'confluence-datacenter',
  version: 3,
  input: 'connection',
  fields: [
    { name: 'baseUrl', kind: 'url', required: true },
    { name: 'spaces', kind: 'text', required: true },
    { name: 'auth', kind: 'choice', choices: AUTH },
    { name: 'username', kind: 'text' },
    { name: 'token', kind: 'secret', required: true },
    { name: 'allowUntested', kind: 'flag' },
    { name: 'jiraUrl', kind: 'url' },
    { name: 'history', kind: 'flag' },
  ],
  capabilities: capabilities({ comments: 'full', history: 'partial', whiteboards: 'none' }),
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
      allowUntested: values.allowUntested === true, jiraUrl: jiraUrl.value, history: values.history === true,
    })
  },
  preflight,
  read,
}
