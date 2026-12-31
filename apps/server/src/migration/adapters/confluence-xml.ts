/** An XML export of a Confluence space or site, uploaded as the ZIP archive that Confluence made. */
import { ok } from '@kawaii-wiki/core'
import type { ArchiveAdapter, ArchiveContext, MigrationBatch, MigrationInventory, MigrationItem } from '../adapter.ts'
import type { MigrationArchive } from '../archive.ts'
import { MigrationSourceError } from '../errors.ts'
import { type Entry, inBatches } from '../confluence/batch.ts'
import { MAX_COMMENT_SOURCE } from '../confluence/convert.ts'
import { contentItems, isUnsupported, namedAttachments, unreadableItem, unsupportedItem, type EmitSettings } from '../confluence/emit.ts'
import { MAX_COMMENTS, PAGE_TYPES, type Attachment, type PageData } from '../confluence/model.ts'
import {
  capabilities, countFinding, countNodes, inventory, MAX_HISTORY_CHARS, MAX_VERSIONS, parseJiraUrl, parseSpaceKeys, readersFinding,
} from '../confluence/shared.ts'
import { createContentTree, type ContentTree } from '../confluence/tree.ts'
import { versionFindings } from '../confluence/versions.ts'
import {
  ENTITIES, readDescriptor, readExportIndex, type Descriptor, type ExportAttachment, type ExportIndex, type ExportPage,
} from '../confluence/xml-export.ts'
import { readObjects } from '../confluence/xml-objects.ts'

interface Options {
  readonly spaces: readonly string[]
  readonly jiraUrl?: string
  readonly history: boolean
  readonly allowUntested: boolean
}

type Context = ArchiveContext<Options>

/** The path of each file in the archive, by page and file: the newest version that is there. */
const filePaths = (archive: MigrationArchive): Map<string, string> => {
  const found = new Map<string, { version: number; path: string }>()
  for (const { name } of archive.entries) {
    const match = /(?:^|\/)attachments\/(\d+)\/(\d+)\/(\d+)$/.exec(name)
    if (!match) continue
    const key = `${match[1]}/${match[2]}`
    const version = Number(match[3])
    if (version >= (found.get(key)?.version ?? 0)) found.set(key, { version, path: name })
  }
  return new Map([...found].map(([key, { path }]) => [key, path]))
}

const attachmentOf = (archive: MigrationArchive, path: string | undefined, file: ExportAttachment): Attachment => ({
  ...file,
  load: async (maxBytes) => {
    if (!path) throw new MigrationSourceError('missing-file', 'The export does not contain this file.')
    return await archive.bytes(path, maxBytes)
  },
})

interface Selection {
  readonly tree: ContentTree
  readonly index: ExportIndex
  readonly missingSpaces: readonly string[]
}

const select = async ({ archive, options, signal, limits }: Context): Promise<Selection> => {
  const index = await readExportIndex(archive, signal, limits.items)
  const wanted = new Set(options.spaces.map((key) => key.toLowerCase()))
  const isWanted = (key: string) => !wanted.size || wanted.has(key.toLowerCase())
  const spaces = index.spaces.filter(({ key }) => isWanted(key))
  const nodes = [...index.pages.values()].map(({ node }) => node).filter(({ spaceKey }) => isWanted(spaceKey))
  const known = new Set(index.spaces.map(({ key }) => key.toLowerCase()))
  return { index, tree: createContentTree(spaces, nodes), missingSpaces: options.spaces.filter((key) => !known.has(key.toLowerCase())) }
}

const sourceVersionOf = ({ source, version }: Descriptor): string =>
  source === 'cloud' ? 'Confluence Cloud, XML export' : `Confluence ${version ?? 'of an unknown version'}, XML export`

const descriptorFindings = (descriptor: Descriptor, allowUntested: boolean): MigrationInventory['findings'] => {
  if (descriptor.source === 'cloud') {
    return [{
      severity: 'warning', code: 'xml-cloud-deprecated',
      message: 'Atlassian no longer maintains XML exports of Confluence Cloud. Compare the result with the source, or read the site through its API.',
    }]
  }
  // An export that does not say what made it counts as an unknown version.
  return versionFindings(descriptor.source === 'server' ? descriptor.version : undefined, allowUntested)
}

const preflight = async (context: Context): Promise<MigrationInventory> => {
  const { archive, limits, options } = context
  const descriptor = await readDescriptor(archive)
  const { tree, index, missingSpaces } = await select(context)
  const { pages, standIns, restricted } = countNodes(tree)
  const files = filePaths(archive)
  const sizes = new Map(archive.entries.map(({ name, size }) => [name, size]))
  let assets = 0
  let bytes = 0
  let missing = 0
  let history = 0
  let lostHistory = 0
  let lostComments = 0
  for (const { id, type } of tree.nodes) {
    const page = index.pages.get(id)!
    if (!PAGE_TYPES.has(type)) continue
    if (page.version > 1) history += 1
    if (page.version - 1 > Math.min(page.history.length, MAX_VERSIONS)) lostHistory += 1
    lostComments += page.comments.filter(({ bodyId }) => !bodyId).length
    for (const file of namedAttachments(page.attachments.map((entry) => attachmentOf(archive, undefined, entry)))) {
      assets += 1
      const path = files.get(`${id}/${file.id}`)
      if (path) bytes += sizes.get(path) ?? 0
      else missing += 1
    }
  }
  return inventory({ pages, standIns, assets, bytes }, limits, [
    ...descriptorFindings(descriptor, options.allowUntested),
    ...(missingSpaces.length ? [{ severity: 'blocker' as const, code: 'space-missing', message: `The export has no space with this key: ${missingSpaces.join(', ')}` }] : []),
    ...countFinding('warning', 'files-missing', 'Some files are listed in the export but their content is not in it.', missing),
    ...countFinding('info', 'drafts-skipped', 'Drafts are not imported.', index.drafts),
    ...countFinding('info', 'trashed-skipped', 'Pages in the trash are not imported.', index.trashed),
    ...(options.history
      ? countFinding('warning', 'history-unavailable', 'Not every earlier version of some pages can be imported.', lostHistory)
      : countFinding('warning', 'history-skipped', 'Only the current version of each page is imported.', history)),
    ...countFinding('warning', 'comments-unavailable', 'The text of some comments is not in the source; they are only counted.', lostComments),
    ...countFinding('info', 'templates-skipped', 'Page templates are not imported.', index.templates),
    ...countFinding('info', 'app-content', 'Data of apps in the export is not imported.', index.appObjects),
    ...readersFinding(index.readers.filter(({ spaceKey }) => tree.nodes.some((node) => node.spaceKey === spaceKey))),
  ], restricted, { sourceVersion: sourceVersionOf(descriptor) })
}

/** Texts of comments and of earlier versions stand apart from their pages. More of them than this are not kept. */
const MAX_COMMENT_TEXT = 32 * 1024 * 1024
const MAX_HISTORY_TEXT = 128 * 1024 * 1024

interface Texts {
  of(bodyId: string | undefined): string | null
  sizeOf(bodyId: string | undefined): number
}

/** A pass over the export before the pages, which keeps these texts packed. */
const readTexts = async (
  { archive, signal }: Context, comments: ReadonlySet<string>, history: ReadonlySet<string>,
): Promise<Texts> => {
  const found = new Map<string, { readonly packed: Uint8Array<ArrayBuffer>; readonly size: number }>()
  const room = { comments: MAX_COMMENT_TEXT, history: MAX_HISTORY_TEXT }
  if (comments.size || history.size) {
    for await (const object of readObjects(archive.stream(ENTITIES), signal)) {
      if (object.class !== 'BodyContent' || object.tooLarge) continue
      const kind = comments.has(object.id) ? 'comments' : history.has(object.id) ? 'history' : null
      // Only the storage format is converted.
      if (!kind || (object.values.get('bodyType')?.trim() ?? '2') !== '2') continue
      const body = new TextEncoder().encode((object.values.get('body') ?? '').replaceAll(']] >', ']]>'))
      const packed = Bun.gzipSync(body)
      if (packed.length > room[kind]) continue
      room[kind] -= packed.length
      found.set(object.id, { packed, size: body.length })
    }
  }
  return {
    of: (bodyId) => {
      const text = bodyId === undefined ? undefined : found.get(bodyId)
      return text ? new TextDecoder().decode(Bun.gunzipSync(text.packed)) : null
    },
    sizeOf: (bodyId) => (bodyId === undefined ? 0 : found.get(bodyId)?.size ?? 0),
  }
}

/** The newest earlier versions, as many and as large as one page may bring. */
const newestVersions = (page: ExportPage, texts: Texts): ExportPage['history'] => {
  let left = MAX_HISTORY_CHARS
  const found = page.history.slice(-MAX_VERSIONS)
  let from = found.length
  while (from > 0 && (left -= texts.sizeOf(found[from - 1]!.bodyId)) >= 0) from -= 1
  return found.slice(from)
}

const bodyOf = (value: string | null): PageData['body'] => (value === null ? null : { format: 'storage', value })

/** All comments of one page bring at most this much text. */
const MAX_PAGE_COMMENT_BYTES = 10 * 1024 * 1024

/**
 * The comments of a page with their texts. A text is unpacked anew for every
 * comment that names it, and many can name the same one, so what a page may
 * bring is counted before anything is unpacked.
 */
const commentsOf = (page: ExportPage, texts: Texts): NonNullable<PageData['comments']> => {
  let left = MAX_PAGE_COMMENT_BYTES
  return page.comments.map(({ bodyId, ...comment }, index) => {
    const size = texts.sizeOf(bodyId)
    // A character takes up to four bytes, and a longer comment is not converted at all.
    if (index >= MAX_COMMENTS || size > MAX_COMMENT_SOURCE * 4 || size > left) return comment
    left -= size
    const value = bodyOf(texts.of(bodyId))
    return value ? { ...comment, body: value } : comment
  })
}

const dataOf = (
  page: ExportPage, body: string | null, settings: EmitSettings, attachments: readonly Attachment[], texts: Texts, history: boolean,
): PageData => ({
  body: bodyOf(body),
  authorId: page.authorId,
  author: page.authorId ? settings.userName?.(page.authorId) : undefined,
  editorId: page.editorId ?? (page.version > 1 ? undefined : page.authorId),
  createdAt: page.createdAt,
  updatedAt: page.updatedAt,
  version: page.version,
  labels: page.labels,
  comments: commentsOf(page, texts),
  ...(history ? {
    history: newestVersions(page, texts).map(({ bodyId, ...version }) => ({ ...version, body: bodyOf(texts.of(bodyId)) })),
  } : {}),
  ...(page.restriction ? { restriction: page.restriction } : {}),
  attachments,
})

async function* entries(context: Context, cursor: string | null): AsyncGenerator<Entry> {
  const { archive, limits, options, signal } = context
  const { tree, index } = await select(context)
  const files = filePaths(archive)
  const settings: EmitSettings = {
    tree, limits, jiraUrl: options.jiraUrl, userName: index.userName, isDeactivated: index.isDeactivated,
    restrictionsOf: (node) => index.pages.get(node.id)?.access,
    spaceReaders: (key) => index.readers.find(({ spaceKey }) => spaceKey === key)?.principals,
    spaceRights: (key) => index.rightsOf(key),
  }
  const bodies = new Map<string, ExportPage>()
  const commentIds = new Set<string>()
  const historyIds = new Set<string>()
  for (const node of tree.nodes) {
    const page = index.pages.get(node.id)!
    if (!PAGE_TYPES.has(node.type)) continue
    if (page.bodyId) bodies.set(page.bodyId, page)
    for (const { bodyId } of page.comments) if (bodyId) commentIds.add(bodyId)
    if (options.history) for (const { bodyId } of page.history.slice(-MAX_VERSIONS)) if (bodyId) historyIds.add(bodyId)
  }
  const texts = await readTexts(context, commentIds, historyIds)
  const done = Number(cursor || 0)
  let position = 0

  const entry = (size: number, items: () => MigrationItem[]): Entry | null => {
    position += 1
    return position > done ? { size, items, cursor: String(position) } : null
  }
  const sizeOf = (page: ExportPage): number =>
    [...page.comments, ...(options.history ? newestVersions(page, texts) : [])]
      .reduce((sum, { bodyId }) => sum + texts.sizeOf(bodyId), 0)
  const itemsOf = (page: ExportPage, body: string | null, type: string | undefined, tooLarge: boolean): MigrationItem[] => {
    const attachments = page.attachments.map((file) => attachmentOf(archive, files.get(`${page.node.id}/${file.id}`), file))
    const data = dataOf(page, type === '2' || type === undefined ? body : null, settings, attachments, texts, options.history)
    const items = contentItems(page.node, data, settings)
    const problem = tooLarge ? ['too-large', 'The text of the page is too large.']
      : type === '0' ? ['wiki-markup', 'The page is written in the wiki markup of old Confluence, which this importer cannot read.']
      : type !== undefined && type !== '2' ? ['body-type', 'The text of the page is in a format that this importer does not know.']
      : null
    // The files still come; only the page says why it is missing.
    return problem ? [unreadableItem(page.node, problem[0]!, problem[1]!, tree.isRestricted(page.node)), ...items.slice(1)] : items
  }

  // Pages with a text come in the order of the texts, so that no text has to be kept.
  const written = new Set<string>()
  for await (const object of readObjects(archive.stream(ENTITIES), signal)) {
    if (object.class !== 'BodyContent') continue
    const page = bodies.get(object.id)
    if (!page || written.has(page.node.id)) continue
    written.add(page.node.id)
    // Exports write the end of CDATA inside a text with a space, so that it does not end the outer one.
    const body = (object.values.get('body') ?? '').replaceAll(']] >', ']]>')
    const next = entry(body.length + sizeOf(page), () => itemsOf(page, body, object.values.get('bodyType')?.trim() ?? '2', object.tooLarge))
    if (next) yield next
  }
  for (const node of tree.nodes) {
    if (!PAGE_TYPES.has(node.type) || written.has(node.id)) continue
    const page = index.pages.get(node.id)!
    const next = entry(sizeOf(page), () => itemsOf(page, null, undefined, false))
    if (next) yield next
  }
  for (const node of tree.nodes.filter(isUnsupported)) {
    const next = entry(0, () => [unsupportedItem(node, settings)])
    if (next) yield next
  }
}

async function* read(context: Context, cursor: string | null): AsyncGenerator<MigrationBatch> {
  yield* inBatches(entries(context, cursor), context.signal)
}

export const confluenceXmlAdapter: ArchiveAdapter<Options> = {
  id: 'confluence-xml',
  version: 3,
  input: 'archive',
  fields: [
    { name: 'spaces', kind: 'text' },
    { name: 'jiraUrl', kind: 'url' },
    { name: 'history', kind: 'flag' },
    { name: 'allowUntested', kind: 'flag' },
  ],
  capabilities: capabilities({ comments: 'full', history: 'partial' }),
  parseOptions: (values) => {
    const spaces = parseSpaceKeys(values.spaces, false)
    if (!spaces.ok) return spaces
    const jiraUrl = parseJiraUrl(values.jiraUrl)
    if (!jiraUrl.ok) return jiraUrl
    return ok({
      spaces: spaces.value, jiraUrl: jiraUrl.value, history: values.history === true, allowUntested: values.allowUntested === true,
    })
  },
  preflight,
  read,
}
