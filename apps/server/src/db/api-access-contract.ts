/** What every driver's stores behind the MCP endpoint must do. Called from each driver's own test file. */
import { expect } from 'bun:test'
import type { IdempotencyKeyRepository } from '../repositories/idempotency-keys.ts'
import type { PersonalApiKeyRecord, PersonalApiKeyRepository } from '../repositories/personal-api-keys.ts'

const key = (id: string, more: Partial<PersonalApiKeyRecord> = {}): PersonalApiKeyRecord => ({
  id, userId: 'user-1', name: id, keyHash: `hash-${id}`, scopes: '["page:read"]',
  expiresAt: null, lastUsedAt: null, revokedAt: null, issuedAt: 10, createdAt: 10, ...more,
})

export const checkPersonalApiKeys = async (keys: PersonalApiKeyRepository): Promise<void> => {
  await keys.insert(key('a'))
  await keys.insert(key('b', { createdAt: 5, expiresAt: 100 }))
  await keys.insert(key('c', { userId: 'user-2' }))
  await expect(keys.insert(key('d', { keyHash: 'hash-a' }))).rejects.toThrow()
  expect(await keys.findById('a')).toEqual(key('a'))
  expect((await keys.list('user-1')).map(({ id }) => id)).toEqual(['b', 'a'])
  expect((await keys.list()).map(({ id }) => id)).toEqual(['b', 'a', 'c'])

  // A replaced secret stops at once; the key and its scopes stay.
  expect(await keys.markUsedIfActive('a', 'hash-a', 20)).toBe(true)
  expect(await keys.replaceSecret('a', 'hash-a2', 30)).toBe(true)
  expect(await keys.findByHash('hash-a')).toBeUndefined()
  expect(await keys.markUsedIfActive('a', 'hash-a', 40)).toBe(false)
  expect(await keys.findByHash('hash-a2')).toEqual(key('a', { keyHash: 'hash-a2', issuedAt: 30, lastUsedAt: 20 }))

  // An expired key ends at its time, and a new secret does not bring it back.
  expect(await keys.markUsedIfActive('b', 'hash-b', 99)).toBe(true)
  expect(await keys.markUsedIfActive('b', 'hash-b', 100)).toBe(false)
  expect(await keys.replaceSecret('b', 'hash-b2', 100)).toBe(false)

  await keys.revoke('a', 50)
  await keys.revoke('a', 60)
  expect((await keys.findById('a'))?.revokedAt).toBe(50)
  expect(await keys.markUsedIfActive('a', 'hash-a2', 51)).toBe(false)
  expect(await keys.replaceSecret('a', 'hash-a3', 51)).toBe(false)
}

export const checkIdempotencyKeys = async (store: IdempotencyKeyRepository): Promise<void> => {
  const claims = await Promise.all([1, 2, 3].map(() => store.claim('one', 'request', 10)))
  expect(claims.filter(Boolean)).toHaveLength(1)
  expect(await store.find('one')).toEqual({ id: 'one', requestHash: 'request', result: null, createdAt: 10 })
  await store.complete('one', '{"done":true}')
  expect((await store.find('one'))?.result).toBe('{"done":true}')

  expect(await store.claim('two', 'request', 20)).toBe(true)
  await store.release('two')
  expect(await store.claim('two', 'other request', 20)).toBe(true)

  await store.prune(20)
  expect(await store.find('one')).toBeUndefined()
  expect((await store.find('two'))?.requestHash).toBe('other request')
}
