/**
 * Turns what a reader found in a file into the pages and files of an import: the
 * text as Markdown, footnotes after it, the file itself as an attachment, and a
 * very long document as a page with one page below it for each chapter.
 */
import { slugifySegment } from '@kawaii-wiki/core'
import type { MigrationIssue, SourceComment } from '../adapter.ts'
import type { Block } from '../confluence/ir.ts'
import { writeMarkdown, type Simplification } from '../confluence/markdown.ts'
import { MigrationSourceError } from '../errors.ts'
import { referencesIn } from '../references.ts'
import { blocksFrom, createIssues, DocumentError, MAX_TITLE, plainText, shorten, type DocumentModel, type Entry, type Issues } from './model.ts'

/** A longer document becomes several pages, where it has chapters to divide it by. */
export const SPLIT_CHARACTERS = 100_000
const MAX_CHAPTERS = 40
const SIMPLIFIED: Readonly<Record<Simplification, string>> = {
  'table-cells-merged': 'Merged table cells were split; their text is in the first one.',
  'table-header-cells': 'Heading cells outside the first row and column became ordinary cells.',
  'table-cell-flattened': 'Lists, code and line breaks inside table cells were put on one line.',
  'layout-flattened': 'Columns follow one another.',
  'too-deep': 'Content that is nested very deeply was flattened.',
  'tabs-flattened': 'Tabs follow one another.',
  // A file has no content of another page. The writer of the text knows the code for the sources that have.
  'include-linked': 'Content shown from another page became a link to it.',
}

export interface AssembledPage {
  /** Empty for the page of the document, else what names a chapter in it. */
  readonly key: string
  readonly title: string
  readonly content: string
  readonly comments: readonly SourceComment[]
  readonly issues: readonly MigrationIssue[]
}

export interface AssembledFile {
  readonly key: string
  readonly filename: string
  /** `key` of the page that shows it. */
  readonly page: string
  /** Null for the file of the document itself. */
  readonly bytes: Uint8Array | null
}

export interface Assembled {
  readonly pages: readonly AssembledPage[]
  readonly files: readonly AssembledFile[]
}

export interface AssembleSettings {
  /** The file name of the document. */
  readonly name: string
  readonly pageBytes: number
  readonly assetBytes: number
  /** Size of the file itself. */
  readonly size: number
  readonly fileAddress: (key: string) => string
  /** The key of the file that an external id written by `fileAddress` is about, or null. */
  readonly fileKey: (externalId: string) => string | null
  readonly chapterAddress: (key: string, title: string) => string
}

/** The key of the file of the document itself. */
export const ORIGINAL = 'original'

const NOTE_MARK = /(?<!\\)((?:\\\\)*)\[\^(\d+)\]/g

const baseName = (name: string): string => name.split('/').at(-1)!.replace(/\.[a-z0-9]+$/i, '').trim() || name

const written = (blocks: readonly Block[], issues: Issues, limit: number): string => {
  try {
    return writeMarkdown(blocks, (simplification) => issues.add('lossy', simplification, SIMPLIFIED[simplification]), limit)
  } catch (error) {
    if (error instanceof MigrationSourceError) throw new DocumentError(error.code, error.message)
    throw error
  }
}

/** The definitions of the footnotes that a text marks, in the order of their numbers. */
const footnotesOf = (content: string, notes: DocumentModel['notes'], issues: Issues, limit: number): string => {
  const wanted = new Set<number>()
  const find = (text: string): void => {
    for (const [, , number] of text.matchAll(NOTE_MARK)) wanted.add(Number(number))
  }
  find(content)
  const definitions = new Map<number, string>()
  // A note may mark another one, which the set then holds as well.
  for (const number of wanted) {
    const blocks = notes.get(number) ?? []
    const body = written(blocks, issues, limit)
    find(body)
    const indented = body.split('\n').map((line) => (line ? `    ${line}` : line)).join('\n')
    definitions.set(number, blocks[0]?.t === 'paragraph' ? `[^${number}]: ${indented.slice(4)}` : `[^${number}]:\n\n${indented}`)
  }
  return [...definitions].sort(([a], [b]) => a - b).map(([, definition]) => definition).join('\n\n')
}

interface Part {
  readonly key: string
  readonly title: string
  readonly from: number
  readonly to: number
}

/** The chapters of a long document, or none when it stays one page. */
const chaptersOf = (entries: readonly Entry[], length: number): Part[] => {
  if (length <= SPLIT_CHARACTERS) return []
  const top = entries.reduce((level, entry) => (entry.kind === 'heading' ? Math.min(level, entry.level) : level), 7)
  const starts = entries.flatMap((entry, at) => (entry.kind === 'heading' && entry.level === top ? [{ at, title: plainText(entry.inlines).trim() }] : []))
  if (starts.length < 2 || starts.length > MAX_CHAPTERS) return []
  const used = new Set<string>()
  return starts.map(({ at, title }, index) => {
    const base = slugifySegment(title).slice(0, 80) || 'section'
    let key = base
    for (let number = 2; used.has(key); number += 1) key = `${base}-${number}`
    used.add(key)
    return { key, title: (title || key).slice(0, MAX_TITLE), from: at, to: starts[index + 1]?.at ?? entries.length }
  })
}

const bare = (words: string): string => words.toLowerCase().replace(/\s+/g, '')

const belowTitle = (entries: readonly Entry[]): readonly Entry[] => (
  entries.some((entry) => entry.kind === 'heading' && entry.level === 1)
    ? entries.map((entry) => (entry.kind === 'heading' ? { ...entry, level: Math.min(6, entry.level + 1) } : entry))
    : entries
)

/**
 * A form that is copied for each month keeps the title of the month it was
 * copied from, while its file gets the right name: the same words, other numbers.
 */
const hasOtherNumbers = (title: string, name: string): boolean => {
  const plain = (words: string): string => words.normalize('NFKC').toLowerCase().replace(/[\s_\-()]+/g, '')
  const [inside, outside] = [plain(title), plain(name)]
  return inside !== outside && inside.replace(/\d+/g, '#') === outside.replace(/\d+/g, '#')
}

/**
 * What leaves something out or changes what it says comes first, and what is
 * only looks last: before a page is written, its first remarks are the ones read.
 */
const weightOf = ({ severity, code }: MigrationIssue): number =>
  // That the file is not attached comes before all: somebody may take the page for the only copy they need.
  (code === 'original-withheld' || code === 'original-too-large' ? -1
    : severity === 'unsupported' ? 0 : severity === 'info' ? 3 : /^(colour|highlighting|underlining)-dropped$|^ruby$/.test(code) ? 2 : 1)
const byWeight = (issues: readonly MigrationIssue[]): MigrationIssue[] => [...issues].sort((a, b) => weightOf(a) - weightOf(b))

export const assemble = (model: DocumentModel, settings: AssembleSettings): Assembled => {
  const issues = createIssues()
  const limit = settings.pageBytes
  const named = baseName(settings.name)
  const isStale = hasOtherNumbers(model.title ?? '', named)
  if (isStale) issues.add('info', 'title-from-name', 'The title is the name of the file: the one inside it has other numbers, as of an earlier copy.', `“${shorten(model.title!, 60)}”`)
  const title = ((isStale ? '' : model.title) || named).slice(0, MAX_TITLE)
  // The wiki takes no file that may hold macros.
  const withheld = model.withheld ?? (/\.docm$/i.test(settings.name) ? 'a format that may hold macros' : null)
  const attachOriginal = !withheld && settings.size <= settings.assetBytes
  if (withheld) {
    issues.add('lossy', 'original-withheld', `The file itself is not attached to the page, because it holds ${withheld}.`)
  } else if (!attachOriginal) {
    issues.add('lossy', 'original-too-large', 'The file itself is larger than the wiki takes, so it is not attached to the page.')
  }

  // The title stands above the page at the largest size, so the sections of the document start one level below it.
  const contentOf = (entries: readonly Entry[], pageIssues: Issues): string => written(blocksFrom(belowTitle(entries)), pageIssues, limit)
  // Without a limit first: a text that is too long for one page may fit into chapters.
  const length = writeMarkdown(blocksFrom(model.entries)).length
  const chapters = chaptersOf(model.entries, length)

  const commentsIn = (from: number, to: number): SourceComment[] =>
    model.comments.filter(({ at }) => at >= from && (at < to || to >= model.entries.length)).map(({ comment }) => comment)
  const complete = (content: string, pageIssues: Issues): string => {
    const notes = footnotesOf(content, model.notes, pageIssues, limit)
    return [content, notes].filter(Boolean).join('\n\n')
  }
  const originalLink = (): string => {
    if (!attachOriginal) return ''
    const filename = settings.name.split('/').at(-1)!
    return `***\n\n${written([{ t: 'paragraph', c: [{ t: 'link', href: settings.fileAddress(ORIGINAL), c: [{ t: 'text', v: filename }] }] }], issues, limit)}`
  }

  // What stood around the sheets. A line that only repeats the title of the page would be said twice.
  const aroundOf = (lines: readonly string[] = []): string => written(
    lines.filter((line) => bare(line) !== bare(title)).map((line) => ({ t: 'paragraph', c: [{ t: 'text', v: line }] })), issues, limit)

  const pages: AssembledPage[] = []
  const end = chapters[0]?.from ?? model.entries.length
  let main = complete([aroundOf(model.header), contentOf(model.entries.slice(0, end), issues), aroundOf(model.footer)].filter(Boolean).join('\n\n'), issues)
  if (chapters.length) {
    const list = written([{
      t: 'list', ordered: false, start: 1,
      items: chapters.map((chapter) => ({
        blocks: [{ t: 'paragraph', c: [{ t: 'link', href: settings.chapterAddress(chapter.key, chapter.title), c: [{ t: 'text', v: chapter.title }] }] }],
      })),
    }], issues, limit)
    main = [main, list].filter(Boolean).join('\n\n')
    issues.add('info', 'split-into-chapters', `The document is long, so each of its ${chapters.length} chapters is a page below this one.`)
  }
  main = [main, originalLink()].filter(Boolean).join('\n\n')

  const chapterPages = chapters.map((chapter): AssembledPage => {
    const own = createIssues()
    // The heading of the chapter is the title of its page.
    const content = complete(contentOf(model.entries.slice(chapter.from + 1, chapter.to), own), own)
    return { key: chapter.key, title: chapter.title, content, comments: commentsIn(chapter.from, chapter.to), issues: byWeight(own.list()) }
  })
  pages.push({
    key: '', title, content: main,
    comments: chapters.length ? model.comments.filter(({ at }) => at < end).map(({ comment }) => comment) : model.comments.map(({ comment }) => comment),
    issues: byWeight([...model.issues, ...issues.list()]),
  }, ...chapterPages)

  const tooLong = pages.find((page) => Buffer.byteLength(page.content) > limit)
  if (tooLong) throw new DocumentError('document-too-large', `The text of “${shorten(tooLong.title, 60)}” is too large for one page.`)

  const files: AssembledFile[] = []
  const known = new Map(model.files.map((file) => [file.key, file]))
  const placed = new Set<string>()
  for (const page of pages) {
    for (const { kind, externalId } of referencesIn(page.content)) {
      if (kind !== 'asset') continue
      const file = known.get(settings.fileKey(externalId) ?? '')
      if (file && !placed.has(file.key)) {
        placed.add(file.key)
        files.push({ key: file.key, filename: file.filename, page: page.key, bytes: file.bytes })
      }
    }
  }
  if (attachOriginal) files.push({ key: ORIGINAL, filename: settings.name.split('/').at(-1)!, page: '', bytes: null })
  return { pages, files }
}
