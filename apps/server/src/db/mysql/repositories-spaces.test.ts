import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { idleIndexer } from '../review-repository-contract.ts'
import { checkPageTreeWrites, checkSpaceRepository } from '../space-store-contract.ts'
import { runMysqlMigrations } from './migrate.ts'
import { createMysqlPageShareRepository } from './repositories/page-shares.ts'
import { createMysqlPageWriteRepository } from './repositories/pages.ts'
import { createMysqlSpaceRepository } from './repositories/spaces.ts'
import { createMysqlContractDb, testMysqlUrl, type MysqlContractDb } from './test-support.ts'

describe.skipIf(!testMysqlUrl)('mysql space store', () => {
  let harness: MysqlContractDb
  beforeAll(async () => { harness = await createMysqlContractDb('kw_space_contract') }, 30_000)
  afterAll(async () => { await harness?.close() }, 30_000)

  test('a database from before spaces gets the tables at startup, without any space', async () => {
    for (const table of ['space_members', 'spaces']) await harness.client.pool.query(`DROP TABLE ${table}`)
    await runMysqlMigrations(harness.client.pool)
    const store = createMysqlSpaceRepository(harness.db)
    expect([await store.list(), await store.listMembers(), await store.accessRevision()]).toEqual([[], [], null])
  }, 30_000)

  test('keeps spaces, members and the access revision together', async () => {
    await checkSpaceRepository(createMysqlSpaceRepository(harness.db))
  }, 30_000)

  test('moves and creates page trees completely or not at all', async () => {
    await checkPageTreeWrites(createMysqlPageWriteRepository(harness.db, idleIndexer), createMysqlPageShareRepository(harness.db))
  }, 30_000)
})
