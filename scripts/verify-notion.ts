/**
 * Base → Notion → Base against a real Notion workspace, with a pass or fail for
 * each step. It works in a throw-away wiki in memory and touches no wiki that
 * you use. It makes two databases below the page that you give, and deletes
 * nothing: delete them in Notion when you have looked.
 *
 *   NOTION_TOKEN=… NOTION_PARENT_PAGE=<address or ID of a page> bun scripts/verify-notion.ts
 *
 * The integration needs to read, insert and update content, and the page has to
 * be shared with it. With "read user information including email addresses", a
 * person column is checked too. The token is printed nowhere.
 */
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createDb } from '../apps/server/src/db/client.ts'
import { createSqliteDatabaseAdapter } from '../apps/server/src/http/database-adapter.ts'
import { notionApiAdapter } from '../apps/server/src/migration/adapters/notion-api.ts'
import { createRedactor } from '../apps/server/src/migration/credentials.ts'
import { createTestProcess, createTestWiki } from '../apps/server/src/migration/test-support.ts'
import { type Step, verifyRoundTrip } from '../apps/server/src/notion-send/round-trip.ts'

const token = (process.env.NOTION_TOKEN ?? '').trim()
const parent = (process.env.NOTION_PARENT_PAGE ?? '').trim()
if (!token || !parent) {
  console.error('Set NOTION_TOKEN and NOTION_PARENT_PAGE.')
  process.exit(2)
}

const redact = createRedactor({ token })
let failed = false
const tell = ({ passed, what, details }: Step): void => {
  failed ||= !passed
  console.log(redact(`${passed ? 'PASS' : 'FAIL'}  ${what}`))
  for (const detail of details.slice(0, 20)) console.log(redact(`        ${detail}`))
}

const directory = mkdtempSync(join(tmpdir(), 'verify-notion-'))
const db = createDb(':memory:')
const databases: string[] = []
try {
  const wiki = await createTestWiki(createSqliteDatabaseAdapter(db), directory)
  const server = createTestProcess(wiki, { adapters: [notionApiAdapter] })
  await verifyRoundTrip(server, { token, parent }, tell, (url) => databases.push(url))
} catch (error) {
  tell({ passed: false, what: error instanceof Error ? error.message : String(error), details: [] })
} finally {
  db.$client.close()
  rmSync(directory, { recursive: true, force: true })
}
if (databases.length) console.log(`\nDatabases made in Notion, to delete when you have looked:\n${databases.map((url) => `  ${url}`).join('\n')}`)
console.log(`\nResult: ${failed ? 'FAIL' : 'PASS'}`)
process.exit(failed ? 1 : 0)
