import { afterAll, beforeAll, describe, test } from 'bun:test'
import { checkCollabStore } from '../collab-store-contract.ts'
import { createPostgresCollabStore } from './repositories/collab.ts'
import { createPostgresContractDb, testPostgresUrl, type PostgresContractDb } from './test-support.ts'

describe.skipIf(!testPostgresUrl)('postgres shared editing store', () => {
  let harness: PostgresContractDb
  beforeAll(async () => { harness = await createPostgresContractDb('kw_collab_contract') }, 30_000)
  afterAll(async () => { await harness?.close() }, 30_000)

  test('starts, shares, and prunes sessions', async () => {
    await checkCollabStore(createPostgresCollabStore(harness.db))
  }, 30_000)
})
