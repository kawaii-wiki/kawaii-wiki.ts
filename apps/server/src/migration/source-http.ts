/**
 * The only way in which an adapter talks to another system: it reads and never
 * writes, waits between requests, repeats what failed for a passing reason, and
 * does not reach into the network of this server. Some APIs ask for reads with
 * POST; `query` is for those alone.
 */
import type { WebhookFetcher, WebhookHostnameResolver } from '../services/webhooks.ts'
import { defaultFetcher, defaultResolver, hostnameForValidation, isPrivateOrReservedAddress } from '../services/webhooks/shared.ts'
import { MigrationSourceError } from './errors.ts'

const MAX_REDIRECTS = 5
const MAX_ATTEMPTS = 4
const TIMEOUT_MS = 60_000
/** Longer waits give the job back, so that it does not hold a server process. */
const MAX_WAIT_MS = 30_000
const DEFAULT_MAX_BYTES = 32 * 1024 * 1024
/** 529 is what Notion answers when it is overloaded. */
const BUSY = new Set([408, 425, 429, 500, 502, 503, 504, 529])

export interface MigrationRequest {
  readonly headers?: Readonly<Record<string, string>>
  /** The largest answer to accept. */
  readonly maxBytes?: number
}

export interface MigrationResponse {
  readonly status: number
  readonly headers: Headers
  readonly bytes: Uint8Array
  text(): string
  /** Throws `MigrationSourceError` when the answer is not JSON. */
  json(): unknown
}

export interface MigrationHttp {
  /**
   * Answers with any status except those that mean "try again later"; those are
   * repeated here, and end as a `MigrationSourceError` that lets the job wait.
   * Headers are not sent on to another host after a redirect.
   */
  get(url: string, request?: MigrationRequest): Promise<MigrationResponse>
  /**
   * A read that the API of the source wants as a POST with a JSON body, such as a
   * search. It is not redirected, and is repeated like a GET.
   */
  query(url: string, body: unknown, request?: MigrationRequest): Promise<MigrationResponse>
}

export interface SourceHttpOptions {
  readonly requestsPerSecond: number
  readonly allowPrivate: boolean
  readonly signal: AbortSignal
  readonly fetcher?: WebhookFetcher
  readonly resolver?: WebhookHostnameResolver
  readonly sleep?: (milliseconds: number, signal: AbortSignal) => Promise<void>
}

export const sleep = (milliseconds: number, signal: AbortSignal): Promise<void> =>
  new Promise((resolve, reject) => {
    signal.throwIfAborted()
    const abort = () => { clearTimeout(timer); reject(signal.reason) }
    const timer = setTimeout(() => { signal.removeEventListener('abort', abort); resolve() }, milliseconds)
    signal.addEventListener('abort', abort, { once: true })
  })

const parseAddress = (value: string): URL => {
  const url = URL.canParse(value) ? new URL(value) : null
  if (!url || (url.protocol !== 'https:' && url.protocol !== 'http:')) {
    throw new MigrationSourceError('source-address', 'The address of the source must start with http:// or https://.')
  }
  if (url.username || url.password) {
    throw new MigrationSourceError('source-address', 'The address of the source must not contain a user name or a password.')
  }
  return url
}

const retryAfterMs = (response: Response, attempt: number): number => {
  const value = response.headers.get('retry-after')
  const seconds = Number(value)
  const wait = value === null ? NaN : Number.isFinite(seconds) ? seconds * 1_000 : Date.parse(value) - Date.now()
  return Number.isFinite(wait) ? Math.max(0, wait) : 1_000 * 2 ** attempt
}

const readLimited = async (response: Response, maxBytes: number): Promise<Uint8Array> => {
  const pieces: Uint8Array[] = []
  let size = 0
  for await (const piece of response.body ?? []) {
    size += piece.byteLength
    if (size > maxBytes) throw new MigrationSourceError('too-large', 'The answer of the source is too large.')
    pieces.push(piece)
  }
  return Buffer.concat(pieces)
}

export const createSourceHttp = (options: SourceHttpOptions): MigrationHttp => {
  const { signal, fetcher = defaultFetcher, resolver = defaultResolver, sleep: wait = sleep } = options
  const pauseMs = 1_000 / options.requestsPerSecond
  let nextRequestAt = 0

  const takeTurn = async (): Promise<void> => {
    const now = Date.now()
    const startAt = Math.max(now, nextRequestAt)
    nextRequestAt = startAt + pauseMs
    if (startAt > now) await wait(startAt - now, signal)
  }

  const publicAddress = async (url: URL): Promise<string | undefined> => {
    if (options.allowPrivate) return undefined
    const addresses = await resolver(hostnameForValidation(url))
    if (!addresses.length || addresses.some(isPrivateOrReservedAddress)) {
      throw new MigrationSourceError(
        'source-private',
        'The address of the source belongs to a private network. An operator can allow this with KAWAII_WIKI_MIGRATION_ALLOW_PRIVATE.',
      )
    }
    return addresses[0]
  }

  const send = async (start: URL, headers: Readonly<Record<string, string>>, body?: string): Promise<Response> => {
    let url = start
    for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
      await takeTurn()
      const response = await fetcher(url.href, {
        ...(body === undefined ? { method: 'GET' } : { method: 'POST', body }),
        redirect: 'manual',
        headers: url.origin === start.origin ? { ...headers } : {},
        signal: AbortSignal.any([signal, AbortSignal.timeout(TIMEOUT_MS)]),
      }, { address: await publicAddress(url) })
      const location = response.status >= 300 && response.status < 400 ? response.headers.get('location') : null
      if (!location) return response
      await response.body?.cancel().catch(() => undefined)
      // A body is not sent on to wherever an answer points.
      if (body !== undefined) break
      url = parseAddress(new URL(location, url).href)
    }
    throw new MigrationSourceError('source-redirects', 'The source redirects too often.')
  }

  /** The answer, or how long to wait before asking again. */
  const attempt = async (url: URL, { headers = {}, maxBytes = DEFAULT_MAX_BYTES }: MigrationRequest, count: number, body?: string) => {
    try {
      const response = await send(url, headers, body)
      if (BUSY.has(response.status)) {
        await response.body?.cancel().catch(() => undefined)
        return { waitMs: retryAfterMs(response, count), message: `The source answered with status ${response.status}.` }
      }
      return { response, bytes: await readLimited(response, maxBytes) }
    } catch (error) {
      if (signal.aborted) throw signal.reason
      if (error instanceof MigrationSourceError) throw error
      return { waitMs: 1_000 * 2 ** count, message: 'The source cannot be reached.' }
    }
  }

  const request = async (address: string, sent: MigrationRequest, body?: string): Promise<MigrationResponse> => {
    const url = parseAddress(address)
    for (let count = 1; ; count += 1) {
      signal.throwIfAborted()
      const result = await attempt(url, sent, count, body)
      if (result.response) {
        const { response, bytes } = result
        const text = () => new TextDecoder().decode(bytes)
        return {
          status: response.status,
          headers: response.headers,
          bytes,
          text,
          json() {
            try {
              return JSON.parse(text()) as unknown
            } catch {
              throw new MigrationSourceError('source-answer', 'The answer of the source is not valid JSON.')
            }
          },
        }
      }
      if (count === MAX_ATTEMPTS || result.waitMs > MAX_WAIT_MS) {
        throw new MigrationSourceError('source-busy', result.message, { retryable: true, retryAfterMs: result.waitMs })
      }
      await wait(result.waitMs, signal)
    }
  }

  return {
    get: (address, sent = {}) => request(address, sent),
    query: (address, body, sent = {}) =>
      request(address, { ...sent, headers: { ...sent.headers, 'content-type': 'application/json' } }, JSON.stringify(body)),
  }
}
