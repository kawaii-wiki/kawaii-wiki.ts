/**
 * Notion for sending: the reads of the importer, and writes. Both share one
 * pace. The token goes to `api.notion.com` only, is in no message, and is
 * nowhere but in this object.
 */
import { createRedactor } from '../migration/credentials.ts'
import { MigrationSourceError } from '../migration/errors.ts'
import { createNotionClient, type Json, jsonOf, NOTION_API, NOTION_VERSION, type NotionClient, stringOf } from '../migration/notion/client.ts'
import { createSourceHttp, sleep } from '../migration/source-http.ts'
import type { WebhookFetcher, WebhookHostnameResolver } from '../services/webhooks.ts'
import { defaultFetcher } from '../services/webhooks/shared.ts'

/** What Notion allows on every plan. https://developers.notion.com/reference/request-limits */
const REQUESTS_PER_SECOND = 3
const MAX_ATTEMPTS = 6
const MAX_WAIT_MS = 60_000
const TIMEOUT_MS = 60_000
/** Answers that say that nothing was written, so that asking again writes nothing twice. */
const NOT_TAKEN = new Set([409, 429, 529])

export type NotionFailureCode = 'unauthorized' | 'forbidden' | 'not-found' | 'invalid' | 'unavailable'

export class NotionSendError extends Error {
  constructor(readonly code: NotionFailureCode, message: string) {
    super(message)
  }
}

export interface NotionSendOptions {
  readonly token: string
  readonly fetcher?: WebhookFetcher
  readonly resolver?: WebhookHostnameResolver
  readonly requestsPerSecond?: number
  readonly sleep?: (milliseconds: number, signal: AbortSignal) => Promise<void>
  readonly signal?: AbortSignal
}

export interface NotionSendClient extends NotionClient {
  /**
   * Writes once. It is asked again only when Notion says that it did not take
   * the request: after a time-out or an error of the server it may have, and
   * what is there is read before anything is written again.
   */
  write(method: 'POST' | 'PATCH', path: string, body: unknown): Promise<Json>
}

const failureOf = (status: number): NotionFailureCode =>
  status === 401 ? 'unauthorized' : status === 403 ? 'forbidden' : status === 404 ? 'not-found' : status === 400 ? 'invalid' : 'unavailable'

export const createNotionSendClient = (options: NotionSendOptions): NotionSendClient => {
  const { token, fetcher = defaultFetcher, sleep: wait = sleep, signal = new AbortController().signal } = options
  const pauseMs = 1_000 / (options.requestsPerSecond ?? REQUESTS_PER_SECOND)
  const redact = createRedactor({ token })
  let nextRequestAt = 0

  const paced: WebhookFetcher = async (input, init, pinned) => {
    const now = Date.now()
    const startAt = Math.max(now, nextRequestAt)
    nextRequestAt = startAt + pauseMs
    if (startAt > now) await wait(startAt - now, signal)
    return await fetcher(input, init, pinned)
  }
  const reads = createNotionClient(createSourceHttp({
    // The pace is kept by `paced`, for reads and writes alike.
    requestsPerSecond: 1_000_000, allowPrivate: false, signal, fetcher: paced, resolver: options.resolver, sleep: wait,
  }), token)

  const write: NotionSendClient['write'] = async (method, path, body) => {
    for (let attempt = 1; ; attempt += 1) {
      signal.throwIfAborted()
      let response: Response
      try {
        response = await paced(`${NOTION_API}${path}`, {
          method, body: JSON.stringify(body), redirect: 'manual', signal: AbortSignal.any([signal, AbortSignal.timeout(TIMEOUT_MS)]),
          headers: { authorization: `Bearer ${token}`, 'notion-version': NOTION_VERSION, 'content-type': 'application/json', accept: 'application/json' },
        })
      } catch {
        if (signal.aborted) throw signal.reason
        throw new NotionSendError('unavailable', 'Notion could not be reached.')
      }
      const answer = jsonOf(await response.json().catch(() => null))
      if (response.status === 200) return answer
      const seconds = Number(response.headers.get('retry-after'))
      const waitMs = Number.isFinite(seconds) && seconds > 0 ? seconds * 1_000 : 500 * 2 ** attempt
      if (NOT_TAKEN.has(response.status) && attempt < MAX_ATTEMPTS && waitMs <= MAX_WAIT_MS) {
        await wait(waitMs, signal)
        continue
      }
      const detail = stringOf(answer.message).slice(0, 300)
      throw new NotionSendError(failureOf(response.status), redact(`Notion answered with status ${response.status}${detail ? `: ${detail}` : '.'}`))
    }
  }

  return { ...reads, write }
}

/** What went wrong with Notion, in words that hold no secret. */
export const sendFailure = (error: unknown): { code: NotionFailureCode | 'failed'; message: string } => {
  if (error instanceof NotionSendError) return { code: error.code, message: error.message }
  if (error instanceof MigrationSourceError) {
    const code = error.code === 'source-unauthorized' ? 'unauthorized'
      : error.code === 'source-forbidden' ? 'forbidden'
        : error.code === 'notion-not-found' ? 'not-found'
          : 'unavailable'
    return { code, message: error.message }
  }
  return { code: 'failed', message: 'Sending to Notion failed. The log of the server says more.' }
}
