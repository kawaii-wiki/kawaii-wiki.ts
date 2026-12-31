/**
 * Opt-in tracing: one span per request, and one below it for each call to the data
 * layer that the request made, sent as OTLP/JSON over HTTP.
 *
 * Written here instead of using the OpenTelemetry SDK, which would add a dozen
 * packages to do these two kinds of span. A span carries the names of routes and of
 * repository methods, the method and the status, and nothing that was asked or answered.
 */
import { AsyncLocalStorage } from 'node:async_hooks'
import { randomBytes } from 'node:crypto'
import type { StructuredLogger } from './logging.ts'

export interface TracingConfig {
  /** The full address of the collector's trace endpoint, such as `http://localhost:4318/v1/traces`. */
  readonly endpoint: string
  /** Sent as the `Authorization` header. */
  readonly authorization: string | null
}

export interface Tracer {
  /** A request arrives. What it causes from here on belongs to it. */
  startRequest(request: Request): void
  endRequest(request: Request, route: string | undefined, status: number): void
  /** Time one call made for the request at hand. Outside a request, only make the call. */
  observe<T>(name: string, call: () => T): T
  /** Send what is waiting. */
  flush(): Promise<void>
  stop(): void
}

export interface TracerOptions {
  readonly version: string
  readonly logger: StructuredLogger
  readonly fetcher?: (url: string, init: RequestInit) => Promise<Response>
  readonly flushMs?: number
}

const KIND_INTERNAL = 1
const KIND_SERVER = 2
const STATUS_ERROR = 2
/** A request that asks the database thousands of times keeps its first calls. */
const MAX_CALLS = 200
/** While the collector is away, older spans are dropped instead of filling the memory. */
const MAX_WAITING = 4_096
const BATCH = 512

interface RequestTrace {
  readonly traceId: string
  readonly spanId: string
  readonly parentSpanId: string | null
  readonly startedAt: number
  calls: number
  skipped: number
  ended: boolean
}

type Attribute = { key: string; value: { stringValue: string } | { intValue: string } }

interface Span {
  traceId: string
  spanId: string
  parentSpanId?: string
  name: string
  kind: number
  startTimeUnixNano: string
  endTimeUnixNano: string
  attributes: Attribute[]
  status: { code?: number }
}

const id = (bytes: number): string => randomBytes(bytes).toString('hex')
const now = (): number => performance.timeOrigin + performance.now()
const nanos = (milliseconds: number): string => String(BigInt(Math.round(milliseconds * 1000)) * 1000n)
const text = (key: string, value: string): Attribute => ({ key, value: { stringValue: value } })
const integer = (key: string, value: number): Attribute => ({ key, value: { intValue: String(value) } })

/** The trace that a caller or a proxy started, from the W3C `traceparent` header. */
const parentOf = (header: string | null): { traceId: string; spanId: string } | null => {
  const match = header?.match(/^00-([0-9a-f]{32})-([0-9a-f]{16})-[0-9a-f]{2}$/)
  return match && !/^0+$/.test(match[1]!) && !/^0+$/.test(match[2]!) ? { traceId: match[1]!, spanId: match[2]! } : null
}

export const createTracer = (config: TracingConfig, { version, logger, fetcher = fetch, flushMs = 5_000 }: TracerOptions): Tracer => {
  const current = new AsyncLocalStorage<RequestTrace>()
  const requests = new WeakMap<Request, RequestTrace>()
  let waiting: Span[] = []
  let sending: Promise<void> | null = null
  let failing = false

  const send = async (spans: Span[]): Promise<void> => {
    try {
      const response = await fetcher(config.endpoint, {
        method: 'POST',
        headers: { 'content-type': 'application/json', ...(config.authorization ? { authorization: config.authorization } : {}) },
        body: JSON.stringify({
          resourceSpans: [{
            resource: { attributes: [text('service.name', 'kawaii-wiki'), text('service.version', version)] },
            scopeSpans: [{ scope: { name: 'kawaii-wiki' }, spans }],
          }],
        }),
        signal: AbortSignal.timeout(10_000),
      })
      if (!response.ok) throw new Error(`HTTP ${response.status}`)
      failing = false
    } catch (error) {
      // Said once until a send works again: a collector that is down is not news every five seconds.
      if (!failing) logger.warn({ type: 'tracing', action: 'export_failed', error: error instanceof Error ? error.message : String(error) })
      failing = true
    }
  }

  const flush = async (): Promise<void> => {
    while (sending) await sending
    while (waiting.length > 0) {
      const batch = waiting.slice(0, BATCH)
      waiting = waiting.slice(BATCH)
      sending = send(batch).finally(() => { sending = null })
      await sending
    }
  }

  const add = (span: Span): void => {
    waiting.push(span)
    if (waiting.length > MAX_WAITING) waiting = waiting.slice(-MAX_WAITING)
    if (waiting.length >= BATCH && !sending) void flush()
  }

  const timer = setInterval(() => { if (!sending) void flush() }, flushMs)
  if (typeof timer === 'object' && 'unref' in timer) timer.unref()

  return {
    startRequest(request) {
      const parent = parentOf(request.headers.get('traceparent'))
      const trace: RequestTrace = {
        traceId: parent?.traceId ?? id(16), spanId: id(8), parentSpanId: parent?.spanId ?? null,
        startedAt: now(), calls: 0, skipped: 0, ended: false,
      }
      requests.set(request, trace)
      current.enterWith(trace)
    },

    endRequest(request, route, status) {
      const trace = requests.get(request)
      if (!trace || trace.ended) return
      trace.ended = true
      add({
        traceId: trace.traceId,
        spanId: trace.spanId,
        ...(trace.parentSpanId ? { parentSpanId: trace.parentSpanId } : {}),
        name: route ? `${request.method} ${route}` : request.method,
        kind: KIND_SERVER,
        startTimeUnixNano: nanos(trace.startedAt),
        endTimeUnixNano: nanos(now()),
        attributes: [
          text('http.request.method', request.method),
          ...(route ? [text('http.route', route)] : []),
          integer('http.response.status_code', status),
          ...(trace.skipped ? [integer('kawaii_wiki.data_calls_skipped', trace.skipped)] : []),
        ],
        status: status >= 500 ? { code: STATUS_ERROR } : {},
      })
    },

    observe(name, call) {
      const trace = current.getStore()
      // Work that goes on after the answer, such as sending webhooks, is no part of the request's time.
      if (!trace || trace.ended) return call()
      if (trace.calls >= MAX_CALLS) {
        trace.skipped += 1
        return call()
      }
      trace.calls += 1
      const startedAt = now()
      const done = (failed: boolean): void => add({
        traceId: trace.traceId, spanId: id(8), parentSpanId: trace.spanId, name, kind: KIND_INTERNAL,
        startTimeUnixNano: nanos(startedAt), endTimeUnixNano: nanos(now()), attributes: [],
        status: failed ? { code: STATUS_ERROR } : {},
      })
      try {
        const result = call()
        if (result instanceof Promise) {
          return result.then(
            (value) => { done(false); return value },
            (error) => { done(true); throw error },
          ) as typeof result
        }
        done(false)
        return result
      } catch (error) {
        done(true)
        throw error
      }
    },

    flush,
    stop() {
      clearInterval(timer)
      void flush()
    },
  }
}

/** The same object, with every method timed as `name.method`. */
export const observedObject = <T extends object>(name: string, target: T, tracer: Tracer): T =>
  new Proxy(target, {
    get(object, key) {
      const value = Reflect.get(object, key)
      if (typeof value !== 'function' || typeof key !== 'string') return value
      return (...args: unknown[]) => tracer.observe(`${name}.${key}`, () => Reflect.apply(value, object, args))
    },
  })
