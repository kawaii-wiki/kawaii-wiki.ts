import type { ASSET_TEXT_REASONS, ASSET_TEXT_STATES } from '../db/schema-enums.ts'

/**
 * - `pending`: waits for its first or next attempt
 * - `done`: the text is searchable
 * - `no-text`: opened, but without text, for example a scan
 * - `encrypted`, `corrupt`, `too-large`: cannot be read as it is
 * - `failed`: every attempt was stopped, or the file could not be loaded
 */
export type AssetTextState = (typeof ASSET_TEXT_STATES)[number]
export type AssetTextReason = (typeof ASSET_TEXT_REASONS)[number]

export interface DueAssetText {
  readonly assetId: string
  readonly storageName: string
  readonly mime: string
  readonly size: number
  /** Attempts that were started before. */
  readonly attempts: number
}

export interface FinishedAssetText {
  readonly state: Exclude<AssetTextState, 'pending'>
  readonly reason: AssetTextReason | null
  /** SHA-256 of the file that this result belongs to, if it could be read. */
  readonly hash: string | null
  /** Version of the extraction that produced it. */
  readonly extractor: number
  readonly text: string
  /** The text as a sequence of searchable words, see `attachments/words.ts`. */
  readonly words: string
  readonly truncated: boolean
  readonly finishedAt: number
}

export interface AssetTextStatus {
  readonly assetId: string
  readonly filename: string
  readonly mime: string
  readonly size: number
  readonly state: AssetTextState
  readonly reason: AssetTextReason | null
  readonly hash: string | null
  readonly characters: number
  readonly truncated: boolean
  readonly attempts: number
  readonly updatedAt: number
}

export type AssetTextSelection =
  | { readonly assetIds: readonly string[] }
  | { readonly states: readonly AssetTextState[] }

/**
 * The text of attachments and the queue that produces it: one row per asset,
 * for the version of the file with this hash. Several server processes work on
 * the queue, so an entry is claimed before it is processed.
 */
export interface AssetTextRepository {
  /** Queue assets of these types that have no text yet, or one from an older extraction. */
  enqueueMissing(mimes: readonly string[], extractor: number, now: number): Promise<void>
  /** Entries to work on, those that have waited longest first. */
  listDue(now: number, limit: number): Promise<DueAssetText[]>
  /**
   * Start an attempt. Returns false when another process was first. After
   * `leaseUntil` the entry is due again, in case this process dies.
   */
  claim(assetId: string, claimId: string, now: number, leaseUntil: number): Promise<boolean>
  /**
   * Store the result and replace what was searchable before. Returns false, and
   * stores nothing, when the claim is no longer valid or the asset is gone.
   */
  finish(assetId: string, claimId: string, result: FinishedAssetText): Promise<boolean>
  /** Give the claim back and try again later. */
  postpone(assetId: string, claimId: string, reason: AssetTextReason, nextAttemptAt: number): Promise<void>
  /** Read files again from the start. Returns how many. */
  requeue(selection: AssetTextSelection, now: number): Promise<number>
  /** Forget everything that was read from an asset. */
  remove(assetId: string): Promise<void>
  /** For administrators. Assets in the trash are left out. */
  list(state: AssetTextState | undefined, limit: number, offset: number): Promise<AssetTextStatus[]>
  countByState(): Promise<Partial<Record<AssetTextState, number>>>
}
