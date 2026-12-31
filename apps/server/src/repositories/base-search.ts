/**
 * Looks up what the rows of Bases hold, for the search of the wiki. It knows nothing about access:
 * the caller decides which rows may be told of.
 *
 * The texts are a first, rough choice. Every method that takes a needle answers with at least what
 * holds it, in upper or lower case, and may answer with more: the caller looks again.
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

export interface TitledPage {
  readonly id: string
  readonly path: string
  readonly title: string
}

export interface BaseSearchRepository {
  /** Every property of these types, of all Bases. */
  properties(types: readonly string[]): Promise<BasePropertyRecord[]>
  /** The cells of these properties whose stored text holds one of the needles. */
  cellsHolding(propertyIds: readonly string[], needles: readonly string[]): Promise<BaseCell[]>
  /** The pages, not in the trash, whose title holds the needle. */
  pagesTitled(needle: string): Promise<TitledPage[]>
  rows(rowIds: readonly string[]): Promise<SearchedRow[]>
  /** The text of those of these pages that hold the needle. */
  textsHolding(pageIds: readonly string[], needle: string): Promise<{ readonly id: string; readonly content: string }[]>
}
