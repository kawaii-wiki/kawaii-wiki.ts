/** Opens the source of a job for its adapter. */
import type { MigrationJobRecord } from '../repositories/migrations.ts'
import type { WebhookFetcher, WebhookHostnameResolver } from '../services/webhooks.ts'
import { runIsolated, scriptCommand } from '../utils/isolated-process.ts'
import type { MigrationAdapter, MigrationBatch, MigrationInventory, MigrationLimits } from './adapter.ts'
import { openArchive, type ArchiveLimits } from './archive.ts'
import type { MigrationSecrets } from './credentials.ts'
import { MigrationSourceError } from './errors.ts'
import type { MigrationFiles, SourceParts } from './files.ts'
import { createSourceHttp, type SourceHttpOptions } from './source-http.ts'
import { parseJson, type JobOptions } from './staged.ts'

const ISOLATED_LIMITS = { timeoutMs: 60_000, memoryBytes: 1024 * 1024 * 1024, outputBytes: 256 * 1024 * 1024 }

export interface OpenedSource {
  readonly secrets: MigrationSecrets
  preflight(): Promise<MigrationInventory>
  read(cursor: string | null): AsyncIterable<MigrationBatch>
}

export interface SourceDeps {
  readonly files: MigrationFiles
  readonly archiveLimits: ArchiveLimits
  readonly http: Pick<SourceHttpOptions, 'requestsPerSecond' | 'allowPrivate'>
  readonly fetcher?: WebhookFetcher
  readonly resolver?: WebhookHostnameResolver
}

export const sourcePartsOf = (job: Pick<MigrationJobRecord, 'sourceKey' | 'sourceSize' | 'sourceParts'>): SourceParts =>
  ({ key: job.sourceKey, size: job.sourceSize, hashes: parseJson<string[]>(job.sourceParts) })

export const runScript = (signal: AbortSignal) =>
  async (script: string, input: Uint8Array, args: readonly string[] = []): Promise<string> => {
    const { output, stopped } = await runIsolated([...scriptCommand(script), ...args], new Blob([Uint8Array.from(input)]), ISOLATED_LIMITS, signal)
    signal.throwIfAborted()
    if (stopped) throw new MigrationSourceError(`parser-${stopped}`, 'Reading a file took too much time or memory, so it was stopped.')
    return output
  }

export const openSource = async (
  deps: SourceDeps,
  adapter: MigrationAdapter,
  job: MigrationJobRecord,
  secrets: MigrationSecrets,
  limits: MigrationLimits,
  signal: AbortSignal,
): Promise<OpenedSource> => {
  const options = adapter.parseOptions(parseJson<JobOptions>(job.options).source)
  if (!options.ok) throw new MigrationSourceError('options', options.error.message)
  const base = { options: options.value, limits, signal, isolated: runScript(signal) }

  if (adapter.input === 'archive') {
    const archive = await openArchive(deps.files.openSource(sourcePartsOf(job)), deps.archiveLimits)
    const context = { ...base, archive }
    return {
      secrets,
      async preflight() {
        try {
          const inventory = await adapter.preflight(context)
          return { ...inventory, findings: [...archive.findings, ...inventory.findings] }
        } finally {
          await archive.close()
        }
      },
      async *read(cursor) {
        try {
          yield* adapter.read(context, cursor)
        } finally {
          await archive.close()
        }
      },
    }
  }
  const requestsPerSecond = Math.min(deps.http.requestsPerSecond, adapter.requestsPerSecond ?? Number.POSITIVE_INFINITY)
  const http = createSourceHttp({ ...deps.http, requestsPerSecond, signal, fetcher: deps.fetcher, resolver: deps.resolver })
  const context = { ...base, secrets, http }
  return { secrets, preflight: () => adapter.preflight(context), read: (cursor) => adapter.read(context, cursor) }
}
