/**
 * Reads the text of new attachments in the background, one file at a time. The
 * queue is in the database, so several server processes can share the work, and
 * a file that cannot be read never keeps the others waiting.
 */
import type { StructuredLogger } from '../observability/logging.ts'
import type { AssetTextReason, AssetTextRepository, DueAssetText } from '../repositories/asset-texts.ts'
import type { AssetStorage } from '../storage/assets.ts'
import { unrefTimer } from '../utils/timers.ts'
import { EXTRACTION_LIMITS, EXTRACTOR_VERSION } from './limits.ts'
import type { AttachmentExtraction, ExtractAttachment } from './sandbox.ts'
import { EXTRACTABLE_MIME_TYPES } from './types.ts'
import { wordsOf } from './words.ts'

const POLL_MS = 5_000
const STORAGE_TIMEOUT_MS = 60_000
const LEASE_MARGIN_MS = 60_000
/** Problems that may be gone at the next attempt: a busy server, storage that was away. */
const TEMPORARY: ReadonlySet<AssetTextReason> = new Set(['timeout', 'crash', 'missing-file', 'storage'])
const RETRY_AFTER_MS = [60_000, 10 * 60_000]
const MAX_ATTEMPTS = RETRY_AFTER_MS.length + 1

export interface AttachmentTextWorkerDeps {
  readonly texts: AssetTextRepository
  readonly storage: Pick<AssetStorage, 'get'>
  readonly extract: ExtractAttachment
  readonly extractionTimeoutMs: number
  readonly logger: StructuredLogger
}

const failure = (reason: AssetTextReason): AttachmentExtraction => ({ state: 'failed', reason, hash: null })

const withTimeout = async <T>(work: Promise<T>, milliseconds: number): Promise<T> => {
  const { promise, reject } = Promise.withResolvers<never>()
  const timer = setTimeout(() => reject(new Error('timed out')), milliseconds)
  try {
    return await Promise.race([work, promise])
  } finally {
    clearTimeout(timer)
  }
}

const loadFile = async (storage: AttachmentTextWorkerDeps['storage'], storageName: string): Promise<Blob | null> => {
  const object = await storage.get(storageName)
  if (!object) return null
  return object.body instanceof Blob ? object.body : await new Response(object.body).blob()
}

const readText = async (deps: AttachmentTextWorkerDeps, entry: DueAssetText, stop: AbortSignal): Promise<AttachmentExtraction> => {
  if (entry.size > EXTRACTION_LIMITS.fileBytes) return { state: 'too-large', reason: 'file-size', hash: null }
  // Every earlier attempt ended together with its server process, so this file may be the cause.
  if (entry.attempts >= MAX_ATTEMPTS) return failure('crash')
  let file: Blob | null
  try {
    file = await withTimeout(loadFile(deps.storage, entry.storageName), STORAGE_TIMEOUT_MS)
  } catch {
    return failure('storage')
  }
  if (!file) return failure('missing-file')
  return await deps.extract(file, entry.mime, stop).catch(() => failure('crash'))
}

const workOn = async (deps: AttachmentTextWorkerDeps, entry: DueAssetText, claimId: string, stop: AbortSignal): Promise<void> => {
  const started = performance.now()
  const extraction = await readText(deps, entry, stop)
  // The claim runs out by itself, and another process or the next start continues.
  if (stop.aborted) return

  const retryAfter = extraction.reason && TEMPORARY.has(extraction.reason) ? RETRY_AFTER_MS[entry.attempts] : undefined
  if (retryAfter !== undefined) {
    await deps.texts.postpone(entry.assetId, claimId, extraction.reason!, Date.now() + retryAfter)
  } else {
    const text = extraction.state === 'done' ? extraction.text : ''
    await deps.texts.finish(entry.assetId, claimId, {
      state: extraction.state,
      reason: extraction.reason,
      hash: extraction.hash,
      extractor: EXTRACTOR_VERSION,
      text,
      words: wordsOf(text),
      truncated: extraction.state === 'done' && extraction.truncated,
      finishedAt: Date.now(),
    })
  }
  deps.logger[extraction.state === 'failed' ? 'warn' : 'info']({
    type: 'attachment.text',
    assetId: entry.assetId,
    state: retryAfter === undefined ? extraction.state : 'pending',
    reason: extraction.reason,
    attempt: entry.attempts + 1,
    durationMs: Math.round(performance.now() - started),
  })
}

/** Work on one file. Returns false when there is nothing to do. */
export const processNextAttachment = async (deps: AttachmentTextWorkerDeps, stop: AbortSignal): Promise<boolean> => {
  await deps.texts.enqueueMissing(EXTRACTABLE_MIME_TYPES, EXTRACTOR_VERSION, Date.now())
  for (const entry of await deps.texts.listDue(Date.now(), 10)) {
    const claimId = crypto.randomUUID()
    const now = Date.now()
    const leaseUntil = now + STORAGE_TIMEOUT_MS + deps.extractionTimeoutMs + LEASE_MARGIN_MS
    if (!await deps.texts.claim(entry.assetId, claimId, now, leaseUntil)) continue
    await workOn(deps, entry, claimId, stop)
    return true
  }
  return false
}

/** Messages of the database layer contain the whole statement, and with it the text of the file. Its cause does not. */
const errorMessage = (error: unknown): string => {
  const cause = error instanceof Error && error.cause instanceof Error ? error.cause : error
  return (cause instanceof Error ? cause.message : String(cause)).slice(0, 200)
}

export interface AttachmentTextWorker {
  stop(): void
}

export const startAttachmentTextWorker = (deps: AttachmentTextWorkerDeps, pollMs: number = POLL_MS): AttachmentTextWorker => {
  const stopping = new AbortController()
  let running = false
  const run = async (): Promise<void> => {
    if (running) return
    running = true
    try {
      while (!stopping.signal.aborted && await processNextAttachment(deps, stopping.signal));
    } catch (error) {
      if (!stopping.signal.aborted) deps.logger.warn({ type: 'attachment.text', state: 'error', error: errorMessage(error) })
    } finally {
      running = false
    }
  }
  const timer = setInterval(() => void run(), pollMs)
  unrefTimer(timer)
  void run()
  return {
    stop() {
      clearInterval(timer)
      stopping.abort()
    },
  }
}
