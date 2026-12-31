/**
 * The cookie that lets `<img>` and download links read files. It has to give a
 * reader what their session token gives, end when the session ends, and be worth
 * nothing to any other request.
 */
import { afterEach, describe, expect, setSystemTime, test } from 'bun:test'
import { createHash, generateKeyPairSync, sign } from 'node:crypto'
import { jwt as jwtPlugin } from '@elysia/jwt'
import { passkeys, users } from '../db/schema.ts'
import { totpCode } from '../services/auth.ts'
import type { LdapConnector } from '../services/identity/ldap-client.ts'
import { IDP_ENTITY_ID, IDP_SSO_URL, generateKeys } from '../services/identity/saml-test-support.ts'
import { createAssetSessions } from './asset-session.ts'
import { type Wiki, type WikiOptions, closeWikis, startWiki } from './identity-test-support.ts'
import { ISSUER, openIdProvider } from './oidc-http-test-support.ts'
import { samlSignIn } from './saml-http-test-support.ts'

const TIMEOUT_MS = 60_000
const PNG = Uint8Array.from(atob(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
), (char) => char.charCodeAt(0))
const realFetch = globalThis.fetch

afterEach(() => {
  setSystemTime()
  globalThis.fetch = realFetch
  closeWikis()
})

/** The session of a browser: what `Set-Cookie` left in its jar. */
const jarOf = (headers: Headers): string => headers.getSetCookie().map((cookie) => cookie.split(';')[0]!).join('; ')

const askForCookie = (wiki: Wiki, token: string | undefined, headers: Record<string, string> = {}) =>
  wiki.send('POST', '/api/auth/asset-session', { token, headers: { origin: 'http://localhost', ...headers } })

/** As the web app does after signing in. */
const cookieOf = async (wiki: Wiki, token: string): Promise<string> => {
  const answer = await askForCookie(wiki, token)
  expect(answer.status).toBe(204)
  return jarOf(answer.headers)
}

interface Reader {
  readonly cookie?: string
  readonly token?: string
  readonly headers?: Record<string, string>
  readonly method?: string
}

const read = (wiki: Wiki, path: string, { cookie, token, headers, method = 'GET' }: Reader = {}): Promise<Response> =>
  wiki.app.handle(new Request(`http://localhost${path}`, {
    method,
    headers: {
      ...(cookie ? { cookie } : {}),
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      ...headers,
    },
  }))

const upload = async (wiki: Wiki, path?: string): Promise<string> => {
  const form = new FormData()
  form.set('file', new File([PNG], 'dot.png', { type: 'image/png' }))
  if (path) form.set('path', path)
  const response = await wiki.app.handle(new Request('http://localhost/api/assets', {
    method: 'POST', headers: { authorization: `Bearer ${wiki.admin.token}` }, body: form,
  }))
  expect(response.status).toBe(200)
  return (await response.json() as { url: string }).url
}

/** A page with a picture on it, and the address of the picture. */
const pageWithPicture = async (wiki: Wiki, path: string, status = 'verified'): Promise<string> => {
  const url = await upload(wiki, path)
  await wiki.must('POST', '/api/pages', { token: wiki.admin.token, body: { path, title: path, content: `![dot](${url})`, status } })
  return url
}

const startPrivate = async (variables: Record<string, string> = {}, options: WikiOptions = {}): Promise<Wiki> => {
  const wiki = await startWiki(variables, options)
  await wiki.must('PUT', '/api/admin/settings', { token: wiki.admin.token, body: { privateWiki: true } })
  return wiki
}

/** What `exp` and the other claims of a token say. */
const claimsOf = (token: string): { sub: string; iatMs: number; exp: number } =>
  JSON.parse(Buffer.from(token.split('.')[1]!, 'base64url').toString())

describe('the cookie for files', () => {
  test('reads a file without the header, which a picture cannot send', async () => {
    const wiki = await startPrivate()
    const url = await pageWithPicture(wiki, 'docs/open')
    const cookie = await cookieOf(wiki, wiki.admin.token)

    expect((await read(wiki, url)).status).toBe(401)
    for (const path of [url, `${url}?size=thumb`]) {
      for (const method of ['GET', 'HEAD']) {
        const answer = await read(wiki, path, { cookie, method })
        expect(answer.status).toBe(200)
        // Neither a shared cache nor the next person at the browser gets it.
        expect(answer.headers.get('cache-control')).toBe('private, no-store')
        expect(answer.headers.get('cross-origin-resource-policy')).toBe('same-origin')
        // Opened by itself, a file has no origin and runs nothing, so it cannot use the cookie.
        // Nor can a page of another origin put it in a frame, where nothing but this header would stop it.
        expect(answer.headers.get('content-security-policy'))
          .toBe("default-src 'none'; style-src 'unsafe-inline'; sandbox; frame-ancestors 'self'")
        expect(answer.headers.get('x-content-type-options')).toBe('nosniff')
      }
    }
    expect(new Uint8Array(await (await read(wiki, url, { cookie })).arrayBuffer())).toEqual(PNG)

    // A proxy in front of the wiki may have a password of its own, which the browser sends along.
    expect((await read(wiki, url, { cookie, headers: { authorization: 'Basic cHJveHk6cHJveHk=' } })).status).toBe(200)
    // A bearer token is taken at its word: a refused one is not made good by the cookie.
    expect((await read(wiki, url, { cookie, token: 'not-a-token' })).status).toBe(401)
    // A refusal is not kept either, or it would outlast signing in.
    const missing = await read(wiki, '/assets/nothing.thumb.webp', { cookie })
    expect([missing.status, missing.headers.get('cache-control')]).toEqual([404, 'no-store'])
  }, TIMEOUT_MS)

  test('is HttpOnly, for /assets only, strictly same-site, and as long as the token', async () => {
    const wiki = await startWiki({})
    const lifetime = claimsOf(wiki.admin.token).exp - Math.floor(Date.now() / 1000)
    const [session, live] = (await askForCookie(wiki, wiki.admin.token)).headers.getSetCookie() as [string, string]

    expect(session).toStartWith('kawaii_asset=')
    expect(session).toContain('; HttpOnly;')
    expect(live).toStartWith('kawaii_asset_live=')
    expect(live).not.toContain('HttpOnly')
    for (const cookie of [session, live]) {
      expect(cookie).toContain('; SameSite=Strict; Path=/assets; Max-Age=')
      expect(cookie).not.toContain('Secure')
      const maxAge = Number(/Max-Age=(\d+)/.exec(cookie)![1])
      expect(Math.abs(maxAge - lifetime)).toBeLessThanOrEqual(2)
    }
    const overHttps = await askForCookie(wiki, wiki.admin.token, { origin: 'https://wiki.example.com' })
    for (const cookie of overHttps.headers.getSetCookie()) expect(cookie).toEndWith('; Secure')

    // Signing out takes both away, and needs no token.
    const gone = await wiki.send('DELETE', '/api/auth/asset-session', { headers: { origin: 'https://wiki.example.com' } })
    expect(gone.status).toBe(204)
    expect(gone.headers.getSetCookie()).toEqual([
      'kawaii_asset=; HttpOnly; SameSite=Strict; Path=/assets; Max-Age=0; Secure',
      'kawaii_asset_live=; SameSite=Strict; Path=/assets; Max-Age=0; Secure',
    ])
  }, TIMEOUT_MS)

  test('gives each reader exactly what their token gives', async () => {
    const wiki = await startWiki({})
    const member = await wiki.register('member')
    const outsider = await wiki.register('outsider')
    const open = await pageWithPicture(wiki, 'docs/open')
    const restricted = await pageWithPicture(wiki, 'docs/secret')
    await wiki.restrict('docs/secret', [
      { subjectType: 'user', subjectId: wiki.admin.id, role: 'editor' },
      { subjectType: 'user', subjectId: member.id, role: 'viewer' },
    ])
    const draft = await pageWithPicture(wiki, 'docs/draft', 'draft')
    await wiki.must('POST', '/api/spaces', { token: wiki.admin.token, body: { key: 'team', name: 'Team', access: 'members' } })
    const closed = await pageWithPicture(wiki, 'team/notes')

    const statuses: Record<string, number[]> = {}
    for (const [name, account] of Object.entries({ admin: wiki.admin, member, outsider })) {
      const cookie = await cookieOf(wiki, account.token)
      statuses[name] = []
      for (const url of [open, restricted, draft, closed]) {
        const byCookie = (await read(wiki, url, { cookie })).status
        expect(byCookie).toBe((await read(wiki, url, { token: account.token })).status)
        statuses[name].push(byCookie)
      }
    }
    expect(statuses.admin).toEqual([200, 200, 200, 200])
    expect(statuses.member).toEqual([200, 200, 404, 404])
    expect(statuses.outsider).toEqual([200, 404, 404, 404])
    // Without either, as before.
    expect([(await read(wiki, open)).status, (await read(wiki, restricted)).status]).toEqual([200, 404])

    // A neighbouring subdomain can plant the cookies of an account of its own ahead of the reader's.
    // The reader then gets what that account may open, and no more.
    const planted = `${await cookieOf(wiki, outsider.token)}; ${await cookieOf(wiki, wiki.admin.token)}`
    expect([(await read(wiki, open, { cookie: planted })).status, (await read(wiki, restricted, { cookie: planted })).status])
      .toEqual([200, 404])

    // Taking somebody off a restriction holds for a cookie that they already have.
    const cookie = await cookieOf(wiki, member.token)
    await wiki.restrict('docs/secret', [{ subjectType: 'user', subjectId: wiki.admin.id, role: 'editor' }])
    expect((await read(wiki, restricted, { cookie })).status).toBe(404)
  }, TIMEOUT_MS)

  test('signs in no request but the reading of a file', async () => {
    const wiki = await startPrivate()
    const url = await pageWithPicture(wiki, 'docs/open')
    const cookie = await cookieOf(wiki, wiki.admin.token)
    // Routes that wait for events or call other sites.
    const skipped = ['/assets/*', '/api/events', '/api/collab', '/api/presence', '/api/unfurl', '/api/youtube/latest']
    const routes = wiki.app.routes
      .filter(({ method, path }) => method !== 'WS' && !skipped.some((prefix) => path.startsWith(prefix)))
      // Its own answer is the same for everybody, and it takes the cookie away.
      .filter(({ method, path }) => !(method === 'DELETE' && path === '/api/auth/asset-session'))
    expect(routes.length).toBeGreaterThan(150)

    const answer = async (method: string, path: string, credentials: Reader): Promise<number> => {
      const response = await read(wiki, path, { ...credentials, method: method === 'ALL' ? 'POST' : method })
      await response.body?.cancel()
      return response.status
    }
    let refused = 0
    for (const { method, path } of routes) {
      const target = path.replace(/:\w+/g, 'unknown-value-0000').replace('*', 'unknown')
      const anonymous = await answer(method, target, {})
      expect(`${method} ${path}: ${await answer(method, target, { cookie })}`).toBe(`${method} ${path}: ${anonymous}`)
      if (anonymous === 401) refused += 1
    }
    // With the token these answer otherwise, so the comparison would have noticed.
    expect(refused).toBeGreaterThan(30)

    expect((await read(wiki, '/api/auth/me', { token: wiki.admin.token })).status).toBe(200)
    expect((await read(wiki, '/api/auth/me', { cookie })).status).toBe(401)
    // The cookie cannot renew itself.
    expect((await read(wiki, '/api/auth/asset-session', { cookie, method: 'POST' })).status).toBe(401)
    // What it holds is no token for anything else.
    const value = /kawaii_asset=([^;]+)/.exec(cookie)![1]!
    expect((await read(wiki, '/api/auth/me', { token: value })).status).toBe(401)
    expect((await read(wiki, url, { token: value })).status).toBe(401)
    // Only the file route counts it, however the address is written and whatever the method.
    expect((await read(wiki, '/assets/../api/auth/me', { cookie })).status).toBe(401)
    expect((await read(wiki, url, { cookie, method: 'DELETE' })).status).not.toBe(200)
    expect((await read(wiki, url, { cookie })).status).toBe(200)
  }, TIMEOUT_MS)

  test('takes nothing but the whole pair that the server made', async () => {
    const wiki = await startPrivate()
    const url = await pageWithPicture(wiki, 'docs/open')
    const [session, live] = (await cookieOf(wiki, wiki.admin.token)).split('; ') as [string, string]
    const status = async (cookie: string): Promise<number> => (await read(wiki, url, { cookie })).status

    expect(await status(`${session}; ${live}`)).toBe(200)
    // The web app deletes the second one when somebody signs out.
    expect(await status(session)).toBe(401)
    expect(await status(live)).toBe(401)
    expect(await status(`${session}; kawaii_asset_live=guess`)).toBe(401)
    const hashOf = (half: string): string => createHash('sha256').update(half).digest('base64url')
    const [payload, signature] = session.slice('kawaii_asset='.length).split('.') as [string, string]
    // The second one is not made from the first, so deleting it cannot be undone.
    const [, otherLive] = (await cookieOf(wiki, wiki.admin.token)).split('; ') as [string, string]
    expect(otherLive).not.toBe(live)
    expect(await status(`${session}; ${otherLive}`)).toBe(401)
    expect(await status(`${session}; kawaii_asset_live=${hashOf(session.slice('kawaii_asset='.length))}`)).toBe(401)
    for (const value of [`${payload}.${signature.slice(0, -2)}AA`, `${payload}.`, 'not.a.value', wiki.admin.token]) {
      expect(await status(`kawaii_asset=${value}; ${live}`)).toBe(401)
    }
    // Claims of an attacker's own, with a second half that fits them.
    const forged = Buffer.from(JSON.stringify([wiki.admin.id, Date.now(), 9e9, hashOf('chosen')])).toString('base64url')
    expect(await status(`kawaii_asset=${forged}.${signature}; kawaii_asset_live=chosen`)).toBe(401)
    // Signed with the secret of another wiki, or past its time.
    const claims = claimsOf(wiki.admin.token)
    const current = { userId: claims.sub, sessionAt: claims.iatMs, expiresAt: claims.exp }
    const made = (secret: string, expiresAt: number): string =>
      createAssetSessions(secret).cookies({ ...current, expiresAt }, false).map((cookie) => cookie.split(';')[0]).join('; ')
    expect(await status(made(wiki.env.jwtSecret, claims.exp))).toBe(200)
    expect(await status(made('another-secret', claims.exp))).toBe(401)
    expect(await status(made(wiki.env.jwtSecret, Math.floor(Date.now() / 1000) - 1))).toBe(401)
    // A cookie of the same name from a parent domain does not shut the right one out.
    expect(await status(`kawaii_asset=planted.value; ${session}; kawaii_asset_live=x; ${live}`)).toBe(200)
  }, TIMEOUT_MS)

  test('is not taken from a page of another origin', async () => {
    const wiki = await startPrivate()
    const url = await pageWithPicture(wiki, 'docs/open')
    const cookie = await cookieOf(wiki, wiki.admin.token)
    const status = async (headers: Record<string, string>): Promise<number> => (await read(wiki, url, { cookie, headers })).status

    expect(await status({ 'sec-fetch-site': 'same-origin' })).toBe(200)
    // Typed into the address bar.
    expect(await status({ 'sec-fetch-site': 'none' })).toBe(200)
    // A neighbouring subdomain, which `SameSite=Strict` lets through.
    for (const site of ['same-site', 'cross-site']) {
      expect(await status({ 'sec-fetch-site': site, 'sec-fetch-mode': 'no-cors', 'sec-fetch-dest': 'image' })).toBe(401)
      expect(await status({ 'sec-fetch-site': site, 'sec-fetch-mode': 'navigate', 'sec-fetch-dest': 'iframe' })).toBe(401)
      expect(await status({ 'sec-fetch-site': site })).toBe(401)
    }
    expect(await status({ origin: 'https://other.example.com' })).toBe(401)
    // And CORS lets such a page neither set the cookie nor take it away.
    for (const method of ['OPTIONS', 'POST', 'DELETE']) {
      const answer = await wiki.app.handle(new Request('http://localhost/api/auth/asset-session', {
        method, headers: { origin: 'https://other.example.com', 'access-control-request-method': 'DELETE' },
      }))
      expect(answer.headers.get('access-control-allow-credentials')).toBeNull()
    }
    // Somebody follows a link to the file from their chat.
    expect(await status({ 'sec-fetch-site': 'same-site', 'sec-fetch-mode': 'navigate', 'sec-fetch-dest': 'document' })).toBe(200)
  }, TIMEOUT_MS)

  test('is given to a person who is signed in, and to no key', async () => {
    const wiki = await startPrivate()
    const url = await pageWithPicture(wiki, 'docs/open')
    const { secret } = await wiki.must('POST', '/api/admin/api-keys', { token: wiki.admin.token, body: { name: 'bot', role: 'admin' } })
    const personal = await wiki.must('POST', '/api/me/api-keys', { token: wiki.admin.token, body: { name: 'mine', scopes: ['page:read'] } })
    const claims = claimsOf(wiki.admin.token)
    const signer = jwtPlugin({ name: 'jwt', secret: wiki.env.jwtSecret }).decorator.jwt
    const signed = (more: Record<string, unknown>): Promise<string> => signer.sign({ sub: claims.sub, iatMs: claims.iatMs, ...more })
    const now = Math.floor(Date.now() / 1000)

    for (const token of [
      undefined, secret as string, personal.secret as string,
      // Signed in as far as the second factor, past its time, and without one.
      await signed({ mfaSetup: true, exp: now + 60 }), await signed({ exp: now - 60 }), await signed({}),
    ]) {
      const answer = await askForCookie(wiki, token)
      expect(answer.status).toBe(401)
      expect(answer.headers.getSetCookie()).toEqual([])
    }
    // A key goes on reading files with its header.
    expect((await read(wiki, url, { token: secret as string })).status).toBe(200)
  }, TIMEOUT_MS)

  test('stops with the session: password, deactivation, expiry', async () => {
    const wiki = await startPrivate()
    const url = await pageWithPicture(wiki, 'docs/open')
    const signIn = async (email: string, password: string): Promise<string> =>
      (await wiki.must('POST', '/api/auth/login', { body: { email, password } })).token as string
    const statuses = async (token: string, cookie: string): Promise<number[]> =>
      [(await read(wiki, url, { token })).status, (await read(wiki, url, { cookie })).status]
    const later = (): Promise<unknown> => Bun.sleep(5)

    const own = await wiki.register('own')
    const reset = await wiki.register('reset')
    const gone = await wiki.register('gone')
    const ownCookie = await cookieOf(wiki, own.token)
    const resetCookie = await cookieOf(wiki, reset.token)
    const goneCookie = await cookieOf(wiki, gone.token)
    expect(await statuses(own.token, ownCookie)).toEqual([200, 200])
    await later()

    await wiki.must('PUT', '/api/auth/password', { token: own.token, body: { currentPassword: 'password', newPassword: 'another-password' } })
    expect(await statuses(own.token, ownCookie)).toEqual([401, 401])
    await later()
    const again = await signIn('own@example.com', 'another-password')
    expect(await statuses(again, await cookieOf(wiki, again))).toEqual([200, 200])
    // A token that no longer holds gets no cookie either.
    expect((await askForCookie(wiki, own.token)).status).toBe(401)

    await wiki.must('PUT', '/api/admin/users/password', { token: wiki.admin.token, body: { userId: reset.id, password: 'set-by-admin' } })
    expect(await statuses(reset.token, resetCookie)).toEqual([401, 401])

    await wiki.must('POST', '/api/admin/users/deactivate', { token: wiki.admin.token, body: { userId: gone.id } })
    expect(await statuses(gone.token, goneCookie)).toEqual([401, 401])

    const adminCookie = await cookieOf(wiki, wiki.admin.token)
    setSystemTime(new Date(claimsOf(wiki.admin.token).exp * 1000 + 1_000))
    expect(await statuses(wiki.admin.token, adminCookie)).toEqual([401, 401])
  }, TIMEOUT_MS)

  test('is not held back as anonymous reading is', async () => {
    const wiki = await startPrivate()
    const url = await pageWithPicture(wiki, 'docs/open')
    const cookie = await cookieOf(wiki, wiki.admin.token)
    const statusesOf = async (credentials: Reader): Promise<Set<number>> => {
      const statuses = new Set<number>()
      for (let at = 0; at < 130; at += 1) statuses.add((await read(wiki, url, credentials)).status)
      return statuses
    }
    // A page full of pictures, or an office behind one address.
    expect(await statusesOf({ cookie })).toEqual(new Set([200]))
    // A cookie that is not good counts as none.
    expect(await statusesOf({ cookie: 'kawaii_asset=a.b; kawaii_asset_live=c' })).toEqual(new Set([401, 429]))
  }, TIMEOUT_MS)
})

/** A directory with one person in it. */
const directory: LdapConnector = async () => ({
  bind: async (_dn, password) => password !== '',
  search: async () => [{
    dn: 'uid=ann,ou=people,dc=test',
    attributes: new Map([['uid', ['ann']], ['entryuuid', ['uuid-ann']], ['mail', ['ann@example.com']], ['displayname', ['Ann']]]),
  }],
  close: async () => {},
})

/** A security key that signs one assertion, as a browser hands it over. */
const passkeyFor = (wiki: Wiki, userId: string) => {
  const { publicKey, privateKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' })
  const { x, y } = publicKey.export({ format: 'jwk' })
  // The key as COSE writes it: kty 2, alg -7, curve 1, x, y.
  const cose = Buffer.concat([
    Buffer.from('a5010203262001215820', 'hex'), Buffer.from(x!, 'base64url'),
    Buffer.from('225820', 'hex'), Buffer.from(y!, 'base64url'),
  ])
  const id = Buffer.from('test-credential').toString('base64url')
  wiki.db.insert(passkeys).values({
    id, userId, name: 'Key', publicKey: cose.toString('base64url'), counter: 0, transports: '[]',
    deviceType: 'singleDevice', backedUp: false, createdAt: Date.now(), lastUsedAt: null,
  }).run()
  return (challenge: string) => {
    const client = Buffer.from(JSON.stringify({ type: 'webauthn.get', challenge, origin: 'http://localhost' }))
    // Relying party, flags for a present and verified user, counter.
    const authenticator = Buffer.concat([createHash('sha256').update('localhost').digest(), Buffer.from([5, 0, 0, 0, 1])])
    const signature = sign('sha256', Buffer.concat([authenticator, createHash('sha256').update(client).digest()]), privateKey)
    return {
      id, rawId: id, type: 'public-key', clientExtensionResults: {},
      response: {
        clientDataJSON: client.toString('base64url'),
        authenticatorData: authenticator.toString('base64url'),
        signature: signature.toString('base64url'),
      },
    }
  }
}

describe('the cookie for files, after each way of signing in', () => {
  /** The token of a sign-in gets a cookie that reads a picture of a private wiki. */
  const expectPictures = async (wiki: Wiki, url: string, token: unknown): Promise<void> => {
    expect(typeof token).toBe('string')
    expect((await read(wiki, url, { cookie: await cookieOf(wiki, token as string) })).status).toBe(200)
  }

  test('a password, a second factor and a passkey', async () => {
    const wiki = await startPrivate()
    const url = await pageWithPicture(wiki, 'docs/open')
    const login = (body: Record<string, string>) => wiki.must('POST', '/api/auth/login', { body })
    const credentials = { email: 'ann@example.com', password: 'password' }

    await expectPictures(wiki, url, (await wiki.register('ann')).token)
    await expectPictures(wiki, url, (await login(credentials)).token)

    await wiki.must('PUT', '/api/admin/settings', { token: wiki.admin.token, body: { requireTwoFactor: true } })
    const { setupToken } = await login(credentials)
    // The password alone gets no cookie.
    expect((await askForCookie(wiki, setupToken as string)).status).toBe(401)
    const { secret } = await wiki.must('POST', '/api/auth/totp/setup', { body: { setupToken } })
    const code = totpCode(secret as string)
    await expectPictures(wiki, url, (await wiki.must('POST', '/api/auth/totp/enable', { body: { setupToken, code } })).token)
    await expectPictures(wiki, url, (await login({ ...credentials, totpCode: code })).token)

    const ann = (await wiki.userByEmail('ann@example.com'))!
    const assertion = passkeyFor(wiki, ann.id)
    const { options } = await wiki.must('POST', '/api/auth/passkeys/login/options', { body: {} })
    const signedIn = await wiki.must('POST', '/api/auth/passkeys/login/verify', { body: { response: assertion(options.challenge as string) } })
    await expectPictures(wiki, url, signedIn.token)
  }, TIMEOUT_MS)

  test('LDAP', async () => {
    const wiki = await startPrivate({
      LDAP_ENABLED: 'true', LDAP_URL: 'ldaps://directory.example.com', LDAP_BIND_DN: 'cn=svc,dc=test',
      LDAP_BIND_PASSWORD: 'service-secret-value', LDAP_BASE_DN: 'ou=people,dc=test', LDAP_EMAIL_DOMAINS: 'example.com',
    }, { ldapConnector: directory })
    const url = await pageWithPicture(wiki, 'docs/open')
    const signedIn = await wiki.must('POST', '/api/auth/ldap/ldap/login', { body: { username: 'ann', password: 'password' } })
    await expectPictures(wiki, url, signedIn.token)
  }, TIMEOUT_MS)

  test('SAML, until its sessions are ended', async () => {
    const idp = generateKeys()
    const wiki = await startPrivate({
      SAML_ENABLED: 'true', SAML_IDP_SSO_URL: IDP_SSO_URL, SAML_IDP_ENTITY_ID: IDP_ENTITY_ID, SAML_IDP_CERT: idp.publicKey,
      SAML_EMAIL_DOMAINS: 'example.com',
    })
    const url = await pageWithPicture(wiki, 'docs/open')
    const token = (await samlSignIn(wiki, idp.privateKey))!
    await expectPictures(wiki, url, token)

    const cookie = await cookieOf(wiki, token)
    await Bun.sleep(5)
    await wiki.must('POST', '/api/admin/identity/providers/saml/end-sessions', { token: wiki.admin.token })
    expect((await read(wiki, url, { cookie })).status).toBe(401)
  }, TIMEOUT_MS)

  test('OpenID Connect', async () => {
    openIdProvider()
    const wiki = await startPrivate({}, {
      oidcProviders: [{
        id: 'corp', label: 'Corp', issuer: ISSUER, clientId: 'wiki', clientSecret: 'secret',
        redirectUri: 'http://localhost/api/auth/oidc/corp/callback', scopes: ['openid', 'email'],
        allowRegistration: true, allowedEmailDomains: [], defaultRole: 'viewer',
      }],
    })
    const url = await pageWithPicture(wiki, 'docs/open')
    const started = await wiki.send('GET', '/api/auth/oidc/corp/start')
    const provider = new URL(started.headers.get('location')!)
    const back = `/api/auth/oidc/corp/callback?code=${provider.searchParams.get('nonce')}&state=${provider.searchParams.get('state')}`
    const done = await wiki.send('GET', back, { headers: { cookie: jarOf(started.headers) } })
    await expectPictures(wiki, url, done.headers.get('location')!.split('#token=')[1])
  }, TIMEOUT_MS)

  test('the account that sets up a new wiki', async () => {
    // startWiki registers an account, so this one begins with an empty database of its own.
    const wiki = await startWiki({})
    wiki.db.delete(users).run()
    const { token } = await wiki.must('POST', '/api/setup/complete', {
      body: {
        email: 'first@example.com', name: 'First', password: 'password', siteTitle: 'Wiki',
        theme: 'system', tokenizer: 'unicode61', sampleContent: false,
      },
    })
    expect((await askForCookie(wiki, token as string)).status).toBe(204)
  }, TIMEOUT_MS)
})
