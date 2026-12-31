/** Limited columns of Bases, with PostgreSQL. Env-gated. */
import { afterAll, afterEach, beforeAll, describe } from 'bun:test'
import { baseColumnAccessTests } from '../../http/base-access-contract.ts'
import { closeWikis, createWiki } from '../../http/mcp-test-support.ts'
import { createPostgresDatabaseAdapter } from '../../http/postgres-adapter.ts'
import { createPostgresContractDb, testPostgresUrl, type PostgresContractDb } from './test-support.ts'

describe.skipIf(!testPostgresUrl)('postgres limited columns of Bases', () => {
  let harness: PostgresContractDb
  beforeAll(async () => { harness = await createPostgresContractDb('kw_pg_base_access') }, 30_000)
  afterEach(closeWikis)
  afterAll(async () => { await harness?.close() }, 30_000)

  baseColumnAccessTests(async () => {
    await harness.reset()
    return createWiki(undefined, { database: createPostgresDatabaseAdapter(harness.client) })
  })
})
