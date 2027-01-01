/** Writing to one Base at once, with PostgreSQL: one server, and two on one database. Env-gated. */
import { afterAll, afterEach, beforeAll, describe } from 'bun:test'
import { baseConcurrencyTests } from '../../http/base-concurrency-contract.ts'
import { closeWikis, createWiki } from '../../http/mcp-test-support.ts'
import { createPostgresDatabaseAdapter } from '../../http/postgres-adapter.ts'
import { createPostgresContractDb, testPostgresUrl, type PostgresContractDb } from './test-support.ts'

describe.skipIf(!testPostgresUrl)('postgres writing to a Base at once', () => {
  let harness: PostgresContractDb
  beforeAll(async () => { harness = await createPostgresContractDb('kw_pg_base_concurrency') }, 30_000)
  afterEach(closeWikis)
  afterAll(async () => { await harness?.close() }, 30_000)

  const servers = async (count: number) => {
    await harness.reset()
    return Array.from({ length: count }, () => createWiki(undefined, { database: createPostgresDatabaseAdapter(harness.client) }))
  }

  describe('one server', () => baseConcurrencyTests(() => servers(1)))
  describe('two servers', () => baseConcurrencyTests(() => servers(2)))
})
