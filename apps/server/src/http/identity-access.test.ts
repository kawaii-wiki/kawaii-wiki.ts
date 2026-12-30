/**
 * Restrictions, spaces and page rules name people by id and groups by key. What
 * a provider or directory does to its users and groups must not open a page that
 * they keep closed, or give what one of them holds to somebody else.
 */
import { afterEach, describe, expect, test } from 'bun:test'
import {
  IDP_ENTITY_ID,
  IDP_SSO_URL,
  generateKeys,
} from '../services/identity/saml-test-support.ts'
import { closeWikis, startWiki } from './identity-test-support.ts'
import { samlSignIn } from './saml-http-test-support.ts'
import { startScim } from './scim-test-support.ts'

const TIMEOUT_MS = 60_000

afterEach(closeWikis)

/** Ann, Bea and Carl come from the provider. Ann is named on the page, Bea is in the group that is. */
const setUp = async () => {
  const wiki = await startScim()
  const ann = await wiki.created('ann')
  const bea = await wiki.created('bea')
  const carl = await wiki.created('carl')
  const finance = (await wiki.group('Finance', [bea], { externalId: 'idp-finance' })).body.id as string
  await wiki.page('plan')
  await wiki.restrict('plan', [
    { subjectType: 'user', subjectId: ann, role: 'viewer' },
    { subjectType: 'group', subjectId: 'finance', role: 'viewer' },
  ])
  const tokens = {
    ann: await wiki.signIn(ann, 'ann@example.com'),
    bea: await wiki.signIn(bea, 'bea@example.com'),
    carl: await wiki.signIn(carl, 'carl@example.com'),
  }
  const members = async () => (await wiki.must('GET', '/api/page/access?path=plan', { token: wiki.admin.token }))
    .access.restriction.members.map(({ subjectType, subjectId }: { subjectType: string; subjectId: string }) => `${subjectType}:${subjectId}`)
  expect([await wiki.reads(tokens.ann, 'plan'), await wiki.reads(tokens.bea, 'plan'), await wiki.reads(tokens.carl, 'plan')])
    .toEqual([200, 200, 404])
  return { ...wiki, ids: { ann, bea, carl }, finance, tokens, members }
}

describe('restricted pages and provisioning', () => {
  test('stay closed when somebody is deprovisioned, and nobody else gets their place', async () => {
    const wiki = await setUp()
    const before = await wiki.members()
    await wiki.patch(`/Users/${wiki.ids.ann}`, [{ op: 'replace', path: 'active', value: false }])
    // The session is over: its holder reads what a visitor reads.
    expect((await wiki.send('GET', '/api/auth/me', { token: wiki.tokens.ann })).status).toBe(401)
    expect(await wiki.reads(wiki.tokens.ann, 'plan')).toBe(404)
    expect(await wiki.reads(wiki.tokens.carl, 'plan')).toBe(404)
    expect(await wiki.members()).toEqual(before)

    await wiki.scim('DELETE', `/Users/${wiki.ids.ann}`)
    expect(await wiki.members()).toEqual(before)
    // The address is given to a new person, who is somebody else to the provider.
    expect((await wiki.create('ann', { externalId: 'new-hire' })).status).toBe(409)
    expect((await wiki.send('POST', '/api/auth/register', { body: { email: 'ann@example.com', name: 'x', password: 'password' } })).status).toBe(409)
    expect(await wiki.reads(wiki.tokens.carl, 'plan')).toBe(404)
    // Another new account gets nothing of that account either.
    const dee = await wiki.created('dee')
    expect(await wiki.reads(await wiki.signIn(dee, 'dee@example.com'), 'plan')).toBe(404)
  }, TIMEOUT_MS)

  test('stay closed when the group that is named is deleted, and no new group takes its place', async () => {
    const wiki = await setUp()
    expect((await wiki.scim('DELETE', `/Groups/${wiki.finance}`)).status).toBe(204)
    expect(await wiki.reads(wiki.tokens.bea, 'plan')).toBe(404)
    expect(await wiki.reads(wiki.tokens.ann, 'plan')).toBe(200)

    // The same name, or one that comes to the same key, from another group at the provider.
    for (const name of ['Finance', 'finance', 'FINANCE', ' Finance! ', '\uFF26\uFF49\uFF4E\uFF41\uFF4E\uFF43\uFF45']) {
      const answer = await wiki.group(name, [wiki.ids.carl], { externalId: 'idp-other' })
      expect([name, answer.status]).toEqual([name, 409])
      expect([name, (await wiki.group(name, [wiki.ids.carl])).status]).toEqual([name, 409])
    }
    expect(await wiki.reads(wiki.tokens.carl, 'plan')).toBe(404)
    // A name that only looks the same is another group, with nothing.
    expect((await wiki.group('F\u0131nance', [wiki.ids.carl])).status).toBe(201)
    expect(await wiki.reads(wiki.tokens.carl, 'plan')).toBe(404)

    // The same group again, as the provider names it, is what the page means.
    expect((await wiki.group('Finance', [wiki.ids.bea], { externalId: 'idp-finance' })).status).toBe(201)
    expect(await wiki.reads(wiki.tokens.bea, 'plan')).toBe(200)
    expect(await wiki.reads(wiki.tokens.carl, 'plan')).toBe(404)
  }, TIMEOUT_MS)

  test('stay as they were when the group is renamed, and its old name gives nothing', async () => {
    const wiki = await setUp()
    await wiki.patch(`/Groups/${wiki.finance}`, [{ op: 'replace', value: { displayName: 'Money' } }])
    expect(await wiki.reads(wiki.tokens.bea, 'plan')).toBe(200)
    expect((await wiki.group('Finance', [wiki.ids.carl])).status).toBe(409)
    expect(await wiki.reads(wiki.tokens.carl, 'plan')).toBe(404)
  }, TIMEOUT_MS)

  test('a new group takes no key that a rule names before any group has it', async () => {
    const wiki = await startScim()
    const carl = await wiki.created('carl')
    await wiki.must('POST', '/api/admin/page-rules', {
      token: wiki.admin.token,
      body: { subjectType: 'group', subjectId: 'auditors', action: 'page:read', effect: 'allow', matcher: 'prefix', pattern: 'books' },
    })
    const answer = await wiki.group('Auditors', [carl])
    expect(answer.status).toBe(409)
    expect(answer.body.detail).toContain('SCIM_GROUP_MAP')
    expect(await wiki.groupsOf('carl@example.com')).toEqual(['viewers'])

    // An administrator who means it maps the name.
    const mapped = await startScim({ SCIM_GROUP_MAP: 'Auditors=auditors' })
    await mapped.must('POST', '/api/admin/page-rules', {
      token: mapped.admin.token,
      body: { subjectType: 'group', subjectId: 'auditors', action: 'page:read', effect: 'allow', matcher: 'prefix', pattern: 'books' },
    })
    expect((await mapped.group('Auditors')).status).toBe(201)
  }, TIMEOUT_MS)

  test('a space that names a deleted group does not take a new one of its name', async () => {
    const wiki = await startScim()
    const carl = await wiki.created('carl')
    const crew = (await wiki.group('Crew', [], { externalId: 'idp-crew' })).body.id as string
    await wiki.must('POST', '/api/spaces', { token: wiki.admin.token, body: { key: 'team', name: 'Team' } })
    await wiki.must('PATCH', '/api/spaces/team', { token: wiki.admin.token, body: { access: 'members' } })
    await wiki.must('PUT', '/api/spaces/team/members', {
      token: wiki.admin.token,
      body: { subjectType: 'group', subjectId: 'crew', role: 'viewer' },
    })
    await wiki.page('team/notes')
    await wiki.scim('DELETE', `/Groups/${crew}`)
    expect((await wiki.group('Crew', [carl], { externalId: 'idp-else' })).status).toBe(409)
    expect(await wiki.reads(await wiki.signIn(carl, 'carl@example.com'), 'team/notes')).toBe(404)
  }, TIMEOUT_MS)

  test('follow the groups that a SAML sign-in names, and only under their exact names', async () => {
    const idp = generateKeys()
    const wiki = await startWiki({
      SAML_ENABLED: 'true',
      SAML_IDP_SSO_URL: IDP_SSO_URL,
      SAML_IDP_ENTITY_ID: IDP_ENTITY_ID,
      SAML_IDP_CERT: idp.publicKey,
      SAML_EMAIL_DOMAINS: 'example.com',
      SAML_GROUP_MAP: 'Finance=finance',
    })
    await wiki.must('POST', '/api/admin/groups', { token: wiki.admin.token, body: { key: 'finance', name: 'Finance' } })
    await wiki.page('plan')
    await wiki.restrict('plan', [{ subjectType: 'group', subjectId: 'finance', role: 'viewer' }])
    const signIn = (groups: string[]) => samlSignIn(wiki, idp.privateKey, { attributes: { email: ['bea@example.com'], groups } })

    const token = (await signIn(['Finance']))!
    expect(await wiki.reads(token, 'plan')).toBe(200)
    await signIn(['finance', 'FINANCE', 'F\u0131nance', 'Finance '])
    expect(await wiki.reads(token, 'plan')).toBe(404)
  }, TIMEOUT_MS)
})
