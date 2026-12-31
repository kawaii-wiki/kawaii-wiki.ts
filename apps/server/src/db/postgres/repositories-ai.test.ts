/** PostgreSQL AI repository contract — integration. Env-gated. */
import { afterAll, beforeAll, beforeEach, describe } from 'bun:test'
import { aiRepositoryContract } from '../ai-repository-contract.ts'
import { createPostgresAiRepository } from './repositories/ai.ts'
import { createPostgresContractDb, testPostgresUrl, type PostgresContractDb } from './test-support.ts'

describe.skipIf(!testPostgresUrl)('postgres AI repository', () => {
  let harness: PostgresContractDb
  beforeAll(async () => { harness = await createPostgresContractDb('kw_ai_pg') })
  beforeEach(async () => { await harness.reset() })
  afterAll(async () => { await harness?.close() })
  aiRepositoryContract(() => createPostgresAiRepository(harness.client.db))
})
