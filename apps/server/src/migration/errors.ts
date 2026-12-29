export interface SourceErrorOptions {
  /** The same attempt may succeed later: the other system is busy or away. */
  readonly retryable?: boolean
  /** What the other system asked for, for example with `Retry-After`. */
  readonly retryAfterMs?: number
}

/** The source cannot be read. Stops the job, or only one file when `SourceAsset.load` throws it. */
export class MigrationSourceError extends Error {
  readonly retryable: boolean
  readonly retryAfterMs: number | null

  /** `code` is short and stable; `message` is in English and names no credentials. */
  constructor(readonly code: string, message: string, { retryable = false, retryAfterMs }: SourceErrorOptions = {}) {
    super(message)
    this.name = 'MigrationSourceError'
    this.retryable = retryable
    this.retryAfterMs = retryAfterMs ?? null
  }
}

/** Messages of the database layer contain the whole statement, and with it the imported text. Its cause does not. */
export const errorText = (error: unknown): string => {
  const cause = error instanceof Error && error.cause instanceof Error ? error.cause : error
  return (cause instanceof Error ? cause.message : String(cause)).slice(0, 300)
}
