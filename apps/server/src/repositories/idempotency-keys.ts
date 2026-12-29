export interface IdempotencyKeyRecord {
  readonly id: string
  readonly requestHash: string
  /** The outcome as JSON, or null while the change is being made. */
  readonly result: string | null
  readonly createdAt: number
}

export interface IdempotencyKeyRepository {
  /** Reserve an id. Only one of several simultaneous callers gets true. */
  claim(id: string, requestHash: string, createdAt: number): Promise<boolean>
  find(id: string): Promise<IdempotencyKeyRecord | undefined>
  complete(id: string, result: string): Promise<void>
  /** Give the id back, because nothing was changed. */
  release(id: string): Promise<void>
  prune(before: number): Promise<void>
}
