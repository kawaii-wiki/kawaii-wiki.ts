/** A Base as large as one CSV file may fill, with SQLite. */
import { afterEach, describe } from 'bun:test'
import { baseLoadTests } from './base-load-contract.ts'
import { closeWikis, createWiki } from './mcp-test-support.ts'

afterEach(closeWikis)

describe('a large Base', () => {
  baseLoadTests(() => createWiki(), 10_000)
})
