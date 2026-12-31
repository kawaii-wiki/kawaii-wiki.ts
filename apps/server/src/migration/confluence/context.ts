/**
 * What a reader of a page body needs from around the page: where its links
 * lead, and where to note what could not be kept.
 */
import type { MigrationIssue, MigrationSeverity } from '../adapter.ts'

/** Addresses have been checked: an http(s) or mail address, or a `migrationReference`. */
export interface Link {
  /** Null when there is nothing to link to. */
  readonly href: string | null
  readonly title: string
  /** Nothing is linked because not everyone who reads the page may see the target, which is noted apart. */
  readonly isWithheld?: boolean
  /** The id of the target in the source, when it is a page that can be shown here: see `Resolver.included`. */
  readonly page?: string
}

export interface PageTarget {
  readonly id?: string
  readonly title?: string
  readonly spaceKey?: string
  /** Of a blog post that is named by its title: the day it was posted, `yyyy-mm-dd`. */
  readonly day?: string
}

export interface FileLink extends Link {
  readonly mediaType: string
}

export interface PageTree {
  readonly link: Link
  readonly children: readonly PageTree[]
}

export interface Resolver {
  page(target: PageTarget): Link
  /**
   * A page whose content is shown in this one, with its id. Each reader is shown what that reader may
   * open, so naming the page for that tells nobody anything; `href` and `title` are for when it cannot be.
   */
  included?(target: PageTarget): Link
  /** A file by its name, attached to this page or to `owner`. */
  attachment(filename: string, owner?: PageTarget): FileLink
  /** A file by the id that ADF uses. */
  media(fileId: string): FileLink | null
  /** The files of this page. */
  attachments(): readonly FileLink[]
  /** The pages below this page or below `root`, no more than `limit` of them. */
  children(depth: number, limit: number, root?: PageTarget): readonly PageTree[]
  space(key: string): Link
  userName(accountId: string): string | undefined
  /** An address that a page wrote: null when it is not safe, a reference when it leads to a page of the source. */
  url(address: string): string | null
}

export interface PageEnvironment {
  readonly pageId: string
  readonly resolve: Resolver
  /** Base address of the Jira that issue keys belong to. */
  readonly jiraUrl?: string
}

/** Collects what a conversion has to tell, besides the text. */
export interface Notes {
  issue(severity: MigrationSeverity, code: string, message: string, at?: string): void
  /** The page asks for a table of contents. */
  toc(depth?: number): void
  mention(accountId: string): void
  inlineComment(marker: string): void
  /** How many entries the lists that macros make may still take on this page. */
  listRoom(): number
  listed(count: number): void
}

export interface Context extends PageEnvironment {
  readonly notes: Notes
}

export interface Collected {
  readonly issues: MigrationIssue[]
  readonly toc: { readonly depth?: number } | null
  readonly mentions: readonly string[]
  readonly inlineComments: readonly string[]
}

const MAX_ISSUES = 100
const MAX_MESSAGE = 500
/** A short macro can ask for hundreds of entries, so a page has a limit for all its macros together. */
const MAX_LISTED_PER_PAGE = 2_000

export const createNotes = (pageId: string): { readonly notes: Notes; collect(): Collected } => {
  const issues = new Map<string, MigrationIssue>()
  const mentions = new Set<string>()
  const inlineComments = new Set<string>()
  let toc: { depth?: number } | null = null
  let listed = 0
  return {
    notes: {
      issue(severity, code, message, at) {
        const key = `${code}\n${message}`
        if (issues.has(key) || issues.size >= MAX_ISSUES) return
        issues.set(key, { severity, code, message: message.slice(0, MAX_MESSAGE), position: at ? `page ${pageId}, ${at}` : `page ${pageId}` })
      },
      toc(depth) {
        toc = depth === undefined ? toc ?? {} : { depth }
      },
      mention: (accountId) => { mentions.add(accountId) },
      inlineComment: (marker) => { inlineComments.add(marker) },
      listRoom: () => Math.max(0, MAX_LISTED_PER_PAGE - listed),
      listed: (count) => { listed += count },
    },
    collect: () => ({ issues: [...issues.values()], toc, mentions: [...mentions], inlineComments: [...inlineComments] }),
  }
}
