import { afterAll, beforeAll, describe, test } from 'bun:test'
import { checkBaseRepository } from '../base-repository-contract.ts'
import { createPostgresBaseRepository } from './repositories/bases.ts'
import { createPostgresPageWriteRepository } from './repositories/pages.ts'
import { createPostgresSearchIndexer } from './repositories/search.ts'
import { createPostgresContractDb, testPostgresUrl, type PostgresContractDb } from './test-support.ts'

describe.skipIf(!testPostgresUrl)('postgres Bases', () => {
  let harness: PostgresContractDb
  beforeAll(async () => { harness = await createPostgresContractDb('kw_bases_contract') }, 30_000)
  afterAll(async () => { await harness?.close() }, 30_000)

  test('keeps Bases, their rows and their views', async () => {
    await checkBaseRepository(
      createPostgresBaseRepository(harness.db),
      createPostgresPageWriteRepository(harness.db, createPostgresSearchIndexer(harness.client)),
    )
  }, 30_000)
})
