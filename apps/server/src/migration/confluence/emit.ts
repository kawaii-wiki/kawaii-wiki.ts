/**
 * Makes the items of the platform from the common shape of `model.ts`. Ids are
 * those of Confluence (`page:123`, `attachment:123/name.png`), so that a later
 * import of the same site updates the same pages, whichever way it was read.
 */
import { readInlineCommentMarkers, type CommentAnchor } from '@kawaii-wiki/core'
import type {
  MigrationIssue, MigrationItem, MigrationLimits, SourceAsset, SourceComment, SourcePage, SourcePerson, SourcePrincipal,
  SourceRestriction, SourceRevision, SourceSpaceRights, SourceUnreadable,
} from '../adapter.ts'
import { MigrationSourceError } from '../errors.ts'
import { migrationReference, referencesIn } from '../references.ts'
import { threadRootsOf } from '../staged.ts'
import type { FileLink, Link, PageEnvironment, PageTarget, PageTree, Resolver } from './context.ts'
import { CONVERTER_VERSION, convertBody, convertComment } from './convert.ts'
import { link, paragraph, text } from './ir.ts'
import { writeMarkdown } from './markdown.ts'
import type { Attachment, Comment, ContentNode, OwnRestriction, PageData } from './model.ts'
import { lookup, MAX_COMMENTS, PAGE_TYPES } from './model.ts'
import type { ContentTree } from './tree.ts'
import { inLink, safeUrl } from './urls.ts'

export interface EmitSettings {
  readonly tree: ContentTree
  readonly limits: MigrationLimits
  /** Address of the site, with its context path and without `/` at the end, when the source says it. */
  readonly base?: string
  readonly jiraUrl?: string
  userName?(accountId: string): string | undefined
  isDeactivated?(accountId: string): boolean
  /** The source does not say who may see what, so everything counts as restricted. */
  readonly restrictAll?: boolean
  /**
   * The restrictions on a node itself: undefined when it has none, null when the
   * source cannot say. Left out by sources that do not say whom they let in.
   */
  restrictionsOf?(node: ContentNode): OwnRestriction | null | undefined
  /** Whom the source lets view a space, where it says so by account or group. */
  spaceReaders?(spaceKey: string): readonly SourcePrincipal[] | undefined
  /** Whom a space lets in, when the source says. */
  spaceRights?(spaceKey: string): SourceSpaceRights | undefined
  /** A file of another page by the id that the source uses for it. */
  file?(fileId: string): Attachment | undefined
}

const MAX_METADATA = 4_000
const MAX_PROPERTIES = 20

export const pageExternalId = (id: string): string => `page:${id}`
export const attachmentExternalId = (pageId: string, title: string): string => `attachment:${pageId}/${title}`
/** Of a page, and of the page that stands in for content that this wiki has no place for. */
const nodeExternalId = (node: ContentNode): string => (PAGE_TYPES.has(node.type) ? pageExternalId(node.id) : `${node.type}:${node.id}`)
const fileExternalId = (attachment: Attachment): string =>
  attachment.externalId ?? attachmentExternalId(attachment.pageId, attachment.title)

/**
 * Gives each file of a page an id of its own. Confluence allows one file of a
 * name on a page, a damaged source may hold two: the one with the lowest id
 * keeps the plain id, and none of them replaces another.
 */
export const namedAttachments = (attachments: readonly Attachment[]): Attachment[] => {
  const named = attachments.filter(({ title }) => title)
  const keyOf = (file: Attachment): string => file.id ?? file.fileId ?? ''
  const first = new Map<string, Attachment>()
  for (const file of named) {
    const known = first.get(`${file.pageId}/${file.title}`)
    if (!known || keyOf(file).localeCompare(keyOf(known), 'en') < 0) first.set(`${file.pageId}/${file.title}`, file)
  }
  const seen = new Set<string>()
  return named.flatMap((file, index) => {
    const plain = attachmentExternalId(file.pageId, file.title)
    const externalId = file.externalId
      ?? (first.get(`${file.pageId}/${file.title}`) === file ? plain : `${plain}~${keyOf(file) || index}`)
    // The very same file listed twice is one file.
    if (seen.has(externalId)) return []
    seen.add(externalId)
    return [{ ...file, externalId }]
  })
}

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

/** What the conversion of one page has to tell about its links. */
interface LinkNotes {
  /** Pages left out of a list, because not every reader of this page may see them. */
  readonly hidden: Set<string>
  /** Links that were not followed for the same reason. */
  readonly restricted: Set<string>
  /** Titles of link targets that more than one page has. */
  readonly ambiguous: Set<string>
}

const createLinkNotes = (): LinkNotes => ({ hidden: new Set(), restricted: new Set(), ambiguous: new Set() })

/**
 * The link from the page `from` to `node`. A page that not every reader of `from`
 * may see is named only if `from` wrote the title itself, and the link keeps to
 * an address of the source: the path in this wiki would tell its title and the
 * titles above it.
 */
const pageLink = (node: ContentNode, settings: EmitSettings, from: ContentNode, isWritten: boolean, notes: LinkNotes): Link => {
  const mayName = settings.tree.mayName(node, from)
  const title = mayName || isWritten ? node.title : 'page'
  if (!PAGE_TYPES.has(node.type)) return { title, href: (mayName || isWritten) && node.url ? inLink(node.url) : null }
  if (mayName) return { title, href: reference('page', pageExternalId(node.id), pageAddress(node, settings)) }
  notes.restricted.add(node.id)
  return { title, href: settings.base ? plainAddress(node, settings) : null, isWithheld: true }
}

/** The link to a file of another page than `from`, under the same rule. */
const fileAddress = (
  pageId: string, externalId: string, title: string, settings: EmitSettings, from: ContentNode, notes: LinkNotes,
): string | null => {
  const address = attachmentAddress(pageId, title, settings)
  const owner = settings.tree.byId(pageId)
  if (!owner || settings.tree.mayName(owner, from)) return reference('asset', externalId, address)
  notes.restricted.add(externalId)
  return settings.base ? address : null
}

const decodePart = (part: string): string => {
  try {
    return decodeURIComponent(part)
  } catch {
    return part
  }
}

/** An address of this site that leads to a page or a file that the import may bring. */
const sameSite = (address: string, settings: EmitSettings, from: ContentNode, notes: LinkNotes): string | null => {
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
  if (node && PAGE_TYPES.has(node.type)) {
    if (byTitle && tree.isAmbiguous(decodePart(byTitle[1]!), node.title)) notes.ambiguous.add(node.title)
    return `${pageLink(node, settings, from, Boolean(byTitle), notes).href}${hash}`
  }
  const file = /^\/download\/(?:attachments|thumbnails)\/(\d+)\/([^/]+)$/.exec(path)
  if (file && tree.byId(file[1]!)) {
    const title = decodePart(file[2]!)
    return fileAddress(file[1]!, attachmentExternalId(file[1]!, title), title, settings, from, notes)
  }
  return null
}

const resolverFor = (node: ContentNode, data: PageData, settings: EmitSettings, notes: LinkNotes): Resolver => {
  const { tree, base } = settings
  // The first of a name is the one that links by name lead to.
  const files = new Map(data.attachments.map((attachment) => [fileExternalId(attachment), attachment]))
  const byFileId = new Map(data.attachments.flatMap((attachment) => (attachment.fileId ? [[attachment.fileId, attachment]] : [])))

  const find = (target: PageTarget): ContentNode | undefined => {
    if (target.id) return tree.byId(target.id)
    const space = target.spaceKey ?? node.spaceKey
    if (target.title === '@home') return tree.home(space)
    if (target.title === '@parent') return node.parentId ? tree.byId(node.parentId) : undefined
    if (target.title === '@self') return node
    return target.title === undefined ? node : tree.byTitle(space, target.title, target.day)
  }
  const fileLink = (attachment: Attachment): FileLink => {
    const externalId = fileExternalId(attachment)
    const href = fileAddress(attachment.pageId, externalId, attachment.title, settings, node, notes)
    return { title: attachment.title, mediaType: attachment.mediaType ?? '', href, isWithheld: href === null && notes.restricted.has(externalId) }
  }
  const treeOf = (parent: ContentNode, depth: number, seen: Set<string>, left: { count: number }): PageTree[] => {
    const found: PageTree[] = []
    for (const child of tree.childrenOf(parent.id)) {
      if (left.count <= 0) break
      if (seen.has(child.id)) continue
      seen.add(child.id)
      // A list would show the titles of restricted pages to everyone who may read this one.
      if (!tree.mayName(child, node)) {
        notes.hidden.add(child.id)
        continue
      }
      left.count -= 1
      // A folder has no page to link to; its pages still belong in the list.
      found.push({ link: pageLink(child, settings, node, true, notes), children: depth > 1 ? treeOf(child, depth - 1, seen, left) : [] })
    }
    return found
  }
  let linked: readonly FileLink[] | undefined

  const pageFor = (target: PageTarget, noted: LinkNotes): Link => {
    const found = find(target)
    // A title that the page wrote itself tells its readers nothing new.
    const isWritten = target.id === undefined && target.title !== undefined && !target.title.startsWith('@')
    if (found) {
      if (isWritten && tree.isAmbiguous(target.spaceKey ?? node.spaceKey, target.title!, target.day)) noted.ambiguous.add(target.title!)
      return pageLink(found, settings, node, isWritten, noted)
    }
    const title = target.title ?? target.id ?? 'page'
    // A page of another space stays a link to Confluence, when its address is known.
    const href = base && target.title && target.spaceKey
      ? inLink(`${base}/display/${encodeURIComponent(target.spaceKey)}/${encodeURIComponent(target.title)}`) : null
    return { href, title }
  }

  return {
    page: (target) => pageFor(target, notes),
    included(target) {
      const found = find(target)
      if (!found || !PAGE_TYPES.has(found.type)) return pageFor(target, notes)
      // That the link to it is withheld is said only if the link is what stands there in the end.
      const spare = createLinkNotes()
      const link = pageFor(target, spare)
      for (const title of spare.ambiguous) notes.ambiguous.add(title)
      return { ...link, page: pageExternalId(found.id) }
    },
    attachment(filename, owner) {
      const page = owner ? find(owner) : node
      if (page?.id === node.id) {
        const file = files.get(attachmentExternalId(node.id, filename))
        return file ? fileLink(file) : { href: null, title: filename, mediaType: '' }
      }
      const externalId = page ? attachmentExternalId(page.id, filename) : ''
      const href = page ? fileAddress(page.id, externalId, filename, settings, node, notes) : null
      return {
        title: filename,
        mediaType: /\.(png|jpe?g|gif|webp|svg)$/i.test(filename) ? 'image/*' : '',
        href,
        isWithheld: href === null && notes.restricted.has(externalId),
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
      return safe === null ? null : sameSite(safe, settings, node, notes) ?? safe
    },
  }
}

const detail = (value: string): string => value.slice(0, MAX_METADATA)

/** Comments as readers count them: a reply is of the kind of the comment that began its thread. */
const kindsOf = (comments: readonly Comment[]): Comment['kind'][] => {
  const roots = threadRootsOf(comments, ({ id }) => id, ({ parentId }) => parentId)
  return comments.map((comment) => (roots.get(comment.id) ?? comment).kind)
}

const metadataOf = (node: ContentNode, data: PageData, settings: EmitSettings, mentions: readonly string[], markers: readonly string[]): SourcePage['metadata'] => {
  const comments = data.comments ?? []
  const kinds = kindsOf(comments)
  const properties = Object.entries(data.properties ?? {}).slice(0, MAX_PROPERTIES)
  const restrictedBy = settings.tree.restrictedBy(node)
  return {
    confluenceId: node.id,
    type: node.type,
    spaceKey: node.spaceKey,
    ...(node.parentId ? { parentId: node.parentId } : {}),
    position: settings.tree.rankOf(node),
    ...(data.authorId ? { authorId: data.authorId } : {}),
    ...(data.author ? { author: detail(data.author) } : {}),
    ...(data.editorId ? { editorId: data.editorId } : {}),
    ...(data.ownerId ? { ownerId: data.ownerId } : {}),
    ...(data.createdAt ? { createdAt: data.createdAt } : {}),
    ...(data.updatedAt ? { updatedAt: data.updatedAt } : {}),
    ...(data.version ? { version: data.version } : {}),
    ...(data.history ? { earlierVersions: data.history.length } : {}),
    // Who may view it in the source, for the person who sets the permissions here.
    ...(restrictedBy ? { restrictedBy } : {}),
    ...(data.restriction?.users.length ? { restrictedUsers: detail(data.restriction.users.join(', ')) } : {}),
    ...(data.restriction?.groups.length ? { restrictedGroups: detail(data.restriction.groups.join(', ')) } : {}),
    ...(comments.length || data.commentCount ? {
      footerComments: kinds.filter((kind) => kind === 'footer').length,
      inlineComments: kinds.filter((kind) => kind === 'inline').length,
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

const personOf = (settings: EmitSettings, id: string | undefined, name?: string): SourcePerson | undefined => {
  const shown = (id ? settings.userName?.(id) : undefined) ?? name
  if (!id) return shown ? { key: '', name: shown } : undefined
  return { key: id, ...(shown ? { name: shown } : {}), ...(settings.isDeactivated?.(id) ? { deactivated: true } : {}) }
}

const provenanceOf = (data: PageData, settings: EmitSettings): SourcePage['provenance'] => {
  const author = personOf(settings, data.authorId, data.author)
  const editor = personOf(settings, data.editorId, data.editor)
  const owner = personOf(settings, data.ownerId)
  if (!author && !editor && !owner && !data.createdAt && !data.updatedAt) return undefined
  return {
    ...(data.createdAt ? { createdAt: data.createdAt } : {}),
    ...(data.updatedAt ? { updatedAt: data.updatedAt } : {}),
    ...(data.version ? { version: data.version } : {}),
    ...(author ? { author } : {}),
    ...(editor ? { editor } : {}),
    ...(owner ? { owner } : {}),
  }
}

/** The nearest page above, by whose path this one stays when that page gets another one. */
const parentOf = (node: ContentNode, settings: EmitSettings): SourcePage['parent'] => {
  if (node.type === 'blogpost') return undefined
  const { tree } = settings
  const seen = new Set([node.id])
  let above: ContentNode | undefined
  for (let next = node.parentId; next !== undefined && !above;) {
    const parent = tree.byId(next)
    if (!parent || seen.has(parent.id)) break
    seen.add(parent.id)
    if (parent.type === 'folder') next = parent.parentId
    else above = parent
  }
  // Pages at the top of a space stand below its home page as far as paths go.
  above ??= tree.home(node.spaceKey)
  if (!above || above.id === node.id) return undefined
  const [path, base] = [tree.pathOf(node), tree.pathOf(above)]
  return path.startsWith(`${base}/`) ? { externalId: nodeExternalId(above), rest: path.slice(base.length + 1) } : undefined
}

/**
 * Every restriction that holds for a node, those of the outermost parent first.
 * Nothing when one of them cannot be known, which holds the node back.
 */
const restrictionsFor = (node: ContentNode, settings: EmitSettings): SourceRestriction[] | undefined => {
  if (!settings.restrictionsOf) return undefined
  const chain = settings.tree.chainOf(node)
  if (!chain) return undefined
  const found: SourceRestriction[] = []
  for (const each of chain) {
    const own = settings.restrictionsOf(each)
    if (own === null) return undefined
    // Edit restrictions do not pass down to what is below.
    const edit = each === node ? own?.edit : undefined
    if (!own?.view && !edit) continue
    found.push({ externalId: nodeExternalId(each), ...(own?.view ? { view: own.view } : {}), ...(edit ? { edit } : {}) })
  }
  return found
}

/** What a page item says about who may see and edit it. */
const accessOf = (node: ContentNode, settings: EmitSettings): Pick<SourcePage, 'restrictions' | 'spaceReaders' | 'space'> => {
  const restrictions = restrictionsFor(node, settings)
  const home = settings.tree.home(node.spaceKey)
  const spaceReaders = home?.id === node.id ? settings.spaceReaders?.(node.spaceKey) : undefined
  const rights = home?.id === node.id ? settings.spaceRights?.(node.spaceKey) : undefined
  const name = settings.tree.spaces.find(({ key }) => key === node.spaceKey)?.name
  return {
    // A page that is restricted and names nothing here is one whose restrictions are not known.
    ...(restrictions?.length ? { restrictions } : {}),
    ...(spaceReaders?.length ? { spaceReaders } : {}),
    space: { key: node.spaceKey, ...(name ? { name } : {}), ...(home ? { home: nodeExternalId(home) } : {}), ...(rights ? { rights } : {}) },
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

/**
 * Where an inline comment stands, as far as the source says: by the words that
 * the page marks now, or else by those that were selected when it was written.
 */
const anchorOf = (
  comment: { markerRef?: string; originalSelection?: string }, markers: ReadonlyMap<string, CommentAnchor>,
): Pick<SourceComment, 'anchor' | 'marked'> => {
  const marked = comment.markerRef ? markers.get(comment.markerRef) : undefined
  if (marked) return { anchor: marked, marked: true }
  // Cut first: many comments can share one very long selection.
  const words = comment.originalSelection?.slice(0, 4_000).replace(/\s+/g, ' ').trim().slice(0, 1_000)
  return words
    ? { anchor: { blockId: '', kind: 'paragraph', quote: words, exact: words, prefix: '', suffix: '', blockText: words, position: 0, lost: false } }
    : {}
}

const commentsOf = (data: PageData, settings: EmitSettings, environment: PageEnvironment): SourceComment[] => {
  // The page is read a second time for this, so only when a comment asks for it.
  const markers = new Map(data.body?.format === 'storage' && data.comments?.some(({ markerRef }) => markerRef)
    ? readInlineCommentMarkers(data.body.value).map(({ ref, anchor }) => [ref, anchor] as const)
    : [])
  return (data.comments ?? []).slice(0, MAX_COMMENTS).flatMap((comment): SourceComment[] => {
    const body = comment.body ? convertComment(comment.body, environment) : null
    if (body === null) return []
    const author = personOf(settings, comment.authorId, comment.author)
    const place = comment.kind === 'inline' && !comment.parentId ? anchorOf(comment, markers) : {}
    return [{
      key: comment.id,
      ...(comment.parentId ? { parentKey: comment.parentId } : {}),
      ...(author ? { author } : {}),
      ...(comment.createdAt ? { createdAt: comment.createdAt } : {}),
      ...(comment.updatedAt ? { updatedAt: comment.updatedAt } : {}),
      ...(comment.resolved ? { resolved: true } : {}),
      body,
      ...place,
    }]
  })
}

const historyOf = (data: PageData, settings: EmitSettings, environment: PageEnvironment): SourceRevision[] =>
  (data.history ?? []).flatMap((version): SourceRevision[] => {
    if (!version.body) return []
    try {
      const { content } = convertBody(version.body, environment, settings.limits.pageBytes)
      const author = personOf(settings, version.authorId)
      return [{
        version: version.version,
        title: version.title,
        content,
        ...(author ? { author } : {}),
        ...(version.createdAt ? { createdAt: version.createdAt } : {}),
      }]
    } catch (error) {
      if (!(error instanceof MigrationSourceError)) throw error
      return []
    }
  })

/** Files that no words of the page lead to are listed below it, so that they belong to a page and are found there. */
const withFileList = (content: string, node: ContentNode, attachments: readonly Attachment[], settings: EmitSettings): string => {
  const linked = new Set(referencesIn(content).flatMap(({ kind, externalId }) => (kind === 'asset' ? [externalId] : [])))
  const rest = attachments.filter((file) => !linked.has(fileExternalId(file)))
  if (!rest.length) return content
  const list = writeMarkdown([
    { t: 'heading', level: 2, c: [text('Attachments')] },
    {
      t: 'list',
      ordered: false,
      start: 1,
      items: rest.map((file) => ({
        blocks: [paragraph([link(
          reference('asset', fileExternalId(file), attachmentAddress(node.id, file.title, settings)), [text(file.title)],
        )])],
      })),
    },
  ])
  return content ? `${content.trimEnd()}\n\n${list}` : list
}

const pageItem = (node: ContentNode, data: PageData, restricted: boolean, settings: EmitSettings): SourcePage | SourceUnreadable => {
  const notes = createLinkNotes()
  const environment: PageEnvironment = { pageId: node.id, resolve: resolverFor(node, data, settings, notes), jiraUrl: settings.jiraUrl }
  let converted
  try {
    converted = data.body
      ? convertBody(data.body, environment, settings.limits.pageBytes)
      : { content: '', issues: [], mentions: [], inlineComments: [] }
  } catch (error) {
    if (!(error instanceof MigrationSourceError)) throw error
    return unreadableItem(node, error.code, error.message, restricted)
  }
  const content = withFileList(converted.content, node, data.attachments, settings)
  const history = historyOf(data, settings, environment)
  const comments = commentsOf(data, settings, environment)
  const issues: MigrationIssue[] = [...converted.issues]
  const total = data.commentCount ?? data.comments?.length ?? 0
  if (!data.createdAt && !data.updatedAt) {
    issues.push({ severity: 'info', code: 'date-unknown', message: 'The source does not say when this page was written.' })
  }
  if (notes.hidden.size) issues.push({ severity: 'lossy', code: 'list-restricted', message: 'Restricted pages were left out of a list of pages.' })
  if (notes.restricted.size) {
    issues.push({
      severity: 'lossy', code: 'link-restricted-source',
      message: 'A link to something that not everyone who reads this page may see was left as text, or as an address of the source.',
    })
  }
  for (const title of [...notes.ambiguous].slice(0, 10)) {
    issues.push({ severity: 'lossy', code: 'link-ambiguous', message: `More than one page has the title of a link target: ${detail(title)}` })
  }
  const names = data.attachments.map(({ title }) => title)
  if (new Set(names).size < names.length) {
    issues.push({ severity: 'info', code: 'duplicate-filename', message: 'Files of the same name on this page are all kept.' })
  }
  if (total > comments.length) {
    issues.push({ severity: 'lossy', code: 'comments-dropped', message: `Comments on the page are not imported: ${total - comments.length}` })
  }
  // Reading stops there, so there may be more, and nobody can say how many.
  if ((data.comments?.length ?? 0) >= MAX_COMMENTS) {
    issues.push({ severity: 'lossy', code: 'comments-capped', message: `Only the first ${MAX_COMMENTS} comments of a page are read.` })
  }
  // Only when earlier versions were asked for.
  if (data.history && (data.version ?? 1) - 1 > history.length) {
    issues.push({
      severity: 'lossy', code: 'history-incomplete',
      message: `The source has ${(data.version ?? 1) - 1} earlier versions of this page, and ${history.length} could be read.`,
    })
  }
  const url = data.url ?? node.url
  const parent = parentOf(node, settings)
  const provenance = provenanceOf(data, settings)
  return {
    kind: 'page',
    externalId: pageExternalId(node.id),
    title: node.title,
    ...(url ? { url } : {}),
    path: settings.tree.pathOf(node),
    ...(parent ? { parent } : {}),
    content,
    labels: data.labels ?? [],
    navOrder: settings.tree.rankOf(node),
    ...(node.archived ? { status: 'outdated' as const } : {}),
    ...(restricted ? { restricted } : {}),
    ...accessOf(node, settings),
    ...(provenance ? { provenance } : {}),
    ...(history.length ? { history } : {}),
    ...(comments.length ? { comments } : {}),
    metadata: metadataOf(node, data, settings, converted.mentions, converted.inlineComments),
    ...(issues.length ? { issues } : {}),
  }
}

/**
 * Sources of diagrams that this wiki stores under a type that it accepts, so
 * that they can be fetched and opened again in the tool that made them.
 */
const DIAGRAMS = [
  { types: ['application/vnd.jgraph.mxfile'], name: /\.drawio$/i, suffix: '.drawio.txt', mime: 'text/plain' },
  { types: ['application/gliffy+json'], name: /\.gliffy$/i, suffix: '.gliffy.json', mime: 'application/json' },
  { types: ['application/vnd.excalidraw+json'], name: /\.excalidraw$/i, suffix: '.excalidraw.json', mime: 'application/json' },
]

const assetItem = (node: ContentNode, attachment: Attachment, restricted: boolean): SourceAsset => {
  const diagram = DIAGRAMS.find(({ types, name }) => types.includes(attachment.mediaType ?? '') || name.test(attachment.title))
  const mime = diagram?.mime ?? attachment.mediaType
  const issues: MigrationIssue[] = [
    ...(diagram ? [{ severity: 'info' as const, code: 'diagram-source', message: 'The source of a diagram is kept as a file; this wiki does not draw it.' }] : []),
    ...((attachment.version ?? 1) > 1 ? [{
      severity: 'info' as const, code: 'attachment-versions',
      message: `Only the newest of the ${attachment.version} versions of this file is imported.`,
    }] : []),
  ]
  return {
    kind: 'asset',
    externalId: fileExternalId(attachment),
    pageExternalId: pageExternalId(attachment.pageId),
    title: attachment.title,
    filename: diagram ? `${attachment.title.replace(diagram.name, '')}${diagram.suffix}` : attachment.title,
    folder: `confluence/${node.spaceKey.toLowerCase()}`,
    ...(mime ? { mime } : {}),
    ...(attachment.url ? { url: attachment.url } : {}),
    ...(restricted ? { restricted } : {}),
    ...(attachment.size === undefined ? {} : { expectedSize: attachment.size }),
    ...(issues.length ? { issues } : {}),
    metadata: {
      pageId: attachment.pageId,
      filename: detail(attachment.title),
      ...(attachment.id ? { confluenceId: attachment.id } : {}),
      ...(attachment.mediaType ? { mediaType: attachment.mediaType } : {}),
      ...(attachment.version ? { version: attachment.version } : {}),
      ...(attachment.createdAt ? { createdAt: attachment.createdAt } : {}),
      ...(attachment.creatorId ? { creatorId: attachment.creatorId } : {}),
      ...(attachment.comment ? { comment: detail(attachment.comment) } : {}),
      ...(attachment.size === undefined ? {} : { size: attachment.size }),
    },
    load: (maxBytes) => attachment.load(maxBytes),
  }
}

/** How much text a page brings, which decides how many pages are kept together. */
export const textSize = (data: PageData): number =>
  [data.body, ...(data.comments ?? []).map(({ body }) => body), ...(data.history ?? []).map(({ body }) => body)]
    .reduce((sum, body) => sum + (body && body.format !== 'html' ? body.value.length : 0), 0)

/** A page and its files. What a parent hides, stays hidden in its files as well. */
export const contentItems = (node: ContentNode, data: PageData, settings: EmitSettings): MigrationItem[] => {
  const restricted = Boolean(settings.restrictAll) || settings.tree.isRestricted(node)
  const attachments = namedAttachments(data.attachments)
  return [
    pageItem(node, { ...data, attachments }, restricted, settings),
    ...attachments.map((attachment) => assetItem(node, attachment, restricted)),
  ]
}

const KINDS: Readonly<Record<string, readonly [one: string, many: string]>> = {
  whiteboard: ['a whiteboard', 'Whiteboards'],
  database: ['a database', 'Databases'],
  embed: ['a smart link in the content tree', 'Smart links in the content tree'],
  custom: ['content of an app', 'Contents of apps'],
}

/**
 * The page that stands in for content this wiki has no place for: what it was,
 * where the original is, and what is needed to find it in an export.
 */
export const unsupportedItem = (node: ContentNode, settings: EmitSettings): SourcePage => {
  const [one, many] = lookup(KINDS, node.type) ?? ['content of another kind', 'Contents of this kind']
  const restricted = settings.tree.isRestricted(node)
  const target = node.target ? safeUrl(node.target) : null
  const facts = [
    `Type: ${node.type}`, `Confluence ID: ${node.id}`, `Space: ${node.spaceKey}`,
    ...(node.parentId ? [`Parent ID: ${node.parentId}`] : []),
  ]
  const content = writeMarkdown([
    { t: 'paragraph', c: [text(`This was ${one} in Confluence. ${many} have no place in this wiki, so what it showed was not imported.`)] },
    ...(node.url ? [paragraph([link(inLink(node.url), [text('Original in Confluence')])])] : []),
    ...(target && /^https?:/.test(target) ? [paragraph([link(inLink(target), [text('Where the smart link leads')])])] : []),
    { t: 'list', ordered: false, start: 1, items: facts.map((fact) => ({ blocks: [paragraph([text(fact)])] })) },
  ])
  const parent = parentOf(node, settings)
  return {
    kind: 'page',
    externalId: nodeExternalId(node),
    title: node.title || node.id,
    ...(node.url ? { url: node.url } : {}),
    path: settings.tree.pathOf(node),
    ...(parent ? { parent } : {}),
    content,
    navOrder: settings.tree.rankOf(node),
    ...(restricted ? { restricted } : {}),
    ...accessOf(node, settings),
    metadata: {
      confluenceId: node.id, type: node.type, spaceKey: node.spaceKey, position: settings.tree.rankOf(node),
      ...(node.parentId ? { parentId: node.parentId } : {}),
      ...(target ? { target: detail(target) } : {}),
    },
    issues: [{ severity: 'unsupported', code: `confluence-${node.type}`, message: `${many} have no place in this wiki. The original stays in Confluence.` }],
  }
}

export const isUnsupported = (node: ContentNode): boolean => !PAGE_TYPES.has(node.type) && node.type !== 'folder'
