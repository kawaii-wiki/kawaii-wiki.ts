import { afterAll, beforeAll, describe, test } from 'bun:test'
import { checkIdempotencyKeys, checkPersonalApiKeys } from '../api-access-contract.ts'
import { createPostgresIdempotencyKeyRepository } from './repositories/idempotency-keys.ts'
import { createPostgresPersonalApiKeyRepository } from './repositories/personal-api-keys.ts'
import { createPostgresContractDb, testPostgresUrl, type PostgresContractDb } from './test-support.ts'

describe.skipIf(!testPostgresUrl)('postgres API access', () => {
  let harness: PostgresContractDb
  beforeAll(async () => { harness = await createPostgresContractDb('kw_api_access_contract') }, 30_000)
  afterAll(async () => { await harness?.close() }, 30_000)

  test('personal API keys', async () => {
    await checkPersonalApiKeys(createPostgresPersonalApiKeyRepository(harness.db))
  }, 30_000)

  test('idempotency keys', async () => {
    await checkIdempotencyKeys(createPostgresIdempotencyKeyRepository(harness.db))
  }, 30_000)
})
