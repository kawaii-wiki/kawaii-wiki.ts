import { afterEach, beforeEach, describe } from 'bun:test'
import { aiRepositoryContract } from '../ai-repository-contract.ts'
import { createDb, type DB } from '../client.ts'
import { createSqliteAiRepository } from './ai.ts'

describe('sqlite AI repository', () => {
  let db: DB
  beforeEach(() => { db = createDb(':memory:', { ftsTokenizer: 'unicode61' }) })
  afterEach(() => { db.$client.close() })
  aiRepositoryContract(() => createSqliteAiRepository(db))
})
