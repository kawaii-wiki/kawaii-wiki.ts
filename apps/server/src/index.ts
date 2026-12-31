/**
 * Server entry point. Wires env → db → app and starts listening.
 */
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { loadEnv } from './env.ts'
import { createDb } from './db/client.ts'
import { createPostgresClient } from './db/postgres/client.ts'
import { runPostgresMigrations } from './db/postgres/migrate.ts'
import { createMysqlClient } from './db/mysql/client.ts'
import { runMysqlMigrations } from './db/mysql/migrate.ts'
import { createSqliteDatabaseAdapter, type DatabaseAdapter } from './http/database-adapter.ts'
import { createPostgresDatabaseAdapter } from './http/postgres-adapter.ts'
import { createMysqlDatabaseAdapter } from './http/mysql-adapter.ts'
import { createApp } from './http/app.ts'
import { createElasticsearchClient } from './search/elasticsearch/client.ts'
import { createElasticsearchSearchIndexer, type ElasticsearchSearchIndexer } from './search/elasticsearch/search.ts'
import { startOutboxWorker, type OutboxWorker } from './search/elasticsearch/worker.ts'
import type { SearchIndexer } from './services/search.ts'
import { createAttachmentExtractor } from './attachments/sandbox.ts'
import { startAttachmentTextWorker, type AttachmentTextWorker } from './attachments/worker.ts'
import { consoleStructuredLogger } from './observability/logging.ts'
import { countProblems, processMetrics } from './observability/metrics.ts'
import { createAssetStorage } from './storage/assets.ts'

const env = loadEnv()
// The workers beside the app log through this, so that their failures are counted too.
const workerLogger = countProblems(consoleStructuredLogger, processMetrics)
mkdirSync(join(env.dataDir, 'assets'), { recursive: true })

/** Open the connection for the configured driver, migrating server DBs on boot. */
const openDatabase = async (): Promise<DatabaseAdapter> => {
  if (env.database.driver === 'postgres') {
    const client = createPostgresClient(env.database)
    await client.ping() // fail fast on an unreachable server before migrating
    await runPostgresMigrations(client.sql)
    return createPostgresDatabaseAdapter(client)
  }
  if (env.database.driver === 'mysql') {
    const client = createMysqlClient(env.database)
    await client.ping() // fail fast on an unreachable server before migrating
    await runMysqlMigrations(client.pool)
    return createMysqlDatabaseAdapter(client)
  }
  return createSqliteDatabaseAdapter(createDb(env.database, { ftsTokenizer: env.search.ftsTokenizer }))
}

const database = await openDatabase()
let searchIndexer: SearchIndexer | undefined
let searchWorker: OutboxWorker | undefined
let elasticsearchHealth: (() => ReturnType<ElasticsearchSearchIndexer['health']>) | undefined
let closeSearch = (): void => {}
if (env.search.backend === 'elasticsearch') {
  const config = env.search.elasticsearch
  if (!config) throw new Error('Elasticsearch configuration is missing.')
  const client = createElasticsearchClient(config)
  const elasticsearch = createElasticsearchSearchIndexer({
    ...database.elasticsearch,
    client,
    indexPrefix: config.indexPrefix,
  })
  await elasticsearch.initialize()
  searchWorker = startOutboxWorker({
    ...database.elasticsearch,
    client,
    indexPrefix: config.indexPrefix,
    logger: workerLogger,
  })
  searchIndexer = elasticsearch
  elasticsearchHealth = () => elasticsearch.health()
  closeSearch = () => client.close()
}

const assetStorage = createAssetStorage(env.assetStorage)
const stopping = new AbortController()
const app = createApp({ database, env, assetStorage, searchIndexer, elasticsearchHealth, stopping: stopping.signal }).listen(env.port)

const attachmentTextWorker: AttachmentTextWorker | undefined = env.attachmentText.enabled
  ? startAttachmentTextWorker({
      texts: database.assetTexts,
      storage: assetStorage,
      extract: createAttachmentExtractor(env.attachmentText),
      extractionTimeoutMs: env.attachmentText.timeoutMs,
      logger: workerLogger,
    })
  : undefined

const shutdown = async () => {
  app.server?.stop(true)
  searchWorker?.stop()
  attachmentTextWorker?.stop()
  stopping.abort()
  closeSearch()
  await database.close()
  process.exit(0)
}

process.once('SIGTERM', shutdown)
process.once('SIGINT', shutdown)

console.log(`🌸 kawaii-wiki.ts server  →  http://localhost:${env.port}`)
console.log(`  database: ${database.driver}`)
console.log(`  search: ${env.search.backend ?? 'fts5'}`)
console.log(`  health: http://localhost:${env.port}/api/health`)

export type { App } from './http/app.ts'
export default app
