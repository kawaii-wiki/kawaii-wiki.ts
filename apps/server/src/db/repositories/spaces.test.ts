import { afterEach, describe, test } from 'bun:test'
import { createLibsqlDb, createSqliteDb, type DB } from '../client.ts'
import { idleIndexer } from '../review-repository-contract.ts'
import { checkPageTreeWrites, checkSpaceRepository } from '../space-store-contract.ts'
import { createSqlitePageShareRepository } from './page-shares.ts'
import { createSqlitePageWriteRepository } from './pages.ts'
import { createSqliteSpaceRepository } from './spaces.ts'

const open: DB[] = []
afterEach(() => { for (const db of open.splice(0)) db.$client.close() })

describe.each([
  ['sqlite', () => createSqliteDb(':memory:')],
  ['libsql', () => createLibsqlDb({ driver: 'libsql', url: ':memory:', authToken: null, replicaPath: null })],
] as const)('%s space store', (_driver, create) => {
  const connect = (): DB => {
    const db = create()
    open.push(db)
    return db
  }

  test('keeps spaces, members and the access revision together', async () => {
    await checkSpaceRepository(createSqliteSpaceRepository(connect()))
  })

  test('moves and creates page trees completely or not at all', async () => {
    const db = connect()
    await checkPageTreeWrites(createSqlitePageWriteRepository(db, idleIndexer), createSqlitePageShareRepository(db))
  })
})
