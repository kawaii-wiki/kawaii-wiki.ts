/** Confluence sources through the whole job platform: what reaches the wiki, and where a credential must not appear. */
import { afterEach, describe, expect, test } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createDb, type DB } from '../../db/client.ts'
import { createSqliteDatabaseAdapter } from '../../http/database-adapter.ts'
import { migrationAdapters } from '../adapters/index.ts'
import { createTestProcess, createTestWiki, run, valueOf, type TestProcess } from '../test-support.ts'
import { CLOUD, cloudSite, EMAIL, TOKEN, xmlExport } from './test-space.ts'

const TIMEOUT_MS = 30_000
const open: Array<{ db: DB; dir: string }> = []

const setup = async (fetcher = cloudSite().fetcher): Promise<TestProcess> => {
  const dir = mkdtempSync(join(tmpdir(), 'confluence-jobs-'))
  const db = createDb(':memory:')
  open.push({ db, dir })
  const wiki = await createTestWiki(createSqliteDatabaseAdapter(db), dir)
  return createTestProcess(wiki, { adapters: migrationAdapters, fetcher })
}

afterEach(() => {
  for (const { db, dir } of open.splice(0)) {
    db.$client.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

const contentOf = async ({ wiki }: TestProcess, path: string): Promise<string | null> => {
  const page = await wiki.services.pages.getByPath(path)
  return page.ok ? page.value.content : null
}

/** Everything that an administrator can see of a job, and what the server logged. */
const visibleOf = async ({ service, wiki }: TestProcess, id: string): Promise<string> => JSON.stringify([
  valueOf(await service.get(id)),
  valueOf(await service.items(id, {}, { limit: 200, offset: 0 })),
  valueOf(await service.log(id, -1, 1_000)),
  // The message and the stack of an error are not among the properties that JSON writes by itself.
  wiki.logs,
], (_key, value: unknown) => (value instanceof Error ? { ...value, message: value.message, stack: value.stack } : value))

const cloudJob = async (server: TestProcess): Promise<string> => {
  const { id } = valueOf(await server.service.create({
    adapter: 'confluence-cloud',
    options: { baseUrl: CLOUD, spaces: 'DOCS', email: EMAIL },
    secrets: { token: TOKEN },
  }, server.wiki.admin))
  return id
}

describe('a job from a Confluence source', () => {
  test('brings pages with their links and files, and holds back what is restricted', async () => {
    const server = await setup()
    const id = await cloudJob(server)
    expect(await run(server, id, 'check')).toMatchObject({ status: 'waiting', inventory: { pages: 7, assets: 1, unsupported: 0 } })
    await run(server, id, 'prepare')
    const done = await run(server, id, 'apply')
    expect(done).toMatchObject({ status: 'done', summary: { pages: { created: 5 }, assets: { created: 1 } } })
    expect(await contentOf(server, 'docs/board')).toContain('This was a whiteboard in Confluence.')

    expect(await contentOf(server, 'docs')).toBe('Welcome. See [Guide](/docs/guide).')
    expect(await contentOf(server, 'docs/guide')).toMatch(/^Back \[Home\]\(\/docs\), ask @Aoi\.\n\n!\[diagram\.png\]\(\/[^)]+\)$/)
    expect(await contentOf(server, 'docs/folder/boxed')).toBe('In a folder.')
    expect(await contentOf(server, 'docs/blog/2026/12/01/launch')).toBe('We launched.')
    expect(await contentOf(server, 'docs/secret')).toBeNull()
    expect(await contentOf(server, 'docs/secret/inside')).toBeNull()

    const visible = await visibleOf(server, id)
    for (const secret of [TOKEN, encodeURIComponent(TOKEN), Buffer.from(TOKEN).toString('base64'), Buffer.from(`${EMAIL}:${TOKEN}`).toString('base64'), 'media-secret']) {
      expect(visible).not.toContain(secret)
    }
  }, TIMEOUT_MS)

  test('a source that refuses the credential fails the job without repeating it', async () => {
    const server = await setup(async () => new Response(`bad token ${TOKEN}`, { status: 401 }))
    const id = await cloudJob(server)
    const failed = await run(server, id, 'check')
    expect(failed).toMatchObject({ status: 'failed', reason: 'source-unauthorized' })
    const visible = await visibleOf(server, id)
    expect(visible).toContain('source-unauthorized')
    expect(visible).not.toContain(TOKEN)
  }, TIMEOUT_MS)

  test('an XML export is uploaded, planned and applied, and a second run changes nothing', async () => {
    const server = await setup()
    const archive = xmlExport()
    const importOnce = async (continues?: string) => {
      const { id } = valueOf(await server.service.create({ adapter: 'confluence-xml', continues }, server.wiki.admin))
      valueOf(await server.service.upload(id, 0, archive))
      await run(server, id, 'check')
      await run(server, id, 'prepare')
      return await run(server, id, 'apply')
    }
    expect(await importOnce()).toMatchObject({ status: 'done', summary: { pages: { created: 4 }, assets: { created: 1 } } })
    expect(await contentOf(server, 'docs/guide')).toContain('[Home](/docs)')
    const [first] = await server.service.imported()
    expect(await importOnce(first!.id)).toMatchObject({ status: 'done', summary: { pages: { created: 0, updated: 0 }, assets: { created: 0 } } })
  }, TIMEOUT_MS)
})
