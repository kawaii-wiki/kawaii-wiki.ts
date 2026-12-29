import { afterEach, describe, expect, test } from 'bun:test'
import type { Principal } from '@kawaii-wiki/core'
import { createDb, type DB } from '../db/client.ts'
import { createSqliteAssetTextRepository } from '../db/repositories/asset-texts.ts'
import { createServices } from '../db/services.ts'
import type { LogEvent, StructuredLogger } from '../observability/logging.ts'
import type { AssetTextRepository } from '../repositories/asset-texts.ts'
import type { Services } from '../services/index.ts'
import { EXTRACTION_LIMITS } from './limits.ts'
import type { AttachmentExtraction, ExtractAttachment } from './sandbox.ts'
import { DOCX_MIME, PDF_MIME } from './types.ts'
import { processNextAttachment, startAttachmentTextWorker, type AttachmentTextWorkerDeps } from './worker.ts'

const admin: Principal = { id: 'admin', role: 'admin' }
const never = new AbortController().signal
const databases: DB[] = []
afterEach(() => { for (const db of databases.splice(0)) db.$client.close() })

const done = (text: string): AttachmentExtraction => ({ state: 'done', reason: null, text, truncated: false, hash: 'a'.repeat(64) })
const failed = (reason: 'timeout' | 'crash'): AttachmentExtraction => ({ state: 'failed', reason, hash: null })

interface Setup {
  readonly db: DB
  readonly services: Services
  readonly texts: AssetTextRepository
  readonly events: LogEvent[]
  readonly deps: AttachmentTextWorkerDeps
  readonly add: (id: string, more?: { mime?: string; size?: number }) => Promise<void>
  readonly stateOf: (id: string) => Promise<unknown>
}

/** Every file has its own storage name as content, so an extraction can tell them apart. */
const setup = (extract: (name: string) => AttachmentExtraction | Promise<AttachmentExtraction>, more: Partial<AttachmentTextWorkerDeps> = {}): Setup => {
  const db = createDb(':memory:')
  databases.push(db)
  const services = createServices(db)
  const texts = createSqliteAssetTextRepository(db)
  const events: LogEvent[] = []
  const log = (event: LogEvent): void => { events.push(event) }
  const logger: StructuredLogger = { info: log, warn: log, error: log }
  return {
    db, services, texts, events,
    deps: {
      texts,
      logger,
      extractionTimeoutMs: 1_000,
      storage: { get: async (name) => name.startsWith('missing') ? null : { body: name, headers: new Headers() } },
      extract: async (file) => extract(await file.text()),
      ...more,
    },
    async add(id, { mime = PDF_MIME, size = 10 } = {}) {
      const asset = await services.assets.record({ id, filename: id, storageName: id, mime, size, authorId: null }, admin)
      if (!asset.ok) throw new Error(asset.error.message)
    },
    async stateOf(id) {
      const { state, reason, attempts } = (await texts.list(undefined, 100, 0)).find(({ assetId }) => assetId === id) ?? {}
      return { state, reason, attempts }
    },
  }
}
const drain = async (deps: AttachmentTextWorkerDeps): Promise<number> => {
  let count = 0
  while (await processNextAttachment(deps, never)) count += 1
  return count
}
/** Let the waiting time until the next attempt pass. */
const skipWait = (db: DB): void => { db.$client.prepare('UPDATE asset_texts SET next_attempt_at = 0').run() }

describe('attachment text worker', () => {
  test('files that cannot be read do not keep the others waiting', async () => {
    const results: Record<string, AttachmentExtraction> = {
      'a-corrupt': { state: 'corrupt', reason: 'damaged', hash: 'b'.repeat(64) },
      'b-encrypted': { state: 'encrypted', reason: null, hash: 'c'.repeat(64) },
      'c-hanging': failed('timeout'),
      'e-good': done('good text'),
    }
    const { deps, add, stateOf, events } = setup((name) => {
      if (name === 'd-throwing') throw new Error('spawn failed')
      return results[name]!
    })
    for (const id of ['a-corrupt', 'b-encrypted', 'c-hanging', 'd-throwing', 'e-good']) await add(id)
    await add('f-image', { mime: 'image/png' })

    expect(await drain(deps)).toBe(5)
    expect(await stateOf('a-corrupt')).toEqual({ state: 'corrupt', reason: 'damaged', attempts: 1 })
    expect(await stateOf('b-encrypted')).toEqual({ state: 'encrypted', reason: null, attempts: 1 })
    expect(await stateOf('c-hanging')).toEqual({ state: 'pending', reason: 'timeout', attempts: 1 })
    expect(await stateOf('d-throwing')).toEqual({ state: 'pending', reason: 'crash', attempts: 1 })
    expect(await stateOf('e-good')).toEqual({ state: 'done', reason: null, attempts: 1 })
    expect(await stateOf('f-image')).toEqual({ state: undefined, reason: undefined, attempts: undefined })
    // Logs name the file by its id and never contain its text.
    expect(events).toHaveLength(5)
    expect(events.at(-1)).toEqual({ type: 'attachment.text', assetId: 'e-good', state: 'done', reason: null, attempt: 1, durationMs: expect.any(Number) })
  })

  test('temporary problems are tried again three times, others are not', async () => {
    let calls = 0
    const { db, deps, add, stateOf } = setup(() => {
      calls += 1
      return failed('timeout')
    })
    await add('slow')
    await add('missing')
    for (const attempts of [1, 2]) {
      expect(await drain(deps)).toBe(2)
      expect(await stateOf('slow')).toEqual({ state: 'pending', reason: 'timeout', attempts })
      expect(await stateOf('missing')).toEqual({ state: 'pending', reason: 'missing-file', attempts })
      expect(await drain(deps)).toBe(0)
      skipWait(db)
    }
    expect(await drain(deps)).toBe(2)
    expect(await stateOf('slow')).toEqual({ state: 'failed', reason: 'timeout', attempts: 3 })
    expect(await stateOf('missing')).toEqual({ state: 'failed', reason: 'missing-file', attempts: 3 })
    skipWait(db)
    expect(await drain(deps)).toBe(0)
    expect(calls).toBe(3)
  })

  test('storage that fails or never answers is a temporary problem', async () => {
    const { deps, add, stateOf } = setup(() => done('x'), { storage: { get: async () => { throw new Error('storage is away') } } })
    await add('file')
    expect(await drain(deps)).toBe(1)
    expect(await stateOf('file')).toEqual({ state: 'pending', reason: 'storage', attempts: 1 })
  })

  test('a file that is too large is not even loaded', async () => {
    const { deps, add, stateOf } = setup(() => done('x'), { storage: { get: () => { throw new Error('must not be called') } } })
    await add('huge', { size: EXTRACTION_LIMITS.fileBytes + 1 })
    expect(await drain(deps)).toBe(1)
    expect(await stateOf('huge')).toEqual({ state: 'too-large', reason: 'file-size', attempts: 1 })
  })

  test('a file that ends the server each time is given up', async () => {
    const { db, texts, deps, add, stateOf } = setup(() => done('never reached'))
    await add('fatal')
    await texts.enqueueMissing([PDF_MIME], 1, 0)
    for (const attempt of ['1', '2', '3']) {
      expect(await texts.claim('fatal', attempt, Date.now(), 0)).toBe(true)
      skipWait(db)
    }
    expect(await drain(deps)).toBe(1)
    expect(await stateOf('fatal')).toEqual({ state: 'failed', reason: 'crash', attempts: 4 })
  })

  test('several servers read every file once', async () => {
    const seen: string[] = []
    const { deps, add, texts } = setup(async (name) => {
      seen.push(name)
      await Bun.sleep(1)
      return done(name)
    })
    const ids = Array.from({ length: 12 }, (_, index) => `file-${index}`)
    for (const id of ids) await add(id, { mime: DOCX_MIME })
    await Promise.all([drain(deps), drain(deps), drain(deps)])
    expect(seen.sort()).toEqual(ids.sort())
    expect(await texts.countByState()).toEqual({ done: 12 })
  })

  test('works in the background until it is stopped, and leaves unfinished work to others', async () => {
    const started = Promise.withResolvers<void>()
    const extract: ExtractAttachment = async (_file, _mime, signal) => {
      started.resolve()
      await new Promise<void>((resolve) => signal?.addEventListener('abort', () => resolve(), { once: true }))
      return failed('crash')
    }
    const { db, deps, add, stateOf } = setup(() => done('text'))
    await add('first')
    const stopped = startAttachmentTextWorker({ ...deps, extract }, 5)
    await started.promise
    stopped.stop()
    await Bun.sleep(20)
    expect(await stateOf('first')).toEqual({ state: 'pending', reason: null, attempts: 1 })
    expect(await drain(deps)).toBe(0)

    skipWait(db)
    const worker = startAttachmentTextWorker(deps, 5)
    await Bun.sleep(50)
    await add('second')
    for (let wait = 0; wait < 100 && (await deps.texts.countByState()).done !== 2; wait += 1) await Bun.sleep(20)
    worker.stop()
    expect(await deps.texts.countByState()).toEqual({ done: 2 })
  })

  test('database errors are logged without the text of the file', async () => {
    const { deps, add, events } = setup(() => done('confidential'))
    await add('file')
    const query = new Error('Failed query: update … params: confidential', { cause: new Error('disk full') })
    const texts: AssetTextRepository = { ...deps.texts, finish: async () => { throw query } }
    const worker = startAttachmentTextWorker({ ...deps, texts }, 10_000)
    for (let wait = 0; wait < 100 && !events.length; wait += 1) await Bun.sleep(5)
    worker.stop()
    expect(events).toEqual([{ type: 'attachment.text', state: 'error', error: 'disk full' }])
  })
})
