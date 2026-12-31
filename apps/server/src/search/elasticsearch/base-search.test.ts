/** The values of Bases in the search of the wiki, with Elasticsearch for the pages. Env-gated. */
import { afterAll, afterEach, beforeAll, describe } from 'bun:test'
import { createDb, type DB } from '../../db/client.ts'
import { baseValueSearchTests } from '../../http/base-search-contract.ts'
import { createSqliteDatabaseAdapter } from '../../http/database-adapter.ts'
import { closeWikis, createWiki } from '../../http/mcp-test-support.ts'
import { pageAlias, pageIndexName } from './index-management.ts'
import { createElasticsearchSearchIndexer } from './search.ts'
import { createElasticsearchTestClient, testElasticsearchUrl, waitForElasticsearch } from './test-support.ts'
import { processOutboxBatch } from './worker.ts'

describe.skipIf(!testElasticsearchUrl)('elasticsearch search in the values of Bases', () => {
  const client = createElasticsearchTestClient()
  const databases: DB[] = []
  const prefixes: string[] = []

  beforeAll(async () => { await waitForElasticsearch(client) }, 30_000)
  afterEach(closeWikis)
  afterAll(async () => {
    for (const prefix of prefixes) {
      for (const version of [1, 2, 3]) await client.request('DELETE', `/${pageIndexName(prefix, version)}`).catch(() => {})
    }
    for (const db of databases) db.$client.close()
  }, 30_000)

  baseValueSearchTests(async () => {
    const db = createDb(':memory:')
    databases.push(db)
    const database = createSqliteDatabaseAdapter(db)
    const indexPrefix = `kw-bases-${process.pid}-${prefixes.length + 1}`
    prefixes.push(indexPrefix)
    const deps = { ...database.elasticsearch, client, indexPrefix }
    const searchIndexer = createElasticsearchSearchIndexer(deps)
    await searchIndexer.initialize()
    const wiki = createWiki((env) => ({ ...env, search: { ...env.search, backend: 'elasticsearch' } }), { database, searchIndexer })
    return {
      ...wiki,
      async settle() {
        while ((await processOutboxBatch(deps, Date.now())).processed > 0);
        await client.request('POST', `/${pageAlias(indexPrefix)}/_refresh`)
      },
    }
  })
})
