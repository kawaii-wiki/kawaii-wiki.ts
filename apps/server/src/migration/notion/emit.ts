/** Makes the items of the platform from a page of Notion, however it was read. */
import type { MigrationItem, MigrationIssue, SourceAsset, SourcePage } from '../adapter.ts'
import { type Simplification, writeMarkdown } from '../confluence/markdown.ts'
import { MigrationSourceError } from '../errors.ts'
import { externalIdOf } from './ids.ts'
import { createNotes, type NotionFile, type NotionPage } from './model.ts'

export interface EmitSettings {
  /** Nothing says who may see what, and nobody has said that everyone may. */
  readonly restrictAll: boolean
  /** The most text that one page may have. */
  readonly pageBytes: number
}

const SIMPLIFIED: Readonly<Record<Simplification, string>> = {
  'table-cells-merged': 'Merged table cells were split; their text is in the first one.',
  'table-header-cells': 'Heading cells outside the first row and column became ordinary cells.',
  'table-cell-flattened': 'Lists, code and line breaks inside table cells were put on one line.',
  'layout-flattened': 'Columns follow one another.',
  'too-deep': 'Content that is nested very deeply was flattened.',
  'tabs-flattened': 'Tabs follow one another.',
  'include-linked': 'Synced content in a table became a link to the page of the original.',
}

/** One part of a path. */
export const segment = (title: string): string => title.replaceAll('/', ' ').trim() || 'Untitled'

/** A file, and the page that holds it, if one does. */
export const assetItem = (page: Pick<NotionPage, 'id' | 'top'> | null, file: NotionFile, settings: EmitSettings): MigrationItem => {
  const shared = {
    externalId: file.externalId,
    title: file.filename,
    ...(file.url ? { url: file.url } : {}),
    ...(settings.restrictAll ? { restricted: true } : {}),
    metadata: { ...file.metadata, ...(page ? { pageId: page.id, spaceKey: page.top } : {}) },
  }
  if (file.problem) return { kind: 'unreadable', of: 'asset', ...shared, ...file.problem }
  const item: SourceAsset = {
    kind: 'asset',
    ...shared,
    filename: file.filename,
    folder: 'notion',
    ...(page ? { pageExternalId: externalIdOf(page.id) } : {}),
    load: (maxBytes) => file.load(maxBytes),
  }
  return item
}

/** A page and the files on it. */
export const pageItems = (page: NotionPage, settings: EmitSettings): MigrationItem[] => {
  const files = page.files.map((file) => assetItem(page, file, settings))
  const shared = {
    externalId: externalIdOf(page.id),
    title: page.title || 'Untitled',
    ...(page.url ? { url: page.url } : {}),
    ...(settings.restrictAll ? { restricted: true } : {}),
  }
  const unreadable = (code: string, message: string): MigrationItem[] => [{ kind: 'unreadable', of: 'page', ...shared, code, message }, ...files]
  if (page.problem) return unreadable(page.problem.code, page.problem.message)

  const notes = createNotes()
  let content: string
  try {
    content = writeMarkdown(page.blocks, (simplification) => notes.note('lossy', simplification, SIMPLIFIED[simplification]), settings.pageBytes)
  } catch (error) {
    if (!(error instanceof MigrationSourceError)) throw error
    return unreadable(error.code, error.message)
  }
  const issues: MigrationIssue[] = [...page.issues, ...notes.list()]
  const item: SourcePage = {
    kind: 'page',
    ...shared,
    path: page.trail.map(segment).join('/'),
    ...(page.parentId ? { parent: { externalId: externalIdOf(page.parentId), rest: segment(page.title) } } : {}),
    content,
    navOrder: page.rank,
    ...(page.icon ? { icon: page.icon } : {}),
    ...(page.cover ? { coverUrl: page.cover } : {}),
    ...(page.coverPosition ? { coverPosition: page.coverPosition } : {}),
    ...(page.status ? { status: page.status } : {}),
    ...(page.provenance ? { provenance: page.provenance } : {}),
    ...(page.comments?.length ? { comments: page.comments } : {}),
    // `spaceKey` is what the platform goes by to tell which pages of an earlier import are gone.
    metadata: { notionId: page.id, spaceKey: page.top, ...page.metadata },
    ...(issues.length ? { issues } : {}),
    ...(page.row ? { row: page.row } : {}),
  }
  // A database follows its page: whoever may see that may see its properties and views.
  const bases = (page.bases ?? []).map((base): MigrationItem => ({ kind: 'base', ...base, pageExternalId: item.externalId }))
  return [item, ...files, ...bases]
}
