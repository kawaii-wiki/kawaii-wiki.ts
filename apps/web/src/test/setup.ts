import { afterEach, beforeEach, vi } from 'vitest'

// The cookie for files is asked of the server whenever the token changes, and no test has a server.
const realFetch = globalThis.fetch
beforeEach(() => {
  vi.stubGlobal('fetch', (input: Parameters<typeof fetch>[0], init?: RequestInit) =>
    String(input).endsWith('/api/auth/asset-session') ? Promise.resolve(new Response(null, { status: 204 })) : realFetch(input, init))
})

afterEach(() => {
  globalThis.window?.localStorage?.clear()
  delete globalThis.document?.documentElement.dataset.tsWikiMeta
})
