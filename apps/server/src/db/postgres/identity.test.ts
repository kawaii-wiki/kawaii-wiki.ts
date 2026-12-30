import { afterAll, beforeAll, beforeEach, describe, test } from 'bun:test'
import {
  checkIdentityAdministrators,
  checkIdentityExchanges,
  checkIdentityGroups,
  checkIdentityLinkRequests,
  checkIdentityUsers,
} from '../identity-repository-contract.ts'
import { createPostgresIdentityRepository } from './repositories/identity.ts'
import { createPostgresContractDb, testPostgresUrl, type PostgresContractDb } from './test-support.ts'

describe.skipIf(!testPostgresUrl)('postgres identity repository', () => {
  let harness: PostgresContractDb
  beforeAll(async () => { harness = await createPostgresContractDb('kw_identity_contract') }, 60_000)
  beforeEach(async () => { await harness.reset() }, 60_000)
  afterAll(async () => { await harness?.close() }, 60_000)

  const repository = () => createPostgresIdentityRepository(harness.db)
  test('gives an exchange away once', () => checkIdentityExchanges(repository()), 30_000)
  test('stores users completely or not at all', () => checkIdentityUsers(repository()), 30_000)
  test('keeps one administrator', () => checkIdentityAdministrators(repository()), 30_000)
  test('keeps claims and groups apart by their exact keys', () => checkIdentityGroups(repository()), 30_000)
  test('keeps one link request for a subject', () => checkIdentityLinkRequests(repository()), 30_000)
})
