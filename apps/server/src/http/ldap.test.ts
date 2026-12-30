/**
 * LDAP sign-in and sync through the app, against a directory that stands in for
 * a server. `services/identity/ldap-server.test.ts` talks to a real one.
 */
import { afterEach, describe, expect, test } from 'bun:test'
import type { LdapConnector, LdapEntry } from '../services/identity/ldap-client.ts'
import { type Wiki, closeWikis, startWiki } from './identity-test-support.ts'
import { startScim } from './scim-test-support.ts'

const TIMEOUT_MS = 60_000
const SERVICE_DN = 'cn=svc,dc=test'
const SERVICE_PASSWORD = 'service-secret-value'
const PEOPLE = 'ou=people,dc=test'
const GROUPS = 'ou=groups,dc=test'

interface Person {
  password: string
  attributes: Record<string, string[]>
}

const dnOf = (uid: string): string => `uid=${uid},${PEOPLE}`

const unescapeFilter = (value: string): string =>
  value.replace(/\\([0-9a-fA-F]{2})/g, (_, hex: string) => String.fromCharCode(Number.parseInt(hex, 16)))

/** Understands the two filters that the settings below make, and keeps what was asked. */
const createDirectory = () => {
  const people = new Map<string, Person>()
  const groups = new Map<string, Set<string>>()
  const binds: Array<{ dn: string; password: string }> = []
  const filters: string[] = []
  const state = { down: false }

  const entry = (dn: string, attributes: Record<string, string[]>): LdapEntry => ({
    dn, attributes: new Map(Object.entries(attributes).map(([name, values]) => [name.toLowerCase(), values])),
  })

  const connect: LdapConnector = async () => {
    if (state.down) throw new Error(`connect ECONNREFUSED with ${SERVICE_PASSWORD.length} characters`)
    return {
      async bind(dn, password) {
        binds.push({ dn, password })
        if (dn === SERVICE_DN) return password === SERVICE_PASSWORD
        return password !== '' && people.get(dn)?.password === password
      },
      async search({ base, filter, limit }) {
        filters.push(filter)
        let found: LdapEntry[]
        if (base === PEOPLE) {
          const value = /^\(uid=(.*)\)$/.exec(filter)![1]!
          found = [...people]
            .filter(([, { attributes }]) => value === '*' || attributes.uid![0]!.toLowerCase() === unescapeFilter(value).toLowerCase())
            .map(([dn, { attributes }]) => entry(dn, attributes))
        } else {
          const member = unescapeFilter(/^\(member=(.*)\)$/.exec(filter)![1]!)
          found = [...groups].filter(([, members]) => members.has(member)).map(([name]) => entry(`cn=${name},${GROUPS}`, { cn: [name] }))
        }
        return limit ? found.slice(0, limit) : found
      },
      async close() {},
    }
  }

  const add = (uid: string, more: Record<string, string[]> = {}): string => {
    const dn = dnOf(uid)
    people.set(dn, {
      password: `${uid}-password`,
      attributes: { uid: [uid], entryUUID: [`uuid-${uid}`], mail: [`${uid}@example.com`], displayName: [uid], ...more },
    })
    return dn
  }

  return { connect, people, groups, binds, filters, state, add }
}

afterEach(closeWikis)

const SETTINGS = {
  LDAP_ENABLED: 'true',
  LDAP_URL: 'ldaps://directory.example.com',
  LDAP_BIND_DN: SERVICE_DN,
  LDAP_BIND_PASSWORD: SERVICE_PASSWORD,
  LDAP_BASE_DN: PEOPLE,
  LDAP_EMAIL_DOMAINS: 'example.com',
}

const start = async (more: Record<string, string> = {}) => {
  const directory = createDirectory()
  const ann = directory.add('ann')
  directory.add('bea')
  directory.groups.set('Finance', new Set([ann]))
  const wiki = await startWiki({
    ...SETTINGS,
    LDAP_GROUP_BASE_DN: GROUPS,
    LDAP_GROUP_MAP: 'finance=finance',
    LDAP_SYNC_MAX_DEACTIVATIONS: '1',
    ...more,
  }, { ldapConnector: directory.connect })
  const login = (username: string, password = `${username}-password`, totpCode?: string) =>
    wiki.send('POST', '/api/auth/ldap/ldap/login', { body: { username, password, ...(totpCode ? { totpCode } : {}) } })
  const sync = () => wiki.send('POST', '/api/admin/identity/ldap/ldap/sync', { token: wiki.admin.token })
  return { ...wiki, directory, login, sync }
}

const userDnBinds = <T extends { dn: string }>(binds: readonly T[]): T[] => binds.filter(({ dn }) => dn !== SERVICE_DN)

describe('LDAP sign-in', () => {
  test('makes an account for the person and maps their groups', async () => {
    const wiki = await start()
    expect((await wiki.must('GET', '/api/auth/providers')).providers)
      .toEqual([{ id: 'ldap', label: 'LDAP', kind: 'ldap', type: 'ldap', loginUrl: '/api/auth/ldap/ldap/login' }])
    const first = await wiki.login('ann')
    expect(first.status).toBe(200)
    expect(first.body.user).toMatchObject({ email: 'ann@example.com', role: 'viewer' })
    expect((await wiki.userByEmail('ann@example.com'))!.groups.sort()).toEqual(['finance', 'viewers'])
    expect((await wiki.login('ANN', 'ann-password')).body.user.id).toBe(first.body.user.id)
    wiki.directory.groups.get('Finance')!.clear()
    await wiki.login('ann')
    expect((await wiki.userByEmail('ann@example.com'))!.groups).toEqual(['viewers'])
    expect(wiki.audits('auth.ldap.login')).toHaveLength(3)
    const logged = JSON.stringify(wiki.logs)
    expect(logged).not.toContain('ann-password')
    expect(logged).not.toContain(SERVICE_PASSWORD)
  }, TIMEOUT_MS)

  test('refuses a wrong or empty password without saying which was wrong', async () => {
    const wiki = await start()
    for (const [username, password] of [['ann', 'wrong'], ['nobody', 'x'], ['ann', ''], ['', 'x'], ['ann\u0000', 'ann-password'], ['a'.repeat(300), 'x'], ['ann', 'x'.repeat(2000)]] as const) {
      const answer = await wiki.login(username, password)
      expect([username, password.slice(0, 8), answer.status, answer.body.error.message])
        .toEqual([username, password.slice(0, 8), 401, 'Invalid username or password'])
    }
    // Only the one wrong password reached the directory: an empty one would have bound anonymously.
    expect(userDnBinds(wiki.directory.binds)).toEqual([{ dn: dnOf('ann'), password: 'wrong' }])
    expect(await wiki.users()).toHaveLength(1)
  }, TIMEOUT_MS)

  test('takes a username as text, never as part of a filter', async () => {
    const wiki = await start()
    for (const username of ['*', 'a*', 'ann)(uid=*', '*)(|(uid=*', 'ann\\']) {
      expect((await wiki.login(username, 'ann-password')).status).toBe(401)
    }
    expect(userDnBinds(wiki.directory.binds)).toEqual([])
    expect(wiki.directory.filters).toContain('(uid=ann\\29\\28uid=\\2a)')
  }, TIMEOUT_MS)

  test('refuses an account that is switched off, has no lasting id, or is not the only match', async () => {
    const wiki = await start()
    wiki.directory.add('off', { userAccountControl: ['514'] })
    wiki.directory.add('loose', { entryUUID: [] })
    wiki.directory.add('twin')
    wiki.directory.people.set(`uid=twin2,${PEOPLE}`, wiki.directory.people.get(dnOf('twin'))!)
    for (const username of ['off', 'loose', 'twin']) expect((await wiki.login(username)).status).toBe(401)
    expect(await wiki.users()).toHaveLength(1)
  }, TIMEOUT_MS)

  test('says only that the directory is out of reach', async () => {
    const wiki = await start()
    wiki.directory.state.down = true
    const answer = await wiki.login('ann')
    expect(answer.status).toBe(500)
    expect(answer.body.error.message).toBe('The directory could not be reached')
    expect(answer.text).not.toContain('ECONNREFUSED')
    expect((await wiki.sync()).status).toBe(500)
    const probe = await wiki.send('POST', '/api/admin/identity/ldap/ldap/test', { token: wiki.admin.token })
    expect(probe.status).toBe(500)
    wiki.directory.state.down = false
    expect((await wiki.must('POST', '/api/admin/identity/ldap/ldap/test', { token: wiki.admin.token }))).toEqual({ ok: true })
    expect((await wiki.send('POST', '/api/admin/identity/ldap/ldap/test')).status).toBe(403)
  }, TIMEOUT_MS)

  test('is reached by its own route alone', async () => {
    const wiki = await start()
    // The callbacks that take their values from the address do not ask a directory.
    for (const path of ['/api/auth/ldap/callback?', '/api/auth/oidc/ldap/callback?code=x&state=y&']) {
      const answer = await wiki.send('GET', `${path}username=ann&password=ann-password`)
      expect([path, answer.status >= 400]).toEqual([path, true])
    }
    expect((await wiki.send('GET', '/api/auth/ldap/callback?username=ann&password=ann-password')).body.error.message)
      .toBe('Unknown auth provider')
    expect((await wiki.send('GET', '/api/auth/ldap/start')).status).toBe(422)
    expect(userDnBinds(wiki.directory.binds)).toEqual([])
  }, TIMEOUT_MS)

  test('asks for the second factor that the wiki asks for', async () => {
    const wiki = await start()
    await wiki.login('ann')
    await wiki.must('PUT', '/api/admin/settings', { token: wiki.admin.token, body: { requireTwoFactor: true } })
    const answer = await wiki.login('ann')
    expect(answer.status).toBe(202)
    expect(answer.body.twoFactorSetupRequired).toBe(true)
    expect(answer.body.token).toBeUndefined()
  }, TIMEOUT_MS)

  test('limits how often one address may try', async () => {
    const wiki = await start()
    for (let attempt = 0; attempt < 10; attempt += 1) await wiki.login('ann', 'wrong')
    expect((await wiki.login('ann')).status).toBe(429)
    const otherName = await wiki.send('POST', '/api/auth/ldap/made-up/login', { body: { username: 'ann', password: 'x' } })
    expect(otherName.status).toBe(429)
  }, TIMEOUT_MS)
})

describe('LDAP sync', () => {
  const signedIn = async (wiki: Awaited<ReturnType<typeof start>>, ...names: string[]) => {
    const tokens: string[] = []
    for (const name of names) tokens.push((await wiki.login(name)).body.token as string)
    await new Promise((resolve) => setTimeout(resolve, 5))
    return tokens
  }
  const me = async (wiki: Wiki, token: string) => (await wiki.send('GET', '/api/auth/me', { token })).status

  test('switches off who is gone and back on who returns', async () => {
    const wiki = await start()
    const [ann, bea] = await signedIn(wiki, 'ann', 'bea')
    const person = wiki.directory.people.get(dnOf('ann'))!
    wiki.directory.people.delete(dnOf('ann'))
    wiki.directory.people.get(dnOf('bea'))!.attributes.displayName = ['Beatrice']
    const report = await wiki.sync()
    expect(report.body).toMatchObject({ checked: 2, deactivated: 1, updated: 1, reactivated: 0, kept: 0 })
    expect([await me(wiki, ann!), await me(wiki, bea!)]).toEqual([401, 200])
    expect((await wiki.userByEmail('bea@example.com'))!.name).toBe('Beatrice')

    wiki.directory.people.set(dnOf('ann'), person)
    expect((await wiki.sync()).body).toMatchObject({ reactivated: 1, deactivated: 0 })
    expect((await wiki.userByEmail('ann@example.com'))!.disabledAt).toBeNull()
    // The session from before stays over.
    expect(await me(wiki, ann!)).toBe(401)
    expect(wiki.audits('ldap.sync')).toHaveLength(2)
  }, TIMEOUT_MS)

  test('treats an account that Active Directory disables as gone', async () => {
    const wiki = await start()
    const [ann] = await signedIn(wiki, 'ann')
    wiki.directory.people.get(dnOf('ann'))!.attributes.userAccountControl = ['514']
    expect((await wiki.sync()).body).toMatchObject({ deactivated: 1 })
    expect(await me(wiki, ann!)).toBe(401)
  }, TIMEOUT_MS)

  test('leaves what an administrator switched off', async () => {
    const wiki = await start()
    await signedIn(wiki, 'ann')
    const ann = (await wiki.userByEmail('ann@example.com'))!
    await wiki.must('POST', '/api/admin/users/deactivate', { token: wiki.admin.token, body: { userId: ann.id } })
    expect((await wiki.sync()).body).toMatchObject({ reactivated: 0 })
    expect((await wiki.userByEmail('ann@example.com'))!.disabledAt).not.toBeNull()
    expect((await wiki.login('ann')).body.error.message).toBe('Account is deactivated')
  }, TIMEOUT_MS)

  test('changes nothing when the directory looks broken', async () => {
    const wiki = await start()
    const [ann, bea] = await signedIn(wiki, 'ann', 'bea')
    const people = new Map(wiki.directory.people)
    wiki.directory.people.clear()
    expect((await wiki.sync()).status).toBe(409)
    // More gone than the limit of one.
    wiki.directory.add('cam')
    const tooMany = await wiki.sync()
    expect(tooMany.status).toBe(409)
    expect(tooMany.body.error.message).toContain('more than the limit of 1')
    for (const [dn, person] of people) wiki.directory.people.set(dn, person)
    wiki.directory.add('dup', { entryUUID: ['uuid-ann'] })
    expect((await wiki.sync()).status).toBe(409)
    expect([await me(wiki, ann!), await me(wiki, bea!)]).toEqual([200, 200])
  }, TIMEOUT_MS)

  test('does not switch on again whom SCIM has deprovisioned', async () => {
    const directory = createDirectory()
    directory.add('ann')
    directory.add('bea')
    const wiki = await startScim({ ...SETTINGS, SCIM_LINK_PROVIDER: 'ldap' }, { ldapConnector: directory.connect })
    const ann = await wiki.created('ann', { externalId: 'uuid-ann' })
    const bea = await wiki.created('bea', { externalId: 'uuid-bea' })
    const login = (name: string) =>
      wiki.send('POST', '/api/auth/ldap/ldap/login', { body: { username: name, password: `${name}-password` } })
    const sync = () => wiki.must('POST', '/api/admin/identity/ldap/ldap/sync', { token: wiki.admin.token })
    const inDirectory = (name: string, control: string) => {
      directory.people.get(dnOf(name))!.attributes.userAccountControl = [control]
    }
    for (const name of ['ann', 'bea']) expect((await login(name)).status).toBe(200)

    // The directory is first, so both accounts are off when SCIM says the same.
    inDirectory('ann', '514')
    inDirectory('bea', '514')
    expect(await sync()).toMatchObject({ deactivated: 2 })
    expect((await wiki.patch(`/Users/${ann}`, [{ op: 'replace', path: 'active', value: false }])).body.active).toBe(false)
    expect((await wiki.scim('DELETE', `/Users/${bea}`)).status).toBe(204)

    inDirectory('ann', '512')
    inDirectory('bea', '512')
    expect(await sync()).toMatchObject({ reactivated: 0 })
    for (const name of ['ann', 'bea']) {
      expect([name, (await login(name)).body.error.message]).toEqual([name, 'Account is deactivated'])
    }
    expect((await wiki.patch(`/Users/${ann}`, [{ op: 'replace', path: 'active', value: true }])).body.active).toBe(true)
    expect((await login('ann')).status).toBe(200)

    // A SCIM change of something else says nothing about it, so the directory still decides.
    inDirectory('ann', '514')
    expect(await sync()).toMatchObject({ deactivated: 1 })
    expect((await wiki.patch(`/Users/${ann}`, [{ op: 'replace', path: 'displayName', value: 'Ann Lee' }])).status).toBe(200)
    inDirectory('ann', '512')
    expect(await sync()).toMatchObject({ reactivated: 1 })
  }, TIMEOUT_MS)

  test('keeps the last administrator', async () => {
    const wiki = await start({ LDAP_ROLE_MAP: 'finance=admin' })
    const [ann] = await signedIn(wiki, 'ann')
    await wiki.must('PUT', '/api/admin/users/role', { token: ann, body: { userId: wiki.admin.id, role: 'viewer' } })
    wiki.directory.people.delete(dnOf('ann'))
    const report = await wiki.must('POST', '/api/admin/identity/ldap/ldap/sync', { token: ann })
    expect(report).toMatchObject({ kept: 1, deactivated: 0 })
    expect(await me(wiki, ann!)).toBe(200)
  }, TIMEOUT_MS)

  test('makes no account', async () => {
    const wiki = await start()
    await wiki.sync()
    expect(await wiki.users()).toHaveLength(1)
  }, TIMEOUT_MS)
})
