import { describe, expect, test } from 'bun:test'
import { MigrationSourceError } from './errors.ts'
import { createSourceHttp, type SourceHttpOptions } from './source-http.ts'

interface Call { readonly url: string; readonly method?: string; readonly headers: Headers; readonly address?: string }

const setup = (answer: (call: Call, count: number) => Response | Promise<Response>, options: Partial<SourceHttpOptions> = {}) => {
  const calls: Call[] = []
  const waits: number[] = []
  const http = createSourceHttp({
    requestsPerSecond: 1_000_000,
    allowPrivate: false,
    signal: new AbortController().signal,
    resolver: async (host) => [host === 'internal.example' ? '10.0.0.5' : '93.184.216.34'],
    fetcher: async (url, init, target) => {
      const call = { url: String(url), method: init?.method, headers: new Headers(init?.headers), address: target?.address }
      calls.push(call)
      return answer(call, calls.length)
    },
    sleep: async (milliseconds) => { waits.push(milliseconds) },
    ...options,
  })
  return { http, calls, waits }
}

const errorOf = async (work: Promise<unknown>): Promise<MigrationSourceError> => {
  const error = await work.then(() => null, (reason: unknown) => reason)
  if (error instanceof MigrationSourceError) return error
  throw error ?? new Error('It did not fail')
}

describe('requests to a source', () => {
  test('only read, and go to the address that was checked', async () => {
    const { http, calls } = setup(() => Response.json({ ok: true }))
    const response = await http.get('https://example.com/api', { headers: { authorization: 'Bearer x' } })
    expect(response.json()).toEqual({ ok: true })
    expect(calls).toMatchObject([{ url: 'https://example.com/api', method: 'GET', address: '93.184.216.34' }])
    expect(calls[0]!.headers.get('authorization')).toBe('Bearer x')
  })

  test('wait when the source is busy, as long as it asks for', async () => {
    const { http, waits } = setup((_call, count) => (count === 1
      ? new Response('', { status: 429, headers: { 'retry-after': '7' } })
      : count === 2 ? new Response('', { status: 503 }) : new Response('done')))
    expect((await http.get('https://example.com/')).text()).toBe('done')
    expect(waits.filter((wait) => wait > 1)).toEqual([7_000, 4_000])
  })

  test('give the job back when the wait is long or does not help', async () => {
    const long = await errorOf(setup(() => new Response('', { status: 429, headers: { 'retry-after': '3600' } })).http.get('https://example.com/'))
    expect(long).toMatchObject({ code: 'source-busy', retryable: true, retryAfterMs: 3_600_000 })
    const down = setup(() => { throw new TypeError('connection refused') })
    expect(await errorOf(down.http.get('https://example.com/'))).toMatchObject({ code: 'source-busy', retryable: true })
    expect(down.calls).toHaveLength(4)
  })

  test('hand on other answers, such as a refusal', async () => {
    const { http, calls } = setup(() => new Response('no', { status: 403 }))
    expect((await http.get('https://example.com/')).status).toBe(403)
    expect(calls).toHaveLength(1)
  })

  test('never reach into the own network, also not after a redirect', async () => {
    const { http, calls } = setup(() => new Response('', { status: 302, headers: { location: 'http://internal.example/admin' } }))
    expect((await errorOf(http.get('http://internal.example/'))).code).toBe('source-private')
    expect(calls).toEqual([])
    expect((await errorOf(http.get('https://example.com/'))).code).toBe('source-private')
    expect(calls).toHaveLength(1)
    expect((await errorOf(http.get('file:///etc/passwd'))).code).toBe('source-address')
    expect((await errorOf(http.get('https://me:secret@example.com/'))).message).not.toContain('secret')
    const allowed = setup(() => new Response('inside'), { allowPrivate: true })
    expect((await allowed.http.get('http://internal.example/')).text()).toBe('inside')
  })

  test('do not take credentials along to another host', async () => {
    const { http, calls } = setup(({ url }) => (url.startsWith('https://example.com')
      ? new Response('', { status: 302, headers: { location: 'https://files.example.net/x' } }) : new Response('file')))
    await http.get('https://example.com/', { headers: { authorization: 'Bearer x' } })
    expect(calls.map(({ headers }) => headers.get('authorization'))).toEqual(['Bearer x', null])
    const endless = setup(({ url }) => new Response('', { status: 302, headers: { location: `${url}x` } }))
    expect((await errorOf(endless.http.get('https://example.com/'))).code).toBe('source-redirects')
  })

  test('end when the answer is too large, or no JSON', async () => {
    const { http } = setup(() => new Response('x'.repeat(100)))
    expect((await errorOf(http.get('https://example.com/', { maxBytes: 99 }))).code).toBe('too-large')
    const response = await http.get('https://example.com/')
    expect(() => response.json()).toThrow('not valid JSON')
  })

  test('send a read that has to be a POST, repeat it when the source is overloaded, and follow no redirect with it', async () => {
    const { http, calls, waits } = setup((_call, count) => (count === 1
      ? new Response('', { status: 529, headers: { 'retry-after': '2' } }) : Response.json({ found: 1 })))
    const response = await http.query('https://example.com/search', { page_size: 100 }, { headers: { authorization: 'Bearer x' } })
    expect(response.json()).toEqual({ found: 1 })
    expect(calls.map(({ method }) => method)).toEqual(['POST', 'POST'])
    expect(calls[1]!.headers.get('content-type')).toBe('application/json')
    expect(waits.filter((wait) => wait > 1)).toEqual([2_000])

    const moved = setup(() => new Response('', { status: 307, headers: { location: 'https://files.example.net/x' } }))
    expect((await errorOf(moved.http.query('https://example.com/search', {}))).code).toBe('source-redirects')
    expect(moved.calls).toHaveLength(1)
  })

  test('keep to the rate, and end with the job', async () => {
    const { http, waits } = setup(() => new Response(''), { requestsPerSecond: 2 })
    for (let count = 0; count < 3; count += 1) await http.get('https://example.com/')
    expect(waits.map((wait) => Math.round(wait / 100))).toEqual([5, 10])
    const control = new AbortController()
    const { http: aborted } = setup(() => { control.abort(new Error('cancelled')); throw new Error('network') }, { signal: control.signal })
    expect(aborted.get('https://example.com/')).rejects.toThrow('cancelled')
  })
})
