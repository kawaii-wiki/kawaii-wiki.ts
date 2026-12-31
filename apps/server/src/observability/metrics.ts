/**
 * Counts of what the server did, for `GET /api/metrics`: what is slow, and what fails.
 *
 * Every label is a word from the code or a route pattern. Never a path, a title, a name
 * or an id: whoever reads metrics is not always someone who may read the wiki.
 */
import type { LogEvent, StructuredLogger } from './logging.ts'

/** Upper bounds of the duration histogram, in seconds. */
const BUCKETS = [0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10]
const METHODS = new Set(['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'])
const WORD = /^[A-Za-z0-9._-]{1,60}$/
/** A guard: the kinds of problems are written in the code, and there are far fewer. */
const MAX_PROBLEM_KINDS = 500

export interface RequestSample {
  readonly method: string
  /** The pattern the request matched, such as `/api/bases/:id`. Undefined when none did. */
  readonly route: string | undefined
  readonly status: number
  readonly seconds: number
}

export interface Metrics {
  request(sample: RequestSample): void
  /** A warning or an error that was logged. */
  problem(level: 'warn' | 'error', type: unknown, action: unknown): void
  /** The Prometheus text format. */
  render(info: { readonly version: string }): string
}

interface Duration {
  readonly buckets: number[]
  sum: number
  count: number
}

const word = (value: unknown): string => (typeof value === 'string' && WORD.test(value) ? value : 'other')

const labels = (values: Record<string, string>): string =>
  Object.entries(values).map(([name, value]) => `${name}="${value.replace(/[\\"]/g, '\\$&').replace(/\n/g, '\\n')}"`).join(',')

export const createMetrics = (): Metrics => {
  const requests = new Map<string, number>()
  const durations = new Map<string, Duration>()
  const problems = new Map<string, number>()
  const count = (map: Map<string, number>, key: string): void => { map.set(key, (map.get(key) ?? 0) + 1) }

  return {
    request({ method, route, status, seconds }) {
      const series = { method: METHODS.has(method) ? method : 'other', route: route ?? 'unmatched' }
      count(requests, labels({ ...series, status: String(status) }))
      const key = labels(series)
      let duration = durations.get(key)
      if (!duration) durations.set(key, duration = { buckets: BUCKETS.map(() => 0), sum: 0, count: 0 })
      duration.sum += seconds
      duration.count += 1
      BUCKETS.forEach((bound, index) => { if (seconds <= bound) duration.buckets[index]! += 1 })
    },

    problem(level, type, action) {
      const key = labels({ level, type: word(type), action: word(action) })
      if (problems.has(key) || problems.size < MAX_PROBLEM_KINDS) count(problems, key)
      else count(problems, labels({ level, type: 'other', action: 'other' }))
    },

    render({ version }) {
      const lines: string[] = []
      const family = (name: string, type: 'counter' | 'gauge' | 'histogram', help: string): void => {
        lines.push(`# HELP ${name} ${help}`, `# TYPE ${name} ${type}`)
      }
      family('kawaii_wiki_build_info', 'gauge', 'The running version.')
      lines.push(`kawaii_wiki_build_info{${labels({ version })}} 1`)
      family('kawaii_wiki_http_requests_total', 'counter', 'Answered requests, by route pattern and status.')
      for (const [series, value] of requests) lines.push(`kawaii_wiki_http_requests_total{${series}} ${value}`)
      family('kawaii_wiki_http_request_duration_seconds', 'histogram', 'Time to answer a request, by route pattern.')
      for (const [series, duration] of durations) {
        BUCKETS.forEach((bound, index) => lines.push(`kawaii_wiki_http_request_duration_seconds_bucket{${series},le="${bound}"} ${duration.buckets[index]}`))
        lines.push(
          `kawaii_wiki_http_request_duration_seconds_bucket{${series},le="+Inf"} ${duration.count}`,
          `kawaii_wiki_http_request_duration_seconds_sum{${series}} ${duration.sum}`,
          `kawaii_wiki_http_request_duration_seconds_count{${series}} ${duration.count}`,
        )
      }
      family('kawaii_wiki_problems_total', 'counter', 'Warnings and errors written to the log, by kind.')
      for (const [series, value] of problems) lines.push(`kawaii_wiki_problems_total{${series}} ${value}`)
      family('process_resident_memory_bytes', 'gauge', 'Resident memory of the server process.')
      lines.push(`process_resident_memory_bytes ${process.memoryUsage.rss()}`)
      family('process_start_time_seconds', 'gauge', 'When the server process started, as Unix time.')
      lines.push(`process_start_time_seconds ${Math.floor(Date.now() / 1000 - process.uptime())}`)
      return `${lines.join('\n')}\n`
    },
  }
}

/** The metrics of this process, for the server and its background workers. */
export const processMetrics = createMetrics()

/** Count every warning and error, so that a failing job shows without anyone reading the log. */
export const countProblems = (sink: StructuredLogger, metrics: Metrics): StructuredLogger => {
  const counted = (level: 'warn' | 'error') => (event: LogEvent): void => {
    metrics.problem(level, event.type, event.action ?? event.state)
    sink[level](event)
  }
  return { info: (event) => sink.info(event), warn: counted('warn'), error: counted('error') }
}
