import { afterEach, describe, expect, test } from 'bun:test'
import { AiError, createAiTransport } from './transport.ts'

const servers: Array<{ stop(force?: boolean): void }> = []
afterEach(() => { for (const server of servers.splice(0)) server.stop(true) })

const serve = (answer: (request: Request) => Response | Promise<Response>): { url: string; hits: () => number } => {
  let hits = 0
  const server = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch: (request) => { hits += 1; return answer(request) } })
  servers.push(server)
  return { url: `http://127.0.0.1:${server.port}`, hits: () => hits }
}

const post = async (url: string, options: Partial<Parameters<typeof createAiTransport>[0]> = {}, signal = new AbortController().signal): Promise<unknown> => {
  const transport = createAiTransport({ localOnly: true, retryDelaysMs: [1, 1], ...options })
  return transport.post(await transport.locate(url), '/x', { headers: {}, body: { text: 'PRIVATEWORD' }, signal })
}

const failure = async (work: Promise<unknown>): Promise<AiError> => {
  const error = await work.then(() => null, (thrown: unknown) => thrown)
  expect(error).toBeInstanceOf(AiError)
  return error as AiError
}

describe('where a request may go', () => {
  const resolving = (...addresses: string[]) => createAiTransport({ localOnly: false, resolver: async () => addresses })

  test.each([
    ['127.0.0.1', 'local'], ['10.1.2.3', 'local'], ['172.20.0.2', 'local'], ['192.168.1.9', 'local'],
    ['100.64.0.1', 'local'], ['::1', 'local'], ['fd00::5', 'local'], ['8.8.8.8', 'cloud'], ['2600::1', 'cloud'],
  ])('%s is %s', async (address, locality) => {
    expect((await resolving(address).locate('https://ai.example/v1')).locality).toBe(locality as 'local')
  })

  test.each(['169.254.169.254', '0.0.0.0', 'fe80::1', '::', '224.0.0.1', '::ffff:169.254.169.254'])('%s is refused', async (address) => {
    expect((await failure(resolving(address).locate('https://ai.example/v1'))).code).toBe('refused_address')
  })

  test('a name with a public address is outside, and outside needs https', async () => {
    expect((await resolving('10.0.0.1', '8.8.8.8').locate('https://ai.example'))).toMatchObject({ address: '8.8.8.8', locality: 'cloud' })
    expect((await failure(resolving('8.8.8.8').locate('http://ai.example'))).code).toBe('refused_address')
  })

  test('local-only refuses a public address without connecting to it', async () => {
    const transport = createAiTransport({ localOnly: true, resolver: async () => ['8.8.8.8'] })
    expect((await failure(transport.locate('https://ai.example'))).code).toBe('not_local')
    expect((await failure(transport.locate('https://8.8.8.8'))).code).toBe('not_local')
  })

  test('the checked address is the one connected to', async () => {
    const provider = serve((request) => Response.json({ host: request.headers.get('host') }))
    const port = new URL(provider.url).port
    const answer = await post(`http://model.internal:${port}`, { resolver: async () => ['127.0.0.1'] })
    expect(answer).toEqual({ host: `model.internal:${port}` })
  })

  test('a proxy from the environment is not used', async () => {
    const proxy = serve(() => Response.json({ from: 'proxy' }))
    const provider = serve(() => Response.json({ from: 'provider' }))
    const before = { HTTP_PROXY: process.env.HTTP_PROXY, http_proxy: process.env.http_proxy, ALL_PROXY: process.env.ALL_PROXY }
    Object.assign(process.env, { HTTP_PROXY: proxy.url, http_proxy: proxy.url, ALL_PROXY: proxy.url })
    try {
      expect(await post(provider.url)).toEqual({ from: 'provider' })
      expect(proxy.hits()).toBe(0)
    } finally {
      for (const [name, value] of Object.entries(before)) {
        if (value === undefined) delete process.env[name]
        else process.env[name] = value
      }
    }
  })
})

describe('how a request ends', () => {
  test('a redirect is not followed', async () => {
    const elsewhere = serve(() => Response.json({}))
    const provider = serve(() => new Response(null, { status: 307, headers: { location: elsewhere.url } }))
    expect((await failure(post(provider.url))).code).toBe('redirect')
    expect(elsewhere.hits()).toBe(0)
  })

  test('a failure says its status and nothing that was sent or answered', async () => {
    const provider = serve(() => new Response('PRIVATEWORD and a key', { status: 500 }))
    const error = await failure(post(provider.url))
    expect(error).toMatchObject({ code: 'status', status: 500 })
    expect(`${error.message} ${error.publicMessage} ${JSON.stringify(error)}`).not.toContain('PRIVATEWORD')
  })

  test('a busy provider is asked again, a failing one is not', async () => {
    let calls = 0
    const busy = serve(() => (++calls < 3 ? new Response(null, { status: 429, headers: { 'retry-after': '0' } }) : Response.json({ ok: true })))
    expect(await post(busy.url)).toEqual({ ok: true })
    const failing = serve(() => new Response(null, { status: 500 }))
    await failure(post(failing.url))
    expect(failing.hits()).toBe(1)
    const always = serve(() => new Response(null, { status: 503 }))
    expect((await failure(post(always.url))).status).toBe(503)
    expect(always.hits()).toBe(3)
  })

  test('an answer that is too large or not JSON is refused', async () => {
    const large = serve(() => new Response('x'.repeat(5000)))
    expect((await failure(post(large.url, { maxResponseBytes: 100 }))).code).toBe('too_large')
    const garbage = serve(() => new Response('<html>'))
    expect((await failure(post(garbage.url))).code).toBe('invalid_response')
  })

  test('a deadline and a cancel end a waiting request', async () => {
    const silent = serve(() => new Promise<Response>(() => {}))
    expect((await failure(post(silent.url, {}, AbortSignal.timeout(50)))).code).toBe('timeout')
    const controller = new AbortController()
    const waiting = post(silent.url, {}, controller.signal)
    setTimeout(() => controller.abort(), 50)
    expect((await failure(waiting)).code).toBe('cancelled')
  })

  test('nothing listening is unreachable', async () => {
    const gone = serve(() => Response.json({}))
    const url = gone.url
    servers.splice(0).forEach((server) => server.stop(true))
    expect((await failure(post(url))).code).toBe('unreachable')
  })
})
