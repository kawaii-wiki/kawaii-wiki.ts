import { afterAll, beforeAll, beforeEach, describe, test } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createMysqlDatabaseAdapter } from '../../http/mysql-adapter.ts'
import { checkImportedContent, checkMigrationJobs, checkMigrationRepositories } from '../migrations-contract.ts'
import { createMysqlContractDb, testMysqlUrl, type MysqlContractDb } from './test-support.ts'

describe.skipIf(!testMysqlUrl)('mysql import jobs', () => {
  let harness: MysqlContractDb
  let dir: string
  beforeAll(async () => {
    harness = await createMysqlContractDb('kw_migration_jobs')
    dir = mkdtempSync(join(tmpdir(), 'migration-mysql-'))
  }, 30_000)
  beforeEach(async () => { await harness.reset() }, 30_000)
  afterAll(async () => {
    await harness?.close()
    if (dir) rmSync(dir, { recursive: true, force: true })
  }, 30_000)

  test('are stored, claimed and changed like on every database', async () => {
    const { migrations, contentOrigins } = createMysqlDatabaseAdapter(harness.client)
    await checkMigrationRepositories(migrations, contentOrigins)
  }, 30_000)

  test('run a whole import with two processes', async () => {
    await checkMigrationJobs(createMysqlDatabaseAdapter(harness.client), dir)
  }, 60_000)

  test('keep who wrote imported pages, versions and comments', async () => {
    await checkImportedContent(createMysqlDatabaseAdapter(harness.client), dir)
  }, 60_000)
})
