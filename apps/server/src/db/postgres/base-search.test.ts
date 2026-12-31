/** The values of Bases in the search of the wiki, with PostgreSQL. Env-gated. */
import { afterAll, afterEach, beforeAll, describe } from 'bun:test'
import { baseValueSearchTests } from '../../http/base-search-contract.ts'
import { closeWikis, createWiki } from '../../http/mcp-test-support.ts'
import { createPostgresDatabaseAdapter } from '../../http/postgres-adapter.ts'
import { createPostgresContractDb, testPostgresUrl, type PostgresContractDb } from './test-support.ts'

describe.skipIf(!testPostgresUrl)('postgres search in the values of Bases', () => {
  let harness: PostgresContractDb
  beforeAll(async () => { harness = await createPostgresContractDb('kw_pg_base_search') }, 30_000)
  afterEach(closeWikis)
  afterAll(async () => { await harness?.close() }, 30_000)

  baseValueSearchTests(async () => {
    await harness.reset()
    return createWiki(undefined, { database: createPostgresDatabaseAdapter(harness.client) })
  })
})
