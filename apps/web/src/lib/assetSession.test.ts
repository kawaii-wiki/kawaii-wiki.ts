import { createPinia, setActivePinia } from 'pinia'
import { beforeEach, describe, expect, test, vi } from 'vitest'
import { useAuth } from '@/stores/auth'
import { createWikiRouter } from '@/router'
import { Api, forgetToken, renewAssetSession, setToken } from './api'
import { assetSessionChanges, assetSessionSettled } from './assetSession'

/** What was done with the cookie, in order. `drop` is the script taking it away without the server. */
let log: string[] = []
/** Answers that the server has not given yet, when it is made to wait. */
let held: Array<() => void> = []
let holds = false

beforeEach(async () => {
  holds = false
  for (const answer of held.splice(0)) answer()
  setToken(null)
  await assetSessionSettled()
  log = []
  vi.spyOn(document, 'cookie', 'set').mockImplementation((value) => {
    if (value.startsWith('kawaii_asset_live=;') && value.includes('Path=/assets; Max-Age=0')) log.push('drop')
  })
  vi.stubGlobal('fetch', (input: URL, init: RequestInit) => {
    if (!input.pathname.endsWith('/api/auth/asset-session')) return Promise.reject(new Error(`unexpected ${input}`))
    const token = new Headers(init.headers).get('authorization')?.replace('Bearer ', '')
    log.push(token ? `${init.method} ${token}` : init.method!)
    const answer = new Response(null, { status: 204 })
    return holds ? new Promise<Response>((resolve) => held.push(() => resolve(answer))) : Promise.resolve(answer)
  })
})

const answerNext = async (): Promise<void> => {
  await vi.waitFor(() => expect(held.length).toBeGreaterThan(0))
  held.shift()!()
}

describe('the cookie for files', () => {
  test('is asked for with each new token, after the one before is taken away', async () => {
    const before = assetSessionChanges.value
    setToken('ann')
    // Taken away at once, not when the server gets round to it.
    expect(log).toEqual(['drop'])
    await assetSessionSettled()
    setToken('ann')
    setToken('bea')
    await assetSessionSettled()
    setToken(null)
    expect(log.at(-1)).toBe('drop')
    await assetSessionSettled()

    expect(log).toEqual(['drop', 'POST ann', 'drop', 'POST bea', 'drop', 'DELETE'])
    expect(assetSessionChanges.value).toBe(before + 3)
  })

  test('does not come back when somebody signs out while the server is answering', async () => {
    holds = true
    setToken('ann')
    await vi.waitFor(() => expect(log).toContain('POST ann'))
    setToken(null)
    log = []

    // The late answer sets the cookie again, so it is taken away once more.
    await answerNext()
    await vi.waitFor(() => expect(log).toEqual(['drop', 'DELETE']))
    holds = false
    await answerNext()
    await assetSessionSettled()
    expect(log.at(-1)).not.toContain('POST')
  })

  test('is taken away with a refused token, and left with the token of another tab', async () => {
    setToken('old')
    await assetSessionSettled()
    log = []
    localStorage.setItem('token', 'from-another-tab')
    forgetToken('old')
    expect(log).toEqual([])

    setToken('refused')
    await assetSessionSettled()
    log = []
    forgetToken('refused')
    await assetSessionSettled()
    expect(log).toEqual(['drop', 'DELETE'])
  })

  test('signs out also when the server cannot be reached', async () => {
    setToken('ann')
    await assetSessionSettled()
    log = []
    vi.stubGlobal('fetch', () => Promise.reject(new TypeError('Failed to fetch')))

    setToken(null)
    expect(log).toEqual(['drop'])
    await expect(assetSessionSettled()).resolves.toBeUndefined()
  })

  test('is there before a reader is shown as signed in', async () => {
    setActivePinia(createPinia())
    vi.spyOn(Api, 'login').mockResolvedValue({ token: 'ann', user: { id: 'u1', role: 'viewer' } } as never)
    const auth = useAuth()
    holds = true

    const signedIn = auth.login('ann@example.com', 'password')
    await vi.waitFor(() => expect(log).toContain('POST ann'))
    expect(auth.user).toBeNull()
    await answerNext()
    await signedIn
    expect(auth.user?.id).toBe('u1')
  })

  test('is taken away when no token is stored, and left when another tab has stored one', async () => {
    setActivePinia(createPinia())
    // Site storage was cleared and the cookies stayed. Nothing has to be asked of the server.
    await useAuth().fetchMe()
    expect(log).toEqual(['drop'])

    // Another tab has signed in since this one was opened.
    setActivePinia(createPinia())
    localStorage.setItem('token', 'other-tab')
    log = []
    await useAuth().fetchMe()
    expect(log).toEqual([])
  })

  test('is given to a session that is older than the cookie', async () => {
    setActivePinia(createPinia())
    // As after an upgrade: the token is stored, and there is no cookie.
    localStorage.setItem('token', 'from-before')
    vi.spyOn(Api, 'me').mockResolvedValue({ id: 'u1', role: 'viewer' } as never)
    setToken('from-before')
    log = []

    await useAuth().fetchMe()

    expect(log).toEqual(['POST from-before'])
  })

  test('is waited for before a page with pictures is opened', async () => {
    setActivePinia(createPinia())
    vi.spyOn(Api, 'setupStatus').mockResolvedValue({ needsSetup: false })
    vi.spyOn(Api, 'publicSettings').mockResolvedValue({ privateWiki: false } as never)
    const auth = useAuth()
    auth.ready = true
    const router = createWikiRouter()
    holds = true
    // As after a passkey, a second factor or a provider: the token, then straight to a page.
    setToken('ann')

    let arrived = false
    const navigation = router.push('/_login').then(() => { arrived = true })
    await vi.waitFor(() => expect(log).toContain('POST ann'))
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(arrived).toBe(false)
    await answerNext()
    await navigation
    expect(arrived).toBe(true)
  })

  test('is renewed on request', async () => {
    localStorage.setItem('token', 'ann')
    await renewAssetSession()
    expect(log).toEqual(['POST ann'])
  })
})
