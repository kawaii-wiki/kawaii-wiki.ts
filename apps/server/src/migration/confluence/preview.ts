/**
 * The check and the preview of an import in a wiki that is thrown away after:
 * the steps that only read the source. A recording is replayed the same way.
 */
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { AppError, Principal, Result } from '@kawaii-wiki/core'
import { createDb } from '../../db/client.ts'
import { createSqliteDatabaseAdapter } from '../../http/database-adapter.ts'
import type { WebhookFetcher, WebhookHostnameResolver } from '../../services/webhooks.ts'
import { createLocalAssetStorage } from '../../storage/assets.ts'
import type { MigrationChecks } from '../checks.ts'
import { createMigrationPlatform } from '../index.ts'
import type { MigrationJobInput } from '../service.ts'
import { createMigrationTarget } from '../target.ts'
import type { MigrationItemView, MigrationJobDetails } from '../views.ts'
import { replayFetcher, type SiteFixture } from './recording.ts'

const PAGE = 200
/** A longer wait than this is left to the person: the job is given back as it is, still active. */
const LONGEST_WAIT_MS = 5 * 60_000

export const unwrap = <T>(result: Result<T, AppError>): T => {
  if (!result.ok) throw new Error(result.error.message)
  return result.value
}

export interface ThrowawayOptions {
  readonly fetcher?: WebhookFetcher
  readonly resolver?: WebhookHostnameResolver
  readonly allowPrivate?: boolean
  readonly requestsPerSecond: number
  /** The source did not answer, or asked to be left alone, and the job waits before it tries again. */
  readonly onWait?: (job: MigrationJobDetails, waitMs: number) => void
}

export const createThrowawayWiki = async ({ fetcher, resolver, allowPrivate = false, requestsPerSecond, onWait }: ThrowawayOptions) => {
  const dir = mkdtempSync(join(tmpdir(), 'confluence-preview-'))
  const db = createDb(':memory:')
  const database = createSqliteDatabaseAdapter(db)
  const assetStorage = { type: 'local', dataDir: dir, publicBaseUrl: null } as const
  const storage = createLocalAssetStorage(assetStorage)
  const services = database.createServices({ assetUrl: storage.url })
  await services.settings.initialize()
  const admin: Principal = { id: 'admin', role: 'admin' }
  const quiet = (): void => {}
  const { service, runner } = createMigrationPlatform({
    jobs: database.migrations,
    origins: database.contentOrigins,
    content: database.importedContent,
    target: createMigrationTarget({
      services, assetStorage: storage, principalForActor: async () => admin,
      pageWriteEffects: async () => {}, publishAutomation: async () => {},
    }),
    env: {
      assetStorage,
      migration: {
        maxSourceBytes: 2 ** 31, maxExpandedBytes: 10 * 2 ** 30, maxItems: 100_000, retentionDays: 1,
        requestsPerSecond, allowPrivateSources: allowPrivate, secret: crypto.randomUUID(),
      },
    },
    assetStorage: storage,
    logger: { info: quiet, warn: quiet, error: quiet },
    fetcher,
    resolver,
  })

  /** Works until the job waits for a person, also when the source asked it to wait a short while. */
  const settle = async (id: string): Promise<MigrationJobDetails> => {
    for (;;) {
      while (await runner.runNext());
      const job = unwrap(await service.get(id))
      if (job.status !== 'active') return job
      const waitMs = Math.max(0, (job.retryAt ?? 0) - Date.now())
      if (waitMs > LONGEST_WAIT_MS) return job
      onWait?.(job, waitMs)
      await new Promise((resolve) => setTimeout(resolve, Math.max(1_000, waitMs)))
    }
  }

  const create = async (input: MigrationJobInput, file?: Uint8Array): Promise<Result<string, AppError>> => {
    const created = await service.create(input, admin)
    if (!created.ok) return created
    const { id, partSize } = created.value
    for (let offset = 0; file && offset < file.byteLength; offset += partSize) {
      const sent = await service.upload(id, offset, file.subarray(offset, offset + partSize))
      if (!sent.ok) return sent
    }
    return { ok: true, value: id }
  }

  // Also when the process is ended in the middle: the folder holds the files of the source.
  const close = (): void => {
    process.off('exit', close)
    db.$client.close()
    rmSync(dir, { recursive: true, force: true })
  }
  process.on('exit', close)

  return {
    service,
    admin,
    create,
    check: async (id: string): Promise<MigrationJobDetails> => {
      unwrap(await service.check(id, admin))
      return await settle(id)
    },
    prepare: async (id: string): Promise<MigrationJobDetails> => {
      unwrap(await service.prepare(id, admin))
      return await settle(id)
    },
    items: async (id: string): Promise<MigrationItemView[]> => {
      const items: MigrationItemView[] = []
      for (let offset = 0; ; offset += PAGE) {
        const found = unwrap(await service.items(id, {}, { limit: PAGE, offset }))
        items.push(...found)
        if (found.length < PAGE) return items
      }
    },
    checks: async (id: string): Promise<MigrationChecks> => {
      let report = ''
      for await (const part of unwrap(await service.report(id, 'json', 'en', { section: 'checks' })).parts) report += part
      return (JSON.parse(report) as { checks: MigrationChecks }).checks
    },
    close,
  }
}
export type ThrowawayWiki = Awaited<ReturnType<typeof createThrowawayWiki>>

/** Ids that the wiki makes up, so that two runs compare. */
const stable = (text: string): string => text.replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g, '<id>')

/** What the preview says: what would come, as what, and what would not. */
export const previewOf = async (wiki: ThrowawayWiki, id: string) => {
  const { inventory } = unwrap(await wiki.service.get(id))
  const items: Array<readonly [string, Record<string, unknown>]> = []
  for (const item of await wiki.items(id)) {
    const compared = item.kind === 'page' ? await wiki.service.compare(id, item.id) : null
    items.push([item.externalId, {
      result: item.result,
      ...(item.reason ? { reason: item.reason } : {}),
      ...(item.issues.length ? { issues: item.issues.map(({ code }) => code) } : {}),
      title: item.title,
      ...(item.path ? { path: item.path } : {}),
      ...(compared?.ok ? { content: stable(compared.value.source.content) } : {}),
    }])
  }
  const checks = await wiki.checks(id)
  return {
    source: {
      version: inventory?.sourceVersion ?? null,
      pages: inventory?.pages,
      files: inventory?.assets,
      bytes: inventory?.bytes,
      findings: (inventory?.findings ?? []).map(({ severity, code }) => `${severity} ${code}`).sort(),
    },
    items: Object.fromEntries(items.sort(([a], [b]) => a.localeCompare(b, 'en'))),
    expectations: checks.expectations.map(({ of, expected, read, present, status }) => `${of} ${expected} ${read} ${present} ${status}`),
    findings: checks.findings.map(({ severity, code, count }) => `${severity} ${code} ${count}`),
  }
}
export type Preview = Awaited<ReturnType<typeof previewOf>>

/** Runs the check and the preview against a recording. `missing` is what was asked and not recorded. */
export const replaySite = async (fixture: Pick<SiteFixture, 'adapter' | 'options' | 'exchanges'>): Promise<{ preview: Preview; missing: string[] }> => {
  const baseUrl = String(fixture.options.baseUrl)
  const { fetcher, missing } = replayFetcher(fixture.exchanges, baseUrl)
  const wiki = await createThrowawayWiki({ fetcher, resolver: async () => ['93.184.216.34'], requestsPerSecond: 1_000 })
  try {
    const id = unwrap(await wiki.create({
      adapter: fixture.adapter, options: fixture.options, secrets: { token: 'replay' }, target: { mapRestrictions: true },
    }))
    const checked = await wiki.check(id)
    if (checked.status !== 'waiting') throw new Error(`The check of the recording ended as ${checked.status} (${checked.reason})`)
    const prepared = await wiki.prepare(id)
    if (prepared.status !== 'waiting') throw new Error(`The preview of the recording ended as ${prepared.status} (${prepared.reason})`)
    return { preview: await previewOf(wiki, id), missing }
  } finally {
    wiki.close()
  }
}
