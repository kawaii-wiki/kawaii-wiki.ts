/** Lets a caller repeat a request safely: the change is made once, and the same answer comes back. */
import { createHash } from 'node:crypto'
import type { Result } from '@kawaii-wiki/core'
import type { IdempotencyKeyRepository } from '../repositories/idempotency-keys.ts'

const RETENTION_MS = 24 * 60 * 60 * 1000

export type IdempotentOutcome<T, E> =
  | { readonly kind: 'done'; readonly value: T; readonly replayed: boolean }
  | { readonly kind: 'failed'; readonly error: E }
  /** The key belongs to a request with other content. */
  | { readonly kind: 'mismatch' }
  /** The first request has not finished, or it stopped halfway and nobody knows how far it got. */
  | { readonly kind: 'unfinished' }

export interface IdempotencyService {
  /**
   * Run `change` unless `owner` has already used `key`. `request` must describe the
   * whole request. A failed change frees the key; one that throws does not.
   */
  once<T, E>(owner: string, key: string, request: string, change: () => Promise<Result<T, E>>): Promise<IdempotentOutcome<T, E>>
}

const hash = (...parts: string[]): string => createHash('sha256').update(JSON.stringify(parts)).digest('hex')

export const createIdempotencyService = (repository: IdempotencyKeyRepository): IdempotencyService => ({
  async once<T, E>(owner: string, key: string, request: string, change: () => Promise<Result<T, E>>) {
    const id = hash(owner, key)
    const requestHash = hash(request)
    const now = Date.now()
    await repository.prune(now - RETENTION_MS)
    if (!await repository.claim(id, requestHash, now)) {
      const known = await repository.find(id)
      if (known && known.requestHash !== requestHash) return { kind: 'mismatch' }
      return known?.result ? { kind: 'done', value: JSON.parse(known.result) as T, replayed: true } : { kind: 'unfinished' }
    }
    const result = await change()
    if (!result.ok) {
      await repository.release(id)
      return { kind: 'failed', error: result.error }
    }
    await repository.complete(id, JSON.stringify(result.value))
    return { kind: 'done', value: result.value, replayed: false }
  },
})
