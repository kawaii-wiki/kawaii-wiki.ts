/** Puts the parts of the migration platform together. */
import type { Env, MigrationEnv } from '../env.ts'
import type { StructuredLogger } from '../observability/logging.ts'
import type { ImportedContentRepository } from '../repositories/imported-content.ts'
import type { ContentOriginRepository, MigrationRepository } from '../repositories/migrations.ts'
import type { WebhookFetcher, WebhookHostnameResolver } from '../services/webhooks.ts'
import type { AssetStorage } from '../storage/assets.ts'
import type { MigrationAdapter } from './adapter.ts'
import { migrationAdapters } from './adapters/index.ts'
import { createCredentialBox } from './credentials.ts'
import { createMigrationFiles, createMigrationStorage } from './files.ts'
import { createMigrationRunner, type MigrationRunner } from './runner.ts'
import { createMigrationService, type MigrationService } from './service.ts'
import type { MigrationTarget } from './target.ts'

const MAX_PAGE_BYTES = 5 * 1024 * 1024
const MAX_EXPANSION_RATIO = 200
/** Folders and files that are left out count as well. */
const FILES_PER_ITEM = 2

export interface MigrationPlatform {
  readonly service: MigrationService
  readonly runner: MigrationRunner
}

export interface MigrationPlatformDeps {
  readonly jobs: MigrationRepository
  readonly origins: ContentOriginRepository
  readonly content: ImportedContentRepository
  readonly env: Pick<Env, 'assetStorage'> & { readonly migration: MigrationEnv }
  readonly assetStorage: AssetStorage
  readonly target: MigrationTarget
  readonly logger: StructuredLogger
  readonly adapters?: readonly MigrationAdapter[]
  readonly fetcher?: WebhookFetcher
  readonly resolver?: WebhookHostnameResolver
}

export const createMigrationPlatform = (deps: MigrationPlatformDeps): MigrationPlatform => {
  const { jobs, origins, content, target, logger, env, adapters = migrationAdapters } = deps
  const limits = env.migration
  const files = createMigrationFiles(createMigrationStorage(env.assetStorage, deps.assetStorage))
  const credentials = limits.secret ? createCredentialBox(limits.secret) : null
  const runner = createMigrationRunner({
    jobs, origins, content, target, logger, adapters, files, credentials,
    limits: { items: limits.maxItems, pageBytes: MAX_PAGE_BYTES },
    archiveLimits: { files: limits.maxItems * FILES_PER_ITEM, expandedBytes: limits.maxExpandedBytes, expansionRatio: MAX_EXPANSION_RATIO },
    http: { requestsPerSecond: limits.requestsPerSecond, allowPrivate: limits.allowPrivateSources },
    retentionDays: limits.retentionDays,
    fetcher: deps.fetcher,
    resolver: deps.resolver,
  })
  return {
    runner,
    service: createMigrationService({ jobs, origins, content, target, logger, adapters, files, credentials, runner, maxSourceBytes: limits.maxSourceBytes }),
  }
}
