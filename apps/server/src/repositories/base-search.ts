/**
 * Looks up what the rows of Bases hold, for the search of the wiki. It knows nothing about access:
 * the caller decides which rows may be told of.
 *
 * The texts are a first, rough choice. Every method that takes needles answers with at least what
 * holds one of them, in upper or lower case, and may answer with more: the caller looks again.
 * Without needles it answers with all.
 *
 * Much is read in batches, in the order of the ids, so that the server can turn to others between them.
 */
import type { BaseCell, BasePropertyRecord } from './bases.ts'

/** A row together with its page. Only rows whose page and whose Base's page are not in the trash. */
export interface SearchedRow {
  readonly id: string
  readonly baseId: string
  /** The path of the page that the Base belongs to. */
  readonly basePath: string
  readonly path: string
  readonly title: string
  readonly icon: string
  readonly coverUrl: string
  readonly coverPosition: string
  readonly description: string
  readonly labels: string
  readonly status: string
  readonly spaceKey: string
  readonly locale: string
  readonly authorId: string | null
  readonly authorName: string | null
  readonly updatedAt: number
}

export interface ListedRow {
  readonly id: string
  readonly baseId: string
}

export interface ListedPage {
  readonly id: string
  readonly path: string
  readonly title: string
  readonly lifecycle: string
}

export interface BaseSearchRepository {
  /** Every property of these types, of all Bases. */
  properties(types: readonly string[]): Promise<BasePropertyRecord[]>
  /** Rows of all Bases with an id after this one, the first ones in the order of the ids. */
  rowsAfter(after: string, limit: number): Promise<ListedRow[]>
  /** The cells of the rows with an id after `after` and up to `upto` whose stored text holds a needle. */
  cellsBetween(after: string, upto: string, needles: readonly string[]): Promise<BaseCell[]>
  /** Pages with an id after this one, the first ones in the order of the ids, also those in the trash. */
  pagesAfter(after: string, limit: number): Promise<ListedPage[]>
  rows(rowIds: readonly string[]): Promise<SearchedRow[]>
  /** The text of those of these pages that hold a needle. */
  textsHolding(pageIds: readonly string[], needles: readonly string[]): Promise<{ readonly id: string; readonly content: string }[]>
}
