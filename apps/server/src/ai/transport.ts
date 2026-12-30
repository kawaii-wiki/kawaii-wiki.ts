/**
 * The only way AI requests leave the server.
 *
 * The provider's address is resolved, judged and then connected to as resolved,
 * so what was judged local is what receives the text. Redirects are not
 * followed, proxies from the environment are not used, and nothing of a request
 * or a response body ever ends up in an error.
 */
import { isIP } from 'node:net'
import { request as httpRequest } from 'node:http'
import { request as httpsRequest } from 'node:https'
import type { AiLocality } from '@kawaii-wiki/core'
import { defaultResolver, isPrivateOrReservedAddress } from '../services/webhooks/shared.ts'
import type { WebhookHostnameResolver } from '../services/webhooks.ts'

export type AiErrorCode =
  | 'timeout'
  | 'cancelled'
  | 'unreachable'
  | 'status'
  | 'redirect'
  | 'too_large'
  | 'invalid_response'
  | 'refused_address'
  | 'not_local'
  | 'blocked'

/** A failed provider request. Its message holds a code and a status, nothing the provider sent. */
export class AiError extends Error {
  constructor(readonly code: AiErrorCode, readonly status?: number) {
    super(status ? `AI provider request failed: ${code} ${status}` : `AI provider request failed: ${code}`)
    this.name = 'AiError'
  }

  /** What the person who asked is told. */
  get publicMessage(): string {
    if (this.code === 'timeout') return 'The AI provider took too long to answer'
    if (this.code === 'blocked') return 'The AI provider refused this request'
    if (this.code === 'status' && this.status === 429) return 'The AI provider is limiting requests; try again later'
    if (this.code === 'not_local') return 'The AI provider is not on this network, and only local providers are allowed'
    return 'The AI provider could not be reached or gave no usable answer'
  }
}

export interface AiTarget {
  readonly url: URL
  readonly address: string
  readonly locality: AiLocality
}

export interface AiTransportOptions {
  readonly localOnly: boolean
  readonly resolver?: WebhookHostnameResolver
  readonly maxResponseBytes?: number
  /** Waits between attempts when the provider asks to be asked again. */
  readonly retryDelaysMs?: readonly number[]
}

export interface AiPost {
  readonly headers: Readonly<Record<string, string>>
  readonly body: unknown
  /** Ends the request and every retry of it. */
  readonly signal: AbortSignal
}

export interface AiTransport {
  locate(baseUrl: string): Promise<AiTarget>
  post(target: AiTarget, path: string, request: AiPost): Promise<unknown>
}

const MAX_RESPONSE_BYTES = 16 * 1024 * 1024
const RETRY_DELAYS_MS = [500, 2_000] as const
const MAX_RETRY_AFTER_MS = 5_000

/** Loopback and the address ranges of private networks. */
const isLocalAddress = (address: string): boolean => {
  if (address === '::1') return true
  if (isIP(address) === 4) {
    const [a, b] = address.split('.').map(Number) as [number, number]
    return a === 10 || a === 127 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127)
  }
  return /^f[cd][0-9a-f]{2}:/i.test(address)
}

/** The reason an address is connected to at all: it is on this network, or it is an ordinary public one. */
const localityOf = (address: string): AiLocality => {
  if (isLocalAddress(address)) return 'local'
  // Link-local (where clouds keep their credentials), unspecified, multicast and other reserved ranges.
  if (isPrivateOrReservedAddress(address)) throw new AiError('refused_address')
  return 'cloud'
}

const abortError = (signal: AbortSignal): AiError =>
  new AiError((signal.reason as { name?: string } | undefined)?.name === 'TimeoutError' ? 'timeout' : 'cancelled')

interface RawResponse {
  readonly status: number
  readonly retryAfter: number | null
  readonly body: string
}

const send = (target: AiTarget, path: string, { headers, body, signal }: AiPost, maxBytes: number): Promise<RawResponse> =>
  new Promise((resolve, reject) => {
    if (signal.aborted) return reject(abortError(signal))
    const url = new URL(`${target.url.toString().replace(/\/+$/, '')}${path}`)
    const payload = Buffer.from(JSON.stringify(body))
    const hostname = url.hostname.replace(/^\[|\]$/g, '')
    const request = (url.protocol === 'https:' ? httpsRequest : httpRequest)(url, {
      method: 'POST',
      headers: { ...headers, 'content-type': 'application/json', accept: 'application/json', 'content-length': String(payload.length) },
      signal,
      // A kept-alive connection may lead somewhere that was not just judged.
      agent: false,
      ...(isIP(hostname) ? {} : { servername: hostname }),
      lookup: (_hostname, options, callback) => {
        const family = isIP(target.address)
        if (options.all) callback(null, [{ address: target.address, family }])
        else callback(null, target.address, family)
      },
    }, (response) => {
      const chunks: Buffer[] = []
      let size = 0
      response.on('data', (chunk: Buffer) => {
        size += chunk.length
        if (size > maxBytes) {
          reject(new AiError('too_large'))
          request.destroy()
          return
        }
        chunks.push(chunk)
      })
      response.on('end', () => {
        const seconds = Number(response.headers['retry-after'])
        resolve({
          status: response.statusCode ?? 0,
          retryAfter: Number.isFinite(seconds) && seconds >= 0 ? seconds * 1000 : null,
          body: Buffer.concat(chunks).toString('utf8'),
        })
      })
      response.on('error', () => reject(signal.aborted ? abortError(signal) : new AiError('unreachable')))
      response.on('aborted', () => reject(signal.aborted ? abortError(signal) : new AiError('unreachable')))
    })
    signal.addEventListener('abort', () => {
      reject(abortError(signal))
      request.destroy()
    }, { once: true })
    request.on('error', (error: NodeJS.ErrnoException) => {
      if (signal.aborted) return reject(abortError(signal))
      // Only a refused connection is certain not to have been worked on, and may be tried again.
      reject(new AiError('unreachable', error.code === 'ECONNREFUSED' ? 503 : undefined))
    })
    request.end(payload)
  })

const wait = (ms: number, signal: AbortSignal): Promise<void> =>
  new Promise((resolve, reject) => {
    const timer = setTimeout(resolve, ms)
    signal.addEventListener('abort', () => {
      clearTimeout(timer)
      reject(abortError(signal))
    }, { once: true })
  })

export const createAiTransport = ({
  localOnly,
  resolver = defaultResolver,
  maxResponseBytes = MAX_RESPONSE_BYTES,
  retryDelaysMs = RETRY_DELAYS_MS,
}: AiTransportOptions): AiTransport => ({
  async locate(baseUrl) {
    const url = new URL(baseUrl)
    const hostname = url.hostname.replace(/^\[|\]$/g, '')
    let addresses: readonly string[]
    try {
      addresses = isIP(hostname) ? [hostname] : await resolver(hostname)
    } catch {
      throw new AiError('unreachable')
    }
    if (!addresses.length) throw new AiError('unreachable')
    const judged = addresses.map((address) => ({ address, locality: localityOf(address) }))
    // A name with any public address counts as a service outside.
    const chosen = judged.find(({ locality }) => locality === 'cloud') ?? judged[0]!
    if (chosen.locality === 'cloud') {
      if (localOnly) throw new AiError('not_local')
      if (url.protocol !== 'https:') throw new AiError('refused_address')
    }
    return { url, ...chosen }
  },

  async post(target, path, request) {
    for (let attempt = 0; ; attempt += 1) {
      let response: RawResponse | null = null
      let failure: AiError | null = null
      try {
        response = await send(target, path, request, maxResponseBytes)
      } catch (error) {
        failure = error instanceof AiError ? error : new AiError('unreachable')
      }
      const status = response?.status ?? failure?.status
      if ((status === 429 || status === 503) && attempt < retryDelaysMs.length) {
        await wait(Math.min(response?.retryAfter ?? retryDelaysMs[attempt]!, MAX_RETRY_AFTER_MS), request.signal)
        continue
      }
      if (failure) throw new AiError(failure.code)
      if (response!.status >= 300 && response!.status < 400) throw new AiError('redirect', response!.status)
      if (response!.status < 200 || response!.status >= 300) throw new AiError('status', response!.status)
      try {
        return JSON.parse(response!.body) as unknown
      } catch {
        throw new AiError('invalid_response')
      }
    }
  },
})
