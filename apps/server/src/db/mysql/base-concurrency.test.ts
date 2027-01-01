/** Writing to one Base at once, with MySQL or MariaDB: one server, and two on one database. Env-gated. */
import { afterAll, afterEach, beforeAll, describe } from 'bun:test'
import { baseConcurrencyTests } from '../../http/base-concurrency-contract.ts'
import { closeWikis, createWiki } from '../../http/mcp-test-support.ts'
import { createMysqlDatabaseAdapter } from '../../http/mysql-adapter.ts'
import { createMysqlContractDb, testMysqlUrl, type MysqlContractDb } from './test-support.ts'

describe.skipIf(!testMysqlUrl)('mysql writing to a Base at once', () => {
  let harness: MysqlContractDb
  beforeAll(async () => { harness = await createMysqlContractDb('kw_base_concurrency') }, 30_000)
  afterEach(closeWikis)
  afterAll(async () => { await harness?.close() }, 30_000)

  const servers = async (count: number) => {
    await harness.reset()
    return Array.from({ length: count }, () => createWiki(undefined, { database: createMysqlDatabaseAdapter(harness.client) }))
  }

  describe('one server', () => baseConcurrencyTests(() => servers(1)))
  describe('two servers', () => baseConcurrencyTests(() => servers(2)))
})
