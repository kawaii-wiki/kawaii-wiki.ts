import { err, type Err } from '@kawaii-wiki/core'
import type { AssetTextReason, AssetTextState } from '../repositories/asset-texts.ts'

/** Why a file has no searchable text. */
export interface ExtractionProblem {
  readonly state: Exclude<AssetTextState, 'pending' | 'done'>
  readonly reason: AssetTextReason | null
}

/** The text of one file, or why there is none. */
export type ExtractedText =
  | { readonly state: 'done'; readonly reason: null; readonly text: string; readonly truncated: boolean }
  | ExtractionProblem

export const problem = (state: ExtractionProblem['state'], reason: AssetTextReason | null = null): Err<ExtractionProblem> =>
  err({ state, reason })
