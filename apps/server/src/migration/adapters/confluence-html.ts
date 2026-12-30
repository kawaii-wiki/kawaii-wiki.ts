/**
 * An HTML export of a Confluence space, uploaded as its ZIP archive. It holds
 * `index.html` with the page tree, one HTML file for each page and the files
 * under `attachments/<page id>/`. It has no history, restrictions or labels;
 * an export of Cloud also has no comments and no blog posts.
 * https://support.atlassian.com/confluence-cloud/docs/export-content-to-word-pdf-html-and-xml/
 */
import { ok } from '@kawaii-wiki/core'
import type { ArchiveAdapter, ArchiveContext, MigrationBatch, MigrationInventory, MigrationItem } from '../adapter.ts'
import { MigrationSourceError } from '../errors.ts'
import { type Entry, inBatches } from '../confluence/batch.ts'
import { contentItems, namedAttachments, unreadableItem, type EmitSettings } from '../confluence/emit.ts'
import { exportedFile } from '../confluence/export-html.ts'
import type { Attachment, ContentNode, PageData, Space } from '../confluence/model.ts'
import { capabilities, countFinding, countNodes, inventory, parseJiraUrl } from '../confluence/shared.ts'
import { createContentTree, type ContentTree } from '../confluence/tree.ts'
import { childOf, elementsOf, find, hasClass, isElement, parseXml, textOf, type ParsedXml, type XmlElement } from '../confluence/xml.ts'

interface Options {
  readonly jiraUrl?: string
  /** The administrator says that nothing in the export is restricted. */
  readonly allPagesOpen: boolean
}

type Context = ArchiveContext<Options>

const INDEX = /(^|\/)index\.html$/i
const PAGE_FILE = /^(?:.*_)?(\d+)\.html$/i

interface PageFile {
  readonly name: string
  readonly node: ContentNode
  readonly author?: string
  readonly editor?: string
  readonly createdAt?: string
  readonly updatedAt?: string
  readonly comments: number
  readonly attachments: readonly Attachment[]
  /** Why the page cannot be read. */
  readonly problem?: MigrationSourceError
}

interface Export {
  readonly tree: ContentTree
  readonly pages: ReadonlyMap<string, PageFile>
  /** Files by their path in the export. */
  readonly files: ReadonlyMap<string, Attachment>
  readonly orphans: number
}

const parsePage = async ({ archive, limits }: Context, name: string): Promise<ParsedXml> =>
  parseXml(await archive.text(name, limits.pageBytes), { html: true })

const byId = (root: XmlElement, id: string): XmlElement | undefined => find(root, (element) => element.attributes.id === id)

const words = (element: XmlElement | undefined): string => (element ? textOf(element).replace(/\s+/g, ' ').trim() : '')

const idOfFile = (address: string): string => {
  const name = address.split(/[?#]/)[0]!.split('/').at(-1)!
  return PAGE_FILE.exec(name)?.[1] ?? name.replace(/\.html$/i, '')
}

interface Listed {
  readonly id: string
  readonly href: string
  readonly title: string
  readonly parentId?: string
  readonly position: number
}

/** The nested lists of links on the index page. Takes no recursion, so that depth does not matter. */
const listedPages = (root: XmlElement): Listed[] => {
  const listed = new Map<string, Listed>()
  const rest: Array<readonly [XmlElement, string | undefined]> = [[root, undefined]]
  while (rest.length) {
    const [element, parentId] = rest.pop()!
    let inside = parentId
    if (element.name === 'li') {
      const anchor = childOf(element, 'a')
      const href = anchor?.attributes.href
      if (anchor && href && /^[^/:]+\.html$/i.test(href) && !INDEX.test(href)) {
        const id = idOfFile(href)
        if (!listed.has(id)) listed.set(id, { id, href, title: words(anchor), parentId, position: listed.size })
        inside = id
      }
    }
    for (let at = element.children.length - 1; at >= 0; at -= 1) {
      const child = element.children[at]!
      if (isElement(child)) rest.push([child, inside])
    }
  }
  return [...listed.values()]
}

/** The table of the index page: the first row names the key, the second the name of the space. */
const spaceOf = (page: ParsedXml, folder: string): Space => {
  const table = find(page.root, (element) => element.name === 'table')
  const values: string[] = []
  const rows = table ? [...elementsOf(table, 'tr'), ...elementsOf(table, 'tbody').flatMap((body) => elementsOf(body, 'tr'))] : []
  for (const row of rows) values.push(words(childOf(row, 'td')))
  const key = /^~?[\p{L}\p{N}._:-]{1,255}$/u.test(values[0] ?? '') ? values[0]! : folder || 'confluence'
  return { key, name: values[1] || words(find(page.root, (element) => element.name === 'title')) || key }
}

/** The files that the page lists under it, with their names and types. */
const listedFiles = (root: XmlElement): Array<{ path: string; title: string; mediaType?: string }> => {
  const heading = byId(root, 'attachments')
  if (!heading) return []
  // The list follows the heading in the same section.
  const section = find(root, (element) => hasClass(element, 'pageSection') && byId(element, 'attachments') !== undefined)
  const box = section ? find(section, (element) => hasClass(element, 'greybox')) : undefined
  if (!box) return []
  return box.children.flatMap((child, index) => {
    if (!isElement(child) || child.name !== 'a') return []
    const path = exportedFile(child.attributes.href ?? '')
    if (!path) return []
    const after = box.children[index + 1]
    const mediaType = after?.type === 'text' ? /^\s*\(([\w.+-]+\/[\w.+-]+)\)/.exec(after.text)?.[1] : undefined
    return [{ path, title: words(child), mediaType }]
  })
}

/** Names of pictures, for files that are not listed. */
const pictureNames = (root: XmlElement): Map<string, string> => {
  const names = new Map<string, string>()
  const rest = [root]
  while (rest.length) {
    const element = rest.pop()!
    const alias = element.attributes['data-linked-resource-default-alias']
    const path = element.name === 'img' ? exportedFile(element.attributes.src ?? '') : null
    if (path && alias) names.set(path, alias)
    for (const child of element.children) if (isElement(child)) rest.push(child)
  }
  return names
}

const commentCount = (root: XmlElement): number => {
  let count = 0
  const rest = [root]
  while (rest.length) {
    const element = rest.pop()!
    if (element.name === 'a' && element.attributes.name?.startsWith('comment-')) count += 1
    for (const child of element.children) if (isElement(child)) rest.push(child)
  }
  return count
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

/**
 * The day on the line below the title, such as “Created by Aoi, last modified on
 * Dec 02, 2026”. Only the English form of it is read. The time of day is not
 * there; noon keeps the day in most time zones.
 */
const datesOf = (line: string): { createdAt?: string; updatedAt?: string } => {
  const found = /\bon (Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]* (\d{1,2}), (\d{4})/.exec(line)
  if (!found) return {}
  const month = String(MONTHS.indexOf(found[1]!) + 1).padStart(2, '0')
  const date = `${found[3]}-${month}-${found[2]!.padStart(2, '0')}T12:00:00Z`
  return line.slice(0, found.index).includes('last modified') ? { updatedAt: date } : { createdAt: date }
}

const roots = (names: readonly string[]): string[] => {
  const found = names.filter((name) => INDEX.test(name))
  const depth = Math.min(...found.map((name) => name.split('/').length))
  return found.filter((name) => name.split('/').length === depth)
}

/**
 * The page files and the attachments of each folder that has an index, found in
 * one pass over the names. All of these folders are `parts - 1` deep.
 */
const byFolder = (names: readonly string[], parts: number): ReadonlyMap<string, { pages: string[]; attached: string[] }> => {
  const folders = new Map<string, { pages: string[]; attached: string[] }>()
  for (const name of names) {
    const segments = name.split('/')
    const rest = segments.slice(parts - 1)
    const isPage = rest.length === 1 && /\.html$/i.test(name) && !INDEX.test(name)
    if (!isPage && !(rest.length > 1 && rest[0] === 'attachments')) continue
    const prefix = segments.slice(0, parts - 1).map((segment) => `${segment}/`).join('')
    let folder = folders.get(prefix)
    if (!folder) folders.set(prefix, folder = { pages: [], attached: [] })
    ;(isPage ? folder.pages : folder.attached).push(name)
  }
  return folders
}

const readExport = async (context: Context): Promise<Export> => {
  const { archive, signal } = context
  const names = archive.entries.map(({ name }) => name)
  const sizes = new Map(archive.entries.map(({ name, size }) => [name, size]))
  const indexes = roots(names)
  if (!indexes.length) {
    throw new MigrationSourceError('not-confluence-export', 'The archive is not an HTML export of a Confluence space: it has no index.html.')
  }
  const folders = byFolder(names, indexes[0]!.split('/').length)
  const spaces: Space[] = []
  const nodes: ContentNode[] = []
  const pages = new Map<string, PageFile>()
  const files = new Map<string, Attachment>()
  let orphans = 0

  for (const indexName of indexes) {
    const prefix = indexName.slice(0, indexName.length - 'index.html'.length)
    const index = await parsePage(context, indexName)
    const space = spaceOf(index, prefix.split('/').at(-2) ?? '')
    const listed = new Map(listedPages(index.root).map((entry) => [entry.id, entry]))
    const top = [...listed.values()].find((entry) => !entry.parentId)
    spaces.push({ ...space, homeId: top?.id })

    const folder = folders.get(prefix)
    const byName = new Set(folder?.pages)
    // The order of the tree, then files that the tree does not list, such as blog posts.
    const ordered = [...[...listed.values()].map((entry) => `${prefix}${entry.href}`).filter((name) => byName.delete(name)), ...byName]

    const own = new Map<string, string[]>()
    for (const name of folder?.attached ?? []) {
      const path = name.slice(prefix.length)
      const pageId = path.split('/')[1] ?? ''
      const paths = own.get(pageId)
      if (paths) paths.push(path)
      else own.set(pageId, [path])
    }

    for (const name of ordered) {
      signal.throwIfAborted()
      const id = idOfFile(name)
      if (pages.has(id)) continue
      const entry = listed.get(id)
      let page: ParsedXml | null = null
      let problem: MigrationSourceError | undefined
      try {
        page = await parsePage(context, name)
      } catch (error) {
        if (!(error instanceof MigrationSourceError)) throw error
        problem = error
      }
      const heading = page ? words(byId(page.root, 'title-text')) : ''
      const crumbs = page ? byId(page.root, 'breadcrumbs') : undefined
      const parents = crumbs
        ? elementsOf(crumbs, 'li').flatMap((item) => {
          const href = find(item, (element) => element.name === 'a')?.attributes.href
          return href && !INDEX.test(href) ? [idOfFile(href)] : []
        })
        : []
      const colon = heading.indexOf(' : ')
      const title = entry?.title || (colon >= 0 ? heading.slice(colon + 3) : heading) || id
      const node: ContentNode = {
        id,
        type: 'page',
        title,
        spaceKey: space.key,
        parentId: entry ? entry.parentId : parents.at(-1),
        position: entry?.position,
      }
      const metadata = page ? find(page.root, (element) => hasClass(element, 'page-metadata')) : undefined
      const person = (className: string) => words(metadata ? find(metadata, (element) => hasClass(element, className)) : undefined)

      const names_ = page ? pictureNames(page.root) : new Map<string, string>()
      const known = new Map((page ? listedFiles(page.root) : []).map((file) => [file.path, file]))
      for (const path of own.get(id) ?? []) {
        if (!known.has(path)) known.set(path, { path, title: names_.get(path) ?? path.split('/').at(-1)! })
      }
      own.delete(id)
      const attachments = namedAttachments([...known.values()].map((file) => ({
        pageId: id,
        title: file.title || file.path.split('/').at(-1)!,
        mediaType: file.mediaType,
        fileId: file.path,
        size: sizes.get(`${prefix}${file.path}`),
        load: async (maxBytes: number) => {
          if (!archive.has(`${prefix}${file.path}`)) throw new MigrationSourceError('missing-file', 'The export does not contain this file.')
          return await archive.bytes(`${prefix}${file.path}`, maxBytes)
        },
      })))
      for (const attachment of attachments) files.set(attachment.fileId!, attachment)

      nodes.push(node)
      pages.set(id, {
        name,
        node,
        author: person('author') || undefined,
        // Without a name beside "last modified" the export does not say who wrote the text as it is now.
        editor: person('editor') || (words(metadata).includes('modified') ? undefined : person('author') || undefined),
        ...datesOf(words(metadata)),
        comments: page ? commentCount(page.root) : 0,
        attachments,
        problem,
      })
    }
    orphans += [...own.values()].reduce((sum, list) => sum + list.length, 0)
  }
  // An export that says nothing about restrictions hides nothing when a parent is not in it.
  const known = new Set(nodes.map(({ id }) => id))
  const placed = nodes.map((node) => (node.parentId === undefined || known.has(node.parentId) ? node : { ...node, parentId: undefined }))
  return { tree: createContentTree(spaces, placed), pages, files, orphans }
}

const preflight = async (context: Context): Promise<MigrationInventory> => {
  const source = await readExport(context)
  const { allPagesOpen } = context.options
  const { pages, standIns } = countNodes(source.tree)
  const attachments = [...source.pages.values()].flatMap((page) => page.attachments)
  const comments = [...source.pages.values()].reduce((sum, page) => sum + page.comments, 0)
  const missing = attachments.filter((file) => file.size === undefined).length
  return inventory(
    { pages, standIns, assets: attachments.length, bytes: attachments.reduce((sum, file) => sum + (file.size ?? 0), 0) },
    context.limits,
    [
      {
        severity: 'warning', code: 'html-export-limits',
        message: 'An HTML export holds what the person who made it could see. It has no labels, and says only on which day a page was written or changed. Exports of Confluence Cloud also leave out comments and blog posts.',
      },
      {
        severity: 'warning', code: allPagesOpen ? 'restrictions-assumed-open' : 'restrictions-unavailable',
        message: allPagesOpen
          ? 'An HTML export does not say who may see its pages. You confirmed that everyone who can read where they go may read all of them.'
          : 'An HTML export does not say who may see its pages, so every page counts as restricted.',
      },
      { severity: 'warning', code: 'history-unavailable', message: 'An HTML export has no version history: only the pages as they were exported are imported.' },
      ...countFinding('warning', 'comments-unavailable', 'Comments of an HTML export are counted in the report and not imported.', comments),
      ...countFinding('warning', 'files-missing', 'Some files are listed in the export but their content is not in it.', missing),
      ...countFinding('warning', 'files-orphaned', 'Some files belong to pages that the export does not contain.', source.orphans),
    ],
    allPagesOpen ? 0 : pages,
    { sourceVersion: 'Confluence HTML export' },
  )
}

async function* entries(context: Context, cursor: string | null): AsyncGenerator<Entry> {
  const source = await readExport(context)
  const settings: EmitSettings = {
    tree: source.tree, limits: context.limits, jiraUrl: context.options.jiraUrl, file: (path) => source.files.get(path),
    restrictAll: !context.options.allPagesOpen,
  }
  const done = Number(cursor || 0)
  let position = 0
  for (const file of source.pages.values()) {
    position += 1
    if (position <= done) continue
    context.signal.throwIfAborted()
    let page: ParsedXml | null = null
    let problem = file.problem
    if (!problem) page = await parsePage(context, file.name)
    const content = page ? byId(page.root, 'main-content') : undefined
    const data: PageData = {
      body: page && content ? { format: 'html', page, content } : null,
      author: file.author,
      editor: file.editor,
      createdAt: file.createdAt,
      updatedAt: file.updatedAt,
      commentCount: file.comments,
      attachments: file.attachments,
    }
    const build = (): MigrationItem[] => {
      const items = contentItems(file.node, data, settings)
      if (!problem && !content) {
        problem = new MigrationSourceError('page-content', 'The file of the page does not have the content that Confluence writes.')
      }
      if (!problem) return items
      return [unreadableItem(file.node, problem.code, problem.message, settings.restrictAll), ...items.slice(1)]
    }
    yield { items: build, size: page?.source.length ?? 0, cursor: String(position) }
  }
}

async function* read(context: Context, cursor: string | null): AsyncGenerator<MigrationBatch> {
  yield* inBatches(entries(context, cursor), context.signal)
}

export const confluenceHtmlAdapter: ArchiveAdapter<Options> = {
  id: 'confluence-html',
  version: 2,
  input: 'archive',
  fields: [{ name: 'jiraUrl', kind: 'url' }, { name: 'allPagesOpen', kind: 'flag' }],
  capabilities: capabilities({
    text: 'partial', labels: 'none', blogs: 'partial', restrictions: 'none', details: 'partial', 'comment-count': 'partial',
  }),
  parseOptions: (values) => {
    const jiraUrl = parseJiraUrl(values.jiraUrl)
    return jiraUrl.ok ? ok({ jiraUrl: jiraUrl.value, allPagesOpen: values.allPagesOpen === true }) : jiraUrl
  },
  preflight,
  read,
}
