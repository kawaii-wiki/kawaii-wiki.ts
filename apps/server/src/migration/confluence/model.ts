/**
 * What every way of reading Confluence gives: an export as HTML or XML, the
 * REST API of Cloud or of Data Center. An adapter fills these in; `emit.ts`
 * makes the items of the platform from them, so that paths, links, ids, issues
 * and details are the same whichever way was taken.
 */
import type { PageBody } from './convert.ts'

/** `folder` only gives its title to paths. The last four have no place in this wiki. */
export type ContentType = 'page' | 'live' | 'blogpost' | 'folder' | 'whiteboard' | 'database' | 'embed' | 'custom'

export const PAGE_TYPES: ReadonlySet<ContentType> = new Set(['page', 'live', 'blogpost'])

/** A thing in the tree of a space, known before its text is read. */
export interface ContentNode {
  readonly id: string
  readonly type: ContentType
  readonly title: string
  readonly spaceKey: string
  readonly parentId?: string
  /** Order among its siblings, as Confluence counts it. */
  readonly position?: number
  /** Posting date of a blog post, such as `2026-12-30`. */
  readonly day?: string
  readonly archived?: boolean
  /** Its own view restrictions; those of its parents apply as well. */
  readonly restricted?: boolean
  readonly url?: string
}

export interface Space {
  readonly key: string
  readonly name: string
  readonly homeId?: string
}

export interface Attachment {
  readonly pageId: string
  readonly id?: string
  /** The file name, unique on its page. */
  readonly title: string
  readonly mediaType?: string
  /** The id that ADF uses for the file. */
  readonly fileId?: string
  readonly size?: number
  readonly version?: number
  readonly comment?: string
  readonly creatorId?: string
  readonly createdAt?: string
  readonly url?: string
  load(maxBytes: number): Promise<Uint8Array>
}

/** Passed on for the report; this wiki does not import comments yet. */
export interface Comment {
  readonly id: string
  readonly kind: 'footer' | 'inline'
  readonly parentId?: string
  readonly authorId?: string
  readonly createdAt?: string
  readonly resolved?: boolean
  /** The `ac:ref` of the mark in the text that an inline comment hangs on. */
  readonly markerRef?: string
  readonly originalSelection?: string
}

export interface PageData {
  /** Null when the source has no text for it. */
  readonly body: PageBody | null
  readonly url?: string
  readonly authorId?: string
  readonly author?: string
  readonly ownerId?: string
  readonly createdAt?: string
  readonly updatedAt?: string
  readonly version?: number
  readonly labels?: readonly string[]
  readonly comments?: readonly Comment[]
  /** For sources that only say how many comments there are. */
  readonly commentCount?: number
  readonly properties?: Readonly<Record<string, string>>
  readonly attachments: readonly Attachment[]
}

/** An entry of a table of this importer. A name from the source, such as `constructor`, finds nothing else. */
export const lookup = <T>(table: Readonly<Record<string, T>>, name: string): T | undefined =>
  (Object.hasOwn(table, name) ? table[name] : undefined)
