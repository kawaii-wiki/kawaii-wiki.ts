/** The values of Bases in the search of the wiki, with SQLite. */
import { afterEach, describe } from 'bun:test'
import { baseValueSearchTests } from './base-search-contract.ts'
import { closeWikis, createWiki } from './mcp-test-support.ts'

afterEach(closeWikis)

describe('search in the values of Bases', () => {
  baseValueSearchTests(() => createWiki())
})
