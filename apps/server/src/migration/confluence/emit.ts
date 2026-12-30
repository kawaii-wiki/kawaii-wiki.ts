/**
 * Makes the items of the platform from the common shape of `model.ts`. Ids are
 * those of Confluence (`page:123`, `attachment:123/name.png`), so that a later
 * import of the same site updates the same pages, whichever way it was read.
 */
import type { MigrationIssue, MigrationItem, MigrationLimits, SourceAsset, SourcePage, SourceUnreadable, SourceUnsupported } from '../adapter.ts'
import { MigrationSourceError } from '../errors.ts'
import { migrationReference } from '../references.ts'
import type { FileLink, Link, PageTarget, PageTree, Resolver } from './context.ts'
import { CONVERTER_VERSION, convertBody } from './convert.ts'
import type { Attachment, ContentNode, PageData } from './model.ts'
import { lookup, PAGE_TYPES } from './model.ts'
import type { ContentTree } from './tree.ts'
import { inLink, safeUrl } from './urls.ts'

export interface EmitSettings {
  readonly tree: ContentTree
  readonly limits: MigrationLimits
  /** Address of the site, with its context path and without `/` at the end, when the source says it. */
  readonly base?: string
  readonly jiraUrl?: string
  userName?(accountId: string): string | undefined
  /** A file of another page by the id that the source uses for it. */
  file?(fileId: string): Attachment | undefined
}

const MAX_METADATA = 4_000
const MAX_PROPERTIES = 20

export const pageExternalId = (id: string): string => `page:${id}`
export const attachmentExternalId = (pageId: string, title: string): string => `attachment:${pageId}/${title}`

const reference = (kind: 'page' | 'asset', externalId: string, fallback: string): string =>
  migrationReference({ kind, externalId, fallback })

/** What to write when the page did not come with the import. */
const pageAddress = (node: ContentNode, settings: EmitSettings): string =>
  inLink(node.url ?? (settings.base ? `${settings.base}/pages/viewpage.action?pageId=${node.id}` : settings.tree.pathOf(node)))

const attachmentAddress = (pageId: string, title: string, settings: EmitSettings): string =>
  inLink(settings.base
    ? `${settings.base}/download/attachments/${pageId}/${encodeURIComponent(title)}`
    : encodeURIComponent(title))

/** An address of a page that does not spell out its title, as the address of the page or its path would. */
const plainAddress = (node: ContentNode, settings: EmitSettings): string =>
  inLink(settings.base ? `${settings.base}/pages/viewpage.action?pageId=${node.id}` : node.id)

/** A page that the readers of the page with the link may not see is not named. */
const pageLink = (node: ContentNode, settings: EmitSettings, isNamed: boolean): Link => ({
  title: isNamed ? node.title : 'page',
  href: PAGE_TYPES.has(node.type)
    ? reference('page', pageExternalId(node.id), isNamed ? pageAddress(node, settings) : plainAddress(node, settings))
    : isNamed && node.url ? inLink(node.url) : null,
})

const decodePart = (part: string): string => {
  try {
    return decodeURIComponent(part)
  } catch {
    return part
  }
}

/** An address of this site that leads to a page or a file that the import may bring. */
const sameSite = (address: string, settings: EmitSettings, from: ContentNode): string | null => {
  const { base, tree } = settings
  if (!base || !address.startsWith(`${base}/`)) return null
  const url = new URL(address)
  const path = address.slice(base.length).split(/[?#]/)[0] ?? ''
  const hash = url.hash
  const id = /^\/spaces\/[^/]+\/(?:pages|blog\/\d+\/\d+\/\d+|live-doc)\/(\d+)(?:\/|$)/.exec(path)?.[1]
    ?? (path === '/pages/viewpage.action' ? url.searchParams.get('pageId') ?? undefined : undefined)
  const byTitle = /^\/display\/([^/]+)\/([^/]+)$/.exec(path)
  const node = id ? tree.byId(id)
    : byTitle ? tree.byTitle(decodePart(byTitle[1]!), decodePart(byTitle[2]!.replaceAll('+', ' '))) : undefined
  if (node && PAGE_TYPES.has(node.type)) return `${pageLink(node, settings, Boolean(byTitle) || tree.mayName(node, from)).href}${hash}`
  const file = /^\/download\/(?:attachments|thumbnails)\/(\d+)\/([^/]+)$/.exec(path)
  if (file && tree.byId(file[1]!)) {
    const title = decodePart(file[2]!)
    return reference('asset', attachmentExternalId(file[1]!, title), attachmentAddress(file[1]!, title, settings))
  }
  return null
}

const resolverFor = (node: ContentNode, data: PageData, settings: EmitSettings, hidden: Set<string>): Resolver => {
  const { tree, base } = settings
  const files = new Map(data.attachments.map((attachment) => [attachment.title, attachment]))
  const byFileId = new Map(data.attachments.flatMap((attachment) => (attachment.fileId ? [[attachment.fileId, attachment]] : [])))

  const find = (target: PageTarget): ContentNode | undefined => {
    if (target.id) return tree.byId(target.id)
    const space = target.spaceKey ?? node.spaceKey
    if (target.title === '@home') return tree.home(space)
    if (target.title === '@parent') return node.parentId ? tree.byId(node.parentId) : undefined
    if (target.title === '@self') return node
    return target.title === undefined ? node : tree.byTitle(space, target.title)
  }
  const fileLink = (attachment: Attachment): FileLink => ({
    title: attachment.title,
    mediaType: attachment.mediaType ?? '',
    href: reference('asset', attachmentExternalId(attachment.pageId, attachment.title), attachmentAddress(attachment.pageId, attachment.title, settings)),
  })
  const treeOf = (parent: ContentNode, depth: number, seen: Set<string>, left: { count: number }): PageTree[] => {
    const found: PageTree[] = []
    for (const child of tree.childrenOf(parent.id)) {
      if (left.count <= 0) break
      if (seen.has(child.id)) continue
      seen.add(child.id)
      // A list would show the titles of restricted pages to everyone who may read this one.
      if (!tree.mayName(child, node)) {
        hidden.add(child.id)
        continue
      }
      left.count -= 1
      // A folder has no page to link to; its pages still belong in the list.
      found.push({ link: pageLink(child, settings, true), children: depth > 1 ? treeOf(child, depth - 1, seen, left) : [] })
    }
    return found
  }
  let linked: readonly FileLink[] | undefined

  return {
    page(target) {
      const found = find(target)
      // A title that the page wrote itself tells its readers nothing new.
      const isWritten = target.id === undefined && target.title !== undefined && !target.title.startsWith('@')
      if (found) return pageLink(found, settings, isWritten || tree.mayName(found, node))
      const title = target.title ?? target.id ?? 'page'
      // A page of another space stays a link to Confluence, when its address is known.
      const href = base && target.title && target.spaceKey
        ? inLink(`${base}/display/${encodeURIComponent(target.spaceKey)}/${encodeURIComponent(target.title)}`) : null
      return { href, title }
    },
    attachment(filename, owner) {
      const page = owner ? find(owner) : node
      if (page?.id === node.id) {
        const file = files.get(filename)
        return file ? fileLink(file) : { href: null, title: filename, mediaType: '' }
      }
      return {
        title: filename,
        mediaType: /\.(png|jpe?g|gif|webp|svg)$/i.test(filename) ? 'image/*' : '',
        href: page ? reference('asset', attachmentExternalId(page.id, filename), attachmentAddress(page.id, filename, settings)) : null,
      }
    },
    media(fileId) {
      const file = byFileId.get(fileId) ?? settings.file?.(fileId)
      return file ? fileLink(file) : null
    },
    attachments: () => (linked ??= data.attachments.map(fileLink)),
    children(depth, limit, root) {
      const from = root ? find(root) : node
      return from ? treeOf(from, depth, new Set([from.id]), { count: limit }) : []
    },
    space(key) {
      const href = base ? inLink(`${base}/spaces/${encodeURIComponent(key)}`) : null
      return { href, title: tree.spaces.find((space) => space.key === key)?.name ?? key }
    },
    userName: (accountId) => settings.userName?.(accountId),
    url(address) {
      const safe = safeUrl(address, base ? `${base}/` : undefined)
      return safe === null ? null : sameSite(safe, settings, node) ?? safe
    },
  }
}

const detail = (value: string): string => value.slice(0, MAX_METADATA)

const metadataOf = (node: ContentNode, data: PageData, mentions: readonly string[], markers: readonly string[]): SourcePage['metadata'] => {
  const comments = data.comments ?? []
  const properties = Object.entries(data.properties ?? {}).slice(0, MAX_PROPERTIES)
  return {
    confluenceId: node.id,
    type: node.type,
    spaceKey: node.spaceKey,
    ...(node.parentId ? { parentId: node.parentId } : {}),
    ...(data.authorId ? { authorId: data.authorId } : {}),
    ...(data.author ? { author: detail(data.author) } : {}),
    ...(data.ownerId ? { ownerId: data.ownerId } : {}),
    ...(data.createdAt ? { createdAt: data.createdAt } : {}),
    ...(data.updatedAt ? { updatedAt: data.updatedAt } : {}),
    ...(data.version ? { version: data.version } : {}),
    ...(comments.length || data.commentCount ? {
      footerComments: comments.filter(({ kind }) => kind === 'footer').length,
      inlineComments: comments.filter(({ kind }) => kind === 'inline').length,
      resolvedComments: comments.filter(({ resolved }) => resolved).length,
      ...(data.commentCount ? { comments: data.commentCount } : {}),
    } : {}),
    ...(markers.length ? { inlineCommentMarkers: detail(markers.join(',')) } : {}),
    ...(mentions.length ? { mentions: detail(mentions.join(',')) } : {}),
    ...Object.fromEntries(properties.map(([key, value]) => [`property.${key}`.slice(0, 200), detail(value)])),
    converter: CONVERTER_VERSION,
    ...(data.body ? { bodyFormat: data.body.format } : {}),
  }
}

export const unreadableItem = (node: ContentNode, code: string, message: string, restricted = false): SourceUnreadable => ({
  kind: 'unreadable',
  of: 'page',
  externalId: pageExternalId(node.id),
  title: node.title,
  ...(node.url ? { url: node.url } : {}),
  code,
  message,
  ...(restricted ? { restricted } : {}),
})

const pageItem = (node: ContentNode, data: PageData, restricted: boolean, settings: EmitSettings): SourcePage | SourceUnreadable => {
  const hidden = new Set<string>()
  let converted
  try {
    converted = data.body
      ? convertBody(data.body, { pageId: node.id, resolve: resolverFor(node, data, settings, hidden), jiraUrl: settings.jiraUrl }, settings.limits.pageBytes)
      : { content: '', issues: [], mentions: [], inlineComments: [] }
  } catch (error) {
    if (!(error instanceof MigrationSourceError)) throw error
    return unreadableItem(node, error.code, error.message, restricted)
  }
  const comments = data.commentCount ?? data.comments?.length ?? 0
  const issues: MigrationIssue[] = [...converted.issues]
  if (hidden.size) issues.push({ severity: 'lossy', code: 'list-restricted', message: 'Restricted pages were left out of a list of pages.' })
  if (comments) issues.push({ severity: 'lossy', code: 'comments-dropped', message: `Comments on the page are not imported: ${comments}` })
  const url = data.url ?? node.url
  return {
    kind: 'page',
    externalId: pageExternalId(node.id),
    title: node.title,
    ...(url ? { url } : {}),
    path: settings.tree.pathOf(node),
    content: converted.content,
    labels: data.labels ?? [],
    navOrder: settings.tree.rankOf(node),
    ...(node.archived ? { status: 'outdated' as const } : {}),
    ...(restricted ? { restricted } : {}),
    metadata: metadataOf(node, data, converted.mentions, converted.inlineComments),
    ...(issues.length ? { issues } : {}),
  }
}

const assetItem = (node: ContentNode, attachment: Attachment, restricted: boolean): SourceAsset => ({
  kind: 'asset',
  externalId: attachmentExternalId(attachment.pageId, attachment.title),
  title: attachment.title,
  filename: attachment.title,
  folder: `confluence/${node.spaceKey.toLowerCase()}`,
  ...(attachment.mediaType ? { mime: attachment.mediaType } : {}),
  ...(attachment.url ? { url: attachment.url } : {}),
  ...(restricted ? { restricted } : {}),
  metadata: {
    pageId: attachment.pageId,
    ...(attachment.id ? { confluenceId: attachment.id } : {}),
    ...(attachment.version ? { version: attachment.version } : {}),
    ...(attachment.createdAt ? { createdAt: attachment.createdAt } : {}),
    ...(attachment.creatorId ? { creatorId: attachment.creatorId } : {}),
    ...(attachment.comment ? { comment: detail(attachment.comment) } : {}),
    ...(attachment.size === undefined ? {} : { size: attachment.size }),
  },
  load: (maxBytes) => attachment.load(maxBytes),
})

/** The first of two files with one name; Confluence allows one, a damaged source may hold two. */
export const uniqueAttachments = (attachments: readonly Attachment[]): Attachment[] => {
  const seen = new Map<string, Attachment>()
  for (const attachment of attachments) {
    if (attachment.title && !seen.has(attachment.title)) seen.set(attachment.title, attachment)
  }
  return [...seen.values()]
}

/** A page and its files. What a parent hides, stays hidden in its files as well. */
export const contentItems = (node: ContentNode, data: PageData, settings: EmitSettings): MigrationItem[] => {
  const restricted = settings.tree.isRestricted(node)
  const attachments = uniqueAttachments(data.attachments)
  return [
    pageItem(node, { ...data, attachments }, restricted, settings),
    ...attachments.map((attachment) => assetItem(node, attachment, restricted)),
  ]
}

const PLURALS: Readonly<Record<string, string>> = {
  whiteboard: 'Whiteboards', database: 'Databases', embed: 'Smart links in the content tree', custom: 'Contents of apps',
}

export const unsupportedItem = (node: ContentNode): SourceUnsupported => ({
  kind: 'unsupported',
  externalId: `${node.type}:${node.id}`,
  title: node.title || node.id,
  ...(node.url ? { url: node.url } : {}),
  code: `confluence-${node.type}`,
  message: `${lookup(PLURALS, node.type) ?? 'Contents of this kind'} have no place in this wiki. The original stays in Confluence.`,
  metadata: { confluenceId: node.id, type: node.type, spaceKey: node.spaceKey, ...(node.parentId ? { parentId: node.parentId } : {}) },
})

export const isUnsupported = (node: ContentNode): boolean => !PAGE_TYPES.has(node.type) && node.type !== 'folder'
