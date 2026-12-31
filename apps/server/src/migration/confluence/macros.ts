/**
 * What becomes of each Confluence macro. The storage format and ADF both lead
 * here. A macro that is not in the table, or that shows something this wiki
 * cannot work out, stays visible as a box with its settings and its source:
 * nothing is dropped silently, and nothing of it is run.
 */
import type { Context, FileLink, PageTarget, PageTree } from './context.ts'
import { type Block, code, link, type ListItem, type Node, paragraph, status, strong, text, toBlocks, toInlines } from './ir.ts'
import { excerptBlockId, FIRST_EXCERPT, WHOLE_PAGE } from '../synced.ts'
import { lookup } from './model.ts'
import { safeUrl } from './urls.ts'

export interface MacroParam {
  readonly value: string
  readonly page?: PageTarget
  readonly file?: string
  readonly url?: string
  readonly user?: string
  readonly space?: string
}

export interface Macro {
  readonly name: string
  /** The parameter without a name has the key ''. */
  readonly params: ReadonlyMap<string, MacroParam>
  /** The body with formatting. Read only when it is used. */
  readonly rich: (() => Node[]) | null
  /** The body as it was typed. */
  readonly plain: string | null
  /** The macro as the source wrote it. */
  readonly source: { readonly language: 'xml' | 'json'; readonly text: string }
  readonly at: string
  /** It stands within a line of text. */
  readonly inLine: boolean
}

type Handler = (macro: Macro, context: Context) => Node[]

const MAX_SOURCE = 64 * 1024
const MAX_LISTED = 500
const MAX_DEPTH = 10

const value = (macro: Macro, name: string): string => macro.params.get(name)?.value.trim() ?? ''
const body = (macro: Macro): Node[] => macro.rich?.() ?? (macro.plain === null ? [] : [{ t: 'code', language: '', text: macro.plain }])

const sourceBlock = (macro: Macro, context: Context): Block => {
  const { language, text: source } = macro.source
  if (source.length <= MAX_SOURCE) return { t: 'code', language, text: source }
  context.notes.issue('lossy', 'macro-source-cut', `The source of the macro “${macro.name}” is too long to be kept whole.`, macro.at)
  return { t: 'code', language, text: source.slice(0, MAX_SOURCE) }
}

/** Keeps a macro that could not be converted: what it showed, its settings and its source. */
export const placeholder = (macro: Macro, context: Context): Node[] => {
  if (macro.inLine && !macro.rich && macro.plain === null) {
    const settings = [...macro.params].map(([name, param]) => `${name || 'value'}=${param.value.slice(0, 200)}`)
    return [code([`confluence:${macro.name}`, ...settings].join(' '))]
  }
  return [{
    t: 'callout',
    type: 'confluence-macro',
    title: `Confluence macro: ${macro.name}`,
    c: [...toBlocks(macro.rich?.() ?? []), sourceBlock(macro, context)],
  }]
}

const unknown: Handler = (macro, context) => {
  context.notes.issue('unsupported', 'macro-unknown', `The macro “${macro.name}” was not converted. Its settings and source are kept on the page.`, macro.at)
  return placeholder(macro, context)
}

/** It shows something that Confluence works out when the page is looked at. */
const dynamic: Handler = (macro, context) => {
  context.notes.issue('unsupported', 'macro-dynamic', `This wiki cannot work out what the macro “${macro.name}” showed. Its settings are kept on the page.`, macro.at)
  return placeholder(macro, context)
}

const asListed = (macro: Macro, context: Context): void => {
  context.notes.issue('lossy', 'macro-static', `The macro “${macro.name}” became a list as it is now; it does not follow later changes.`, macro.at)
}

const callout = (type: string): Handler => (macro) => [{
  t: 'callout', type, title: value(macro, 'title') || undefined, c: toBlocks(body(macro)),
}]

const LANGUAGES: Readonly<Record<string, string>> = {
  actionscript3: 'actionscript', 'c#': 'csharp', erl: 'erlang', jfx: 'java', js: 'javascript', none: '', py: 'python',
  text: '', vb: 'vbnet', yml: 'yaml',
}

export const languageOf = (name: string): string => lookup(LANGUAGES, name.toLowerCase()) ?? name.toLowerCase()

const codeMacro: Handler = (macro, context) => {
  const title = value(macro, 'title')
  const content = macro.plain ?? toInlines(macro.rich?.() ?? [])
    .map((part) => (part.t === 'text' || part.t === 'status' || part.t === 'date' ? part.v : '')).join('')
  if (macro.inLine) return [code(content)]
  if (value(macro, 'linenumbers') === 'true' || value(macro, 'collapse') === 'true') {
    context.notes.issue('info', 'code-options-dropped', 'Line numbers and folding of code blocks are not kept.', macro.at)
  }
  const block: Block = { t: 'code', language: macro.name === 'noformat' ? '' : languageOf(value(macro, 'language')), text: content }
  return title ? [paragraph([strong([text(title)])]), block] : [block]
}

/**
 * Content of another page. Where it stands on lines of its own and the page is known, the platform
 * makes a synced block of it; otherwise a link to that page stands there, as it also does when the
 * platform cannot.
 */
const included = (selector: (macro: Macro) => string): Handler => (macro, context) => {
  const target = macro.params.get('')?.page ?? macro.params.get('page')?.page
  if (!target) return unknown(macro, context)
  const found = macro.inLine ? context.resolve.page(target) : context.resolve.included?.(target) ?? context.resolve.page(target)
  const words = [text('→ '), found.href ? link(found.href, [text(found.title)]) : text(found.title)]
  if (!macro.inLine && found.page) return [{ t: 'synced', page: found.page, block: selector(macro), fallback: words }]
  context.notes.issue('lossy', 'include-linked', 'Content included from another page became a link to it.', macro.at)
  return [paragraph(words)]
}

const statusMacro: Handler = (macro) =>
  [status(value(macro, 'title') || value(macro, 'colour') || 'status', value(macro, 'colour'))]

const tocMacro: Handler = (macro, context) => {
  const depth = Number.parseInt(value(macro, 'maxLevel'), 10)
  context.notes.toc(Number.isInteger(depth) && depth > 0 ? Math.min(depth, 6) : undefined)
  context.notes.issue('info', 'toc-moved', 'The table of contents stands where this wiki puts it.', macro.at)
  return macro.rich ? body(macro) : []
}

export const issueKeyLink = (key: string, context: Context, at: string): Node => {
  const href = context.jiraUrl ? safeUrl(`browse/${encodeURIComponent(key)}`, `${context.jiraUrl.replace(/\/+$/, '')}/`) : null
  if (href) return link(href, [text(key)])
  context.notes.issue('lossy', 'jira-link-missing', 'The address of Jira is not known, so issue keys are not linked.', at)
  return code(key)
}

const jira: Handler = (macro, context) => {
  const key = value(macro, 'key') || value(macro, '')
  return /^[A-Za-z][\w]*-\d+$/.test(key) ? [issueKeyLink(key, context, macro.at)] : dynamic(macro, context)
}

const listOfPages = (tree: readonly PageTree[], left: { count: number }): Block[] => {
  const items: ListItem[] = []
  for (const node of tree) {
    if (left.count <= 0) break
    left.count -= 1
    const name = node.link.href ? link(node.link.href, [text(node.link.title)]) : text(node.link.title)
    items.push({ blocks: [paragraph([name]), ...listOfPages(node.children, left)] })
  }
  return items.length ? [{ t: 'list', ordered: false, start: 1, items }] : []
}

const childList = (depth: number, root: PageTarget | undefined, macro: Macro, context: Context): Node[] => {
  asListed(macro, context)
  const limit = Math.min(MAX_LISTED, context.notes.listRoom())
  const left = { count: limit }
  const blocks = limit ? listOfPages(context.resolve.children(depth, limit, root), left) : []
  context.notes.listed(limit - left.count)
  if (left.count <= 0) context.notes.issue('lossy', 'list-cut', `A list of pages was cut off after ${limit} entries.`, macro.at)
  return blocks
}

/** The files of the page that a macro shows, within what is left for this page. */
const filesShown = (context: Context, isShown: (file: FileLink) => boolean = () => true): FileLink[] => {
  const shown = context.resolve.attachments().filter(isShown).slice(0, Math.min(MAX_LISTED, context.notes.listRoom()))
  context.notes.listed(shown.length)
  return shown
}

const depthOf = (macro: Macro, fallback: number): number => {
  const depth = value(macro, 'depth')
  const number = depth === 'all' || value(macro, 'all') === 'true' ? MAX_DEPTH : Number.parseInt(depth, 10)
  return Number.isInteger(number) && number > 0 ? Math.min(number, MAX_DEPTH) : fallback
}

const children: Handler = (macro, context) => childList(depthOf(macro, 1), macro.params.get('page')?.page, macro, context)

const pageTree: Handler = (macro, context) => {
  const named = macro.params.get('root')
  const root = named?.page ?? (named?.value === '@self' ? undefined : { title: named?.value || '@home' })
  return childList(depthOf(macro, 3), root, macro, context)
}

const fileList: Handler = (macro, context) => {
  asListed(macro, context)
  const files = filesShown(context)
  return files.length
    ? [{
      t: 'list', ordered: false, start: 1,
      items: files.map((file) => ({ blocks: [paragraph([file.href ? link(file.href, [text(file.title)]) : text(file.title)])] })),
    }]
    : []
}

const gallery: Handler = (macro, context) => {
  asListed(macro, context)
  return filesShown(context, (file) => Boolean(file.href) && file.mediaType.startsWith('image/'))
    .map((file) => paragraph([{ t: 'image', src: file.href!, alt: file.title }]))
}

const fileOf: Handler = (macro, context) => {
  const param = macro.params.get('name') ?? macro.params.get('')
  const name = param?.file ?? param?.value
  if (!name) return unknown(macro, context)
  const file = context.resolve.attachment(name, param?.page)
  context.notes.issue('info', 'preview-linked', 'Previews of files became links to them.', macro.at)
  return [file.href ? link(file.href, [text(file.title)]) : text(file.title)]
}

const widget: Handler = (macro, context) => {
  const param = macro.params.get('url')
  const url = safeUrl(param?.url ?? param?.value ?? '')
  return url && /^https?:/.test(url) ? [{ t: 'embed', url }] : unknown(macro, context)
}

const active: Handler = (macro, context) => {
  context.notes.issue('unsupported', 'macro-active', `The macro “${macro.name}” runs its own code. It is kept as text and not run.`, macro.at)
  return placeholder(macro, context)
}

const frame: Handler = (macro, context) => {
  const param = macro.params.get('src') ?? macro.params.get('')
  const url = safeUrl(param?.url ?? param?.value ?? '')
  if (!url) return active(macro, context)
  context.notes.issue('lossy', 'frame-linked', 'An embedded frame became a link.', macro.at)
  return [link(url, [text(url)])]
}

/** A diagram of a third-party app: the picture that it saved, if there is one, and its settings. */
const diagram: Handler = (macro, context) => {
  const name = value(macro, 'diagramName') || value(macro, 'name')
  const preview = name ? context.resolve.attachment(`${name}.png`) : null
  const picture: Node[] = preview?.href ? [paragraph([{ t: 'image', src: preview.href, alt: name }])] : []
  // The drawing itself is a file of the page, under the name of the diagram with or without an ending.
  const drawing = name
    ? [name, `${name}.drawio`, `${name}.gliffy`, `${name}.excalidraw`].map((file) => context.resolve.attachment(file)).find((file) => file.href)
    : undefined
  const source: Node[] = drawing?.href ? [paragraph([link(drawing.href, [text(`Source of the diagram ${name}`)])])] : []
  context.notes.issue('unsupported', 'macro-unknown', `The macro “${macro.name}” was not converted. ${picture.length ? 'Its picture and' : 'Its'} settings are kept on the page.`, macro.at)
  return [...picture, ...source, ...placeholder(macro, context)]
}

const profile: Handler = (macro, context) => {
  const param = macro.params.get('user') ?? macro.params.get('')
  if (!param?.user) return unknown(macro, context)
  context.notes.mention(param.user)
  return [text(`@${context.resolve.userName(param.user) ?? 'unknown user'}`)]
}

const passThrough: Handler = (macro) => body(macro)

export const MACROS: Readonly<Record<string, Handler>> = {
  code: codeMacro,
  noformat: codeMacro,
  info: callout('info'),
  note: callout('note'),
  tip: callout('tip'),
  warning: callout('warning'),
  panel: callout('note'),
  expand: (macro, context) => {
    context.notes.issue('lossy', 'expand-open', 'Folded sections are shown open.', macro.at)
    return [{ t: 'callout', type: 'expand', title: value(macro, 'title') || value(macro, '') || undefined, c: toBlocks(body(macro)) }]
  },
  excerpt: (macro, context) => {
    if (value(macro, 'hidden') === 'true') context.notes.issue('info', 'excerpt-shown', 'A hidden excerpt is shown on the page.', macro.at)
    const content = body(macro)
    // Other pages show it, and name it by its name in the source. Within a line it stays part of the line.
    return macro.inLine ? content : [{ t: 'synced-source', id: excerptBlockId(value(macro, 'name')), c: toBlocks(content) }]
  },
  // Without a name, Confluence shows the first excerpt of the page.
  'excerpt-include': included((macro) => (value(macro, 'name') ? excerptBlockId(value(macro, 'name')) : FIRST_EXCERPT)),
  include: included(() => WHOLE_PAGE),
  details: passThrough,
  detailssummary: dynamic,
  section: (macro) => {
    // Columns that follow one another stand side by side; what is written between them stays where it is.
    const result: Block[] = []
    let columns: Array<readonly Block[]> | null = null
    for (const block of toBlocks(body(macro))) {
      if (block.t !== 'columns') {
        columns = null
        result.push(block)
      } else if (columns) columns.push(...block.columns)
      else {
        columns = [...block.columns]
        result.push({ t: 'columns', columns })
      }
    }
    return result
  },
  column: (macro) => [{ t: 'columns', columns: [toBlocks(body(macro))] }],
  status: statusMacro,
  anchor: (macro, context) => {
    context.notes.issue('info', 'anchor-dropped', 'Anchors are dropped. Links to headings keep working.', macro.at)
    return []
  },
  toc: tocMacro,
  'toc-zone': tocMacro,
  jira,
  jiraissues: jira,
  children,
  pagetree: pageTree,
  attachments: fileList,
  gallery,
  contentbylabel: dynamic,
  'content-by-label': dynamic,
  'blog-posts': dynamic,
  'tasks-report-macro': dynamic,
  tasklist: dynamic,
  'content-report-table': dynamic,
  livesearch: dynamic,
  pagetreesearch: dynamic,
  'recently-updated': (macro, context) => {
    context.notes.issue('lossy', 'recent-all', 'The list of recently changed pages covers the whole wiki.', macro.at)
    const max = Number.parseInt(value(macro, 'max'), 10)
    return [{ t: 'recent', limit: Number.isInteger(max) && max > 0 ? Math.min(max, 50) : 10 }]
  },
  multimedia: fileOf,
  'view-file': fileOf,
  viewpdf: fileOf,
  viewdoc: fileOf,
  viewxls: fileOf,
  viewppt: fileOf,
  widget,
  iframe: frame,
  html: active,
  'html-include': active,
  drawio: diagram,
  'inc-drawio': diagram,
  gliffy: diagram,
  excalidraw: diagram,
  profile,
}

export const convertMacro = (macro: Macro, context: Context): Node[] =>
  (Object.hasOwn(MACROS, macro.name) ? MACROS[macro.name]! : unknown)(macro, context)

const EMOTICONS: Readonly<Record<string, string>> = {
  smile: '🙂', sad: '🙁', cheeky: '😛', laugh: '😄', wink: '😉', 'thumbs-up': '👍', 'thumbs-down': '👎',
  information: 'ℹ️', tick: '✅', cross: '❌', warning: '⚠️', plus: '➕', minus: '➖', question: '❓',
  'light-on': '💡', 'light-off': '💡', 'yellow-star': '⭐', 'red-star': '⭐', 'green-star': '⭐', 'blue-star': '⭐',
  heart: '❤️', 'broken-heart': '💔',
}

export const emoticonOf = (name: string): string => lookup(EMOTICONS, name) ?? `:${name}:`
