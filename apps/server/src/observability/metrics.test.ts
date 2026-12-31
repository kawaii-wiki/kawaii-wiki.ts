import { describe, expect, test } from 'bun:test'
import { countProblems, createMetrics } from './metrics.ts'

const sample = { method: 'GET', route: '/api/bases/:id', status: 200, seconds: 0.02 }

describe('metrics', () => {
  test('counts requests by route and puts each in the buckets it fits', () => {
    const metrics = createMetrics()
    metrics.request(sample)
    metrics.request({ ...sample, seconds: 3 })
    const text = metrics.render({ version: '1.0.0' })
    expect(text).toContain('kawaii_wiki_http_requests_total{method="GET",route="/api/bases/:id",status="200"} 2')
    expect(text).toContain('kawaii_wiki_http_request_duration_seconds_bucket{method="GET",route="/api/bases/:id",le="0.025"} 1')
    expect(text).toContain('kawaii_wiki_http_request_duration_seconds_bucket{method="GET",route="/api/bases/:id",le="+Inf"} 2')
    expect(text).toContain('kawaii_wiki_http_request_duration_seconds_count{method="GET",route="/api/bases/:id"} 2')
    expect(text).toContain('kawaii_wiki_build_info{version="1.0.0"} 1')
  })

  test('a method or a path that nobody wrote into the server makes no series of its own', () => {
    const metrics = createMetrics()
    metrics.request({ method: 'PROPFIND', route: undefined, status: 404, seconds: 0 })
    expect(metrics.render({ version: '1' })).toContain('kawaii_wiki_http_requests_total{method="other",route="unmatched",status="404"} 1')
  })

  test('counts warnings and errors by their kind, and takes nothing else from them', () => {
    const metrics = createMetrics()
    const written: string[] = []
    const logger = countProblems({
      info: () => written.push('info'), warn: () => written.push('warn'), error: () => written.push('error'),
    }, metrics)
    logger.info({ type: 'request' })
    logger.warn({ type: 'bases', action: 'slow_query', baseId: 'secret-id' })
    logger.warn({ type: 'attachment.text', state: 'failed', assetId: 'secret-asset' })
    logger.error({ type: 'error', action: 'http.unhandled', error: 'secret title' })
    logger.warn({ type: 'payroll of Aki', action: 'x"} 1\n' })
    const text = metrics.render({ version: '1' })
    expect(text).toContain('kawaii_wiki_problems_total{level="warn",type="bases",action="slow_query"} 1')
    expect(text).toContain('kawaii_wiki_problems_total{level="warn",type="attachment.text",action="failed"} 1')
    expect(text).toContain('kawaii_wiki_problems_total{level="error",type="error",action="http.unhandled"} 1')
    expect(text).toContain('kawaii_wiki_problems_total{level="warn",type="other",action="other"} 1')
    expect(text).not.toContain('secret')
    expect(text).not.toContain('Aki')
    expect(written).toEqual(['info', 'warn', 'warn', 'error', 'warn'])
  })

  test('keeps the number of kinds bounded', () => {
    const metrics = createMetrics()
    for (let index = 0; index < 2_000; index += 1) metrics.problem('warn', 'job', `failed-${index}`)
    const series = metrics.render({ version: '1' }).split('\n').filter((line) => line.startsWith('kawaii_wiki_problems_total{'))
    expect(series.length).toBe(501)
    expect(series.at(-1)).toBe('kawaii_wiki_problems_total{level="warn",type="other",action="other"} 1500')
  })
})
