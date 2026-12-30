import { afterAll, beforeAll, describe, test } from 'bun:test'
import { checkBaseFlowRepository } from '../base-flow-repository-contract.ts'
import { checkBaseRepository } from '../base-repository-contract.ts'
import { createMysqlBaseFlowRepository } from './repositories/base-flows.ts'
import { createMysqlBaseRepository } from './repositories/bases.ts'
import { createMysqlPageWriteRepository } from './repositories/pages.ts'
import { createMysqlSearchIndexer } from './repositories/search.ts'
import { createMysqlContractDb, testMysqlUrl, type MysqlContractDb } from './test-support.ts'

describe.skipIf(!testMysqlUrl)('mysql Bases', () => {
  let harness: MysqlContractDb
  beforeAll(async () => { harness = await createMysqlContractDb('kw_bases_contract') }, 30_000)
  afterAll(async () => { await harness?.close() }, 30_000)

  test('keeps forms, automations and their runs', async () => {
    await checkBaseFlowRepository(createMysqlBaseFlowRepository(harness.db))
  }, 30_000)

  test('keeps Bases, their rows and their views', async () => {
    await checkBaseRepository(
      createMysqlBaseRepository(harness.db),
      createMysqlPageWriteRepository(harness.db, createMysqlSearchIndexer(harness.client)),
      createMysqlBaseFlowRepository(harness.db),
    )
  }, 30_000)
})
