/**
 * What the two readers of Notion, of its export and of its API, make of one
 * page before `emit.ts` turns it into items of the platform. Text is in the
 * blocks of `confluence/ir.ts`, so that the escaping of its writer applies to
 * everything that comes from Notion.
 */
import type { PageStatus } from '@kawaii-wiki/core'
import type { MigrationIssue, MigrationSeverity, SourceBase, SourceComment, SourceProvenance, SourceRow } from '../adapter.ts'
import type { Block, Inline } from '../confluence/ir.ts'
import { migrationReference } from '../references.ts'
import { externalIdOf, notionAddress } from './ids.ts'

export interface Problem {
  readonly code: string
  readonly message: string
}

export interface NotionFile {
  readonly externalId: string
  readonly filename: string
  /** Where it came from, without what signs a temporary address: for the report. */
  readonly url?: string
  readonly metadata?: Readonly<Record<string, string | number | boolean | null>>
  /** Why the source has no content for it. */
  readonly problem?: Problem
  load(maxBytes: number): Promise<Uint8Array>
}

export interface NotionPage {
  /** The id in Notion. */
  readonly id: string
  readonly title: string
  readonly url?: string
  readonly parentId?: string
  /** Titles from the top down to this page: its path. */
  readonly trail: readonly string[]
  /** Its place among its siblings. */
  readonly rank: number
  /** The top page that it stands below, which tells the pages of one import from those of another. */
  readonly top: string
  readonly blocks: readonly Block[]
  readonly issues: readonly MigrationIssue[]
  readonly files: readonly NotionFile[]
  readonly icon?: string
  /** An http(s) address or a reference to a file. */
  readonly cover?: string
  readonly coverPosition?: string
  readonly status?: PageStatus
  readonly provenance?: SourceProvenance
  readonly comments?: readonly SourceComment[]
  readonly metadata?: Readonly<Record<string, string | number | boolean | null>>
  /** Why the page could not be read. */
  readonly problem?: Problem
  /** The databases that stand on this page. */
  readonly bases?: readonly NotionBase[]
  /** The page is a row of one of the databases. */
  readonly row?: SourceRow
}

export type NotionBase = Omit<SourceBase, 'kind' | 'pageExternalId' | 'restricted'>

export type Note = (severity: MigrationSeverity, code: string, message: string, position?: string) => void

/** The remarks about one page. The same thing is said once, with the first place where it was. */
export const createNotes = (): { readonly note: Note; list(): MigrationIssue[] } => {
  const found = new Map<string, MigrationIssue>()
  return {
    note(severity, code, message, position) {
      const key = `${code}\n${message}`
      if (!found.has(key)) found.set(key, { severity, code, message, ...(position ? { position } : {}) })
    },
    list: () => [...found.values()],
  }
}

/** A link to a page or a database. The platform puts its address in the wiki there, or keeps that of Notion. */
export const pageReference = (id: string): string =>
  migrationReference({ kind: 'page', externalId: externalIdOf(id), fallback: notionAddress(id) })

/** A link to a file. What stands there when it did not come is the page in Notion that holds it. */
export const fileReference = (externalId: string, pageId: string, block?: string): string =>
  migrationReference({ kind: 'asset', externalId, fallback: notionAddress(pageId, block) })

export const textOf = (v: string): Inline => ({ t: 'text', v })
export const linkTo = (href: string, words: readonly Inline[]): Inline => ({ t: 'link', href, c: words })
export const paragraphOf = (c: readonly Inline[]): Block => ({ t: 'paragraph', c })
