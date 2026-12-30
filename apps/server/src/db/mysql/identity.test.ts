import { afterAll, beforeAll, beforeEach, describe, test } from 'bun:test'
import {
  checkIdentityAdministrators,
  checkIdentityExchanges,
  checkIdentityGroups,
  checkIdentityLinkRequests,
  checkIdentityUsers,
} from '../identity-repository-contract.ts'
import { createMysqlIdentityRepository } from './repositories/identity.ts'
import { createMysqlContractDb, testMysqlUrl, type MysqlContractDb } from './test-support.ts'

describe.skipIf(!testMysqlUrl)('mysql identity repository', () => {
  let harness: MysqlContractDb
  beforeAll(async () => { harness = await createMysqlContractDb('kw_identity_contract') }, 60_000)
  beforeEach(async () => { await harness.reset() }, 60_000)
  afterAll(async () => { await harness?.close() }, 60_000)

  const repository = () => createMysqlIdentityRepository(harness.db)
  test('gives an exchange away once', () => checkIdentityExchanges(repository()), 30_000)
  test('stores users completely or not at all', () => checkIdentityUsers(repository()), 30_000)
  test('keeps one administrator', () => checkIdentityAdministrators(repository()), 30_000)
  test('keeps claims and groups apart by their exact keys', () => checkIdentityGroups(repository()), 30_000)
  test('keeps one link request for a subject', () => checkIdentityLinkRequests(repository()), 30_000)
})
