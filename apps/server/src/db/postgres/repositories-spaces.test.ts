import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { idleIndexer } from '../review-repository-contract.ts'
import { checkPageTreeWrites, checkSpaceRemains, checkSpaceRepository } from '../space-store-contract.ts'
import { runPostgresMigrations } from './migrate.ts'
import { createPostgresAssetRepository } from './repositories/assets.ts'
import { createPostgresPageShareRepository } from './repositories/page-shares.ts'
import { createPostgresPageWriteRepository } from './repositories/pages.ts'
import { createPostgresReviewRepository } from './repositories/reviews.ts'
import { createPostgresSpaceRepository } from './repositories/spaces.ts'
import { createPostgresContractDb, testPostgresUrl, type PostgresContractDb } from './test-support.ts'

describe.skipIf(!testPostgresUrl)('postgres space store', () => {
  let harness: PostgresContractDb
  beforeAll(async () => { harness = await createPostgresContractDb('kw_space_contract') }, 30_000)
  afterAll(async () => { await harness?.close() }, 30_000)

  test('a database from before spaces gets the tables at startup, without any space', async () => {
    for (const table of ['space_members', 'spaces']) await harness.client.sql.unsafe(`DROP TABLE ${table}`)
    await runPostgresMigrations(harness.client.sql)
    const store = createPostgresSpaceRepository(harness.db)
    expect([await store.list(), await store.listMembers(), await store.accessRevision()]).toEqual([[], [], null])
  }, 30_000)

  test('keeps spaces, members and the access revision together', async () => {
    await checkSpaceRepository(createPostgresSpaceRepository(harness.db))
  }, 30_000)

  test('moves and creates page trees completely or not at all', async () => {
    await checkPageTreeWrites(createPostgresPageWriteRepository(harness.db, idleIndexer), createPostgresPageShareRepository(harness.db))
  }, 30_000)

  test('forgets what a removed space left behind, and knows who else needs its files', async () => {
    await checkSpaceRemains(
      createPostgresPageWriteRepository(harness.db, idleIndexer),
      createPostgresPageShareRepository(harness.db),
      createPostgresReviewRepository(harness.db),
      createPostgresAssetRepository(harness.db),
    )
  }, 30_000)
})
