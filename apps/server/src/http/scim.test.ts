/** SCIM 2.0 as identity providers call it, and what it must not be able to do. */
import { afterEach, describe, expect, test } from 'bun:test'
import { IDP_ENTITY_ID, IDP_SSO_URL, generateKeys } from '../services/identity/saml-test-support.ts'
import { closeWikis, startWiki } from './identity-test-support.ts'
import { samlSignIn } from './saml-http-test-support.ts'
import { GROUP, OLD_TOKEN, TOKEN, USER, startScim as start, userBody } from './scim-test-support.ts'

const TIMEOUT_MS = 60_000

afterEach(closeWikis)

describe('SCIM access', () => {
  test('needs the current or the previous token', async () => {
    const wiki = await start()
    const none = await wiki.send('GET', '/scim/v2/Users')
    expect(none.status).toBe(401)
    expect(none.headers.get('www-authenticate')).toBe('Bearer realm="scim"')
    expect(none.headers.get('content-type')).toContain('application/scim+json')
    expect((await wiki.scim('GET', '/Users', undefined, 'wrong-token-wrong-token-wrong-token')).status).toBe(401)
    // The session of an administrator is not a provisioning token.
    expect((await wiki.scim('GET', '/Users', undefined, wiki.admin.token)).status).toBe(401)
    expect((await wiki.scim('GET', '/Users', undefined, OLD_TOKEN)).status).toBe(200)
    expect((await wiki.scim('GET', '/Users')).status).toBe(200)
    for (let attempt = 0; attempt < 10; attempt += 1) await wiki.scim('GET', '/Users', undefined, 'guess')
    expect((await wiki.scim('GET', '/Users', undefined, 'guess')).status).toBe(429)
    expect(JSON.stringify(wiki.logs)).not.toContain(TOKEN)
    expect(JSON.stringify(await wiki.must('GET', '/api/admin/identity', { token: wiki.admin.token }))).not.toContain('token')
  }, TIMEOUT_MS)

  test('is not there unless it is configured', async () => {
    const wiki = await startWiki({})
    expect((await wiki.send('GET', '/scim/v2/Users', { token: TOKEN })).status).toBe(404)
  }, TIMEOUT_MS)

  test('says what it supports', async () => {
    const wiki = await start()
    const config = (await wiki.scim('GET', '/ServiceProviderConfig')).body
    expect(config).toMatchObject({ patch: { supported: true }, bulk: { supported: false }, filter: { supported: true } })
    expect((await wiki.scim('GET', '/ResourceTypes')).body.totalResults).toBe(2)
    expect((await wiki.scim('GET', '/ResourceTypes/User')).body.endpoint).toBe('/Users')
    expect((await wiki.scim('GET', `/Schemas/${USER}`)).body.name).toBe('User')
    expect((await wiki.scim('GET', '/Schemas/nothing')).status).toBe(404)
  }, TIMEOUT_MS)
})

describe('SCIM users', () => {
  test('are created once, however often the request comes', async () => {
    const wiki = await start()
    const first = await wiki.create('ann')
    expect(first.status).toBe(201)
    expect(first.headers.get('location')).toBe(`http://localhost/scim/v2/Users/${first.body.id}`)
    expect(first.body).toMatchObject({ userName: 'ann@example.com', externalId: 'ext-ann', active: true, groups: [] })
    for (const retry of [wiki.create('ann'), wiki.create('ann', { userName: 'ANN@example.com', externalId: 'other' })]) {
      const answer = await retry
      expect(answer.status).toBe(409)
      expect(answer.body.scimType).toBe('uniqueness')
    }
    const all = await Promise.all([wiki.create('bea'), wiki.create('bea'), wiki.create('bea')])
    expect(all.map(({ status }) => status).sort()).toEqual([201, 409, 409])
    expect((await wiki.users()).map(({ email }) => email).sort()).toEqual(['admin@example.com', 'ann@example.com', 'bea@example.com'])
    expect(await wiki.userByEmail('ann@example.com')).toMatchObject({ name: 'ann Lee', role: 'viewer' })
  }, TIMEOUT_MS)

  test('are found by filter and listed in pages', async () => {
    const wiki = await start()
    for (const name of ['ann', 'bea', 'cam']) await wiki.created(name)
    const filter = async (expression: string) =>
      (await wiki.scim('GET', `/Users?filter=${encodeURIComponent(expression)}`)).body
    expect((await filter('userName eq "Ann@Example.com"')).Resources).toMatchObject([{ userName: 'ann@example.com' }])
    expect((await filter('externalId eq "EXT-ANN"')).totalResults).toBe(0)
    expect((await filter('emails[type eq "work" and value co "bea"]')).totalResults).toBe(1)
    // Only what SCIM manages: the administrator who registered here is not listed.
    expect((await filter('userName eq "admin@example.com"')).totalResults).toBe(0)
    const page = (await wiki.scim('GET', '/Users?startIndex=2&count=1')).body
    expect(page).toMatchObject({ totalResults: 3, startIndex: 2, itemsPerPage: 1 })
    expect((await wiki.scim('GET', '/Users?count=0')).body).toMatchObject({ totalResults: 3, Resources: [] })
    const broken = await wiki.scim('GET', '/Users?filter=userName%20eq')
    expect(broken.body).toMatchObject({ status: '400', scimType: 'invalidFilter' })
    expect((await wiki.scim('GET', '/Users/nobody')).status).toBe(404)
  }, TIMEOUT_MS)

  test('are refused with an address of another domain, or one that only looks right', async () => {
    const wiki = await start()
    const address = (value: string) => wiki.create('kim', { userName: 'kim', emails: [{ value, primary: true }] })
    expect((await address('kim@evil.test')).status).toBe(400)
    expect((await address('\u212Aim@example.com')).status).toBe(400)
    expect((await address('kim@example.com\u0000@evil.test')).status).toBe(400)
    expect((await wiki.scim('POST', '/Users', { schemas: [USER] })).status).toBe(400)
    expect((await wiki.send('POST', '/scim/v2/Users', { token: TOKEN, body: 'userName=x' })).status).toBe(415)
    expect((await wiki.send('POST', '/scim/v2/Users', { token: TOKEN, headers: { 'content-type': 'application/json' }, body: '{' })).status).toBe(400)
    expect(await wiki.users()).toHaveLength(1)
  }, TIMEOUT_MS)

  test('lose their sessions, keys and public links when they are deactivated', async () => {
    const wiki = await start({ SCIM_DEFAULT_ROLE: 'editor' })
    const id = await wiki.created('ann')
    const token = await wiki.signIn(id, 'ann@example.com')
    const key = (await wiki.must('POST', '/api/me/api-keys', { token, body: { name: 'mine', scopes: ['page:read'] } })).secret as string
    await wiki.page('shared')
    const link = (await wiki.must('POST', '/api/page/share', { token, body: { path: 'shared' } })).share.token as string
    const mcp = () => wiki.send('POST', '/api/mcp', { token: key, body: { jsonrpc: '2.0', id: 1, method: 'ping' } })
    expect((await mcp()).status).not.toBe(401)
    expect((await wiki.send('GET', `/api/shared/${link}`)).status).toBe(200)

    // As Azure AD sends it.
    const off = await wiki.patch(`/Users/${id}`, [{ op: 'Replace', path: 'active', value: 'False' }])
    expect(off.body.active).toBe(false)
    expect((await wiki.send('GET', '/api/auth/me', { token })).status).toBe(401)
    expect((await mcp()).status).toBe(401)
    expect((await wiki.send('GET', `/api/shared/${link}`)).status).not.toBe(200)
    expect((await wiki.send('POST', '/api/auth/login', { body: { email: 'ann@example.com', password: 'password' } })).status).toBe(401)
    // The page stays.
    expect((await wiki.send('GET', '/api/page?path=shared', { token: wiki.admin.token })).status).toBe(200)

    // As Okta sends it. The account works again; what had ended stays ended.
    expect((await wiki.patch(`/Users/${id}`, [{ op: 'replace', value: { active: true } }])).body.active).toBe(true)
    expect((await wiki.send('GET', '/api/auth/me', { token })).status).toBe(401)
    expect((await mcp()).status).toBe(401)
    expect((await wiki.send('GET', `/api/shared/${link}`)).status).not.toBe(200)
    expect((await wiki.send('POST', '/api/auth/login', { body: { email: 'ann@example.com', password: 'password' } })).status).toBe(200)
  }, TIMEOUT_MS)

  test('stay deactivated when an administrator did it', async () => {
    const wiki = await start()
    const id = await wiki.created('ann')
    await wiki.patch(`/Users/${id}`, [{ op: 'replace', path: 'active', value: false }])
    // The administration says who switched the account off, so that it can be kept off.
    expect(await wiki.userByEmail('ann@example.com')).toMatchObject({ deactivatedBy: 'scim' })
    await wiki.must('POST', '/api/admin/users/deactivate', { token: wiki.admin.token, body: { userId: id } })
    expect(await wiki.userByEmail('ann@example.com')).toMatchObject({ deactivatedBy: null })
    const answer = await wiki.patch(`/Users/${id}`, [{ op: 'replace', path: 'active', value: true }])
    expect(answer.status).toBe(409)
    expect((await wiki.userByEmail('ann@example.com'))!.disabledAt).not.toBeNull()
  }, TIMEOUT_MS)

  test('are changed by PUT and PATCH', async () => {
    const wiki = await start()
    const id = await wiki.created('ann')
    await wiki.created('bea')
    const patched = await wiki.patch(`/Users/${id}`, [
      { op: 'replace', path: 'name.givenName', value: 'Anne' },
      { op: 'replace', path: 'emails[type eq "work"].value', value: 'anne@example.com' },
      { op: 'add', value: { displayName: 'Anne L.', 'urn:ietf:params:scim:schemas:extension:enterprise:2.0:User:department': 'R' } },
      { op: 'replace', path: `${USER}:userName`, value: 'anne@example.com' },
    ])
    expect(patched.body).toMatchObject({
      userName: 'anne@example.com', displayName: 'Anne L.', externalId: 'ext-ann', emails: [{ value: 'anne@example.com' }],
    })
    expect(await wiki.userByEmail('anne@example.com')).toMatchObject({ id, name: 'Anne L.' })
    expect((await wiki.patch(`/Users/${id}`, [{ op: 'replace', path: 'userName', value: 'bea@example.com' }])).status).toBe(409)
    expect((await wiki.patch(`/Users/${id}`, [{ op: 'replace', path: 'emails[type eq "work"].value', value: 'bea@example.com' }])).status).toBe(409)
    expect((await wiki.patch(`/Users/${id}`, [{ op: 'remove', path: 'active' }])).status).toBe(400)
    expect((await wiki.patch(`/Users/${id}`, [{ op: 'move', path: 'active' }])).status).toBe(400)
    const replaced = await wiki.scim('PUT', `/Users/${id}`, { schemas: [USER], userName: 'anne@example.com', displayName: 'Anne' })
    expect(replaced.body).toMatchObject({ displayName: 'Anne', externalId: 'ext-ann', active: true, emails: [{ value: 'anne@example.com' }] })
  }, TIMEOUT_MS)

  test('come back after deletion only as the same one', async () => {
    const wiki = await start()
    const id = await wiki.created('ann')
    const groupId = (await wiki.group('Finance', [id])).body.id as string
    expect((await wiki.scim('DELETE', `/Users/${id}`)).status).toBe(204)
    expect((await wiki.scim('GET', `/Users/${id}`)).status).toBe(404)
    expect((await wiki.scim('DELETE', `/Users/${id}`)).status).toBe(404)
    expect((await wiki.scim('GET', '/Users')).body.totalResults).toBe(0)
    expect((await wiki.scim('GET', `/Groups/${groupId}`)).body.members).toEqual([])
    expect((await wiki.userByEmail('ann@example.com'))!.disabledAt).not.toBeNull()

    // Somebody else who was given the address does not get the account.
    const other = await wiki.create('ann', { externalId: 'another-person' })
    expect(other.status).toBe(409)
    expect((await wiki.create('ann', { externalId: undefined })).status).toBe(409)
    const again = await wiki.create('ann')
    expect(again.status).toBe(201)
    expect(again.body.id).toBe(id)
    expect((await wiki.userByEmail('ann@example.com'))!.disabledAt).toBeNull()
  }, TIMEOUT_MS)

  test('do not take over an account that they did not make, unless that is switched on', async () => {
    const wiki = await start()
    await wiki.register('ann')
    expect((await wiki.create('ann')).status).toBe(409)
    expect((await wiki.create('admin', { externalId: 'x' })).status).toBe(409)

    const adopting = await start({ SCIM_ADOPT_EXISTING: 'true' })
    const local = await adopting.register('ann')
    const adopted = await adopting.create('ann')
    expect(adopted.status).toBe(201)
    expect(adopted.body.id).toBe(local.id)
    // An administrator is never taken over.
    expect((await adopting.create('admin', { externalId: 'x' })).status).toBe(409)
    // One who became administrator later keeps the address and sign-in that the wiki knows.
    await adopting.must('PUT', '/api/admin/users/role', { token: adopting.admin.token, body: { userId: local.id, role: 'admin' } })
    const moved = await adopting.patch(`/Users/${local.id}`, [{ op: 'replace', path: 'emails[type eq "work"].value', value: 'other@example.com' }])
    expect(moved.status).toBe(409)
  }, TIMEOUT_MS)

  test('cannot take away the last administrator', async () => {
    const wiki = await start({ SCIM_ROLE_MAP: 'Wiki admins=admin' })
    const id = await wiki.created('ann')
    await wiki.group('Wiki admins', [id])
    expect((await wiki.userByEmail('ann@example.com'))!.role).toBe('admin')
    const token = await wiki.signIn(id, 'ann@example.com')
    await wiki.must('PUT', '/api/admin/users/role', { token, body: { userId: wiki.admin.id, role: 'viewer' } })
    expect((await wiki.patch(`/Users/${id}`, [{ op: 'replace', path: 'active', value: false }])).status).toBe(409)
    expect((await wiki.scim('DELETE', `/Users/${id}`)).status).toBe(409)
    expect((await wiki.send('GET', '/api/admin/users', { token })).status).toBe(200)
    expect((await wiki.scim('GET', `/Users/${id}`)).body.active).toBe(true)
  }, TIMEOUT_MS)
})

describe('SCIM and what else happens to an account', () => {
  const disabledAt = async (wiki: Awaited<ReturnType<typeof start>>, email: string) => (await wiki.userByEmail(email))!.disabledAt
  const active = (value: boolean) => [{ op: 'replace', path: 'active', value }]

  test('keeps somebody off when a change of something else arrives at the same moment', async () => {
    const wiki = await start()
    // The second request is sent a few steps later each time, so that they overlap differently.
    for (let offset = 0; offset < 8; offset += 1) {
      for (const way of ['patch', 'delete'] as const) {
        const name = `${way}${offset}`
        const id = await wiki.created(name)
        const off = way === 'patch' ? wiki.patch(`/Users/${id}`, active(false)) : wiki.scim('DELETE', `/Users/${id}`)
        for (let step = 0; step < offset; step += 1) await Promise.resolve()
        const rename = wiki.patch(`/Users/${id}`, [{ op: 'replace', path: 'displayName', value: 'New Name' }])
        const [first] = await Promise.all([off, rename])
        expect([name, first.status < 300, await disabledAt(wiki, `${name}@example.com`) !== null]).toEqual([name, true, true])
      }
    }
  }, TIMEOUT_MS)

  test('switches somebody off even when the rest of the request is refused', async () => {
    const wiki = await start()
    const id = await wiki.created('ann')
    const answer = await wiki.patch(`/Users/${id}`, [
      { op: 'replace', value: { active: false, emails: [{ value: 'ann@alumni.example.org', type: 'work', primary: true }] } },
    ])
    expect(answer.status).toBe(400)
    expect(await disabledAt(wiki, 'ann@example.com')).not.toBeNull()
  }, TIMEOUT_MS)

  test('switches somebody off before it reads a value that it cannot keep', async () => {
    const wiki = await start()
    type Send = (id: string, name: string) => ReturnType<typeof wiki.scim>
    const long = 'x'.repeat(201)
    const requests: [string, Send][] = [
      ['a long value after it', (id) => wiki.patch(`/Users/${id}`, [...active(false), { op: 'replace', path: 'displayName', value: long }])],
      ['a long value before it', (id) => wiki.patch(`/Users/${id}`, [{ op: 'replace', path: 'displayName', value: long }, ...active(false)])],
      ['a line break in a value without a path', (id) => wiki.patch(`/Users/${id}`, [{ op: 'replace', value: { active: 'False', 'name.formatted': 'A\nB' } }])],
      ['an unknown operation', (id) => wiki.patch(`/Users/${id}`, [{ op: 'move', path: 'displayName' }, ...active(false)])],
      ['a path that cannot be read', (id) => wiki.patch(`/Users/${id}`, [{ op: 'replace', path: '???', value: 1 }, ...active(false)])],
      ['the full name of the attribute', (id) => wiki.patch(`/Users/${id}`, [{ op: 'add', path: `${USER}:active`, value: false }, { op: 'remove' }])],
      ['PUT with a long name', (id, name) => wiki.scim('PUT', `/Users/${id}`, userBody(name, { active: false, name: { givenName: long } }))],
      ['PUT without a userName', (id) => wiki.scim('PUT', `/Users/${id}`, { schemas: [USER], active: false })],
    ]
    for (const [index, [what, send]] of requests.entries()) {
      const name = `user${index}`
      const id = await wiki.created(name)
      expect([what, (await send(id, name)).status]).toEqual([what, 400])
      expect([what, await disabledAt(wiki, `${name}@example.com`) !== null]).toEqual([what, true])
    }

    // The last one that can be read counts, so a request that ends with "on" switches nobody off.
    const id = await wiki.created('kim')
    expect((await wiki.patch(`/Users/${id}`, [...active(false), ...active(true)])).status).toBe(200)
    expect(await disabledAt(wiki, 'kim@example.com')).toBeNull()
  }, TIMEOUT_MS)

  test('gives a user who comes back none of the role that a group gave before', async () => {
    const wiki = await start({ SCIM_ROLE_MAP: 'Wiki admins=admin' })
    const id = await wiki.created('ann')
    await wiki.group('Wiki admins', [id])
    expect((await wiki.userByEmail('ann@example.com'))!.role).toBe('admin')
    expect((await wiki.scim('DELETE', `/Users/${id}`)).status).toBe(204)
    expect((await wiki.create('ann')).status).toBe(201)
    expect(await wiki.userByEmail('ann@example.com')).toMatchObject({ id, role: 'viewer', groups: ['viewers'], disabledAt: null })
    const token = await wiki.signIn(id, 'ann@example.com')
    expect((await wiki.send('GET', '/api/admin/users', { token })).status).toBe(403)
  }, TIMEOUT_MS)

  test('treats a member of the administrators group as an administrator', async () => {
    const wiki = await start({ SCIM_ADOPT_EXISTING: 'true' })
    const promote = (userId: string) =>
      wiki.must('POST', '/api/admin/groups/members', { token: wiki.admin.token, body: { userId, groupKey: 'admins' } })
    const ops = await wiki.register('ops')
    await promote(ops.id)
    expect((await wiki.create('ops')).status).toBe(409)

    const bea = await wiki.register('bea')
    expect((await wiki.create('bea')).status).toBe(201)
    await promote(bea.id)
    const moved = await wiki.patch(`/Users/${bea.id}`, [{ op: 'replace', path: 'emails[type eq "work"].value', value: 'other@example.com' }])
    expect(moved.status).toBe(409)
    expect(await wiki.userByEmail('bea@example.com')).toMatchObject({ id: bea.id })
  }, TIMEOUT_MS)
})

describe('SCIM and the sign-in it links', () => {
  const idp = generateKeys()
  const linked = () => start({
    SAML_ENABLED: 'true', SAML_IDP_SSO_URL: IDP_SSO_URL, SAML_IDP_ENTITY_ID: IDP_ENTITY_ID, SAML_IDP_CERT: idp.publicKey,
    SAML_EMAIL_DOMAINS: 'example.com', SCIM_LINK_PROVIDER: 'saml', SCIM_LINK_ATTRIBUTE: 'userName',
  })
  /** The id of the account that signs in as `subject`, or null when nobody gets in. */
  const signsIn = async (wiki: Awaited<ReturnType<typeof start>>, subject: string, email: string): Promise<string | null> => {
    const token = await samlSignIn(wiki, idp.privateKey, { nameId: subject, attributes: { email: [email] } })
    return token ? (await wiki.must('GET', '/api/auth/me', { token })).user.id : null
  }

  test('passes to whoever is given the userName of a deleted user, and not before', async () => {
    const wiki = await linked()
    const first = await wiki.created('ann', { userName: 'jsmith' })
    expect(await signsIn(wiki, 'jsmith', 'ann@example.com')).toBe(first)
    expect((await wiki.scim('DELETE', `/Users/${first}`)).status).toBe(204)
    // Also with another address: the deleted one is not registered anew.
    expect(await signsIn(wiki, 'jsmith', 'ann.new@example.com')).toBeNull()

    const second = await wiki.created('bea', { userName: 'jsmith' })
    expect(second).not.toBe(first)
    expect(await signsIn(wiki, 'jsmith', 'bea@example.com')).toBe(second)

    // A change of userName takes it over in the same way.
    const third = await wiki.created('cam', { userName: 'cam' })
    expect((await wiki.scim('DELETE', `/Users/${second}`)).status).toBe(204)
    expect((await wiki.patch(`/Users/${third}`, [{ op: 'replace', path: 'userName', value: 'jsmith' }])).status).toBe(200)
    expect(await signsIn(wiki, 'jsmith', 'cam@example.com')).toBe(third)
    // Nobody takes it from somebody who is still there.
    expect((await wiki.create('dee', { userName: 'JSmith' })).status).toBe(409)
  }, TIMEOUT_MS)
})

describe('SCIM groups', () => {
  test('do not give back a member that another request removes at the same moment', async () => {
    const wiki = await start()
    const x = await wiki.created('x')
    const z = await wiki.created('z')
    for (let offset = 0; offset < 4; offset += 1) {
      const id = (await wiki.group(`Team ${offset}`, [x])).body.id as string
      const add = wiki.patch(`/Groups/${id}`, [{ op: 'add', path: 'members', value: [{ value: z }] }])
      for (let step = 0; step < offset; step += 1) await Promise.resolve()
      const remove = wiki.patch(`/Groups/${id}`, [{ op: 'remove', path: `members[value eq "${x}"]` }])
      await Promise.all([add, remove])
      expect([offset, (await wiki.groupsOf('x@example.com')).includes(`team-${offset}`)]).toEqual([offset, false])
      expect([offset, (await wiki.groupsOf('z@example.com')).includes(`team-${offset}`)]).toEqual([offset, true])
    }
  }, TIMEOUT_MS)

  test('add again what was removed by hand only when a request names the member', async () => {
    const wiki = await start()
    const ann = await wiki.created('ann')
    const bea = await wiki.created('bea')
    const id = (await wiki.group('Finance', [ann])).body.id as string
    await wiki.must('DELETE', `/api/admin/groups/members?userId=${ann}&groupKey=finance`, { token: wiki.admin.token })
    await wiki.patch(`/Groups/${id}`, [{ op: 'add', path: 'members', value: [{ value: bea }] }])
    expect(await wiki.groupsOf('ann@example.com')).toEqual(['viewers'])
    await wiki.patch(`/Groups/${id}`, [{ op: 'add', path: 'members', value: [{ value: ann }] }])
    expect(await wiki.groupsOf('ann@example.com')).toEqual(['finance', 'viewers'])
  }, TIMEOUT_MS)

  test('do not take a name that the comment setting of a page gives to a group', async () => {
    const wiki = await start()
    await wiki.must('POST', '/api/pages', {
      token: wiki.admin.token,
      body: { path: 'talk', title: 'Talk', content: 'x', status: 'verified', labels: ['kawaii-wiki-comments-group-board'] },
    })
    expect((await wiki.group('Board')).status).toBe(409)
  }, TIMEOUT_MS)

  test('keep the wiki group in step with their members', async () => {
    const wiki = await start({ SCIM_ROLE_MAP: 'Finance=editor' })
    const ann = await wiki.created('ann')
    const bea = await wiki.created('bea')
    const answer = await wiki.group('Finance', [ann], { externalId: 'g-1' })
    expect(answer.status).toBe(201)
    const id = answer.body.id as string
    expect(await wiki.groupsOf('ann@example.com')).toEqual(['editors', 'finance'])
    expect((await wiki.group('Finance', [ann], { externalId: 'g-1' })).status).toBe(409)
    expect((await wiki.group('FINANCE')).status).toBe(409)
    expect((await wiki.scim('GET', '/Groups')).body.totalResults).toBe(1)

    await wiki.patch(`/Groups/${id}`, [{ op: 'add', path: 'members', value: [{ value: bea }] }])
    await wiki.patch(`/Groups/${id}`, [{ op: 'add', path: 'members', value: [{ value: bea }] }])
    expect(await wiki.groupsOf('bea@example.com')).toEqual(['editors', 'finance'])
    await wiki.patch(`/Groups/${id}`, [{ op: 'remove', path: `members[value eq "${bea}"]` }])
    expect(await wiki.groupsOf('bea@example.com')).toEqual(['viewers'])
    await wiki.patch(`/Groups/${id}`, [{ op: 'Remove', path: 'members', value: [{ value: ann }] }])
    expect(await wiki.groupsOf('ann@example.com')).toEqual(['viewers'])
    await wiki.patch(`/Groups/${id}`, [{ op: 'replace', path: 'members', value: [{ value: ann }, { value: bea }] }])
    const listed = (await wiki.scim('GET', `/Groups?filter=${encodeURIComponent(`members.value eq "${bea}"`)}&excludedAttributes=members`)).body
    expect(listed.Resources).toMatchObject([{ displayName: 'Finance' }])
    expect(listed.Resources[0].members).toBeUndefined()
    expect((await wiki.scim('GET', `/Users/${ann}`)).body.groups).toEqual([{ value: id, display: 'Finance' }])
    expect((await wiki.patch(`/Groups/${id}`, [{ op: 'add', path: 'members', value: [{ value: wiki.admin.id }] }])).status).toBe(400)

    // A new name keeps the wiki group.
    const renamed = await wiki.scim('PUT', `/Groups/${id}`, { schemas: [GROUP], displayName: 'Money', members: [{ value: ann }] })
    expect(renamed.body.displayName).toBe('Money')
    expect(await wiki.groupsOf('ann@example.com')).toContain('finance')
    expect(await wiki.groupsOf('bea@example.com')).toEqual(['viewers'])

    expect((await wiki.scim('DELETE', `/Groups/${id}`)).status).toBe(204)
    expect((await wiki.scim('GET', `/Groups/${id}`)).status).toBe(404)
    expect(await wiki.groupsOf('ann@example.com')).toEqual(['viewers'])
    const groups = (await wiki.must('GET', '/api/admin/groups', { token: wiki.admin.token })).groups as Array<{ key: string }>
    expect(groups.map(({ key }) => key)).toContain('finance')
  }, TIMEOUT_MS)

  test('leave the memberships that were given by hand', async () => {
    const wiki = await start()
    const ann = await wiki.created('ann')
    const id = (await wiki.group('Finance', [ann])).body.id as string
    await wiki.must('POST', '/api/admin/groups/members', { token: wiki.admin.token, body: { userId: ann, groupKey: 'finance' } })
    await wiki.patch(`/Groups/${id}`, [{ op: 'remove', path: 'members' }])
    expect(await wiki.groupsOf('ann@example.com')).toContain('finance')
  }, TIMEOUT_MS)

  test('take neither the built-in groups nor those made in the wiki, unless mapped', async () => {
    const wiki = await start({ SCIM_GROUP_MAP: 'Accounting=books' })
    const ann = await wiki.created('ann')
    await wiki.must('POST', '/api/admin/groups', { token: wiki.admin.token, body: { key: 'staff', name: 'Staff' } })
    await wiki.must('POST', '/api/admin/groups', { token: wiki.admin.token, body: { key: 'books', name: 'Books' } })
    for (const name of ['admins', 'Editors', 'guests', 'Staff', '!!!']) {
      expect((await wiki.group(name, [ann])).status).not.toBe(201)
    }
    expect(await wiki.groupsOf('ann@example.com')).toEqual(['viewers'])
    expect((await wiki.group('Accounting', [ann])).status).toBe(201)
    expect(await wiki.groupsOf('ann@example.com')).toEqual(['books', 'viewers'])
  }, TIMEOUT_MS)
})
