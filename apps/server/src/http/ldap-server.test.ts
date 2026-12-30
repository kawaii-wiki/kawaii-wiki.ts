/**
 * Sign-in and sync against a real LDAP server. `scripts/test-ldap.sh` starts
 * OpenLDAP and sets these variables; without them there is nothing to talk to.
 */
import { afterEach, describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { Client } from 'ldapts'
import { closeWikis, startWiki } from './identity-test-support.ts'

const URL_TLS = process.env.KAWAII_WIKI_TEST_LDAP_URL ?? ''
const URL_STARTTLS = process.env.KAWAII_WIKI_TEST_LDAP_STARTTLS_URL ?? ''
const CA_FILE = process.env.KAWAII_WIKI_TEST_LDAP_CA_FILE ?? ''
const PASSWORD = process.env.KAWAII_WIKI_TEST_LDAP_PASSWORD ?? ''
const TIMEOUT_MS = 120_000

afterEach(closeWikis)

const start = (more: Record<string, string> = {}) => startWiki({
  LDAP_ENABLED: 'true',
  LDAP_URL: URL_TLS,
  LDAP_CA_CERT: CA_FILE ? readFileSync(CA_FILE, 'utf8') : '',
  LDAP_BIND_DN: 'cn=wiki,ou=services,dc=example,dc=test',
  LDAP_BIND_PASSWORD: PASSWORD,
  LDAP_BASE_DN: 'ou=people,dc=example,dc=test',
  LDAP_GROUP_BASE_DN: 'ou=groups,dc=example,dc=test',
  LDAP_GROUP_MAP: 'finance=finance',
  LDAP_EMAIL_DOMAINS: 'example.com',
  ...more,
})

type Wiki = Awaited<ReturnType<typeof start>>

const login = (wiki: Wiki, username: string, password = PASSWORD) =>
  wiki.send('POST', '/api/auth/ldap/ldap/login', { body: { username, password } })

describe.skipIf(!URL_TLS)('LDAP against a server', () => {
  test('signs in over LDAPS, with the groups of the directory', async () => {
    const wiki = await start()
    expect((await login(wiki, 'user0001')).body.user).toMatchObject({ email: 'user0001@example.com', name: 'user0001' })
    expect((await wiki.userByEmail('user0001@example.com'))!.groups.sort()).toEqual(['finance', 'viewers'])
    expect((await login(wiki, 'user0001', 'wrong')).status).toBe(401)
  }, TIMEOUT_MS)

  test('signs in over StartTLS', async () => {
    const wiki = await start({ LDAP_URL: URL_STARTTLS, LDAP_STARTTLS: 'true' })
    expect((await login(wiki, 'user0002')).status).toBe(200)
  }, TIMEOUT_MS)

  test('does not talk to a server whose certificate it cannot check', async () => {
    const attempts: Array<Record<string, string>> = [
      { LDAP_CA_CERT: '' },
      { LDAP_CA_CERT: '', LDAP_URL: URL_STARTTLS, LDAP_STARTTLS: 'true' },
    ]
    for (const more of attempts) {
      const wiki = await start(more)
      const answer = await login(wiki, 'user0001')
      expect(answer.status).toBe(500)
      expect(answer.body.error.message).toBe('The directory could not be reached')
      expect(JSON.stringify(wiki.logs)).not.toContain(PASSWORD)
    }
  }, TIMEOUT_MS)

  test('never binds without a password, which this server would accept', async () => {
    const client = new Client({ url: URL_TLS, tlsOptions: { ca: readFileSync(CA_FILE, 'utf8') } })
    // The server takes this as an anonymous bind and reports success.
    await client.bind('uid=user0001,ou=people,dc=example,dc=test', '')
    await client.unbind()
    const wiki = await start()
    expect((await login(wiki, 'user0001', '')).status).toBe(401)
    expect(await wiki.users()).toHaveLength(1)
  }, TIMEOUT_MS)

  test('takes a username as text, never as part of a filter', async () => {
    const wiki = await start()
    for (const username of ['*', 'user000*', 'user0001)(uid=*', '*)(|(uid=*']) {
      expect((await login(wiki, username)).status).toBe(401)
    }
    expect(await wiki.users()).toHaveLength(1)
  }, TIMEOUT_MS)

  test('reads every page of the directory when it syncs', async () => {
    const wiki = await start()
    for (const username of ['user0001', 'user0900', 'user1100']) expect((await login(wiki, username)).status).toBe(200)
    const report = await wiki.must('POST', '/api/admin/identity/ldap/ldap/sync', { token: wiki.admin.token })
    expect(report).toMatchObject({ checked: 3, deactivated: 0 })
  }, TIMEOUT_MS)

  test('switches off the account of an entry that is removed', async () => {
    const wiki = await start()
    const token = (await login(wiki, 'user0500')).body.token as string
    await login(wiki, 'user0001')
    await new Promise((resolve) => setTimeout(resolve, 5))
    const client = new Client({ url: URL_TLS, tlsOptions: { ca: readFileSync(CA_FILE, 'utf8') } })
    await client.bind('cn=admin,dc=example,dc=test', PASSWORD)
    await client.del('uid=user0500,ou=people,dc=example,dc=test')
    await client.unbind()
    const report = await wiki.must('POST', '/api/admin/identity/ldap/ldap/sync', { token: wiki.admin.token })
    expect(report).toMatchObject({ checked: 2, deactivated: 1 })
    expect((await wiki.send('GET', '/api/auth/me', { token })).status).toBe(401)
    expect((await login(wiki, 'user0500')).status).toBe(401)
  }, TIMEOUT_MS)
})
