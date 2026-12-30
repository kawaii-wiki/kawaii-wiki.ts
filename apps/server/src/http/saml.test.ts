/** SAML sign-in through the app: what gets in, and everything that must not. */
import { afterEach, describe, expect, setSystemTime, test } from 'bun:test'
import { inflateRawSync } from 'node:zlib'
import {
  type AssertionValues,
  type Signing,
  IDP_ENTITY_ID,
  IDP_SSO_URL,
  SHA1,
  assertionXml,
  generateKeys,
  responseXml,
  signElement,
  signedResponse,
} from '../services/identity/saml-test-support.ts'
import { type Wiki, closeWikis, startWiki } from './identity-test-support.ts'

const TIMEOUT_MS = 60_000
const idp = generateKeys()
const attacker = generateKeys()

const settings = (more: Record<string, string> = {}): Record<string, string> => ({
  SAML_ENABLED: 'true',
  SAML_IDP_SSO_URL: IDP_SSO_URL,
  SAML_IDP_ENTITY_ID: IDP_ENTITY_ID,
  SAML_IDP_CERT: idp.publicKey,
  SAML_EMAIL_DOMAINS: 'example.com',
  SAML_GROUP_MAP: 'Finance=finance',
  SAML_ROLE_MAP: 'Wiki editors=editor',
  ...more,
})

afterEach(closeWikis)

const cookieOf = (header: string | null): string => header!.split(';')[0]!

/** Ask to sign in, as a browser does, and read the request that goes to the provider. */
const begin = async (wiki: Wiki, redirect?: string) => {
  const response = await wiki.send('GET', `/api/auth/saml/start${redirect === undefined ? '' : `?redirect=${encodeURIComponent(redirect)}`}`)
  expect(response.status).toBe(302)
  const url = new URL(response.headers.get('location')!)
  expect(url.origin + url.pathname).toBe(IDP_SSO_URL)
  const request = inflateRawSync(Buffer.from(url.searchParams.get('SAMLRequest')!, 'base64')).toString('utf8')
  const requestId = /\sID="([^"]+)"/.exec(request)![1]!
  const origin = wiki.env.auth.publicOrigin
  const values: AssertionValues = {
    requestId,
    acsUrl: `${origin}/api/auth/saml/saml/acs`,
    audience: `${origin}/api/auth/saml/saml/metadata`,
  }
  return { values, setCookie: response.headers.get('set-cookie')!, cookie: cookieOf(response.headers.get('set-cookie')) }
}

const post = (wiki: Wiki, xml: string) => wiki.send('POST', '/api/auth/saml/saml/acs', {
  headers: { 'content-type': 'application/x-www-form-urlencoded' },
  body: new URLSearchParams({ SAMLResponse: Buffer.from(xml).toString('base64') }).toString(),
})

const finish = (wiki: Wiki, location: string, cookie?: string) =>
  wiki.send('GET', location, cookie ? { headers: { cookie } } : {})

const tokenOf = (location: string): string | null => /#token=(.+)$/.exec(location)?.[1] ?? null

/** The whole way through. Returns where the browser ends up. */
const signIn = async (
  wiki: Wiki,
  more: Partial<AssertionValues> = {},
  { redirect, signing }: { redirect?: string; signing?: Signing } = {},
): Promise<string> => {
  const { values, cookie } = await begin(wiki, redirect)
  const received = await post(wiki, signedResponse({ ...values, ...more }, idp.privateKey, signing))
  const next = received.headers.get('location')!
  if (!next.startsWith('/api/')) return next
  return (await finish(wiki, next, cookie)).headers.get('location')!
}

/** A response that must not get in: returns why, as the audit log has it. */
const refused = async (wiki: Wiki, forge: (values: AssertionValues) => string): Promise<string> => {
  const { values } = await begin(wiki)
  const before = (await wiki.users()).length
  const received = await post(wiki, forge(values))
  expect(received.status).toBe(303)
  expect(received.headers.get('location')).toBe('/_login?ssoError=failed')
  expect(await wiki.users()).toHaveLength(before)
  return String(wiki.audits('auth.saml.failed').at(-1)!.reason)
}

const attackerValues = (values: AssertionValues): AssertionValues =>
  ({ ...values, nameId: 'subject-mallory', attributes: { email: ['mallory@example.com'] } })

const assertionOf = (xml: string): string => /<saml:Assertion[\s\S]*<\/saml:Assertion>/.exec(xml)![0]

describe('SAML sign-in', () => {
  test('makes an account, maps its groups and keeps the path that was asked for', async () => {
    const wiki = await startWiki(settings())
    const location = await signIn(wiki, {
      attributes: { email: ['ann@example.com'], displayName: ['Ann Lee'], groups: ['Finance', 'Wiki editors', 'Unmapped'] },
    }, { redirect: '/docs/intro' })
    expect(location.startsWith('/_login?redirect=%2Fdocs%2Fintro#token=')).toBe(true)
    const token = tokenOf(location)!
    const me = await wiki.must('GET', '/api/auth/me', { token })
    expect(me.user).toMatchObject({ email: 'ann@example.com', name: 'Ann Lee', role: 'editor' })
    expect((await wiki.userByEmail('ann@example.com'))!.groups.sort()).toEqual(['editors', 'finance'])

    // The next sign-in is the same account, and follows the groups that the provider names now.
    await wiki.must('POST', '/api/admin/groups', { token: wiki.admin.token, body: { key: 'by-hand', name: 'By hand' } })
    await wiki.must('POST', '/api/admin/groups/members', { token: wiki.admin.token, body: { userId: me.user.id, groupKey: 'by-hand' } })
    const again = await wiki.must('GET', '/api/auth/me', { token: tokenOf(await signIn(wiki))! })
    expect(again.user).toMatchObject({ id: me.user.id, role: 'viewer' })
    expect((await wiki.userByEmail('ann@example.com'))!.groups.sort()).toEqual(['by-hand', 'viewers'])
    expect(wiki.audits('auth.saml.login')).toHaveLength(2)
    expect(JSON.stringify(wiki.logs)).not.toContain(token)
  }, TIMEOUT_MS)

  test('leaves a membership that an administrator gave by hand', async () => {
    const wiki = await startWiki(settings())
    await signIn(wiki, { attributes: { email: ['ann@example.com'], groups: ['Finance'] } })
    const ann = (await wiki.userByEmail('ann@example.com'))!
    await wiki.must('POST', '/api/admin/groups/members', { token: wiki.admin.token, body: { userId: ann.id, groupKey: 'finance' } })
    await signIn(wiki)
    expect((await wiki.userByEmail('ann@example.com'))!.groups).toContain('finance')
  }, TIMEOUT_MS)

  test('describes itself to the provider', async () => {
    const wiki = await startWiki(settings())
    const metadata = await wiki.send('GET', '/api/auth/saml/saml/metadata')
    expect(metadata.status).toBe(200)
    expect(metadata.headers.get('content-type')).toContain('application/samlmetadata+xml')
    expect(metadata.text).toContain('entityID="http://localhost/api/auth/saml/saml/metadata"')
    expect(metadata.text).toContain('Location="http://localhost/api/auth/saml/saml/acs"')
    expect(metadata.text).toContain('WantAssertionsSigned="true"')
    expect((await wiki.send('GET', '/api/auth/saml/other/metadata')).status).toBe(404)
    const providers = (await wiki.must('GET', '/api/auth/providers')).providers
    expect(providers).toEqual([{ id: 'saml', label: 'SAML', kind: 'saml', type: 'saml', loginUrl: '/api/auth/saml/start' }])
    expect((await wiki.must('GET', '/api/auth/discovery?email=someone@Example.com')).providers).toEqual(['saml'])
    expect((await wiki.must('GET', '/api/auth/discovery?email=someone@other.test')).providers).toEqual([])
  }, TIMEOUT_MS)

  test('refuses an unsigned response, an unsigned assertion and another key', async () => {
    const wiki = await startWiki(settings())
    await refused(wiki, (values) => signedResponse(values, idp.privateKey, { response: false }))
    await refused(wiki, (values) => signedResponse(values, idp.privateKey, { assertion: false }))
    await refused(wiki, (values) => signedResponse(values, idp.privateKey, { response: false, assertion: false }))
    await refused(wiki, (values) => signedResponse(values, attacker.privateKey))
    await refused(wiki, (values) => signedResponse(values, idp.privateKey).replace('ann@example.com', 'eve@example.com'))
    // Where only the assertion has to be signed, it still has to be.
    const lenient = await startWiki(settings({ SAML_WANT_RESPONSE_SIGNED: 'false' }))
    await refused(lenient, (values) => signedResponse(values, idp.privateKey, { assertion: false }))
    await refused(lenient, (values) => signedResponse(values, idp.privateKey, { response: false, assertion: false }))
    expect(tokenOf(await signIn(lenient, {}, { signing: { response: false } }))).not.toBeNull()
  }, TIMEOUT_MS)

  test('refuses signature wrapping around a signed assertion', async () => {
    const wiki = await startWiki(settings({ SAML_WANT_RESPONSE_SIGNED: 'false' }))
    const signedAssertion = (values: AssertionValues) =>
      assertionOf(signElement(responseXml(values, assertionXml(values, '_victim')), 'Assertion', idp.privateKey))
    const forged = (values: AssertionValues, id = '_forged') => assertionXml(attackerValues(values), id)

    // Beside the signed one, before and after it.
    await refused(wiki, (values) => responseXml(values, forged(values) + signedAssertion(values)))
    await refused(wiki, (values) => responseXml(values, signedAssertion(values) + forged(values)))
    // The signed one tucked into the forged one.
    await refused(wiki, (values) => responseXml(values, forged(values)
      .replace('</saml:Conditions>', `</saml:Conditions><saml:Advice>${signedAssertion(values)}</saml:Advice>`)))
    // Its signature moved to a forged assertion of the same id, the original kept elsewhere.
    await refused(wiki, (values) => {
      const original = signedAssertion(values)
      const signature = /<Signature[\s\S]*<\/Signature>/.exec(original)![0]
      const moved = forged(values, '_victim').replace('</saml:Issuer>', `</saml:Issuer>${signature}`)
      return responseXml(values, moved).replace(
        '<samlp:Status>',
        `<samlp:Extensions>${original.replace(signature, '')}</samlp:Extensions><samlp:Status>`,
      )
    })
    // A forged response around the signed one.
    await refused(wiki, (values) => {
      const signed = signedResponse(values, idp.privateKey, { response: true, assertion: false })
      return responseXml(values, forged(values)).replace('<samlp:Status>', `<samlp:Extensions>${signed}</samlp:Extensions><samlp:Status>`)
    })
    expect((await wiki.users()).map(({ email }) => email)).toEqual(['admin@example.com'])
  }, TIMEOUT_MS)

  test('reads a name whole around a comment', async () => {
    const wiki = await startWiki(settings())
    const { values, cookie } = await begin(wiki)
    const xml = signedResponse({ ...values, nameId: 'ann@example.com.evil.test', attributes: {} }, idp.privateKey)
      .replace('ann@example.com.evil.test', 'ann@example.com<!---->.evil.test')
    const received = await post(wiki, xml)
    const next = received.headers.get('location')!
    const location = next.startsWith('/api/') ? (await finish(wiki, next, cookie)).headers.get('location')! : next
    expect(tokenOf(location)).toBeNull()
    expect((await wiki.users()).map(({ email }) => email)).toEqual(['admin@example.com'])
  }, TIMEOUT_MS)

  test('accepts a response once, and only one that answers a request', async () => {
    const wiki = await startWiki(settings())
    const first = await begin(wiki)
    const xml = signedResponse(first.values, idp.privateKey)
    const received = await post(wiki, xml)
    expect(received.headers.get('location')!.startsWith('/api/auth/saml/saml/finish?ticket=')).toBe(true)
    expect((await post(wiki, xml)).headers.get('location')).toBe('/_login?ssoError=failed')
    await refused(wiki, (values) => signedResponse({ ...values, requestId: '_never-asked' }, idp.privateKey))
    await refused(wiki, (values) => signedResponse({ ...values, requestId: null }, idp.privateKey))

    // An assertion id that was seen before, for a request that is new.
    const replayed = (values: AssertionValues) => signElement(
      signElement(responseXml(values, assertionXml(values, '_same')), 'Assertion', idp.privateKey), 'Response', idp.privateKey)
    const second = await begin(wiki)
    expect((await post(wiki, replayed(second.values))).headers.get('location')!.startsWith('/api/')).toBe(true)
    await refused(wiki, replayed)
  }, TIMEOUT_MS)

  test('refuses a response for another service, address, issuer or time', async () => {
    const wiki = await startWiki(settings())
    const change = (more: Partial<AssertionValues>) => (values: AssertionValues) => signedResponse({ ...values, ...more }, idp.privateKey)
    await refused(wiki, change({ audience: 'https://other.example.com' }))
    expect(await refused(wiki, change({ recipient: 'https://other.example.com/acs' }))).toBe('recipient')
    expect(await refused(wiki, change({ destination: 'https://other.example.com/acs' }))).toBe('destination')
    expect(await refused(wiki, change({ destination: null }))).toBe('destination')
    await refused(wiki, change({ issuer: 'https://other.example.com' }))
    await refused(wiki, change({ notOnOrAfter: -120 }))
    await refused(wiki, change({ notBefore: 120 }))
    // Within the clock skew that is allowed.
    expect(tokenOf(await signIn(wiki, { notBefore: 30 }))).not.toBeNull()
  }, TIMEOUT_MS)

  test('refuses SHA-1, a document type and what is not a response', async () => {
    const wiki = await startWiki(settings())
    expect(await refused(wiki, (values) => signedResponse(values, idp.privateKey, { algorithm: SHA1 }))).toBe('weak-algorithm')
    expect(await refused(wiki, (values) => `<!DOCTYPE x [<!ENTITY e "e">]>${signedResponse(values, idp.privateKey)}`)).toBe('doctype')
    expect(await refused(wiki, () => 'not xml at all <')).toMatch(/not-/)
    expect((await wiki.send('POST', '/api/auth/saml/saml/acs', { body: 'SAMLResponse=' })).headers.get('location'))
      .toBe('/_login?ssoError=failed')
    const huge = await wiki.send('POST', '/api/auth/saml/saml/acs', { body: `SAMLResponse=${'A'.repeat(600_000)}` })
    expect(huge.headers.get('location')).toBe('/_login?ssoError=failed')
  }, TIMEOUT_MS)

  test('checks no signature of a response with more nodes than a real one has', async () => {
    const wiki = await startWiki(settings())
    const stuffed = (inner: string) => (values: AssertionValues) =>
      signedResponse(values, idp.privateKey).replace('</samlp:Response>', `${inner}</samlp:Response>`)
    const many = (count: number, one: (index: number) => string) => Array.from({ length: count }, (_, index) => one(index)).join('')
    // Every kind of node counts, and none of these needs many characters.
    for (const inner of [
      '<a/>'.repeat(5000),
      '<a/>'.repeat(20_000),
      `<a${many(5000, (index) => ` a${index}=""`)}/>`,
      `<a${many(5000, (index) => ` xmlns:n${index}="u"`)}/>`,
      'a<!---->'.repeat(2500),
      '<?a?><![CDATA[a]]>'.repeat(2500),
    ]) expect(await refused(wiki, stuffed(inner))).toBe('too-many-nodes')
  }, TIMEOUT_MS)

  test('checks no signature of a response that costs far more to check than to send', async () => {
    const wiki = await startWiki(settings())
    const long = 'u'.repeat(10_000)
    const { values } = await begin(wiki)
    const signed = signedResponse(values, idp.privateKey)
    const inRoot = (attribute: string) => signed.replace('<samlp:Response ', `<samlp:Response ${attribute} `)
    const inside = (content: string) => signed.replace('</samlp:Response>', `${content}</samlp:Response>`)
    const why = async (xml: string): Promise<string> => {
      expect((await post(wiki, xml)).headers.get('location')).toBe('/_login?ssoError=failed')
      return String(wiki.audits('auth.saml.failed').at(-1)!.reason)
    }
    const shapes = [
      // A namespace declaration is written again on every element that uses it.
      ['long-namespace', inRoot(`xmlns:x="${long}"`)],
      ['long-namespace', inside(`<a xmlns="${long}"/>`)],
      ['long-namespace', inside(`<x:a xmlns:x='${'"'.repeat(10_000)}'/>`)],
      ['long-namespace', inside(`<x:a xmlns:x=${long} ></x:a>`)],
      // A list of prefixes is read once for every element.
      ['long-namespace', inside(`<InclusiveNamespaces PrefixList="${' '.repeat(10_000)}"/>`)],
      // The library joins the lists, so short ones add up.
      ['long-namespace', inside(`<InclusiveNamespaces PrefixList="${'q '.repeat(100)}"/>`.repeat(6))],
      // Text is copied again at every level above it.
      ['too-deep', inside(`${'<a>'.repeat(40)}${'</a>'.repeat(40)}`)],
    ] as const
    // The second time round the address is held back, and these are refused all the same.
    for (const [reason, xml] of [...shapes, ...shapes]) expect(await why(xml)).toBe(reason)
    expect(await why(inside('<a/>'.repeat(1000)))).toBe('too-many-failures')
  }, TIMEOUT_MS)

  test('takes a signature that carries a list of prefixes along', async () => {
    const wiki = await startWiki(settings())
    expect(tokenOf(await signIn(wiki, {}, { signing: { prefixes: ['xs', 'saml'] } }))).not.toBeNull()
  }, TIMEOUT_MS)

  test('takes a response that names hundreds of groups', async () => {
    const wiki = await startWiki(settings())
    const groups = [...Array.from({ length: 600 }, (_, index) => `Team ${index}`), 'Finance']
    expect(tokenOf(await signIn(wiki, { attributes: { email: ['ann@example.com'], groups } }))).not.toBeNull()
    expect((await wiki.userByEmail('ann@example.com'))!.groups).toContain('finance')
  }, TIMEOUT_MS)

  test('reads only ordinary responses from an address that keeps sending bad ones', async () => {
    const wiki = await startWiki(settings())
    const groups = [...Array.from({ length: 600 }, (_, index) => `Team ${index}`), 'Finance']
    const big = { attributes: { email: ['ann@example.com'], groups } }
    for (let attempt = 0; attempt < 11; attempt += 1) await post(wiki, '<x/>')
    expect(await refused(wiki, (values) => signedResponse({ ...values, ...big }, idp.privateKey))).toBe('too-many-failures')
    // Whoever else shares the address, such as everybody behind one proxy, still gets in.
    expect(tokenOf(await signIn(wiki))).not.toBeNull()
  }, TIMEOUT_MS)

  test('does not go on holding an address back for what only the holding back refused', async () => {
    const wiki = await startWiki(settings())
    const groups = [...Array.from({ length: 600 }, (_, index) => `Team ${index}`), 'Finance']
    const big = { attributes: { email: ['ann@example.com'], groups } }
    const start = Date.now()
    try {
      for (let attempt = 0; attempt < 11; attempt += 1) await post(wiki, '<x/>')
      setSystemTime(start + 50_000)
      expect(await signIn(wiki, big)).toBe('/_login?ssoError=failed')
      expect(wiki.audits('auth.saml.failed').at(-1)!.reason).toBe('too-many-failures')
      // A minute after the bad ones, although a large one was refused since.
      setSystemTime(start + 70_000)
      expect(tokenOf(await signIn(wiki, big))).not.toBeNull()
    } finally {
      setSystemTime()
    }
  }, TIMEOUT_MS)

  test('holds an address back for requests that were opened before it had failed', async () => {
    const wiki = await startWiki(settings())
    const { values } = await begin(wiki)
    // Forged, and larger than what is read from an address that is held back.
    const xml = signedResponse(values, attacker.privateKey).replace('</samlp:Response>', `${'<a/>'.repeat(1000)}</samlp:Response>`)
    const form = new URLSearchParams({ SAMLResponse: Buffer.from(xml).toString('base64') }).toString()
    let send!: () => void
    const sent = new Promise<void>((resolve) => { send = resolve })
    const answers = Array.from({ length: 40 }, () => wiki.app.handle(new Request('http://localhost/api/auth/saml/saml/acs', {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new ReadableStream<Uint8Array>({
        async start(controller) {
          await sent
          controller.enqueue(new TextEncoder().encode(form))
          controller.close()
        },
      }),
    })))
    await Bun.sleep(50)
    send()
    await Promise.all(answers)
    const reasons = wiki.audits('auth.saml.failed').map((entry) => entry.reason)
    expect(reasons).toHaveLength(40)
    // Ten at once, and at most as many again before the failures hold the address back.
    expect(reasons.filter((reason) => reason !== 'too-many-failures').length).toBeLessThanOrEqual(21)
  }, TIMEOUT_MS)

  test('finishes only in the browser that asked, and only once', async () => {
    const wiki = await startWiki(settings())
    for (const cookie of [undefined, 'other']) {
      const mine = await begin(wiki)
      const next = (await post(wiki, signedResponse(mine.values, idp.privateKey))).headers.get('location')!
      const wrong = cookie ? (await begin(wiki)).cookie : undefined
      const answer = await finish(wiki, next, wrong)
      expect(answer.headers.get('location')).toBe('/_login?ssoError=failed')
    }
    const mine = await begin(wiki)
    const next = (await post(wiki, signedResponse(mine.values, idp.privateKey, {}))).headers.get('location')!
    const done = await finish(wiki, next, mine.cookie)
    expect(tokenOf(done.headers.get('location')!)).not.toBeNull()
    expect(done.headers.get('set-cookie')).toContain('Max-Age=0')
    expect((await finish(wiki, next, mine.cookie)).headers.get('location')).toBe('/_login?ssoError=failed')
    expect(mine.setCookie).toContain('HttpOnly')
    expect(mine.setCookie).toContain('SameSite=Lax')
  }, TIMEOUT_MS)

  test('uses a cookie that only this host can set over HTTPS', async () => {
    const wiki = await startWiki(settings(), { publicOrigin: 'https://wiki.example.com' })
    const { setCookie } = await begin(wiki)
    expect(setCookie.startsWith('__Host-kawaii_sso=')).toBe(true)
    expect(setCookie).toContain('; Secure')
    expect(tokenOf(await signIn(wiki))).not.toBeNull()
  }, TIMEOUT_MS)

  test('never goes on to another site', async () => {
    const wiki = await startWiki(settings())
    for (const redirect of ['//evil.example', 'https://evil.example', '/\\evil.example', 'evil']) {
      const location = await signIn(wiki, {}, { redirect })
      expect(location.startsWith('/_login#token=')).toBe(true)
    }
  }, TIMEOUT_MS)
})

describe('accounts and SAML', () => {
  test('an account with the same address is linked only when an administrator says so', async () => {
    const wiki = await startWiki(settings())
    const local = await wiki.register('ann')
    expect(await signIn(wiki)).toBe('/_login?ssoError=link')
    const { linkRequests } = await wiki.must('GET', '/api/admin/identity', { token: wiki.admin.token })
    expect(linkRequests).toMatchObject([{ email: 'ann@example.com', userId: local.id, provider: 'saml:saml', reason: 'linking-off' }])
    expect((await wiki.send('GET', '/api/admin/identity', { token: local.token })).status).toBe(403)
    expect((await wiki.send('POST', `/api/admin/identity/link-requests/${linkRequests[0].id}/approve`, { token: local.token })).status).toBe(403)

    await wiki.must('POST', `/api/admin/identity/link-requests/${linkRequests[0].id}/approve`, { token: wiki.admin.token })
    const me = await wiki.must('GET', '/api/auth/me', { token: tokenOf(await signIn(wiki))! })
    expect(me.user.id).toBe(local.id)
    // Another subject with the same address does not take the account over.
    expect(await signIn(wiki, { nameId: 'subject-other' })).toBe('/_login?ssoError=link')
  }, TIMEOUT_MS)

  test('linking by address, when it is switched on, needs a proven address and leaves administrators alone', async () => {
    const wiki = await startWiki(settings({ SAML_LINK_BY_EMAIL: 'true', SAML_EMAIL_DOMAINS: 'example.com' }))
    // Registration is open and nobody proved the address: somebody may be waiting for its owner.
    const ann = await wiki.register('ann')
    const ops = await wiki.register('ops')
    await wiki.must('POST', '/api/admin/groups/members', { token: wiki.admin.token, body: { userId: ops.id, groupKey: 'admins' } })
    expect(await signIn(wiki)).toBe('/_login?ssoError=link')
    // Closing registration or asking for verification afterwards proves nothing about accounts that are there.
    await wiki.must('PUT', '/api/admin/settings', { token: wiki.admin.token, body: { registration: 'off', requireEmailVerification: true } })
    expect(await signIn(wiki)).toBe('/_login?ssoError=link')

    // As following the link in the verification mail does.
    for (const id of [ann.id, ops.id, wiki.admin.id]) {
      wiki.db.$client.prepare('UPDATE users SET email_verified_at = created_at + 1000 WHERE id = ?').run(id)
    }
    expect(tokenOf(await signIn(wiki))).not.toBeNull()
    // An administrator by role, or by group, is linked only by hand.
    expect(await signIn(wiki, { nameId: 'boss', attributes: { email: ['admin@example.com'] } })).toBe('/_login?ssoError=link')
    expect(await signIn(wiki, { nameId: 'ops', attributes: { email: ['ops@example.com'] } })).toBe('/_login?ssoError=link')
    // With registration off, nobody new gets an account.
    expect(await signIn(wiki, { nameId: 'new', attributes: { email: ['new@example.com'] } })).toBe('/_login?ssoError=registration')
  }, TIMEOUT_MS)

  test('approving a request links the account that the request showed', async () => {
    const wiki = await startWiki(settings())
    const decoy = await wiki.register('decoy')
    const victim = await wiki.register('victim')
    const as = (email: string) => signIn(wiki, { attributes: { email: [email] } })
    expect(await as('decoy@example.com')).toBe('/_login?ssoError=link')
    const shown = (await wiki.must('GET', '/api/admin/identity', { token: wiki.admin.token })).linkRequests
    // The provider now says another address for the same person, before anybody approves.
    expect(await as('victim@example.com')).toBe('/_login?ssoError=link')
    const approved = await wiki.must('POST', `/api/admin/identity/link-requests/${shown[0].id}/approve`, { token: wiki.admin.token })
    expect(approved.request).toMatchObject({ userId: decoy.id })
    const me = await wiki.must('GET', '/api/auth/me', { token: tokenOf(await as('victim@example.com'))! })
    expect(me.user.id).toBe(decoy.id)
    expect(me.user.id).not.toBe(victim.id)
  }, TIMEOUT_MS)

  test('refuses an address that only looks like another, or from another domain', async () => {
    const wiki = await startWiki(settings({ SAML_LINK_BY_EMAIL: 'true' }))
    await wiki.register('kim')
    // The Kelvin sign turns into a k in lower case.
    expect(await signIn(wiki, { attributes: { email: ['\u212Aim@example.com'] } })).toBe('/_login?ssoError=failed')
    expect(await signIn(wiki, { attributes: { email: ['kim@evil.test'] } })).toBe('/_login?ssoError=domain')
    expect(await wiki.users()).toHaveLength(2)
  }, TIMEOUT_MS)

  test('a deactivated account stays out, and ending sessions signs everybody out', async () => {
    const wiki = await startWiki(settings())
    const token = tokenOf(await signIn(wiki))!
    const ann = (await wiki.userByEmail('ann@example.com'))!
    await new Promise((resolve) => setTimeout(resolve, 5))
    expect(await wiki.must('POST', '/api/admin/identity/providers/saml/end-sessions', { token: wiki.admin.token })).toEqual({ users: 1 })
    expect((await wiki.send('GET', '/api/auth/me', { token })).status).toBe(401)
    await wiki.must('POST', '/api/admin/users/deactivate', { token: wiki.admin.token, body: { userId: ann.id } })
    expect(await signIn(wiki)).toBe('/_login?ssoError=deactivated')
  }, TIMEOUT_MS)

  test('ending sessions also closes what is open and refuses a ticket from before', async () => {
    const wiki = await startWiki(settings({ SAML_DEFAULT_ROLE: 'editor' }))
    await wiki.page('docs/a')
    const token = tokenOf(await signIn(wiki))!
    wiki.app.listen(0)
    const at = (path: string): URL => new URL(path, wiki.app.server!.url)
    const ticketFor = async (of: string): Promise<string> =>
      (await wiki.must('POST', '/api/realtime/ticket', { token: of, body: {} })).ticket as string
    const sockets: WebSocket[] = []
    /** Waits until the server has let the socket in, and then tells with which code it closed. */
    const connect = async (path: string): Promise<{ closed: Promise<number> }> => {
      const url = at(`${path}${path.includes('?') ? '&' : '?'}ticket=${await ticketFor(token)}`)
      const socket = new WebSocket(url.href.replace(/^http/, 'ws'))
      sockets.push(socket)
      const closed = new Promise<number>((resolve) => { socket.onclose = ({ code }) => resolve(code) })
      await new Promise<void>((resolve) => { socket.onmessage = () => resolve() })
      return { closed }
    }
    /** An event stream, and everything it says until the server ends it. */
    const listen = async (path: string, of?: string): Promise<{ ended: Promise<string>; stop: () => Promise<void> }> => {
      const response = await fetch(at(path), { headers: of ? { authorization: `Bearer ${of}` } : {} })
      const reader = response.body!.pipeThrough(new TextDecoderStream()).getReader()
      let said = (await reader.read()).value ?? ''
      const ended = (async () => {
        for (let part = await reader.read(); !part.done; part = await reader.read()) said += part.value
        return said
      })()
      return { ended, stop: () => reader.cancel() }
    }
    const soon = <T>(promise: Promise<T>): Promise<T | 'still open'> =>
      Promise.race([promise, Bun.sleep(5000).then(() => 'still open' as const)])

    try {
      const byHeader = await listen('/api/events', token)
      const byTicket = await listen(`/api/events?ticket=${await ticketFor(token)}`)
      const ofAdmin = await listen('/api/events', wiki.admin.token)
      const editor = await connect('/api/collab/docs%2Fa')
      const viewer = await connect('/api/presence?path=docs%2Fa')
      const held = await ticketFor(token)

      await new Promise((resolve) => setTimeout(resolve, 5))
      await wiki.must('POST', '/api/admin/identity/providers/saml/end-sessions', { token: wiki.admin.token })

      expect(await soon(byHeader.ended)).not.toBe('still open')
      expect(await soon(byTicket.ended)).not.toBe('still open')
      expect(await soon(editor.closed)).toBe(4403)
      expect(await soon(viewer.closed)).toBe(1008)
      expect((await wiki.send('GET', `/api/events?ticket=${held}`)).status).toBe(401)
      // Somebody else's stays.
      expect(await Promise.race([ofAdmin.ended, Bun.sleep(200).then(() => 'still open')])).toBe('still open')
      await ofAdmin.stop()
    } finally {
      for (const socket of sockets) socket.close()
    }
  }, TIMEOUT_MS)

  test('keeps the last administrator, whatever the groups say', async () => {
    const wiki = await startWiki(settings({ SAML_ROLE_MAP: 'Wiki admins=admin' }))
    const token = tokenOf(await signIn(wiki, { attributes: { email: ['ann@example.com'], groups: ['Wiki admins'] } }))!
    const ann = (await wiki.userByEmail('ann@example.com'))!
    expect(ann.role).toBe('admin')
    await wiki.must('PUT', '/api/admin/users/role', { token, body: { userId: wiki.admin.id, role: 'viewer' } })
    // Ann is the only administrator now, and no group names the role.
    const after = tokenOf(await signIn(wiki))!
    expect((await wiki.must('GET', '/api/auth/me', { token: after })).user.role).toBe('admin')
    expect(wiki.audits('account.role.refused')).toHaveLength(1)
    expect((await wiki.must('GET', '/api/admin/identity', { token: after })).hasLocalAdmin).toBe(false)
  }, TIMEOUT_MS)
})
