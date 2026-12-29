import { afterAll, beforeAll, describe, test } from 'bun:test'
import { checkIdempotencyKeys, checkPersonalApiKeys } from '../api-access-contract.ts'
import { createMysqlIdempotencyKeyRepository } from './repositories/idempotency-keys.ts'
import { createMysqlPersonalApiKeyRepository } from './repositories/personal-api-keys.ts'
import { createMysqlContractDb, testMysqlUrl, type MysqlContractDb } from './test-support.ts'

describe.skipIf(!testMysqlUrl)('mysql API access', () => {
  let harness: MysqlContractDb
  beforeAll(async () => { harness = await createMysqlContractDb('kw_api_access_contract') }, 30_000)
  afterAll(async () => { await harness?.close() }, 30_000)

  test('personal API keys', async () => {
    await checkPersonalApiKeys(createMysqlPersonalApiKeyRepository(harness.db))
  }, 30_000)

  test('idempotency keys', async () => {
    await checkIdempotencyKeys(createMysqlIdempotencyKeyRepository(harness.db))
  }, 30_000)
})
