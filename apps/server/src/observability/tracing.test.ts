import { describe, expect, test } from 'bun:test'
import { createTracer, observedObject } from './tracing.ts'

const silent = { info: () => {}, warn: () => {}, error: () => {} }

const collector = () => {
  const sent: { url: string; headers: Record<string, string>; spans: any[] }[] = []
  return {
    sent,
    spans: () => sent.flatMap((batch) => batch.spans),
    fetcher: async (url: string, init: RequestInit) => {
      const body = JSON.parse(String(init.body))
      sent.push({ url, headers: init.headers as Record<string, string>, spans: body.resourceSpans[0].scopeSpans[0].spans })
      return new Response('{}')
    },
  }
}

const config = { endpoint: 'http://collector.test/v1/traces', authorization: 'Bearer collector-secret' }

describe('tracing', () => {
  test('a request and the calls made for it form one trace, with none of the arguments', async () => {
    const out = collector()
    const tracer = createTracer(config, { version: '1', logger: silent, fetcher: out.fetcher })
    const pages = observedObject('pages', { find: async (path: string) => ({ path }), count: () => 3 }, tracer)
    const request = new Request('http://wiki.test/api/pages/secret/title', {
      headers: { traceparent: `00-${'a'.repeat(32)}-${'b'.repeat(16)}-01` },
    })
    await (async () => {
      tracer.startRequest(request)
      expect(await pages.find('secret/title')).toEqual({ path: 'secret/title' })
      expect(pages.count()).toBe(3)
      tracer.endRequest(request, '/api/pages/*', 200)
      // After the answer: no part of the request.
      await pages.find('later')
    })()
    await tracer.flush()
    tracer.stop()

    const spans = out.spans()
    expect(spans.map((span) => span.name)).toEqual(['pages.find', 'pages.count', 'GET /api/pages/*'])
    const server = spans.at(-1)
    expect(server.traceId).toBe('a'.repeat(32))
    expect(server.parentSpanId).toBe('b'.repeat(16))
    expect(spans.slice(0, 2).every((span) => span.traceId === server.traceId && span.parentSpanId === server.spanId)).toBe(true)
    expect(JSON.stringify(spans)).not.toContain('secret')
    expect(out.sent[0]!.headers.authorization).toBe('Bearer collector-secret')
    expect(out.sent[0]!.url).toBe(config.endpoint)
  })

  test('requests at the same time keep their calls apart, and a failed call says so', async () => {
    const out = collector()
    const tracer = createTracer(config, { version: '1', logger: silent, fetcher: out.fetcher })
    const work = observedObject('work', {
      wait: async (ms: number) => { await Bun.sleep(ms) },
      fail: async () => { throw new Error('secret reason') },
    }, tracer)
    const serve = async (route: string, ms: number): Promise<void> => {
      const request = new Request('http://wiki.test/x')
      await Bun.sleep(0)
      tracer.startRequest(request)
      await work.wait(ms)
      if (route === '/fails') await expect(work.fail()).rejects.toThrow('secret reason')
      tracer.endRequest(request, route, route === '/fails' ? 500 : 200)
    }
    await Promise.all([serve('/slow', 30), serve('/fails', 5)])
    await tracer.flush()
    tracer.stop()

    const spans = out.spans()
    const roots = new Map(spans.filter((span) => span.kind === 2).map((span) => [span.spanId, span]))
    const under = (name: string): string[] => spans.filter((span) => roots.get(span.parentSpanId)?.name === name).map((span) => span.name)
    expect(under('GET /slow')).toEqual(['work.wait'])
    expect(under('GET /fails')).toEqual(['work.wait', 'work.fail'])
    expect(spans.find((span) => span.name === 'work.fail').status).toEqual({ code: 2 })
    expect(JSON.stringify(spans)).not.toContain('secret')
  })

  test('a collector that is away is reported once, and the wiki goes on', async () => {
    const warned: unknown[] = []
    const tracer = createTracer(config, {
      version: '1', logger: { ...silent, warn: (event) => warned.push(event) },
      fetcher: async () => { throw new Error('refused') },
    })
    for (let round = 0; round < 3; round += 1) {
      const request = new Request('http://wiki.test/x')
      tracer.startRequest(request)
      tracer.endRequest(request, '/x', 200)
      await tracer.flush()
    }
    tracer.stop()
    expect(warned).toEqual([{ type: 'tracing', action: 'export_failed', error: 'refused' }])
  })

  test('keeps the first calls of a request that makes very many', async () => {
    const out = collector()
    const tracer = createTracer(config, { version: '1', logger: silent, fetcher: out.fetcher })
    const work = observedObject('work', { step: () => 1 }, tracer)
    const request = new Request('http://wiki.test/x')
    tracer.startRequest(request)
    for (let index = 0; index < 1_000; index += 1) work.step()
    tracer.endRequest(request, '/x', 200)
    await tracer.flush()
    tracer.stop()
    expect(out.spans()).toHaveLength(201)
    expect(out.spans().at(-1).attributes).toContainEqual({ key: 'kawaii_wiki.data_calls_skipped', value: { intValue: '800' } })
  })
})
