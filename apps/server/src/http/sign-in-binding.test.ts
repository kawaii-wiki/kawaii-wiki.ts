/** A sign-in through a provider ends only in the browser that began it. */
import { afterEach, describe, expect, test } from 'bun:test'
import { generateKeyPairSync, sign } from 'node:crypto'
import { hashToken } from '../services/identity/config.ts'
import { IDP_ENTITY_ID, IDP_SSO_URL, generateKeys } from '../services/identity/saml-test-support.ts'
import { type Wiki, closeWikis, startWiki } from './identity-test-support.ts'
import { samlSignIn } from './saml-http-test-support.ts'

const TIMEOUT_MS = 60_000
const ISSUER = 'https://id.example.com'
const realFetch = globalThis.fetch

afterEach(() => {
  globalThis.fetch = realFetch
  closeWikis()
})

/** An OpenID provider whose code is the nonce of the request that it answers. */
const openIdProvider = (): void => {
  const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 })
  const part = (value: unknown): string => Buffer.from(JSON.stringify(value)).toString('base64url')
  globalThis.fetch = (async (input: string, init?: RequestInit) => {
    if (input.endsWith('/.well-known/openid-configuration')) {
      return Response.json({ authorization_endpoint: `${ISSUER}/auth`, token_endpoint: `${ISSUER}/token`, jwks_uri: `${ISSUER}/jwks` })
    }
    if (input === `${ISSUER}/jwks`) return Response.json({ keys: [publicKey.export({ format: 'jwk' })] })
    const nonce = (init!.body as URLSearchParams).get('code')
    const claims = { iss: ISSUER, sub: 'mallory', aud: 'wiki', exp: Date.now() / 1000 + 60, nonce, email: 'mallory@example.com' }
    const data = `${part({ alg: 'RS256' })}.${part(claims)}`
    return Response.json({ id_token: `${data}.${sign('RSA-SHA256', Buffer.from(data), privateKey).toString('base64url')}` })
  }) as unknown as typeof fetch
}

const withOpenId = (redirectUri = 'http://localhost/api/auth/oidc/corp/callback'): Promise<Wiki> => startWiki({}, {
  oidcProviders: [{
    id: 'corp', label: 'Corp', issuer: ISSUER, clientId: 'wiki', clientSecret: 'secret',
    redirectUri, scopes: ['openid', 'email'],
    allowRegistration: true, allowedEmailDomains: [], defaultRole: 'viewer',
  }],
})

const setCookie = (headers: Headers, name: string): string | undefined =>
  headers.getSetCookie().find((cookie) => cookie.startsWith(`${name}=`))
const pair = (cookie: string | undefined): string => cookie!.split(';')[0]!

const handOver = (wiki: Wiki, token: string, cookie?: string) =>
  wiki.send('POST', '/api/auth/handover', { body: { token }, ...(cookie ? { headers: { cookie } } : {}) })

describe('OpenID sign-in', () => {
  /** Begins in a browser that holds `cookie`, and returns the way back with the cookies it then holds. */
  const begin = async (wiki: Wiki, cookie?: string) => {
    const started = await wiki.send('GET', '/api/auth/oidc/corp/start', cookie ? { headers: { cookie } } : {})
    const url = new URL(started.headers.get('location')!)
    const back = `/api/auth/oidc/corp/callback?code=${url.searchParams.get('nonce')}&state=${url.searchParams.get('state')}`
    const set = setCookie(started.headers, 'kawaii_oidc')
    expect(set).toContain('HttpOnly')
    return { back, cookie: pair(set) }
  }
  const open = (wiki: Wiki, back: string, cookie?: string) => wiki.send('GET', back, cookie ? { headers: { cookie } } : {})

  test('is not finished by a browser that did not begin it', async () => {
    openIdProvider()
    const wiki = await withOpenId()
    const mallory = await begin(wiki)
    const victim = await begin(wiki)

    // Mallory sends the way back to somebody else, who has no cookie, or one of their own.
    for (const cookie of [undefined, victim.cookie]) {
      const refused = await open(wiki, mallory.back, cookie)
      expect(refused.headers.get('location')).toBe('/_login?ssoError=failed')
      expect(refused.headers.getSetCookie()).toEqual([])
    }
    expect(await wiki.users()).toHaveLength(1)
    expect((await open(wiki, mallory.back, mallory.cookie)).headers.get('location')).toStartWith('/_login#token=')
  }, TIMEOUT_MS)

  test('works in two tabs, and hands the token over to this browser only', async () => {
    openIdProvider()
    const wiki = await withOpenId()
    const first = await begin(wiki)
    const second = await begin(wiki, first.cookie)

    const done = await open(wiki, first.back, second.cookie)
    const token = done.headers.get('location')!.split('#token=')[1]!
    const given = pair(setCookie(done.headers, 'kawaii_handover'))
    expect((await handOver(wiki, token)).status).toBe(401)
    expect((await handOver(wiki, wiki.admin.token, given)).status).toBe(401)
    const accepted = await handOver(wiki, token, given)
    expect(accepted.status).toBe(204)
    expect(setCookie(accepted.headers, 'kawaii_handover')).toContain('Max-Age=0')
  }, TIMEOUT_MS)
})

describe('taking a token over', () => {
  const token = 'a token from a link'
  const cookie = (name: string): string => `${name}=${hashToken(token)}`

  test('takes no cookie that a sibling subdomain could set, when every provider returns over HTTPS', async () => {
    // The public origin is the default over plain HTTP, and there is no SAML.
    const wiki = await withOpenId('https://wiki.example.com/api/auth/oidc/corp/callback')
    expect((await handOver(wiki, token, cookie('kawaii_handover'))).status).toBe(401)
    expect((await handOver(wiki, token, cookie('__Host-kawaii_handover'))).status).toBe(204)
  }, TIMEOUT_MS)

  test('takes no cookie at all where there is no provider', async () => {
    const wiki = await startWiki({})
    expect((await handOver(wiki, token, cookie('kawaii_handover'))).status).toBe(401)
    expect((await handOver(wiki, token, cookie('__Host-kawaii_handover'))).status).toBe(401)
  }, TIMEOUT_MS)
})

describe('SAML sign-in', () => {
  test('hands the token over to the browser that signed in only', async () => {
    const idp = generateKeys()
    const wiki = await startWiki({
      SAML_ENABLED: 'true', SAML_IDP_SSO_URL: IDP_SSO_URL, SAML_IDP_ENTITY_ID: IDP_ENTITY_ID, SAML_IDP_CERT: idp.publicKey,
      SAML_EMAIL_DOMAINS: 'example.com',
    })
    let finished: Headers | undefined
    const watched: Wiki = {
      ...wiki,
      send: async (method, path, options) => {
        const answer = await wiki.send(method, path, options)
        if (path.includes('/finish')) finished = answer.headers
        return answer
      },
    }
    const token = (await samlSignIn(watched, idp.privateKey))!
    const given = pair(setCookie(finished!, 'kawaii_handover'))
    expect((await handOver(wiki, token)).status).toBe(401)
    expect((await handOver(wiki, wiki.admin.token, given)).status).toBe(401)
    expect((await handOver(wiki, token, given)).status).toBe(204)
  }, TIMEOUT_MS)
})
