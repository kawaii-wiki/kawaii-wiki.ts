/** A large Base, with PostgreSQL. Env-gated. */
import { afterAll, afterEach, beforeAll, describe } from 'bun:test'
import { baseLoadTests } from '../../http/base-load-contract.ts'
import { closeWikis, createWiki } from '../../http/mcp-test-support.ts'
import { createPostgresDatabaseAdapter } from '../../http/postgres-adapter.ts'
import { createPostgresContractDb, testPostgresUrl, type PostgresContractDb } from './test-support.ts'

describe.skipIf(!testPostgresUrl)('postgres large Base', () => {
  let harness: PostgresContractDb
  beforeAll(async () => { harness = await createPostgresContractDb('kw_pg_base_load') }, 30_000)
  afterEach(closeWikis)
  afterAll(async () => { await harness?.close() }, 30_000)

  // Fewer rows than with SQLite: each row is several round trips to the server.
  baseLoadTests(() => createWiki(undefined, { database: createPostgresDatabaseAdapter(harness.client) }), 2_000)
})
