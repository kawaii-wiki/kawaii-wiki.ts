/** Short-lived, single-use values of sign-ins that are under way. Only hashes of their names are stored. */
import type { IdentityRepository } from '../../repositories/identity.ts'
import { hashToken } from './config.ts'

export interface ExchangeStore {
  /** False when there is a live value under this name. */
  put(namespace: string, name: string, value: string, ttlMs: number): Promise<boolean>
  get(namespace: string, name: string): Promise<string | null>
  /** The value, for one caller only. */
  take(namespace: string, name: string): Promise<string | null>
  remove(namespace: string, name: string): Promise<void>
  purge(): Promise<void>
}

export const createExchangeStore = (repository: IdentityRepository, now: () => number = () => Date.now()): ExchangeStore => {
  const keyOf = (namespace: string, name: string): string => hashToken(JSON.stringify([namespace, name]))
  const live = async (key: string) => {
    const row = await repository.findExchange(key)
    return row && row.expiresAt > now() ? row : null
  }
  return {
    async put(namespace, name, value, ttlMs) {
      const key = keyOf(namespace, name)
      const createdAt = now()
      const record = { key, value, expiresAt: createdAt + ttlMs, createdAt }
      if (await repository.insertExchange(record)) return true
      if (await live(key)) return false
      await repository.deleteExchange(key)
      return repository.insertExchange(record)
    },
    async get(namespace, name) {
      return (await live(keyOf(namespace, name)))?.value ?? null
    },
    async take(namespace, name) {
      const key = keyOf(namespace, name)
      const row = await live(key)
      return row && await repository.deleteExchange(key) ? row.value : null
    },
    async remove(namespace, name) {
      await repository.deleteExchange(keyOf(namespace, name))
    },
    async purge() {
      await repository.deleteExpiredExchanges(now())
    },
  }
}
