/** What the tests of import jobs share: archives, and server processes that a test can stop at any moment. */
import type { AppError, Principal, Result } from '@kawaii-wiki/core'
import { strToU8, zipSync, type Zippable } from 'fflate'
import type { MigrationEnv } from '../env.ts'
import type { DatabaseAdapter } from '../http/database-adapter.ts'
import type { Services } from '../services/index.ts'
import type { WebhookFetcher } from '../services/webhooks.ts'
import { createLocalAssetStorage, type AssetStorage } from '../storage/assets.ts'
import type { MigrationAdapter } from './adapter.ts'
import { createMigrationPlatform, type MigrationPlatform } from './index.ts'
import type { MigrationJobInput } from './service.ts'
import { createMigrationTarget } from './target.ts'
import type { MigrationJobDetails } from './views.ts'

/** A small valid image. */
export const PNG = new Uint8Array(Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64',
))

export const zipOf = (files: Readonly<Record<string, string | Uint8Array>>): Uint8Array => {
  const entries: Zippable = Object.fromEntries(
    Object.entries(files).map(([name, content]) => [name, typeof content === 'string' ? strToU8(content) : Uint8Array.from(content)]),
  )
  // The time is part of the archive, and the same files should give the same archive.
  return zipSync(entries, { mtime: '2026-01-01T00:00:00Z' })
}

export const TEST_ENV: MigrationEnv = {
  maxSourceBytes: 64 * 1024 * 1024,
  maxExpandedBytes: 256 * 1024 * 1024,
  maxItems: 10_000,
  retentionDays: 30,
  requestsPerSecond: 1_000,
  allowPrivateSources: false,
  secret: 'test-migration-secret',
}

export interface Announcement {
  readonly eventId: string
  readonly action: string
  readonly path: string
  readonly repeated: boolean
}

export interface TestWiki {
  readonly database: DatabaseAdapter
  readonly services: Services
  readonly admin: Principal
  readonly announcements: Announcement[]
  readonly logs: unknown[]
  readonly storage: AssetStorage
  readonly dir: string
}

export interface TestProcess extends MigrationPlatform {
  readonly wiki: TestWiki
}

export const createTestWiki = async (database: DatabaseAdapter, dir: string): Promise<TestWiki> => {
  const storage = createLocalAssetStorage({ type: 'local', dataDir: dir, publicBaseUrl: null })
  const services = database.createServices({ assetUrl: storage.url })
  await services.settings.initialize()
  return { database, services, storage, dir, admin: { id: 'admin', role: 'admin' }, announcements: [], logs: [] }
}

/** Lets a test come between the jobs and everything they use, for example to stop them at any moment. */
export interface ProcessOptions {
  readonly adapters?: readonly MigrationAdapter[]
  readonly env?: Partial<MigrationEnv>
  readonly wrap?: <T extends object>(part: T, name: 'jobs' | 'origins' | 'target') => T
  readonly fetcher?: WebhookFetcher
}

/** A server process that works on the jobs of a wiki. Several can share one. */
export const createTestProcess = (wiki: TestWiki, { adapters, env = {}, wrap = (part) => part, fetcher }: ProcessOptions = {}): TestProcess => {
  const { database, services, storage, announcements, logs, admin } = wiki
  const log = (entry: unknown): void => { logs.push(entry) }
  const target = createMigrationTarget({
    services,
    assetStorage: storage,
    pageWriteEffects: async ({ action, page, path, automation, repeated = false }) => {
      announcements.push({ eventId: automation?.id ?? '', action, path: path ?? page?.path ?? '', repeated })
    },
    publishAutomation: async ({ id = '', type }) => { announcements.push({ eventId: id, action: type, path: '', repeated: false }) },
    principalForActor: async (id) => (id === admin.id ? admin : null),
  })
  const platform = createMigrationPlatform({
    jobs: wrap(database.migrations, 'jobs'),
    origins: wrap(database.contentOrigins, 'origins'),
    content: database.importedContent,
    target: wrap(target, 'target'),
    env: { assetStorage: { type: 'local', dataDir: wiki.dir, publicBaseUrl: null }, migration: { ...TEST_ENV, ...env } },
    assetStorage: storage,
    logger: { info: log, warn: log, error: log },
    adapters,
    fetcher,
    resolver: async () => ['93.184.216.34'],
  })
  // Tests say when the process works.
  return { wiki, runner: platform.runner, service: platform.service }
}

export const valueOf = <T>(result: Result<T, AppError>): T => {
  if (!result.ok) throw new Error(result.error.message)
  return result.value
}

/** Everything that is due, including what a dead process has left behind. */
export const workOff = async ({ runner }: Pick<TestProcess, 'runner'>): Promise<void> => {
  while (await runner.runNext());
}

export const run = async (process: TestProcess, id: string, action: 'check' | 'prepare' | 'apply' | 'resume' | 'rollBack'): Promise<MigrationJobDetails> => {
  const { service, wiki } = process
  valueOf(action === 'apply' ? await service.apply(id, true, wiki.admin) : await service[action](id, wiki.admin))
  await workOff(process)
  return valueOf(await service.get(id))
}

/** What to pass as `continues` for a newer version of the last import. */
export const lastImport = async ({ service }: Pick<TestProcess, 'service'>): Promise<string> => {
  const [last] = await service.imported()
  if (!last) throw new Error('Nothing was imported before')
  return last.id
}

/** Uploads an archive and plans the import. */
export const stageArchive = async (process: TestProcess, archive: Uint8Array, input: Partial<MigrationJobInput> = {}): Promise<MigrationJobDetails> => {
  const { service, wiki } = process
  const { id } = valueOf(await service.create({ adapter: 'markdown-zip', ...input }, wiki.admin))
  valueOf(await service.upload(id, 0, archive))
  await run(process, id, 'check')
  return await run(process, id, 'prepare')
}
