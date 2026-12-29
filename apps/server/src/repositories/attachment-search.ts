/** An asset together with one active page that uses it. */
export interface AttachmentUse {
  readonly assetId: string
  readonly filename: string
  readonly storageName: string
  readonly mime: string
  readonly path: string
  readonly title: string
  readonly icon: string
  readonly coverUrl: string
  readonly coverPosition: string
  readonly labels: string
  readonly status: string
  readonly spaceKey: string
  readonly locale: string
  readonly authorId: string | null
  readonly authorName: string | null
  readonly authorEmail: string | null
  readonly updatedAt: number
}

/**
 * Looks up the text of attachments. It knows nothing about access: callers ask
 * only for assets that the reader may open, and get answers about no others.
 */
export interface AttachmentSearchRepository {
  /** Every use of an asset that is not in the trash, by a page with the lifecycle `active`. */
  listUses(): Promise<AttachmentUse[]>
  /** Those of the assets whose text has these words next to each other; the last may be the start of a word. */
  containing(words: readonly string[], assetIds: readonly string[]): Promise<string[]>
  /** The text around the first place where `term` occurs, or the beginning of the text. */
  excerpts(assetIds: readonly string[], term: string): Promise<Map<string, string>>
}
