import { expect, test } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { checkBaseFlowRepository } from '../base-flow-repository-contract.ts'
import { checkBaseRepository } from '../base-repository-contract.ts'
import { createDb, createLibsqlDb } from '../client.ts'
import { runMigrations } from '../migrate.ts'
import { createSqliteBaseFlowRepository } from './base-flows.ts'
import { createSqliteBaseRepository } from './bases.ts'
import { createSqlitePageWriteRepository } from './pages.ts'
import { createFtsSearchIndexer } from './search.ts'

const check = async (db: ReturnType<typeof createDb>): Promise<void> => {
  const flows = createSqliteBaseFlowRepository(db)
  await checkBaseRepository(createSqliteBaseRepository(db), createSqlitePageWriteRepository(db, createFtsSearchIndexer(db)), flows)
  await checkBaseFlowRepository(flows)
  db.$client.close()
}

test('sqlite keeps Bases', () => check(createDb(':memory:')))
test('libSQL keeps Bases', () => check(createLibsqlDb({ driver: 'libsql', url: ':memory:', authToken: null, replicaPath: null })))

// Writes go to the server and reads come from a replica of it, which a local database cannot show.
const external = process.env.KAWAII_WIKI_TEST_LIBSQL_URL?.trim()
test.skipIf(!external)('a libSQL server keeps Bases', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'bases-libsql-'))
  try {
    await check(createLibsqlDb({ driver: 'libsql', url: external!, authToken: null, replicaPath: join(directory, 'replica.db') }))
  } finally {
    rmSync(directory, { recursive: true, force: true })
  }
}, 120_000)

test('an update that stopped half-way is completed at the next start', () => {
  const db = createDb(':memory:')
  db.$client.exec('DROP TABLE base_cells; DROP TABLE base_links; DROP TABLE base_rows; DROP TABLE base_settings; DROP TABLE base_row_layouts; DROP TABLE base_templates; DROP INDEX base_views_base_idx')
  db.$client.exec('DROP TABLE base_forms; DROP TABLE base_automations; DROP TABLE base_automation_runs')
  runMigrations(db.$client)
  const names = db.$client.prepare("SELECT name FROM sqlite_master WHERE name LIKE 'base%' ORDER BY name").all() as { name: string }[]
  expect(names.map(({ name }) => name)).toEqual([
    'base_automation_runs', 'base_automation_runs_base_idx', 'base_automation_runs_due_idx', 'base_automation_runs_origin_idx',
    'base_automations', 'base_automations_base_idx', 'base_cells', 'base_cells_property_idx', 'base_forms', 'base_forms_base_idx', 'base_links', 'base_links_row_idx', 'base_links_target_idx', 'base_properties', 'base_properties_base_idx', 'base_row_layouts', 'base_rows', 'base_rows_order_idx',
    'base_settings', 'base_templates', 'base_templates_base_idx', 'base_views', 'base_views_base_idx', 'bases', 'bases_page_idx',
  ])
  db.$client.close()
})
