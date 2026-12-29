import { describe, test } from 'bun:test'
import { checkIdempotencyKeys, checkPersonalApiKeys } from '../api-access-contract.ts'
import { createLibsqlDb, createSqliteDb } from '../client.ts'
import { createSqliteIdempotencyKeyRepository } from './idempotency-keys.ts'
import { createSqlitePersonalApiKeyRepository } from './personal-api-keys.ts'

const drivers = [
  ['sqlite', () => createSqliteDb(':memory:')],
  ['libsql', () => createLibsqlDb({ driver: 'libsql', url: ':memory:', authToken: null, replicaPath: null })],
] as const

describe.each(drivers)('%s', (_driver, create) => {
  test('personal API keys', async () => {
    const db = create()
    await checkPersonalApiKeys(createSqlitePersonalApiKeyRepository(db))
    db.$client.close()
  })

  test('idempotency keys', async () => {
    const db = create()
    await checkIdempotencyKeys(createSqliteIdempotencyKeyRepository(db))
    db.$client.close()
  })
})
