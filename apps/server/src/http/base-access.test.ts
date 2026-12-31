/** Limited columns of Bases, with SQLite. */
import { afterEach, describe } from 'bun:test'
import { baseColumnAccessTests } from './base-access-contract.ts'
import { closeWikis, createWiki } from './mcp-test-support.ts'

afterEach(closeWikis)

describe('limited columns of Bases', () => {
  baseColumnAccessTests(() => createWiki())
})
