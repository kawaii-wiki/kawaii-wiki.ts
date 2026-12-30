/**
 * Reads the list of objects of an XML export (`entities.xml`) into what the
 * adapter needs: one pass over the file, keeping names and ids but no text.
 *
 * Atlassian does not document this format. It is the one that Confluence and
 * the tools that read its backups use: Hibernate objects, the text of pages in
 * `BodyContent`, files in `attachments/<page>/<file>/<version>`.
 */
import type { MigrationArchive } from '../archive.ts'
import { MigrationSourceError } from '../errors.ts'
import { type Comment, type ContentNode, type ContentType, lookup, type Space } from './model.ts'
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

export interface ExportPage {
  readonly node: ContentNode
  readonly bodyId?: string
  readonly authorId?: string
  readonly createdAt?: string
  readonly updatedAt?: string
  readonly version: number
  readonly labels: readonly string[]
  readonly comments: readonly Comment[]
  readonly attachments: readonly ExportAttachment[]
}

export interface ExportIndex {
  readonly spaces: readonly Space[]
  readonly pages: ReadonlyMap<string, ExportPage>
  userName(key: string): string | undefined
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
  readonly users: Map<string, string>
  readonly displayNames: Map<string, string>
  readonly versions: Map<string, number>
  appObjects: number
}

const PAGE_CLASSES: Readonly<Record<string, ContentType>> = {
  Page: 'page', BlogPost: 'blogpost', Folder: 'folder', Whiteboard: 'whiteboard', Database: 'database', Embed: 'embed',
}

const collect = (into: Collected, object: ExportObject): void => {
  const { id } = object
  const type = lookup(PAGE_CLASSES, object.class)
  if (type) {
    if (isHistory(object)) {
      const original = idOf(object, 'originalVersion') ?? valueOf(object, 'originalVersionId')!
      into.versions.set(original, (into.versions.get(original) ?? 0) + 1)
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
      into.bodyTypes.set(id, valueOf(object, 'bodyType') ?? '2')
      break
    }
    case 'Comment': {
      const pageId = idOf(object, 'containerContent') ?? idOf(object, 'content')
      if (!pageId || isHistory(object)) break
      into.comments.push({
        id, pageId, parentId: idOf(object, 'parent'), authorId: idOf(object, 'creator'),
        createdAt: valueOf(object, 'creationDate'), properties: object.collections.get('contentProperties') ?? [],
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
      if (valueOf(object, 'type') !== 'View') break
      into.restrictionSets.add(id)
      const owner = idOf(object, 'owningContent')
      if (owner) into.restricted.add(owner)
      break
    }
    case 'ConfluenceUserImpl': into.users.set(id, valueOf(object, 'name') ?? ''); break
    case 'InternalUser': {
      const name = valueOf(object, 'lowerName') ?? valueOf(object, 'name')
      const shown = valueOf(object, 'displayName')
      if (name && shown) into.displayNames.set(name.toLowerCase(), shown)
      break
    }
    case 'CustomContentEntityObject': into.appObjects += 1; break
    default: break
  }
}

export const readExportIndex = async (archive: MigrationArchive, signal: AbortSignal, maxItems: number): Promise<ExportIndex> => {
  const into: Collected = {
    spaces: [], pages: [], comments: [], attachments: [], bodyPages: new Map(), bodyTypes: new Map(), properties: new Map(),
    labels: new Map(), labellings: [], restricted: new Set(), restrictionSets: new Set(), users: new Map(),
    displayNames: new Map(), versions: new Map(), appObjects: 0,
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
  const comments = new Map<string, Comment[]>()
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

  let drafts = 0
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
    const setRestricted = (object.collections.get('contentPermissionSets') ?? []).some((set) => into.restrictionSets.has(set))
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
      createdAt,
      updatedAt: valueOf(object, 'lastModificationDate'),
      version: numberOf(object, 'version') ?? (into.versions.get(id) ?? 0) + 1,
      labels: labels.get(id) ?? [],
      comments: comments.get(id) ?? [],
      attachments: attachments.get(id) ?? [],
    })
  }

  return {
    spaces,
    pages,
    drafts,
    trashed,
    appObjects: into.appObjects,
    userName(key) {
      const name = into.users.get(key)
      if (name === undefined) return undefined
      // Exports of Cloud name people by their mail address, which does not belong into pages.
      return into.displayNames.get(name.toLowerCase()) ?? (name && name !== key && !name.includes('@') ? name : undefined)
    },
  }
}
