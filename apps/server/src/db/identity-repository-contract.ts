/** What every database has to do for SAML, LDAP and SCIM. */
import { expect } from 'bun:test'
import { DuplicateIdentityError, type IdentityRepository } from '../repositories/identity.ts'
import type { UserRecord } from '../repositories/users.ts'

const person = (id: string, more: Partial<UserRecord> = {}): UserRecord => ({
  id,
  email: `${id}@example.com`,
  name: id,
  passwordHash: 'x',
  role: 'viewer',
  totpSecret: null,
  totpEnabled: 0,
  disabledAt: null,
  tokenInvalidBefore: 0,
  emailVerifiedAt: 1,
  profileBio: '',
  profileCoverUrl: '',
  profileLinks: '[]',
  profileFavoritePages: '[]',
  createdAt: 1,
  ...more,
})

const resource = (userId: string, userName: string, externalId: string | null = null) => ({
  userId, userNameKey: userName.toLowerCase(), userName, externalId, data: '{}', createdAt: 1, updatedAt: 1,
})

const account = (userId: string, providerSubject: string, provider = 'saml:one') => ({
  id: crypto.randomUUID(), userId, provider, providerSubject, email: `${userId}@example.com`, createdAt: 1, updatedAt: 1,
})

export const checkIdentityExchanges = async (identity: IdentityRepository): Promise<void> => {
  const record = { key: 'a'.repeat(64), value: 'kept', expiresAt: 100, createdAt: 1 }
  expect(await identity.insertExchange(record)).toBe(true)
  expect(await identity.insertExchange({ ...record, value: 'second' })).toBe(false)
  expect((await identity.findExchange(record.key))?.value).toBe('kept')
  // Only one of those who ask at once gets it.
  const taken = await Promise.all([identity.deleteExchange(record.key), identity.deleteExchange(record.key)])
  expect(taken.filter(Boolean)).toHaveLength(1)
  expect(await identity.findExchange(record.key)).toBeUndefined()

  await identity.insertExchange(record)
  await identity.insertExchange({ ...record, key: 'b'.repeat(64), expiresAt: 500 })
  await identity.deleteExpiredExchanges(200)
  expect(await identity.findExchange(record.key)).toBeUndefined()
  expect(await identity.findExchange('b'.repeat(64))).toBeDefined()
}

export const checkIdentityUsers = async (identity: IdentityRepository): Promise<void> => {
  await identity.createScimUser({
    user: person('ann'),
    record: resource('ann', 'Jose', 'abc'),
    provisioned: { userId: 'ann', createdBy: 'scim', deactivatedBy: null, updatedAt: 1 },
    account: account('ann', 'subject-ann'),
  })
  expect(await identity.findScimUser('ann')).toMatchObject({ userName: 'Jose', email: 'ann@example.com', disabledAt: null })
  expect((await identity.findProvisioned('ann'))?.createdBy).toBe('scim')

  // All or nothing: a taken name, or a taken subject, leaves no half of an account behind.
  await expect(identity.createScimUser({ user: person('bob'), record: resource('bob', 'jose') }))
    .rejects.toThrow(DuplicateIdentityError)
  await expect(identity.createScimUser({ user: person('bob'), record: resource('bob', 'bob'), account: account('bob', 'subject-ann') }))
    .rejects.toThrow(DuplicateIdentityError)
  expect(await identity.listScimUsers()).toHaveLength(1)

  // Names and identifiers that differ by an accent or in case are not the same.
  await identity.createScimUser({
    user: person('bob'), record: resource('bob', 'José', 'ABC'), account: account('bob', 'Subject-Ann'),
  })
  expect((await identity.listScimUsers()).map(({ userName }) => userName).sort()).toEqual(['Jose', 'José'])
  expect(await identity.listAccounts('saml:one')).toHaveLength(2)
  expect(await identity.listAccounts('Saml:one')).toHaveLength(0)

  // A new subject replaces the account of this provider.
  await identity.updateScimUser(resource('ann', 'Jose', 'abc'), account('ann', 'subject-new'))
  expect((await identity.accountsForUser('ann')).map(({ providerSubject }) => providerSubject)).toEqual(['subject-new'])
  await identity.unlinkAccounts('ann', 'saml:one')
  expect(await identity.accountsForUser('ann')).toEqual([])

  await expect(identity.updateUser('bob', { email: 'ann@example.com' })).rejects.toThrow(DuplicateIdentityError)
  await identity.updateUser('bob', { name: 'Robert' })
  await identity.updateUser('bob', {})
  expect((await identity.findScimUser('bob'))?.name).toBe('Robert')

  await identity.saveProvisioned({ userId: 'ann', createdBy: 'scim', deactivatedBy: 'scim', updatedAt: 2 })
  expect((await identity.findProvisioned('ann'))?.deactivatedBy).toBe('scim')
  expect(await identity.listProvisioned()).toMatchObject([{ userId: 'ann', createdBy: 'scim', deactivatedBy: 'scim' }])
}

export const checkIdentityAdministrators = async (identity: IdentityRepository): Promise<void> => {
  for (const id of ['root', 'other']) {
    await identity.createScimUser({ user: person(id, { role: 'admin' }), record: resource(id, id) })
  }
  await identity.createScimUser({ user: person('reader'), record: resource('reader', 'reader') })
  expect((await identity.listActiveAdminIds()).sort()).toEqual(['other', 'root'])

  // Two administrators who go at the same time cannot both go.
  const results = await Promise.all([identity.deactivateUser('root', 10), identity.deactivateUser('other', 10)])
  expect([...results].sort()).toEqual(['done', 'last-admin'])
  const [left] = await identity.listActiveAdminIds()
  expect(await identity.changeRole(left!, 'viewer')).toBe('last-admin')
  expect(await identity.deactivateUser(left!, 11)).toBe('last-admin')
  expect(await identity.changeRole(left!, 'admin')).toBe('unchanged')

  const gone = results[0] === 'done' ? 'root' : 'other'
  expect(await identity.deactivateUser(gone, 12)).toBe('unchanged')
  expect(await identity.deactivateUser('nobody', 12)).toBe('missing')
  expect(await identity.changeRole('nobody', 'viewer')).toBe('missing')
  // A deactivated administrator is not one who is left.
  expect(await identity.changeRole(gone, 'viewer')).toBe('done')

  expect(await identity.deactivateUser('reader', 13)).toBe('done')
  expect((await identity.findScimUser('reader'))?.disabledAt).toBe(13)
  await identity.reactivateUser('reader')
  expect((await identity.findScimUser('reader'))?.disabledAt).toBeNull()
  await identity.endSessions(['reader'], 20)
  await identity.endSessions([], 21)
}

export const checkIdentityGroups = async (identity: IdentityRepository): Promise<void> => {
  const claim = (source: string, groupKey: string) => ({ source, userId: 'ann', groupKey, managed: 1, createdAt: 1 })
  await identity.insertClaim(claim('scim', 'cafe'))
  await identity.insertClaim(claim('scim', 'cafe'))
  await identity.insertClaim(claim('scim', 'café'))
  await identity.insertClaim(claim('ldap:one', 'cafe'))
  expect(await identity.listClaims({ userId: 'ann' })).toHaveLength(3)
  expect(await identity.listClaims({ source: 'scim', groupKey: 'cafe' })).toHaveLength(1)
  await identity.setClaimManaged('scim', 'ann', 'cafe', 0)
  expect((await identity.listClaims({ source: 'scim', groupKey: 'cafe' }))[0]?.managed).toBe(0)
  await identity.releaseClaims('ann', 'cafe')
  expect((await identity.listClaims({ groupKey: 'cafe' })).map(({ managed }) => managed)).toEqual([0, 0])
  await identity.deleteClaim('scim', 'ann', 'cafe')
  expect((await identity.listClaims({ userId: 'ann' })).map(({ source }) => source).sort()).toEqual(['ldap:one', 'scim'])

  const group = (id: string, groupKey: string, displayName: string) => ({
    id, groupKey, displayName, displayKey: displayName.toLowerCase(), externalId: null, createdAt: 1, updatedAt: 1, deletedAt: null,
  })
  await identity.insertScimGroup(group('g1', 'finance', 'Finance'), {
    id: 'wiki-finance', key: 'finance', name: 'Finance', description: '', createdAt: 1,
  })
  await expect(identity.insertScimGroup(group('g2', 'money', 'finance'), {
    id: 'wiki-money', key: 'money', name: 'Money', description: '', createdAt: 1,
  })).rejects.toThrow(DuplicateIdentityError)
  await expect(identity.insertScimGroup(group('g2', 'finance', 'Other'))).rejects.toThrow(DuplicateIdentityError)
  // The wiki group of the refused one was not kept.
  await identity.insertScimGroup(group('g3', 'money', 'Money'), {
    id: 'wiki-money', key: 'money', name: 'Money', description: '', createdAt: 1,
  })
  await identity.updateScimGroup({ ...group('g1', 'finance', 'Finance'), deletedAt: 5 })
  expect((await identity.findScimGroup('g1'))?.deletedAt).toBe(5)
  expect((await identity.listScimGroups()).map(({ id }) => id)).toEqual(['g1', 'g3'])
}

export const checkIdentityLinkRequests = async (identity: IdentityRepository): Promise<void> => {
  const request = {
    id: 'first', requestKey: 'k'.repeat(64), provider: 'saml:one', providerSubject: 's', email: 'ann@example.com',
    name: 'Ann', userId: 'ann', reason: 'linking-off', createdAt: 1, updatedAt: 1,
  }
  await identity.saveLinkRequest(request)
  await identity.saveLinkRequest({ ...request, id: 'second', reason: 'other-subject', updatedAt: 2 })
  expect(await identity.listLinkRequests()).toMatchObject([{ id: 'first', reason: 'other-subject', updatedAt: 2, createdAt: 1 }])
  await identity.deleteLinkRequest('first')
  expect(await identity.findLinkRequest('first')).toBeUndefined()
}
