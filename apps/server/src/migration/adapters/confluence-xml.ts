/** An XML export of a Confluence space or site, uploaded as the ZIP archive that Confluence made. */
import { ok } from '@kawaii-wiki/core'
import type { ArchiveAdapter, ArchiveContext, MigrationBatch, MigrationInventory, MigrationItem } from '../adapter.ts'
import type { MigrationArchive } from '../archive.ts'
import { MigrationSourceError } from '../errors.ts'
import { type Entry, inBatches } from '../confluence/batch.ts'
import { contentItems, isUnsupported, uniqueAttachments, unreadableItem, unsupportedItem, type EmitSettings } from '../confluence/emit.ts'
import { PAGE_TYPES, type Attachment, type PageData } from '../confluence/model.ts'
import { capabilities, countFinding, countNodes, inventory, parseJiraUrl, parseSpaceKeys } from '../confluence/shared.ts'
import { createContentTree, type ContentTree } from '../confluence/tree.ts'
import { versionFindings } from '../confluence/versions.ts'
import {
  ENTITIES, readDescriptor, readExportIndex, type Descriptor, type ExportAttachment, type ExportIndex, type ExportPage,
} from '../confluence/xml-export.ts'
import { readObjects } from '../confluence/xml-objects.ts'

interface Options {
  readonly spaces: readonly string[]
  readonly jiraUrl?: string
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
    if (!path) throw new MigrationSourceError('file-missing', 'The export does not contain this file.')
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
  const { pages, unsupported, restricted } = countNodes(tree)
  const files = filePaths(archive)
  const sizes = new Map(archive.entries.map(({ name, size }) => [name, size]))
  let assets = 0
  let bytes = 0
  let missing = 0
  let history = 0
  let comments = 0
  for (const { id, type } of tree.nodes) {
    const page = index.pages.get(id)!
    if (!PAGE_TYPES.has(type)) continue
    if (page.version > 1) history += 1
    comments += page.comments.length
    for (const file of uniqueAttachments(page.attachments.map((entry) => attachmentOf(archive, undefined, entry)))) {
      assets += 1
      const path = files.get(`${id}/${file.id}`)
      if (path) bytes += sizes.get(path) ?? 0
      else missing += 1
    }
  }
  return inventory({ pages, assets, unsupported, bytes }, limits, [
    ...descriptorFindings(descriptor, options.allowUntested),
    ...(missingSpaces.length ? [{ severity: 'blocker' as const, code: 'space-missing', message: `The export has no space with this key: ${missingSpaces.join(', ')}` }] : []),
    ...countFinding('warning', 'files-missing', 'Some files are listed in the export but their content is not in it.', missing),
    ...countFinding('info', 'drafts-skipped', 'Drafts are not imported.', index.drafts),
    ...countFinding('info', 'trashed-skipped', 'Pages in the trash are not imported.', index.trashed),
    ...countFinding('warning', 'history-skipped', 'Only the current version of each page is imported.', history),
    ...countFinding('warning', 'comments-skipped', 'Comments are counted in the report and not imported.', comments),
    ...countFinding('info', 'app-content', 'Data of apps in the export is not imported.', index.appObjects),
  ], restricted, { sourceVersion: sourceVersionOf(descriptor) })
}

const dataOf = (page: ExportPage, body: string | null, settings: EmitSettings, attachments: readonly Attachment[]): PageData => ({
  body: body === null ? null : { format: 'storage', value: body },
  authorId: page.authorId,
  author: page.authorId ? settings.userName?.(page.authorId) : undefined,
  createdAt: page.createdAt,
  updatedAt: page.updatedAt,
  version: page.version,
  labels: page.labels,
  comments: page.comments,
  attachments,
})

async function* entries(context: Context, cursor: string | null): AsyncGenerator<Entry> {
  const { archive, limits, options, signal } = context
  const { tree, index } = await select(context)
  const files = filePaths(archive)
  const settings: EmitSettings = { tree, limits, jiraUrl: options.jiraUrl, userName: index.userName }
  const bodies = new Map<string, ExportPage>()
  for (const node of tree.nodes) {
    const page = index.pages.get(node.id)!
    if (PAGE_TYPES.has(node.type) && page.bodyId) bodies.set(page.bodyId, page)
  }
  const done = Number(cursor || 0)
  let position = 0

  const entry = (size: number, items: () => MigrationItem[]): Entry | null => {
    position += 1
    return position > done ? { size, items, cursor: String(position) } : null
  }
  const itemsOf = (page: ExportPage, body: string | null, type: string | undefined, tooLarge: boolean): MigrationItem[] => {
    const attachments = page.attachments.map((file) => attachmentOf(archive, files.get(`${page.node.id}/${file.id}`), file))
    const items = contentItems(page.node, dataOf(page, type === '2' || type === undefined ? body : null, settings, attachments), settings)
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
    const next = entry(body.length, () => itemsOf(page, body, object.values.get('bodyType')?.trim() ?? '2', object.tooLarge))
    if (next) yield next
  }
  for (const node of tree.nodes) {
    if (!PAGE_TYPES.has(node.type) || written.has(node.id)) continue
    const next = entry(0, () => itemsOf(index.pages.get(node.id)!, null, undefined, false))
    if (next) yield next
  }
  for (const node of tree.nodes.filter(isUnsupported)) {
    const next = entry(0, () => [unsupportedItem(node)])
    if (next) yield next
  }
}

async function* read(context: Context, cursor: string | null): AsyncGenerator<MigrationBatch> {
  yield* inBatches(entries(context, cursor), context.signal)
}

export const confluenceXmlAdapter: ArchiveAdapter<Options> = {
  id: 'confluence-xml',
  version: 1,
  input: 'archive',
  fields: [
    { name: 'spaces', kind: 'text' },
    { name: 'jiraUrl', kind: 'url' },
    { name: 'allowUntested', kind: 'flag' },
  ],
  capabilities: capabilities({}),
  parseOptions: (values) => {
    const spaces = parseSpaceKeys(values.spaces, false)
    if (!spaces.ok) return spaces
    const jiraUrl = parseJiraUrl(values.jiraUrl)
    if (!jiraUrl.ok) return jiraUrl
    return ok({ spaces: spaces.value, jiraUrl: jiraUrl.value, allowUntested: values.allowUntested === true })
  },
  preflight,
  read,
}
