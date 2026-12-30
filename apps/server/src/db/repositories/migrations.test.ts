import { afterEach, describe, expect, test } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createSqliteDatabaseAdapter } from '../../http/database-adapter.ts'
import { createLibsqlDb, createSqliteDb, type DB } from '../client.ts'
import { checkImportedContent, checkMigrationJobs, checkMigrationRepositories } from '../migrations-contract.ts'

const DRIVERS: ReadonlyArray<readonly [name: string, open: (dir: string) => DB]> = [
  ['sqlite', () => createSqliteDb(':memory:')],
  ['libsql', (dir) => createLibsqlDb({ driver: 'libsql', url: join(dir, 'libsql.db'), authToken: null, replicaPath: null })],
]

/** A server that starts empty for this file, see `scripts/test-external-database.sh`. */
const externalUrl = process.env.KAWAII_WIKI_TEST_LIBSQL_URL?.trim()

const dirs: string[] = []
const createDir = (): string => {
  const dir = mkdtempSync(join(tmpdir(), 'migration-jobs-'))
  dirs.push(dir)
  return dir
}
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }) })

describe.each(DRIVERS)('%s import jobs', (_name, open) => {
  test('are stored, claimed and changed like on every database', async () => {
    const db = open(createDir())
    const { migrations, contentOrigins } = createSqliteDatabaseAdapter(db)
    await checkMigrationRepositories(migrations, contentOrigins)
    expect(db.$client.prepare('PRAGMA foreign_key_check').all()).toEqual([])
    db.$client.close()
  })

  test('run a whole import with two processes', async () => {
    const dir = createDir()
    const db = open(dir)
    await checkMigrationJobs(createSqliteDatabaseAdapter(db), dir)
    db.$client.close()
  }, 30_000)

  test('keep who wrote imported pages, versions and comments', async () => {
    const dir = createDir()
    const db = open(dir)
    await checkImportedContent(createSqliteDatabaseAdapter(db), dir)
    expect(db.$client.prepare('PRAGMA foreign_key_check').all()).toEqual([])
    db.$client.close()
  }, 30_000)
})

test.skipIf(!externalUrl)('external libsql runs a whole import with two processes', async () => {
  const dir = createDir()
  const authToken = process.env.KAWAII_WIKI_TEST_LIBSQL_AUTH_TOKEN?.trim() || null
  const db = createLibsqlDb({ driver: 'libsql', url: externalUrl ?? '', authToken, replicaPath: join(dir, 'replica.db') })
  await checkMigrationJobs(createSqliteDatabaseAdapter(db), dir)
  db.$client.close()
  // Every write goes to the server and waits for the replica.
}, 180_000)
