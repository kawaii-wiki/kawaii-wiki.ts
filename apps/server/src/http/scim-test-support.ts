/** A wiki with SCIM switched on, and a client that talks to it as an identity provider does. */
import { expect } from 'bun:test'
import { type WikiOptions, startWiki } from './identity-test-support.ts'

export const TOKEN = 'scim-test-token-0123456789-abcdefgh'
export const OLD_TOKEN = 'scim-old-token-0123456789-abcdefghi'
export const USER = 'urn:ietf:params:scim:schemas:core:2.0:User'
export const GROUP = 'urn:ietf:params:scim:schemas:core:2.0:Group'

export const startScim = async (more: Record<string, string> = {}, options?: WikiOptions) => {
  const wiki = await startWiki({
    SCIM_ENABLED: 'true',
    SCIM_TOKEN: TOKEN,
    SCIM_PREVIOUS_TOKEN: OLD_TOKEN,
    SCIM_EMAIL_DOMAINS: 'example.com',
    ...more,
  }, options)
  const scim = (method: string, path: string, body?: unknown, token = TOKEN) => wiki.send(method, `/scim/v2${path}`, {
    token,
    ...(body === undefined ? {} : { headers: { 'content-type': 'application/scim+json' }, body: JSON.stringify(body) }),
  })
  const create = (name: string, more: Record<string, unknown> = {}) => scim('POST', '/Users', userBody(name, more))
  const created = async (name: string, more: Record<string, unknown> = {}): Promise<string> => {
    const answer = await create(name, more)
    expect(answer.status).toBe(201)
    return answer.body.id as string
  }
  const patch = (path: string, operations: unknown[]) =>
    scim('PATCH', path, { schemas: ['urn:ietf:params:scim:api:messages:2.0:PatchOp'], Operations: operations })
  const group = (displayName: string, members: string[] = [], more: Record<string, unknown> = {}) =>
    scim('POST', '/Groups', { schemas: [GROUP], displayName, members: members.map((value) => ({ value })), ...more })
  const groupsOf = async (email: string): Promise<string[]> => (await wiki.userByEmail(email))!.groups.sort()
  /** Give an account that SCIM made a password, so that it can sign in here. */
  const signIn = async (id: string, email: string): Promise<string> => {
    await wiki.must('PUT', '/api/admin/users/password', { token: wiki.admin.token, body: { userId: id, password: 'password' } })
    await new Promise((resolve) => setTimeout(resolve, 5))
    return (await wiki.must('POST', '/api/auth/login', { body: { email, password: 'password' } })).token
  }
  return { ...wiki, scim, create, created, patch, group, groupsOf, signIn }
}

export const userBody = (name: string, more: Record<string, unknown> = {}) => ({
  schemas: [USER],
  userName: `${name}@example.com`,
  externalId: `ext-${name}`,
  name: { givenName: name, familyName: 'Lee' },
  emails: [{ value: `${name}@example.com`, type: 'work', primary: true }],
  active: true,
  ...more,
})
