import { expect, test } from 'bun:test'
import { checkBaseRepository } from '../base-repository-contract.ts'
import { createDb, createLibsqlDb } from '../client.ts'
import { runMigrations } from '../migrate.ts'
import { createSqliteBaseRepository } from './bases.ts'
import { createSqlitePageWriteRepository } from './pages.ts'
import { createFtsSearchIndexer } from './search.ts'

const check = async (db: ReturnType<typeof createDb>): Promise<void> => {
  await checkBaseRepository(createSqliteBaseRepository(db), createSqlitePageWriteRepository(db, createFtsSearchIndexer(db)))
  db.$client.close()
}

test('sqlite keeps Bases', () => check(createDb(':memory:')))
test('libSQL keeps Bases', () => check(createLibsqlDb({ driver: 'libsql', url: ':memory:', authToken: null, replicaPath: null })))

test('an update that stopped half-way is completed at the next start', () => {
  const db = createDb(':memory:')
  db.$client.exec('DROP TABLE base_cells; DROP TABLE base_links; DROP TABLE base_rows; DROP TABLE base_settings; DROP TABLE base_templates; DROP INDEX base_views_base_idx')
  runMigrations(db.$client)
  const names = db.$client.prepare("SELECT name FROM sqlite_master WHERE name LIKE 'base%' ORDER BY name").all() as { name: string }[]
  expect(names.map(({ name }) => name)).toEqual([
    'base_cells', 'base_cells_property_idx', 'base_links', 'base_links_row_idx', 'base_links_target_idx', 'base_properties', 'base_properties_base_idx', 'base_rows', 'base_rows_order_idx',
    'base_settings', 'base_templates', 'base_templates_base_idx', 'base_views', 'base_views_base_idx', 'bases', 'bases_page_idx',
  ])
  db.$client.close()
})
