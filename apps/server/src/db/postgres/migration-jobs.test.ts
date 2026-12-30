import { afterAll, beforeAll, beforeEach, describe, test } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createPostgresDatabaseAdapter } from '../../http/postgres-adapter.ts'
import { checkImportedContent, checkMigrationJobs, checkMigrationRepositories } from '../migrations-contract.ts'
import { createPostgresContractDb, testPostgresUrl, type PostgresContractDb } from './test-support.ts'

describe.skipIf(!testPostgresUrl)('postgres import jobs', () => {
  let harness: PostgresContractDb
  let dir: string
  beforeAll(async () => {
    harness = await createPostgresContractDb('kw_migration_jobs')
    dir = mkdtempSync(join(tmpdir(), 'migration-postgres-'))
  }, 30_000)
  beforeEach(async () => { await harness.reset() }, 30_000)
  afterAll(async () => {
    await harness?.close()
    if (dir) rmSync(dir, { recursive: true, force: true })
  }, 30_000)

  test('are stored, claimed and changed like on every database', async () => {
    const { migrations, contentOrigins } = createPostgresDatabaseAdapter(harness.client)
    await checkMigrationRepositories(migrations, contentOrigins)
  }, 30_000)

  test('run a whole import with two processes', async () => {
    await checkMigrationJobs(createPostgresDatabaseAdapter(harness.client), dir)
  }, 60_000)

  test('keep who wrote imported pages, versions and comments', async () => {
    await checkImportedContent(createPostgresDatabaseAdapter(harness.client), dir)
  }, 60_000)
})
