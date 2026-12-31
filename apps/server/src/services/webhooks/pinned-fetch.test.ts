import { expect, test } from 'bun:test'
import { defaultFetcher } from './shared.ts'

/**
 * A checked address is connected to in place of whatever the name resolves to by
 * then. The name here resolves to nothing, so the answer can only have come from
 * the pinned address.
 */
test('a request to a name goes to the pinned address', async () => {
  const server = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch: (request) => new Response(request.headers.get('host') ?? '') })
  try {
    const response = await defaultFetcher(`http://pinned.invalid:${server.port}/`, { method: 'GET' }, { address: '127.0.0.1' })
    expect(response.status).toBe(200)
    expect(await response.text()).toBe(`pinned.invalid:${server.port}`)
  } finally {
    server.stop(true)
  }
})

const answering = (body: string, hostname = '127.0.0.1', port = 0) =>
  Bun.serve({ hostname, port, fetch: () => new Response(body) })

const get = async (url: string, address: string): Promise<string> =>
  (await defaultFetcher(url, { method: 'GET' }, { address })).text()

test('a connection kept from an earlier request does not stand in for the pinned address', async () => {
  const first = answering('first')
  const port = first.port!
  const second = answering('second', '127.0.0.2', port)
  try {
    expect(await get(`http://pinned.invalid:${port}/`, '127.0.0.1')).toBe('first')
    expect(await get(`http://pinned.invalid:${port}/`, '127.0.0.2')).toBe('second')
  } finally {
    first.stop(true)
    second.stop(true)
  }
})

test('a proxy from the environment does not stand in for the pinned address', async () => {
  const server = answering('server')
  const proxy = answering('proxy')
  const names = ['HTTP_PROXY', 'http_proxy', 'ALL_PROXY'] as const
  const before = names.map((name) => [name, process.env[name]] as const)
  for (const name of names) process.env[name] = `http://127.0.0.1:${proxy.port}`
  try {
    expect(await get(`http://pinned.invalid:${server.port}/`, '127.0.0.1')).toBe('server')
  } finally {
    for (const [name, value] of before) {
      if (value === undefined) delete process.env[name]
      else process.env[name] = value
    }
    server.stop(true)
    proxy.stop(true)
  }
})
