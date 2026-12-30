/**
 * Markdown files in a ZIP archive: an export of this wiki with its files and
 * page details, or a folder of notes from another tool.
 */
import {
  contentWithTocFrontmatter,
  isPageStatus,
  normalizePath,
  ok,
  parseJsonStringArray,
  parsePageFile,
  type PageStatus,
} from '@kawaii-wiki/core'
import type {
  ArchiveAdapter,
  ArchiveContext,
  MigrationBatch,
  MigrationFinding,
  MigrationInventory,
  MigrationIssue,
  MigrationItem,
  SourceAsset,
  SourceItem,
  SourcePage,
} from '../adapter.ts'
import { MigrationSourceError } from '../errors.ts'
import { mimeOfFilename } from '../file-types.ts'
import { migrationReference } from '../references.ts'
import { localAddress, resolvePath, rewriteLinks } from './markdown-links.ts'

const MANIFEST = 'manifest.json'
/** It is read as a whole, so it must fit into memory. */
const MAX_MANIFEST_BYTES = 32 * 1024 * 1024
const BATCH_ITEMS = 25
const BATCH_BYTES = 4 * 1024 * 1024
const MARKDOWN = /\.(md|markdown)$/i
const KNOWN_KEYS = new Set(['title', 'description', 'icon', 'coverUrl', 'coverPosition', 'toc', 'tocDepth', 'status', 'publishAt'])

const isPage = (name: string): boolean => MARKDOWN.test(name) && !name.startsWith('assets/')
const pathOf = (name: string): string => name.replace(/^content\//, '').replace(MARKDOWN, '')
const pageId = (name: string): string => `page:${name}`
const assetId = (name: string): string => `file:${name}`
const folderOf = (name: string): string => name.split('/').slice(0, -1).join('/')
const baseOf = (path: string): string => path.split('/').at(-1) ?? path

type Fields = Readonly<Record<string, unknown>>

interface Manifest {
  /** By path. The text is only in the Markdown files. */
  readonly pages: ReadonlyMap<string, Fields>
  /** By name in the archive. */
  readonly assets: ReadonlyMap<string, Fields>
  readonly bases: ReadonlyArray<readonly [id: string, name: string]>
  readonly restrictions: readonly Fields[]
}

interface Loaded {
  readonly manifest: Manifest | null
  readonly findings: readonly MigrationFinding[]
}

const isFields = (value: unknown): value is Fields => typeof value === 'object' && value !== null && !Array.isArray(value)
const listOf = (value: unknown): Fields[] => (Array.isArray(value) ? value.filter(isFields) : [])
const stringOf = (value: unknown): string | undefined => (typeof value === 'string' ? value : undefined)
const numberOf = (value: unknown): number | null => (typeof value === 'number' && Number.isFinite(value) ? value : null)

const withoutText = ({ content, ...fields }: Fields): Fields => ({ ...fields, endsWithNewline: stringOf(content)?.endsWith('\n') ?? true })

const parseManifest = (text: string): Manifest | null => {
  try {
    const value: unknown = JSON.parse(text)
    if (!isFields(value) || value.manifestVersion !== 1) return null
    return {
      pages: new Map(listOf(value.pages).map((page) => [normalizePath(stringOf(page.path) ?? ''), withoutText(page)])),
      assets: new Map(listOf(value.assets).map((asset) => [stringOf(asset.archivePath) ?? '', asset])),
      bases: [...new Map(listOf(value.bases).map((base) => [stringOf(base.id) ?? '', stringOf(base.name) ?? '']))],
      restrictions: listOf(value.restrictions),
    }
  } catch {
    return null
  }
}

/** The page details of an export. An archive from another tool may contain an unrelated file of this name. */
const loadManifest = async ({ archive }: ArchiveContext<unknown>): Promise<Loaded> => {
  const entry = archive.entries.find(({ name }) => name === MANIFEST)
  if (!entry) return { manifest: null, findings: [] }
  const isTooLarge = entry.size > MAX_MANIFEST_BYTES
  const manifest = isTooLarge ? null : parseManifest(await archive.text(MANIFEST, MAX_MANIFEST_BYTES))
  return {
    manifest,
    findings: manifest ? [] : [{
      severity: 'warning',
      code: isTooLarge ? 'manifest-too-large' : 'manifest-unreadable',
      message: 'The page details in manifest.json cannot be used. Labels, order and reviews will be missing.',
    }],
  }
}

/** Finds the files that links lead to. */
const createIndex = (names: readonly string[]) => {
  const files = new Set(names)
  const pages = new Map<string, string>()
  const byTitle = new Map<string, string | null>()
  for (const name of names.filter(isPage)) {
    const path = normalizePath(pathOf(name))
    if (!pages.has(path)) pages.set(path, name)
    // Notes link to each other by name alone. That only works when the name is unique.
    const title = normalizePath(baseOf(path))
    byTitle.set(title, byTitle.has(title) ? null : name)
  }
  const find = (path: string | null): string | undefined => {
    if (!path) return undefined
    return files.has(path) ? path : pages.get(normalizePath(pathOf(path)))
  }
  return {
    /** Relative to the folder first, as in other tools, then from the top, as in this wiki. */
    byAddress: (folder: string, path: string) => find(resolvePath(folder, path)) ?? find(resolvePath('', path)),
    byName: (name: string) => find(name) ?? byTitle.get(normalizePath(name)) ?? undefined,
  }
}

type Index = ReturnType<typeof createIndex>

const withReferences = (text: string, name: string, index: Index): string => {
  const reference = (target: string, fallback: string, suffix: string): string =>
    isPage(target)
      ? migrationReference({ kind: 'page', externalId: pageId(target), fallback, suffix })
      : migrationReference({ kind: 'asset', externalId: assetId(target), fallback, suffix })
  return rewriteLinks(text, (address, form) => {
    const local = localAddress(address)
    if (!local) return null
    const target = form === 'wiki' ? index.byName(local.path) : index.byAddress(folderOf(name), local.path)
    if (target) return reference(target, address, form === 'wiki' ? '' : local.suffix)
    // A name with an extension means a file, and the archive should contain it. Anything else may be a page of the wiki.
    const isFile = form === 'link' && /\.[a-z0-9]{1,5}$/i.test(local.path)
    return isFile ? reference(resolvePath(folderOf(name), local.path) ?? local.path, address, local.suffix) : null
  })
}

const unknownKeys = (raw: string): string[] => {
  const block = /^\uFEFF?---\r?\n([\s\S]*?)\r?\n---(\r?\n|$)/.exec(raw)?.[1] ?? ''
  return [...block.matchAll(/^([A-Za-z0-9_-]+)\s*:/gm)].map((match) => match[1] ?? '').filter((key) => !KNOWN_KEYS.has(key))
}

/** Whether the other wiki restricted who can open the page at this path. */
const isRestrictedIn = (manifest: Manifest | null, path: string): boolean => {
  const page = normalizePath(path)
  return Boolean(manifest?.restrictions.some((restriction) => {
    const at = normalizePath(stringOf(restriction.path) ?? '')
    return at === page || (restriction.scope === 'subtree' && page.startsWith(`${at}/`))
  }))
}

const issuesOf = (raw: string, fields: Fields | undefined, isIncomplete: boolean, isRestricted: boolean): MigrationIssue[] => {
  const keys = unknownKeys(raw)
  const issues: MigrationIssue[] = []
  if (isRestricted) {
    issues.push({ severity: 'lossy', code: 'restriction-dropped', message: 'The page is restricted in the other wiki. It is imported without that restriction.' })
  }
  if (keys.length) {
    issues.push({
      severity: 'lossy', code: 'frontmatter-dropped', position: keys.join(', ').slice(0, 300),
      message: `The wiki has no place for these values at the top of the file: ${keys.join(', ')}`.slice(0, 1_000),
    })
  }
  if (isIncomplete) {
    issues.push({ severity: 'lossy', code: 'details-missing', message: 'Labels, order and reviews of the page are not known.' })
  }
  if (fields?.ownerId) {
    issues.push({ severity: 'lossy', code: 'owner-dropped', message: 'The owner of the page is an account of the other wiki.' })
  }
  if (listOf(fields?.origins).length) {
    issues.push({ severity: 'lossy', code: 'origin-dropped', message: 'Where the page was imported from before is not kept.' })
  }
  const comments = listOf(fields?.comments).length
  if (comments) {
    issues.push({ severity: 'lossy', code: 'comments-dropped', message: `Comments on the page are not imported: ${comments}` })
  }
  return issues
}

const detailsOf = (fields: Fields): Partial<SourcePage> => {
  const status = stringOf(fields.status)
  return {
    labels: parseJsonStringArray(stringOf(fields.labels) ?? ''),
    ...(isPageStatus(status) ? { status: status as PageStatus } : {}),
    reviewAt: numberOf(fields.reviewAt),
    publishAt: numberOf(fields.publishAt),
    locale: stringOf(fields.locale) ?? null,
    navOrder: numberOf(fields.navOrder),
    pinned: fields.pinned === true,
    ...(Array.isArray(fields.reviews) && fields.reviews.length ? { reviews: fields.reviews as unknown[] } : {}),
    metadata: { createdAt: numberOf(fields.createdAt), updatedAt: numberOf(fields.updatedAt) },
  }
}

const readPage = (
  name: string,
  raw: string,
  fields: Fields | undefined,
  index: Index,
  isIncomplete: boolean,
  isRestricted: boolean,
): SourcePage => {
  const file = parsePageFile(raw)
  const content = contentWithTocFrontmatter(file)
  // An export ends every file with a line break, also when the page did not.
  const exact = fields?.endsWithNewline === false ? content.replace(/\r?\n$/, '') : content
  return {
    kind: 'page',
    externalId: pageId(name),
    title: file.title.trim() || stringOf(fields?.title) || baseOf(pathOf(name)),
    path: pathOf(name),
    description: file.description,
    content: withReferences(exact, name, index),
    icon: file.icon ?? '',
    coverUrl: file.coverUrl ? withReferences(`[](${file.coverUrl})`, name, index).slice(3, -1) : '',
    coverPosition: file.coverPosition ?? '',
    status: file.status,
    publishAt: file.publishAt ?? null,
    ...(fields ? detailsOf(fields) : {}),
    issues: issuesOf(raw, fields, isIncomplete, isRestricted),
  }
}

const readAsset = ({ archive }: ArchiveContext<unknown>, name: string, fields: Fields | undefined): SourceAsset => {
  const filename = stringOf(fields?.filename) ?? baseOf(name)
  return {
    kind: 'asset',
    externalId: assetId(name),
    title: filename,
    filename,
    folder: fields ? stringOf(fields.folder) ?? '' : folderOf(name),
    mime: stringOf(fields?.mime),
    load: (maxBytes) => archive.bytes(name, maxBytes),
  }
}

async function* read(context: ArchiveContext<unknown>, cursor: string | null): AsyncGenerator<MigrationBatch> {
  const { archive, limits, signal } = context
  const { manifest, findings } = await loadManifest(context)
  const names = archive.entries.map(({ name }) => name)
  const index = createIndex(names)

  const readItem = async (name: string): Promise<MigrationItem> => {
    const base: SourceItem = { externalId: isPage(name) ? pageId(name) : assetId(name), title: baseOf(name) }
    const fields = manifest?.assets.get(name)
    if (!isPage(name)) {
      return fields || mimeOfFilename(name)
        ? readAsset(context, name, fields)
        : { ...base, kind: 'unsupported', code: 'file-type', message: 'Files of this type cannot be stored here.' }
    }
    try {
      const raw = await archive.text(name, limits.pageBytes)
      return readPage(name, raw, manifest?.pages.get(normalizePath(pathOf(name))), index, findings.length > 0, isRestrictedIn(manifest, pathOf(name)))
    } catch (error) {
      if (!(error instanceof MigrationSourceError)) throw error
      return { ...base, kind: 'unreadable', of: 'page', code: error.code, message: error.message }
    }
  }

  const bases = manifest?.bases ?? []
  const count = archive.entries.length + bases.length
  let items: MigrationItem[] = []
  let bytes = 0
  for (let at = Number(cursor ?? 0); at < count; at += 1) {
    signal.throwIfAborted()
    const { name = '', size = 0 } = archive.entries[at] ?? {}
    const base = bases[at - archive.entries.length]
    if (base) {
      items.push({
        kind: 'unsupported', externalId: `base:${base[0]}`, title: base[1],
        code: 'base', message: 'The archive contains the pages of the Base, but not the table itself. A JSON backup brings both.',
      })
    } else if (name !== MANIFEST) {
      items.push(await readItem(name))
      bytes += isPage(name) ? size : 0
    }
    if (items.length < BATCH_ITEMS && bytes < BATCH_BYTES && at < count - 1) continue
    yield { items, cursor: String(at + 1) }
    items = []
    bytes = 0
  }
}

const preflight = async (context: ArchiveContext<unknown>): Promise<MigrationInventory> => {
  const { manifest, findings } = await loadManifest(context)
  const files = context.archive.entries.filter(({ name }) => name !== MANIFEST)
  const pages = files.filter(({ name }) => isPage(name))
  const assets = files.filter(({ name }) => !isPage(name) && (manifest?.assets.has(name) || mimeOfFilename(name)))
  const unsupported = files.length - pages.length - assets.length + (manifest?.bases.length ?? 0)
  const tooLarge = [
    ...pages.filter(({ size }) => size > context.limits.pageBytes),
    ...assets.filter(({ size }) => size > context.limits.assetBytes),
  ]
  const all: MigrationFinding[] = [...findings]
  if (!pages.length) all.push({ severity: 'blocker', code: 'no-pages', message: 'The archive contains no Markdown files.' })
  if (tooLarge.length) {
    all.push({ severity: 'warning', code: 'files-too-large', message: 'Some files are too large and will not come.', count: tooLarge.length })
  }
  return {
    sourceVersion: manifest ? 'kawaii-wiki 1' : undefined,
    pages: pages.length,
    assets: assets.length,
    unsupported,
    bytes: files.reduce((sum, { size }) => sum + size, 0),
    findings: all,
  }
}

export const markdownZipAdapter: ArchiveAdapter<null> = {
  id: 'markdown-zip',
  version: 1,
  input: 'archive',
  fields: [],
  capabilities: [
    { feature: 'text', support: 'full' },
    { feature: 'hierarchy', support: 'full' },
    { feature: 'links', support: 'full' },
    { feature: 'files', support: 'full' },
    { feature: 'labels', support: 'full' },
    { feature: 'reviews', support: 'partial' },
    { feature: 'bases', support: 'none' },
    { feature: 'authors', support: 'none' },
    { feature: 'history', support: 'none' },
    { feature: 'comments', support: 'none' },
  ],
  parseOptions: () => ok(null),
  preflight,
  read,
}
