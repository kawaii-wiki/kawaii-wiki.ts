/** MySQL/MariaDB AI repository contract — integration. Env-gated. */
import { afterAll, beforeAll, beforeEach, describe } from 'bun:test'
import { aiRepositoryContract } from '../ai-repository-contract.ts'
import { createMysqlAiRepository } from './repositories/ai.ts'
import { createMysqlContractDb, testMysqlUrl, type MysqlContractDb } from './test-support.ts'

describe.skipIf(!testMysqlUrl)('mysql AI repository', () => {
  let harness: MysqlContractDb
  beforeAll(async () => { harness = await createMysqlContractDb('kw_ai_mysql') })
  beforeEach(async () => { await harness.reset() })
  afterAll(async () => { await harness?.close() })
  aiRepositoryContract(() => createMysqlAiRepository(harness.client.db))
})
