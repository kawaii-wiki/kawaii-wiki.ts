/**
 * What every adapter must do. Call `checkMigrationAdapter` from the test of an
 * adapter with a small source; it returns what was read, for the checks that
 * are about the adapter alone.
 */
import { expect } from 'bun:test'
import type { WebhookFetcher } from '../services/webhooks.ts'
import type { MigrationAdapter, MigrationBatch, MigrationInventory, MigrationItem, MigrationLimits } from './adapter.ts'
import { openArchive } from './archive.ts'
import type { MigrationSecrets } from './credentials.ts'
import { referencesIn } from './references.ts'
import { runScript } from './source.ts'
import { createSourceHttp } from './source-http.ts'

export interface AdapterCase {
  readonly adapter: MigrationAdapter
  /** Values for its fields, without the secrets. */
  readonly options?: Readonly<Record<string, string | boolean>>
  /** The source of an archive adapter. */
  readonly archive?: Uint8Array
  /** The source of a connection adapter: answers its requests. */
  readonly fetcher?: WebhookFetcher
  readonly secrets?: MigrationSecrets
  readonly limits?: Partial<MigrationLimits>
}

export interface AdapterReading {
  readonly inventory: MigrationInventory
  readonly items: readonly MigrationItem[]
  /** Content of the files by external id. */
  readonly files: ReadonlyMap<string, Uint8Array>
}

const LIMITS: MigrationLimits = { items: 10_000, pageBytes: 5 * 1024 * 1024, assetBytes: 25 * 1024 * 1024 }
const MAX_BATCH = 200

const open = async ({ adapter, options = {}, archive, fetcher, secrets = {}, limits }: AdapterCase, signal: AbortSignal) => {
  const parsed = adapter.parseOptions(options)
  if (!parsed.ok) throw new Error(parsed.error.message)
  const base = {
    options: parsed.value, limits: { ...LIMITS, ...limits }, signal, isolated: runScript(signal),
  }
  if (adapter.input === 'archive') {
    const bytes = archive ?? new Uint8Array()
    const source = { size: bytes.byteLength, read: async (offset: number, length: number) => bytes.subarray(offset, offset + length) }
    const context = { ...base, archive: await openArchive(source, { files: 10_000, expandedBytes: 2 ** 30, expansionRatio: 1_000 }) }
    // Closed after each use, as the platform does it.
    return {
      preflight: async () => {
        try {
          return await adapter.preflight(context)
        } finally {
          await context.archive.close()
        }
      },
      read: async function* (cursor: string | null) {
        try {
          yield* adapter.read(context, cursor)
        } finally {
          await context.archive.close()
        }
      },
    }
  }
  const http = createSourceHttp({ requestsPerSecond: 1_000, allowPrivate: false, signal, fetcher, resolver: async () => ['93.184.216.34'], sleep: async () => {} })
  const context = { ...base, http, secrets }
  return { preflight: () => adapter.preflight(context), read: (cursor: string | null) => adapter.read(context, cursor) }
}

type Batch = MigrationBatch & { readonly files: ReadonlyMap<string, Uint8Array> }

/** Files are loaded right after their batch, as the platform does it. */
const readBatches = async (source: AdapterCase, cursor: string | null): Promise<Batch[]> => {
  const batches: Batch[] = []
  for await (const batch of (await open(source, new AbortController().signal)).read(cursor)) {
    const files = new Map<string, Uint8Array>()
    for (const item of batch.items) {
      if (item.kind === 'asset') files.set(item.externalId, Uint8Array.from(await item.load(LIMITS.assetBytes)))
    }
    batches.push({ ...batch, files })
  }
  return batches
}

const itemsOf = (batches: readonly Batch[]): MigrationItem[] => batches.flatMap(({ items }) => items)
/** The order of the keys tells whether two readings are the same, functions aside. */
const textOf = (batches: readonly Batch[]): string =>
  JSON.stringify(batches.map(({ items, cursor, files }) => ({ items, cursor, files: [...files].map(([id, bytes]) => [id, Buffer.from(bytes).toString('base64')]) })))

const checkDescription = ({ id, version, fields, capabilities }: MigrationAdapter): void => {
  expect(id).toMatch(/^[a-z][a-z0-9-]{0,99}$/)
  expect(Number.isInteger(version) && version > 0).toBe(true)
  for (const names of [fields.map(({ name }) => name), capabilities.map(({ feature }) => feature)]) expect(new Set(names).size).toBe(names.length)
  for (const { kind, choices } of fields) expect((choices?.length ?? 0) > 0).toBe(kind === 'choice')
}

const checkItems = (items: readonly MigrationItem[], { pages, assets, unsupported, bases = 0 }: MigrationInventory): void => {
  const ids = items.map(({ externalId }) => externalId)
  expect(new Set(ids).size).toBe(ids.length)
  for (const id of ids) expect(id.length > 0 && id.length <= 2_000 && !id.includes('\u0000')).toBe(true)
  const count = (kind: 'page' | 'asset') => items.filter((item) => item.kind === kind || (item.kind === 'unreadable' && item.of === kind)).length
  // The preflight promises what the job then brings.
  expect({
    pages: count('page'), assets: count('asset'), unsupported: items.filter(({ kind }) => kind === 'unsupported').length,
    bases: items.filter(({ kind }) => kind === 'base').length,
  }).toEqual({ pages, assets, unsupported, bases })
  for (const item of items) {
    if (item.kind !== 'page') continue
    for (const { fallback } of referencesIn(`${item.content}\n${item.coverUrl ?? ''}`)) expect(fallback).toMatch(/^(?!.*kwref:).+$/)
  }
}

const checkSecrets = (secrets: MigrationSecrets, text: string): void => {
  for (const secret of Object.values(secrets)) {
    for (const form of [secret, encodeURIComponent(secret), Buffer.from(secret).toString('base64')]) expect(text).not.toContain(form)
  }
}

export const checkMigrationAdapter = async (source: AdapterCase): Promise<AdapterReading> => {
  checkDescription(source.adapter)
  const inventory = await (await open(source, new AbortController().signal)).preflight()
  expect(await (await open(source, new AbortController().signal)).preflight()).toEqual(inventory)

  const batches = await readBatches(source, null)
  expect(textOf(await readBatches(source, null))).toBe(textOf(batches))
  for (const [index, { items, cursor }] of batches.entries()) {
    expect(items.length).toBeLessThanOrEqual(MAX_BATCH)
    // Another process goes on from here and gets the rest, no more and no less.
    expect(textOf(await readBatches(source, cursor))).toBe(textOf(batches.slice(index + 1)))
  }

  const items = itemsOf(batches)
  checkItems(items, inventory)
  checkSecrets(source.secrets ?? {}, textOf(batches) + JSON.stringify(inventory))

  const aborted = AbortSignal.abort(new Error('cancelled'))
  if (items.length) {
    const reading = open(source, aborted).then(async (opened) => { for await (const _batch of opened.read(null)); })
    await expect(reading).rejects.toThrow('cancelled')
  }
  return { inventory, items, files: new Map(batches.flatMap(({ files }) => [...files])) }
}
