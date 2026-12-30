/**
 * The files of a Notion export, and what they are: pages, databases and the
 * files on them. Notion puts its id of 32 digits at the end of the name of a
 * page or database, and the folder of what stands below it beside it. The names
 * of those folders differ between versions of the export, so several ways of
 * naming them are known. A large export is several archives inside one.
 *
 * https://www.notion.com/help/export-your-content
 */
import { posix } from 'node:path'
import { decodeEntities } from '@kawaii-wiki/core'
import type { MigrationArchive } from '../archive.ts'
import { MigrationSourceError } from '../errors.ts'
import { safeUrl } from '../confluence/urls.ts'
import { parseCsv } from './csv.ts'
import { idAtEnd, notionLink } from './ids.ts'

export const MAX_PAGE_FILE = 20 * 1024 * 1024
/** The most links of one page that decide the order of the pages below it. */
const MAX_LINKS = 20_000
/** Notion cuts long names; a folder whose name begins like this belongs to the page. */
const CUT_NAME = 20
/** The most pages that are compared for one folder. */
const MAX_ALIKE = 100
/** Far beyond what Notion writes; the folders of a path are worked through one by one. */
const MAX_FOLDERS = 64
const MAX_PATH = 4_000
const PAGE_FILE = /\.(md|markdown|html?)$/i
const TABLE_FILE = /\.csv$/i
// The look behind starts a run of spaces or dashes once, not at each of its characters.
const ID_AT_END = /(?<![\s-])[\s-]*(?:[0-9a-f]{32}|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i
const SHORT_ID = /^(.*) ([0-9a-f]{4})-([0-9a-f]{4})$/i
const WRAPPER = /^(?:Export-[0-9a-f-]{8,}(?:-Part-\d+)?|Private & Shared)$/i

interface FileRef {
  readonly archive: MigrationArchive
  readonly entry: string
  readonly size: number
}

export interface ExportNode {
  readonly id: string
  readonly dir: string
  /** The file name without its ending. */
  readonly stem: string
  /** The stem without the id. */
  readonly name: string
  title: string
  /** The Markdown or HTML file. */
  page?: string
  /** The table of a database; the one with every column where the export has both. */
  csv?: string
  /** The names of the rows of the table, in its order. */
  rowNames?: readonly string[]
  /** What the page links to, as written. */
  links: readonly string[]
  problem?: { readonly code: string; readonly message: string }
}

export type Target =
  | { readonly kind: 'page'; readonly id: string }
  | { readonly kind: 'file'; readonly path: string }
  | { readonly kind: 'url'; readonly url: string }
  | { readonly kind: 'missing'; readonly path: string }

export const isTable = (node: ExportNode): boolean => node.csv !== undefined

const stemOf = (path: string): string => posix.basename(path).replace(/\.[^.]*$/, '')
const dirOf = (path: string): string => {
  const dir = posix.dirname(path)
  return dir === '.' ? '' : dir
}

const decoded = (value: string): string => {
  try {
    return decodeURIComponent(value)
  } catch {
    return value
  }
}

/** The files by their path, without the folders that only wrap an export. */
export const openFiles = async (archive: MigrationArchive): Promise<ReadonlyMap<string, FileRef>> => {
  let archives = [archive]
  if (!archive.entries.some(({ name }) => PAGE_FILE.test(name) || TABLE_FILE.test(name))) {
    const parts = archive.entries.filter(({ name }) => /\.zip$/i.test(name)).sort((a, b) => a.name.localeCompare(b.name, 'en', { numeric: true }))
    if (parts.length) {
      archives = []
      for (const part of parts) archives.push(await archive.nested(part.name))
    }
  }
  const files = new Map<string, FileRef>()
  for (const source of archives) {
    for (const { name, size } of source.entries) {
      const parts = name.split('/').filter((part) => part && part !== '.')
      while (parts.length > 1 && WRAPPER.test(parts[0]!)) parts.shift()
      const path = parts.join('/')
      if (parts.length > MAX_FOLDERS || path.length > MAX_PATH) {
        throw new MigrationSourceError('unsafe-path', 'The archive has a file whose name is far longer than an export writes.')
      }
      if (path && !files.has(path)) files.set(path, { archive: source, entry: name, size })
    }
  }
  return files
}

export const textIn = async (files: ReadonlyMap<string, FileRef>, path: string): Promise<string> => {
  const file = files.get(path)!
  return file.archive.text(file.entry, MAX_PAGE_FILE)
}

const MARKDOWN_LINK = /\]\(<?((?:[^()\s<>]|\([^()\s<>]*\))+)/g
const HTML_LINK = /\s(?:href|src)="([^"]*)"/g

/** The title and the links of a page file, without reading all of it into blocks. */
const glance = (source: string, isHtml: boolean): { title: string; links: string[] } => {
  const links: string[] = []
  for (const found of source.matchAll(isHtml ? HTML_LINK : MARKDOWN_LINK)) {
    if (links.length >= MAX_LINKS) break
    links.push(isHtml ? decodeEntities(found[1]!) : found[1]!)
  }
  const heading = isHtml
    ? /<h1[^<>]{0,500}class="page-title"[^<>]{0,500}>([^<]{0,2000})/.exec(source)?.[1]
    : /^\uFEFF?\s*# ([^\r\n]{0,2000})/.exec(source)?.[1]
  return { title: (isHtml && heading ? decodeEntities(heading) : heading ?? '').trim(), links }
}

export interface ExportPlan {
  readonly files: ReadonlyMap<string, FileRef>
  readonly nodes: ReadonlyMap<string, ExportNode>
  /** The pages in the order of the import, each after the one that it stands below. */
  readonly order: ReadonlyArray<{
    readonly node: ExportNode
    readonly parent?: ExportNode
    /** Titles from the top down to this page. */
    readonly trail: readonly string[]
    readonly rank: number
    readonly top: string
  }>
  /** The files that stand in the folder of each page. */
  readonly holds: ReadonlyMap<string, readonly string[]>
  /** Files that no page holds. */
  readonly loose: readonly string[]
  /** Folders that several pages could have. */
  readonly ambiguous: number
  readonly hasFolders: boolean
  resolve(href: string, dir: string): Target | null
  /** What an asset is called in the import: by the page that holds it, so that a new export gives the same name. */
  assetId(path: string): string
  /** The page that holds a file. */
  holderOf(path: string): string | undefined
}

interface Named {
  readonly stem: Map<string, ExportNode[]>
  readonly name: Map<string, ExportNode[]>
  readonly short: Map<string, ExportNode[]>
  readonly cut: Map<string, ExportNode[]>
}

const put = (map: Map<string, ExportNode[]>, key: string, node: ExportNode): void => {
  const found = map.get(key)
  if (found) found.push(node)
  else map.set(key, [node])
}

export const planExport = async (archive: MigrationArchive, signal: AbortSignal): Promise<ExportPlan> => {
  const files = await openFiles(archive)
  const paths = [...files.keys()].sort((a, b) => a.localeCompare(b, 'en'))
  const nodes = new Map<string, ExportNode>()
  const nodeOfPath = new Map<string, string>()
  const attachments: string[] = []

  const nodeFor = (id: string, path: string): ExportNode => {
    const found = nodes.get(id)
    if (found) return found
    const stem = stemOf(path).replace(/_all$/, '')
    const name = stem.replace(ID_AT_END, '')
    const node: ExportNode = { id, dir: dirOf(path), stem, name, title: name, links: [] }
    nodes.set(id, node)
    return node
  }

  for (const path of paths) {
    const isPage = PAGE_FILE.test(path)
    const isCsv = TABLE_FILE.test(path)
    const id = isPage || isCsv ? idAtEnd(stemOf(path).replace(isCsv ? /_all$/ : /$^/, '')) : null
    // The list of pages that an HTML export adds says nothing that the pages do not.
    if (path === 'index.html') continue
    if (!id) {
      attachments.push(path)
      continue
    }
    const node = nodeFor(id, path)
    if (isCsv) {
      if (!node.csv || /_all\.csv$/i.test(path)) node.csv = path
      nodeOfPath.set(path, id)
    } else if (!node.page) {
      node.page = path
      nodeOfPath.set(path, id)
    } else attachments.push(path)
  }

  for (const node of nodes.values()) {
    signal.throwIfAborted()
    if (node.csv) {
      try {
        node.rowNames = parseCsv(await textIn(files, node.csv)).rows.map(([name]) => (name ?? '').trim())
      } catch (error) {
        // A table that cannot be read is reported where its database is made.
        if (!(error instanceof MigrationSourceError) || error.retryable) throw error
      }
    }
    if (!node.page) continue
    try {
      const { title, links } = glance(await textIn(files, node.page), /\.html?$/i.test(node.page))
      node.title = title || node.name
      node.links = links
    } catch (error) {
      if (!(error instanceof MigrationSourceError) || error.retryable) throw error
      node.problem = { code: error.code, message: error.message }
    }
  }

  const resolve = (href: string, dir: string): Target | null => {
    if (/^[A-Za-z][A-Za-z0-9+.-]*:/.test(href) || href.startsWith('//')) {
      const notion = notionLink(href)
      if (notion) return { kind: 'page', id: notion.id }
      const url = safeUrl(href)
      return url ? { kind: 'url', url } : null
    }
    const local = decoded(href.split(/[?#]/)[0]!).replace(/^\.\//, '')
    if (!local || local.startsWith('/')) return null
    const path = posix.normalize(dir ? `${dir}/${local}` : local)
    if (path === '..' || path.startsWith('../')) return null
    const known = nodeOfPath.get(path)
    if (known) return { kind: 'page', id: known }
    if (files.has(path)) return { kind: 'file', path }
    // Another export may have written the folders differently; the id stays.
    const id = PAGE_FILE.test(path) || TABLE_FILE.test(path) ? idAtEnd(stemOf(path).replace(/_all$/, '')) : null
    if (id) return { kind: 'page', id }
    return { kind: 'missing', path }
  }

  // --- which folder belongs to which page ------------------------------------

  const byDir = new Map<string, Named>()
  for (const node of nodes.values()) {
    let named = byDir.get(node.dir)
    if (!named) byDir.set(node.dir, named = { stem: new Map(), name: new Map(), short: new Map(), cut: new Map() })
    put(named.stem, node.stem, node)
    put(named.name, node.name, node)
    put(named.short, `${node.id.slice(0, 4)}-${node.id.slice(-4)}`, node)
    if (node.title !== node.name) put(named.name, node.title, node)
    if (node.name.length >= CUT_NAME) put(named.cut, node.name.slice(0, CUT_NAME), node)
  }

  const folders = [...new Set(paths.flatMap((path) => {
    const parts = path.split('/').slice(0, -1)
    return parts.map((_, index) => parts.slice(0, index + 1).join('/'))
  }))].sort((a, b) => a.localeCompare(b, 'en'))

  const owners = new Map<string, string>()
  const taken = new Set<string>()
  let ambiguous = 0
  for (const folder of folders) {
    signal.throwIfAborted()
    const named = byDir.get(dirOf(folder))
    if (!named) continue
    const base = posix.basename(folder)
    const short = SHORT_ID.exec(base)
    const shortName = short?.[1] ?? ''
    const found = named.stem.get(base)
      ?? (short
        ? named.short.get(`${short[2]!.toLowerCase()}-${short[3]!.toLowerCase()}`)
          ?.slice(0, MAX_ALIKE).filter(({ name }) => name.startsWith(shortName) || shortName.startsWith(name))
        : undefined)
      ?? named.name.get(base)
      ?? (base.length >= CUT_NAME
        ? named.cut.get(base.slice(0, CUT_NAME))?.slice(0, MAX_ALIKE).filter(({ name }) => base.startsWith(name) || name.startsWith(base))
        : undefined)
    const candidates = [...new Set(found ?? [])].filter(({ id }) => !taken.has(id)).sort((a, b) => a.id.localeCompare(b.id, 'en'))
    if (!candidates.length) continue
    let owner = candidates[0]!
    if (candidates.length > 1) {
      const linking = candidates.filter((candidate) => candidate.links.some((href) => {
        const local = decoded(href.split(/[?#]/)[0]!)
        return posix.normalize(candidate.dir ? `${candidate.dir}/${local}` : local).startsWith(`${folder}/`)
      }))
      if (linking.length === 1) owner = linking[0]!
      else ambiguous += 1
    }
    owners.set(folder, owner.id)
    taken.add(owner.id)
  }

  /** The nearest folder above a path that a page owns. */
  const folderAbove = (dir: string, self?: string): string | undefined => {
    for (let folder = dir; folder; folder = dirOf(folder)) {
      const owner = owners.get(folder)
      if (owner && owner !== self) return folder
    }
    return undefined
  }

  // --- the files of each page --------------------------------------------------

  const holders = new Map<string, string>()
  for (const path of attachments) {
    const folder = folderAbove(dirOf(path))
    if (folder) holders.set(path, owners.get(folder)!)
  }
  const unheld = new Set(attachments.filter((path) => !holders.has(path)))
  // A file that stands in no folder of a page belongs to the first one that shows it.
  for (const node of [...nodes.values()].sort((a, b) => a.id.localeCompare(b.id, 'en'))) {
    for (const href of node.links) {
      const target = resolve(href, node.dir)
      if (target?.kind === 'file' && unheld.delete(target.path)) holders.set(target.path, node.id)
    }
  }
  const holds = new Map<string, string[]>()
  for (const path of attachments) {
    const holder = holders.get(path)
    if (!holder) continue
    const found = holds.get(holder)
    if (found) found.push(path)
    else holds.set(holder, [path])
  }

  // --- the order of the pages ----------------------------------------------------

  const children = new Map<string, ExportNode[]>()
  const tops: ExportNode[] = []
  for (const node of nodes.values()) {
    const folder = folderAbove(node.dir, node.id)
    const parent = folder ? owners.get(folder)! : undefined
    if (!parent) tops.push(node)
    else {
      const found = children.get(parent)
      if (found) found.push(node)
      else children.set(parent, [node])
    }
  }

  const byTitle = (a: ExportNode, b: ExportNode): number => a.title.localeCompare(b.title, 'en') || a.id.localeCompare(b.id, 'en')
  /** The rows of a database as its table has them, by their names; rows of the same name in the order of their ids. */
  const rowRanks = (names: readonly string[], found: readonly ExportNode[]): Map<string, number> => {
    const places = new Map<string, { at: number[]; next: number }>()
    for (const [index, name] of names.entries()) {
      const place = places.get(name)
      if (place) place.at.push(index)
      else places.set(name, { at: [index], next: 0 })
    }
    const rank = new Map<string, number>()
    for (const node of [...found].sort(byTitle)) {
      const place = places.get(node.title)
      if (place && place.next < place.at.length) rank.set(node.id, place.at[place.next++]!)
    }
    return rank
  }
  /** As the table lists them or the page links to them, then by title. */
  const inOrder = (parent: ExportNode, found: ExportNode[]): ExportNode[] => {
    const rank = parent.rowNames ? rowRanks(parent.rowNames, found) : new Map<string, number>()
    if (!parent.rowNames) {
      for (const [index, href] of parent.links.entries()) {
        const target = resolve(href, parent.dir)
        if (target?.kind === 'page' && !rank.has(target.id)) rank.set(target.id, index)
      }
    }
    return found.sort((a, b) => (rank.get(a.id) ?? Infinity) - (rank.get(b.id) ?? Infinity) || byTitle(a, b))
  }

  const order: Array<ExportPlan['order'][number]> = []
  const placed = new Set<string>()
  // A stack rather than calls, for exports with many levels.
  const stack: Array<ExportPlan['order'][number]> = []
  const push = (found: ExportNode[], parent: ExportNode | undefined, above: readonly string[], top?: string): void => {
    const next = found.map((node, rank) => {
      const folder = folderAbove(node.dir, node.id)
      // Folders that belong to no page are parts of the path all the same.
      const between = (folder ? node.dir.slice(folder.length + 1) : node.dir).split('/').filter(Boolean)
      return { node, ...(parent ? { parent } : {}), trail: [...above, ...between, node.title], rank, top: top ?? node.id }
    })
    for (let index = next.length - 1; index >= 0; index -= 1) stack.push(next[index]!)
  }
  push(tops.sort(byTitle), undefined, [])
  while (stack.length) {
    const entry = stack.pop()!
    if (placed.has(entry.node.id)) continue
    placed.add(entry.node.id)
    order.push(entry)
    push(inOrder(entry.node, children.get(entry.node.id) ?? []), entry.node, entry.trail, entry.top)
  }

  const holderOf = (path: string): string | undefined => holders.get(path)

  return {
    files,
    nodes,
    order,
    holds,
    loose: attachments.filter((path) => !holders.has(path)),
    ambiguous,
    hasFolders: owners.size > 0,
    resolve,
    holderOf,
    assetId: (path) => {
      const holder = holders.get(path)
      const folder = folderAbove(dirOf(path))
      const name = holder && folder && owners.get(folder) === holder ? path.slice(folder.length + 1) : `_/${path}`
      return `notion-file:${holder ?? ''}/${name}`.slice(0, 1_000)
    },
  }
}
