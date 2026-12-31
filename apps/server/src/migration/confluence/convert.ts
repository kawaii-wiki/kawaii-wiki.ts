/**
 * The body of a Confluence page as Markdown of this wiki, whatever format the
 * source wrote it in. `docs/CONFLUENCE.md` has the table of what becomes of
 * what; raise `CONVERTER_VERSION` when the same body gives another result.
 */
import { contentWithTocFrontmatter } from '@kawaii-wiki/core'
import type { MigrationIssue } from '../adapter.ts'
import { MigrationSourceError } from '../errors.ts'
import { readAdf } from './adf.ts'
import { commentText } from './comment-text.ts'
import { createNotes, type Context, type PageEnvironment } from './context.ts'
import { readExportHtml } from './export-html.ts'
import { type Node, toBlocks } from './ir.ts'
import { type Simplification, writeMarkdown } from './markdown.ts'
import { readStorage } from './storage.ts'
import type { ParsedXml, XmlElement } from './xml.ts'

export const CONVERTER_VERSION = 4

export type PageBody =
  | { readonly format: 'storage'; readonly value: string }
  | { readonly format: 'adf'; readonly value: string }
  /** A page of an HTML export, already parsed, and the element that holds its content. */
  | { readonly format: 'html'; readonly page: ParsedXml; readonly content: XmlElement }

export interface Conversion {
  readonly content: string
  readonly issues: readonly MigrationIssue[]
  /** Account ids of the people that the page mentions. */
  readonly mentions: readonly string[]
  /** Ids of the marks that inline comments hang on. */
  readonly inlineComments: readonly string[]
}

const SIMPLIFIED: Readonly<Record<Simplification, string>> = {
  'table-cells-merged': 'Merged table cells were split; their text is in the first one.',
  'table-header-cells': 'Heading cells outside the first row and column became ordinary cells.',
  'table-cell-flattened': 'Lists, code and line breaks inside table cells were put on one line.',
  'layout-flattened': 'Columns follow one another.',
  'too-deep': 'Content that is nested very deeply was flattened.',
  'tabs-flattened': 'Tabs follow one another.',
  'include-linked': 'Content included from another page became a link to it.',
}

const read = (body: PageBody, context: Context): Node[] => {
  if (body.format === 'storage') return readStorage(body.value, context)
  if (body.format === 'adf') return readAdf(body.value, context)
  return readExportHtml(body.page, body.content, context)
}

/** Throws `MigrationSourceError` for a body that cannot be read, which leaves the page out with that reason. */
export const convertBody = (body: PageBody, environment: PageEnvironment, maxBytes: number): Conversion => {
  if (body.format !== 'html' && Buffer.byteLength(body.value) > maxBytes) {
    throw new MigrationSourceError('too-large', 'The text of the page is too large.')
  }
  const { notes, collect } = createNotes(environment.pageId)
  const blocks = toBlocks(read(body, { ...environment, notes }))
  const markdown = writeMarkdown(blocks, (simplification) => notes.issue('lossy', simplification, SIMPLIFIED[simplification]), maxBytes)
  const { issues, toc, mentions, inlineComments } = collect()
  return {
    content: toc ? contentWithTocFrontmatter({ content: markdown, toc: true, tocDepth: toc.depth }) : markdown,
    issues,
    mentions,
    inlineComments,
  }
}

/** The longest text of a comment that is read. A comment of this wiki holds far less. */
export const MAX_COMMENT_SOURCE = 200_000

/** The text of a comment, or null when it cannot be read. */
export const convertComment = (body: PageBody, environment: PageEnvironment): string | null => {
  if (body.format !== 'html' && body.value.length > MAX_COMMENT_SOURCE) return null
  try {
    const { notes } = createNotes(environment.pageId)
    return commentText(toBlocks(read(body, { ...environment, notes })))
  } catch (error) {
    if (!(error instanceof MigrationSourceError)) throw error
    return null
  }
}
