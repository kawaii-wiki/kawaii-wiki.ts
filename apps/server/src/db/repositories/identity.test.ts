import { afterEach, beforeEach, describe, test } from 'bun:test'
import { createDb, type DB } from '../client.ts'
import {
  checkIdentityAdministrators,
  checkIdentityExchanges,
  checkIdentityGroups,
  checkIdentityLinkRequests,
  checkIdentityUsers,
} from '../identity-repository-contract.ts'
import { createSqliteIdentityRepository } from './identity.ts'

describe('sqlite identity repository', () => {
  let db: DB
  beforeEach(() => { db = createDb(':memory:', { ftsTokenizer: 'unicode61' }) })
  afterEach(() => { db.$client.close() })

  test('gives an exchange away once', () => checkIdentityExchanges(createSqliteIdentityRepository(db)))
  test('stores users completely or not at all', () => checkIdentityUsers(createSqliteIdentityRepository(db)))
  test('keeps one administrator', () => checkIdentityAdministrators(createSqliteIdentityRepository(db)))
  test('keeps claims and groups apart by their exact keys', () => checkIdentityGroups(createSqliteIdentityRepository(db)))
  test('keeps one link request for a subject', () => checkIdentityLinkRequests(createSqliteIdentityRepository(db)))
})
