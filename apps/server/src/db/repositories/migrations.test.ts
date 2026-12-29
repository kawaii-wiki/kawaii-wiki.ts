import { afterEach, expect, test } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createSqliteDatabaseAdapter } from '../../http/database-adapter.ts'
import { createDb } from '../client.ts'
import { checkMigrationJobs, checkMigrationRepositories } from '../migrations-contract.ts'

const dirs: string[] = []
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }) })

test('sqlite import jobs and origins', async () => {
  const db = createDb(':memory:')
  const { migrations, contentOrigins } = createSqliteDatabaseAdapter(db)
  await checkMigrationRepositories(migrations, contentOrigins)
  expect(db.$client.prepare('PRAGMA foreign_key_check').all()).toEqual([])
  db.$client.close()
})

test('sqlite runs a whole import', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'migration-sqlite-'))
  dirs.push(dir)
  const db = createDb(':memory:')
  await checkMigrationJobs(createSqliteDatabaseAdapter(db), dir)
  db.$client.close()
}, 30_000)
