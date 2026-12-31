/**
 * Reads the list of objects of an XML export (`entities.xml`) into what the
 * adapter needs: one pass over the file, keeping names and ids but no text.
 *
 * Atlassian does not document this format. It is the one that Confluence and
 * the tools that read its backups use: Hibernate objects, the text of pages in
 * `BodyContent`, files in `attachments/<page>/<file>/<version>`.
 */
import type { SourcePrincipal, SourceSpaceRights } from '../adapter.ts'
import type { MigrationArchive } from '../archive.ts'
import { MigrationSourceError } from '../errors.ts'
import { type Comment, type ContentNode, type ContentType, lookup, type OwnRestriction, type Restriction, type Space } from './model.ts'
import { type SpaceAllowance, spaceRightsOf } from './shared.ts'
import { type ExportObject, readObjects } from './xml-objects.ts'

const DESCRIPTOR = 'exportDescriptor.properties'
export const ENTITIES = 'entities.xml'
const MAX_DESCRIPTOR_BYTES = 64 * 1024
/** Properties of comments and files. There are many others, such as counts of macros. */
const PROPERTIES = new Set(['inline-comment', 'inline-marker-ref', 'inline-original-selection', 'status', 'MEDIA_TYPE', 'FILESIZE'])

export interface Descriptor {
  readonly source: 'cloud' | 'server' | 'unknown'
  readonly version?: string
}

export interface ExportAttachment {
  readonly id: string
  readonly pageId: string
  readonly title: string
  readonly version: number
  readonly mediaType?: string
  readonly size?: number
  readonly comment?: string
  readonly creatorId?: string
  readonly createdAt?: string
}

/** A comment, and where its text is. */
export type ExportComment = Omit<Comment, 'body'> & { readonly bodyId?: string }

export interface ExportVersion {
  readonly version: number
  readonly title: string
  readonly bodyId?: string
  readonly authorId?: string
  readonly createdAt?: string
}

export interface ExportPage {
  readonly node: ContentNode
  readonly bodyId?: string
  readonly authorId?: string
  readonly editorId?: string
  readonly createdAt?: string
  readonly updatedAt?: string
  readonly version: number
  /** Earlier versions that the export holds, oldest first. */
  readonly history: readonly ExportVersion[]
  readonly restriction?: Restriction
  /** Its own restrictions by account and group; null when the export does not hold what the page names. */
  readonly access?: OwnRestriction | null
  readonly labels: readonly string[]
  readonly comments: readonly ExportComment[]
  readonly attachments: readonly ExportAttachment[]
}

/** Who may see a space, as far as the export says. */
export interface ExportReaders {
  readonly spaceKey: string
  readonly groups: readonly string[]
  readonly users: number
  readonly anonymous: boolean
  /** The same by account and group. Empty when anybody may view it. */
  readonly principals: readonly SourcePrincipal[]
}

export interface ExportIndex {
  readonly spaces: readonly Space[]
  readonly pages: ReadonlyMap<string, ExportPage>
  userName(key: string): string | undefined
  isDeactivated(key: string): boolean
  readonly readers: readonly ExportReaders[]
  /** Whom a space lets in, when the export says. */
  rightsOf(spaceKey: string): SourceSpaceRights | undefined
  readonly templates: number
  readonly drafts: number
  readonly trashed: number
  /** Objects of apps, such as inline tasks and reactions. */
  readonly appObjects: number
}

/** The lines `key=value` of a Java properties file. */
const parseProperties = (text: string): Map<string, string> =>
  new Map(text.split(/\r?\n/).flatMap((line) => {
    const at = line.indexOf('=')
    return at > 0 && !line.startsWith('#') ? [[line.slice(0, at).trim(), line.slice(at + 1).trim()] as const] : []
  }))

export const readDescriptor = async (archive: MigrationArchive): Promise<Descriptor> => {
  if (!archive.has(ENTITIES) || !archive.has(DESCRIPTOR)) {
    if (archive.has('metadata.json') || archive.entries.some(({ name }) => /\.csv(\.gz)?$/i.test(name))) {
      throw new MigrationSourceError('csv-backup', 'This is a CSV backup of Confluence, which this importer cannot read. Export the space as XML or HTML.')
    }
    throw new MigrationSourceError('not-confluence-export', 'The archive is not an XML export of Confluence: entities.xml or exportDescriptor.properties is missing.')
  }
  const values = parseProperties(await archive.text(DESCRIPTOR, MAX_DESCRIPTOR_BYTES))
  const source = values.get('source')
  return {
    source: source === 'cloud' || source === 'server' ? source : 'unknown',
    version: values.get('createdByVersionNumber')?.slice(0, 100),
  }
}

const idOf = (object: ExportObject, name: string): string | undefined => object.references.get(name)?.id
const valueOf = (object: ExportObject, name: string): string | undefined => object.values.get(name)?.trim() || undefined
const numberOf = (object: ExportObject, name: string): number | undefined => {
  const number = Number(object.values.get(name))
  return object.values.get(name)?.trim() && Number.isFinite(number) ? number : undefined
}
/** An earlier version of something, which names the current one. */
const isHistory = (object: ExportObject): boolean =>
  object.references.has('originalVersion') || valueOf(object, 'originalVersionId') !== undefined

/** Not a draft, and not deleted. */
const isPublished = (object: ExportObject): boolean => (valueOf(object, 'contentStatus') ?? 'current') === 'current'

interface RawPage {
  readonly id: string
  readonly object: ExportObject
  readonly type: ContentType
}

interface RawComment {
  readonly id: string
  readonly pageId: string
  readonly parentId?: string
  readonly authorId?: string
  readonly createdAt?: string
  readonly updatedAt?: string
  readonly bodyId?: string
  readonly properties: readonly string[]
}

interface Collected {
  readonly spaces: ExportObject[]
  readonly pages: RawPage[]
  readonly comments: RawComment[]
  readonly attachments: ExportObject[]
  /** Page of each body, and the kind of each body. */
  readonly bodyPages: Map<string, string>
  readonly bodyTypes: Map<string, string>
  readonly properties: Map<string, readonly [name: string, value: string]>
  readonly labels: Map<string, string>
  readonly labellings: Array<readonly [contentId: string, labelId: string]>
  readonly restricted: Set<string>
  readonly restrictionSets: Set<string>
  /** Each set of restrictions with what it restricts and its page, and the permissions in it. */
  readonly sets: Map<string, { readonly kind: string; readonly owner?: string }>
  readonly setEntries: Map<string, readonly string[]>
  readonly permissions: Map<string, { readonly user?: string; readonly group?: string; readonly set?: string }>
  readonly spacePermissions: Array<{
    readonly spaceId: string; readonly type: string; readonly user?: string; readonly group?: string; readonly everyone?: string
  }>
  readonly users: Map<string, string>
  readonly displayNames: Map<string, string>
  readonly inactive: Set<string>
  readonly versions: Map<string, number>
  /** Earlier versions by the id of the current page, each with the id of its own object. */
  readonly history: Map<string, Array<ExportVersion & { readonly id: string }>>
  /** The text of an object that names no page with it, such as a comment or an earlier version. */
  readonly bodyOwners: Map<string, string>
  appObjects: number
  templates: number
  /** Drafts that stand beside the earlier versions of a page. */
  drafts: number
}

/** The permissions of a space that decide what a role here lets somebody do. */
const SPACE_OPERATIONS: Readonly<Record<string, SpaceAllowance['operation']>> = {
  VIEWSPACE: 'view', SETSPACEPERMISSIONS: 'admin', EDITSPACE: 'create', REMOVEPAGE: 'delete', CREATEATTACHMENT: 'attach',
}

const PAGE_CLASSES: Readonly<Record<string, ContentType>> = {
  Page: 'page', BlogPost: 'blogpost', Folder: 'folder', Whiteboard: 'whiteboard', Database: 'database', Embed: 'embed',
}

const collect = (into: Collected, object: ExportObject): void => {
  const { id } = object
  const type = lookup(PAGE_CLASSES, object.class)
  if (type) {
    if (isHistory(object)) {
      // The unpublished draft of a page stands there too, with the number of one of its versions.
      if (!isPublished(object)) {
        if (valueOf(object, 'contentStatus') === 'draft') into.drafts += 1
        return
      }
      const original = idOf(object, 'originalVersion') ?? valueOf(object, 'originalVersionId')!
      into.versions.set(original, (into.versions.get(original) ?? 0) + 1)
      const version = numberOf(object, 'version')
      if (version === undefined) return
      const list = into.history.get(original)
      const earlier = {
        id,
        version,
        title: valueOf(object, 'title') ?? '',
        bodyId: object.collections.get('bodyContents')?.[0],
        authorId: idOf(object, 'lastModifier') ?? idOf(object, 'creator'),
        createdAt: valueOf(object, 'lastModificationDate'),
      }
      if (list) list.push(earlier)
      else into.history.set(original, [earlier])
      return
    }
    into.pages.push({ id, object, type: valueOf(object, 'isFolder') === 'true' ? 'folder' : valueOf(object, 'isEmbed') === 'true' ? 'embed' : type })
    for (const bodyId of object.collections.get('bodyContents') ?? []) into.bodyPages.set(bodyId, id)
    return
  }
  switch (object.class) {
    case 'Space': into.spaces.push(object); break
    case 'BodyContent': {
      const page = object.references.get('content')
      if (page && lookup(PAGE_CLASSES, page.class)) into.bodyPages.set(id, page.id)
      if (page) into.bodyOwners.set(page.id, id)
      into.bodyTypes.set(id, valueOf(object, 'bodyType') ?? '2')
      break
    }
    case 'Comment': {
      const pageId = idOf(object, 'containerContent') ?? idOf(object, 'content')
      if (!pageId || isHistory(object) || !isPublished(object)) break
      into.comments.push({
        id, pageId, parentId: idOf(object, 'parent'), authorId: idOf(object, 'creator'),
        createdAt: valueOf(object, 'creationDate'), updatedAt: valueOf(object, 'lastModificationDate'),
        bodyId: object.collections.get('bodyContents')?.[0], properties: object.collections.get('contentProperties') ?? [],
      })
      break
    }
    case 'Attachment': if (!isHistory(object)) into.attachments.push(object); break
    case 'ContentProperty': {
      const name = valueOf(object, 'name') ?? ''
      if (PROPERTIES.has(name)) into.properties.set(id, [name, valueOf(object, 'stringValue') ?? valueOf(object, 'longValue') ?? ''])
      break
    }
    case 'Label': {
      // Labels of one person, such as their favourites, are not labels of the page.
      if (valueOf(object, 'namespace') !== 'my') into.labels.set(id, valueOf(object, 'name') ?? '')
      break
    }
    case 'Labelling': {
      const content = idOf(object, 'content')
      const label = idOf(object, 'label')
      if (content && label) into.labellings.push([content, label])
      break
    }
    case 'ContentPermissionSet': {
      const kind = valueOf(object, 'type') ?? ''
      const owner = idOf(object, 'owningContent')
      into.sets.set(id, { kind, ...(owner ? { owner } : {}) })
      into.setEntries.set(id, object.collections.get('contentPermissions') ?? [])
      if (kind !== 'View') break
      into.restrictionSets.add(id)
      if (owner) into.restricted.add(owner)
      break
    }
    case 'ContentPermission':
      into.permissions.set(id, { user: idOf(object, 'userSubject'), group: valueOf(object, 'groupName'), set: idOf(object, 'owningSet') })
      break
    case 'SpacePermission': {
      const spaceId = idOf(object, 'space')
      if (spaceId) {
        into.spacePermissions.push({
          spaceId, type: valueOf(object, 'type') ?? '', user: idOf(object, 'userSubject'), group: valueOf(object, 'group'),
          everyone: valueOf(object, 'allUsersSubject'),
        })
      }
      break
    }
    case 'PageTemplate': into.templates += 1; break
    case 'ConfluenceUserImpl': into.users.set(id, valueOf(object, 'name') ?? ''); break
    case 'InternalUser': {
      const name = valueOf(object, 'lowerName') ?? valueOf(object, 'name')
      const shown = valueOf(object, 'displayName')
      if (name && shown) into.displayNames.set(name.toLowerCase(), shown)
      if (name && ['false', 'F', '0'].includes(valueOf(object, 'active') ?? '')) into.inactive.add(name.toLowerCase())
      break
    }
    case 'CustomContentEntityObject': into.appObjects += 1; break
    default: break
  }
}

export const readExportIndex = async (archive: MigrationArchive, signal: AbortSignal, maxItems: number): Promise<ExportIndex> => {
  const into: Collected = {
    spaces: [], pages: [], comments: [], attachments: [], bodyPages: new Map(), bodyTypes: new Map(), properties: new Map(),
    labels: new Map(), labellings: [], restricted: new Set(), restrictionSets: new Set(), sets: new Map(),
    setEntries: new Map(), permissions: new Map(), spacePermissions: [], users: new Map(), displayNames: new Map(),
    inactive: new Set(), versions: new Map(), history: new Map(), bodyOwners: new Map(), appObjects: 0, templates: 0, drafts: 0,
  }
  for await (const object of readObjects(archive.stream(ENTITIES), signal)) {
    collect(into, object)
    // Far more than a job may bring; stop before the list of names fills the memory.
    if (into.pages.length + into.attachments.length > maxItems * 4) {
      throw new MigrationSourceError('too-many-items', `The source has more than ${maxItems} pages and files. Import fewer spaces at a time.`)
    }
  }

  const spaces: Space[] = into.spaces.map((space) => ({
    key: valueOf(space, 'key') ?? space.id, name: valueOf(space, 'name') ?? '', homeId: idOf(space, 'homePage'),
  }))
  const spaceKeys = new Map(into.spaces.map((space, index) => [space.id, spaces[index]!.key]))

  const bodies = new Map<string, string>()
  for (const [bodyId, pageId] of into.bodyPages) {
    // The storage format wins over other bodies of the same page.
    if (!bodies.has(pageId) || into.bodyTypes.get(bodyId) === '2') bodies.set(pageId, bodyId)
  }
  const labels = new Map<string, string[]>()
  for (const [contentId, labelId] of into.labellings) {
    const name = into.labels.get(labelId)
    if (!name) continue
    const list = labels.get(contentId)
    if (list) list.push(name)
    else labels.set(contentId, [name])
  }
  const comments = new Map<string, ExportComment[]>()
  for (const comment of into.comments) {
    const properties = new Map(comment.properties.flatMap((id) => {
      const property = into.properties.get(id)
      return property ? [property] : []
    }))
    const list = comments.get(comment.pageId) ?? []
    list.push({
      id: comment.id,
      kind: properties.get('inline-comment') === 'true' || properties.has('inline-marker-ref') ? 'inline' : 'footer',
      parentId: comment.parentId,
      authorId: comment.authorId,
      createdAt: comment.createdAt,
      updatedAt: comment.updatedAt,
      bodyId: comment.bodyId ?? into.bodyOwners.get(comment.id),
      resolved: properties.get('status') === 'resolved',
      markerRef: properties.get('inline-marker-ref'),
      originalSelection: properties.get('inline-original-selection'),
    })
    comments.set(comment.pageId, list)
  }
  const attachments = new Map<string, ExportAttachment[]>()
  for (const object of into.attachments) {
    const pageId = idOf(object, 'containerContent') ?? idOf(object, 'content')
    if (!pageId || (valueOf(object, 'contentStatus') ?? 'current') !== 'current') continue
    const properties = new Map((object.collections.get('contentProperties') ?? []).flatMap((id) => {
      const property = into.properties.get(id)
      return property ? [property] : []
    }))
    const size = Number(properties.get('FILESIZE') ?? numberOf(object, 'fileSize'))
    const list = attachments.get(pageId) ?? []
    list.push({
      id: object.id,
      pageId,
      title: valueOf(object, 'title') ?? valueOf(object, 'fileName') ?? object.id,
      version: numberOf(object, 'version') ?? numberOf(object, 'attachmentVersion') ?? 1,
      mediaType: properties.get('MEDIA_TYPE') || valueOf(object, 'contentType'),
      size: Number.isFinite(size) ? size : undefined,
      comment: valueOf(object, 'versionComment') ?? valueOf(object, 'comment'),
      creatorId: idOf(object, 'creator'),
      createdAt: valueOf(object, 'creationDate'),
    })
    attachments.set(pageId, list)
  }

  /** As people read it: names of groups, and the names of people where the export has them. */
  const nameOf = (key: string): string | undefined => {
    const name = into.users.get(key)
    if (name === undefined) return undefined
    // Exports of Cloud name people by their mail address, which does not belong into pages.
    return into.displayNames.get(name.toLowerCase()) ?? (name && name !== key && !name.includes('@') ? name : undefined)
  }
  const personOf = (key: string): SourcePrincipal => {
    const name = nameOf(key)
    const deactivated = into.inactive.has((into.users.get(key) ?? '').toLowerCase())
    return { kind: 'user', key, ...(name ? { name } : {}), ...(deactivated ? { deactivated } : {}) }
  }
  const groupOf = (name: string): SourcePrincipal => ({ kind: 'group', key: name, name })
  const keyOf = ({ kind, key }: SourcePrincipal): string => `${kind}:${key}`
  /** Whom each set names. */
  const named = new Map<string, Map<string, SourcePrincipal>>()
  const allow = (setId: string, permissionId: string): void => {
    const permission = into.permissions.get(permissionId)
    if (!permission || !into.sets.has(setId)) return
    const known = named.get(setId) ?? new Map<string, SourcePrincipal>()
    for (const principal of [
      ...(permission.user ? [personOf(permission.user)] : []), ...(permission.group ? [groupOf(permission.group)] : []),
    ]) known.set(keyOf(principal), principal)
    named.set(setId, known)
  }
  for (const [setId, entries] of into.setEntries) for (const entry of entries) allow(setId, entry)
  for (const [id, { set }] of into.permissions) if (set) allow(set, id)
  const setsOfPage = new Map<string, string[]>()
  for (const [setId, { owner }] of into.sets) {
    if (owner) setsOfPage.set(owner, [...setsOfPage.get(owner) ?? [], setId])
  }

  /** What one page says of one of its restrictions; undefined when it has none of that kind. */
  const namedIn = (setIds: readonly string[], kind: 'View' | 'Edit'): SourcePrincipal[] | undefined => {
    const lists = setIds.filter((id) => into.sets.get(id)!.kind === kind).map((id) => named.get(id) ?? new Map<string, SourcePrincipal>())
    const [first, ...others] = lists
    // Should there be more than one, only those whom all of them name get in.
    return first && [...first].filter(([key]) => others.every((other) => other.has(key))).map(([, principal]) => principal)
  }
  const accessOf = (id: string, object: ExportObject): OwnRestriction | null | undefined => {
    const setIds = [...new Set([...object.collections.get('contentPermissionSets') ?? [], ...setsOfPage.get(id) ?? []])]
    // A restriction that the page names and the export does not hold cannot be known.
    if (setIds.some((set) => !into.sets.has(set))) return null
    const view = namedIn(setIds, 'View')
    const edit = namedIn(setIds, 'Edit')
    return view || edit ? { ...(view ? { view } : {}), ...(edit ? { edit } : {}) } : undefined
  }

  const readers = into.spaces.map((space, index): ExportReaders => {
    const found = into.spacePermissions.filter(({ spaceId, type }) => spaceId === space.id && type === 'VIEWSPACE')
    const groups = [...new Set(found.flatMap(({ group }) => group ?? []))].sort()
    const users = [...new Set(found.flatMap(({ user }) => user ?? []))]
    const anonymous = found.some(({ user, group }) => !user && !group)
    return {
      spaceKey: spaces[index]!.key,
      groups,
      users: users.length,
      anonymous,
      principals: anonymous ? [] : [...users.map(personOf), ...groups.map(groupOf)],
    }
  }).filter(({ groups, users, anonymous }) => groups.length > 0 || users > 0 || anonymous)

  // A space that has no permission at all is one that the export says nothing about: somebody administers every space.
  const rights = new Map(into.spaces.flatMap((space, index): Array<[string, SourceSpaceRights]> => {
    const found = into.spacePermissions.filter(({ spaceId }) => spaceId === space.id)
    if (!found.length) return []
    return [[spaces[index]!.key, spaceRightsOf(found.flatMap(({ type, user, group, everyone }): SpaceAllowance[] => {
      const operation = lookup(SPACE_OPERATIONS, type)
      if (!operation) return []
      if (user) return [{ operation, principal: personOf(user) }]
      if (group) return [{ operation, principal: groupOf(group) }]
      // Older exports name nobody for visitors who are not signed in.
      return [{ operation, other: everyone === 'authenticated-users' ? 'signed-in' : 'anonymous' }]
    }))]]
  }))

  let { drafts } = into
  let trashed = 0
  const pages = new Map<string, ExportPage>()
  for (const { id, object, type } of into.pages) {
    const status = valueOf(object, 'contentStatus') ?? 'current'
    if (status !== 'current' && status !== 'archived') {
      if (status === 'draft') drafts += 1
      else trashed += 1
      continue
    }
    const spaceId = idOf(object, 'space')
    const createdAt = valueOf(object, 'creationDate')
    const setRestricted = (object.collections.get('contentPermissionSets') ?? [])
      .some((set) => into.restrictionSets.has(set) || !into.sets.has(set))
    const access = accessOf(id, object)
    const viewers = access?.view ?? []
    const namesOf = (kind: SourcePrincipal['kind']): string[] =>
      viewers.flatMap((each) => (each.kind === kind ? each.name ?? each.key : [])).sort()
    pages.set(id, {
      node: {
        id,
        type,
        title: valueOf(object, 'title') ?? id,
        spaceKey: (spaceId && spaceKeys.get(spaceId)) ?? spaces[0]?.key ?? 'confluence',
        parentId: idOf(object, 'parent'),
        position: numberOf(object, 'position'),
        day: type === 'blogpost' ? createdAt?.slice(0, 10) : undefined,
        archived: status === 'archived',
        restricted: into.restricted.has(id) || setRestricted,
      },
      bodyId: bodies.get(id),
      authorId: idOf(object, 'creator'),
      editorId: idOf(object, 'lastModifier'),
      createdAt,
      updatedAt: valueOf(object, 'lastModificationDate'),
      version: numberOf(object, 'version') ?? (into.versions.get(id) ?? 0) + 1,
      // A text may stand before or after the version that it belongs to.
      history: (into.history.get(id) ?? [])
        .map(({ id: earlier, bodyId, ...version }) => ({ ...version, bodyId: bodyId ?? into.bodyOwners.get(earlier) }))
        .sort((a, b) => a.version - b.version),
      ...(viewers.length ? { restriction: { users: namesOf('user'), groups: namesOf('group') } } : {}),
      ...(access === undefined ? {} : { access }),
      labels: labels.get(id) ?? [],
      comments: comments.get(id) ?? [],
      attachments: attachments.get(id) ?? [],
    })
  }

  return {
    spaces,
    pages,
    readers,
    rightsOf: (spaceKey) => rights.get(spaceKey),
    templates: into.templates,
    drafts,
    trashed,
    appObjects: into.appObjects,
    userName: nameOf,
    isDeactivated: (key) => into.inactive.has((into.users.get(key) ?? '').toLowerCase()),
  }
}
