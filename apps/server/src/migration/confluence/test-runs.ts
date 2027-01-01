/** A wiki in memory and what a finished import left in it, for the tests of whole imports. */
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createDb, type DB } from '../../db/client.ts'
import { createSqliteDatabaseAdapter } from '../../http/database-adapter.ts'
import { migrationAdapters } from '../adapters/index.ts'
import type { MigrationChecks } from '../checks.ts'
import { createTestProcess, createTestWiki, valueOf, type ProcessOptions, type TestProcess } from '../test-support.ts'

export type Setup = TestProcess & { readonly db: DB }

const open: Array<{ db: DB; dir: string }> = []

export const setup = async (options: Omit<ProcessOptions, 'adapters'> = {}): Promise<Setup> => {
  const dir = mkdtempSync(join(tmpdir(), 'confluence-run-'))
  const db = createDb(':memory:')
  open.push({ db, dir })
  const wiki = await createTestWiki(createSqliteDatabaseAdapter(db), dir)
  return { ...createTestProcess(wiki, { ...options, adapters: migrationAdapters }), db }
}

/** To call after each test. */
export const closeSetups = (): void => {
  for (const { db, dir } of open.splice(0)) {
    db.$client.close()
    rmSync(dir, { recursive: true, force: true })
  }
}

/** Ids that the wiki makes up, so that two runs compare. */
const stable = (text: string): string =>
  text.replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g, '<id>')

export const rows = <Row>({ db }: Setup, sql: string): Row[] => db.$client.prepare(sql).all() as Row[]

/** Everything of a finished import that a person could see, without what differs from run to run. */
export const snapshotOf = async (server: Setup, id: string) => {
  const job = valueOf(await server.service.get(id))
  const items = valueOf(await server.service.items(id, {}, { limit: 200, offset: 0 }))
  let report = ''
  for await (const part of valueOf(await server.service.report(id, 'json', 'en', { section: 'checks', hashFiles: true })).parts) report += part
  const { checks } = JSON.parse(report) as { checks: MigrationChecks }
  return {
    source: {
      version: job.inventory?.sourceVersion ?? null,
      pages: job.inventory?.pages,
      files: job.inventory?.assets,
      bytes: job.inventory?.bytes,
      findings: (job.inventory?.findings ?? []).map(({ severity, code }) => `${severity} ${code}`).sort(),
    },
    items: Object.fromEntries(items.map(({ externalId, result, reason, issues }) =>
      [externalId, [result, reason, ...issues.map(({ code }) => code)].filter(Boolean).join(' ')]).sort()),
    pages: rows<{ path: string; title: string; content: string; versions: number; comments: number }>(server, `
      SELECT path, title, content,
        (SELECT count(*) FROM page_revisions r WHERE r.page_id = pages.id) AS versions,
        (SELECT count(*) FROM page_comments c WHERE c.page_id = pages.id) AS comments
      FROM pages ORDER BY path`).map((page) => ({ ...page, content: stable(page.content) })),
    files: rows<{ folder: string; filename: string; size: number }>(server, 'SELECT folder, filename, size FROM assets ORDER BY folder, filename')
      .map(({ folder, filename, size }) => `${folder}/${filename} ${size}`),
    checks: {
      verdict: checks.verdict,
      expectations: checks.expectations.map(({ of, expected, read, present, status }) => `${of} ${expected} ${read} ${present} ${status}`),
      findings: checks.findings.map(({ severity, code, count }) => `${severity} ${code} ${count}`),
    },
  }
}
