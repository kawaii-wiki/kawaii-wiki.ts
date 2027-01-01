/** MySQL/MariaDB AI repository contract — integration. Env-gated. */
import { afterAll, beforeAll, beforeEach, describe } from 'bun:test'
import { aiRepositoryContract } from '../ai-repository-contract.ts'
import { createMysqlAiRepository } from './repositories/ai.ts'
import { createMysqlContractDb, testMysqlUrl, type MysqlContractDb } from './test-support.ts'

describe.skipIf(!testMysqlUrl)('mysql AI repository', () => {
  let harness: MysqlContractDb
  // Making the tables takes longer than the 5 seconds that a hook has by default.
  beforeAll(async () => { harness = await createMysqlContractDb('kw_ai_mysql') }, 30_000)
  beforeEach(async () => { await harness.reset() }, 30_000)
  afterAll(async () => { await harness?.close() }, 30_000)
  aiRepositoryContract(() => createMysqlAiRepository(harness.client.db))
})
