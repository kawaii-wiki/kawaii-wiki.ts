import { afterAll, describe, test } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { checkAttachmentTexts } from '../attachment-text-contract.ts'
import { createLibsqlDb, createSqliteDb, type DB } from '../client.ts'
import { createServices } from '../services.ts'
import { createSqliteAssetTextRepository } from './asset-texts.ts'
import { createSqliteAttachmentSearchRepository } from './attachment-search.ts'

const directory = mkdtempSync(join(tmpdir(), 'kawaii-wiki-attachment-text-'))
afterAll(() => { rmSync(directory, { recursive: true, force: true }) })

const drivers: Array<readonly [string, () => DB]> = [
  ['sqlite', () => createSqliteDb(':memory:')],
  ['libsql', () => createLibsqlDb({ driver: 'libsql', url: join(directory, 'libsql.db'), authToken: null, replicaPath: null })],
]

const externalUrl = process.env.KAWAII_WIKI_TEST_LIBSQL_URL?.trim()
if (externalUrl) {
  drivers.push(['external-libsql', () => createLibsqlDb({
    driver: 'libsql',
    url: externalUrl,
    authToken: process.env.KAWAII_WIKI_TEST_LIBSQL_AUTH_TOKEN?.trim() || null,
    replicaPath: join(directory, 'replica.db'),
  })])
}

describe.each(drivers)('%s attachment text', (_driver, open) => {
  test('queues, stores and finds the text of attachments', async () => {
    const db = open()
    await checkAttachmentTexts(createSqliteAssetTextRepository(db), createSqliteAttachmentSearchRepository(db), createServices(db))
    db.$client.close()
  }, 120_000)
})
