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
