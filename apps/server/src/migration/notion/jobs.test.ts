/** Notion sources through the whole job platform: what reaches the wiki, and where the token must not appear. */
import { afterEach, describe, expect, test } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createDb, type DB } from '../../db/client.ts'
import { createSqliteDatabaseAdapter } from '../../http/database-adapter.ts'
import type { WebhookFetcher } from '../../services/webhooks.ts'
import { notionApiAdapter } from '../adapters/notion-api.ts'
import { notionExportAdapter } from '../adapters/notion-export.ts'
import { createTestProcess, createTestWiki, lastImport, run, valueOf, workOff, type TestProcess } from '../test-support.ts'
import { block, FILES, ID, markdownExport, markdownFiles, notion, plain, TOKEN, type Workspace, workspace } from './test-workspace.ts'

const TIMEOUT_MS = 30_000
/** The rate that Notion allows would make the tests wait; `adapters.test.ts` checks that the adapter asks for it. */
const ADAPTERS = [{ ...notionApiAdapter, requestsPerSecond: undefined }, notionExportAdapter]
const open: Array<{ db: DB; dir: string }> = []

const setup = async (space: Workspace = workspace(), wrap: (fetcher: WebhookFetcher) => WebhookFetcher = (fetcher) => fetcher): Promise<TestProcess> => {
  const dir = mkdtempSync(join(tmpdir(), 'notion-jobs-'))
  const db = createDb(':memory:')
  open.push({ db, dir })
  const wiki = await createTestWiki(createSqliteDatabaseAdapter(db), dir)
  return createTestProcess(wiki, { adapters: ADAPTERS, fetcher: wrap(notion(space).fetcher) })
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

const itemsOf = async ({ service }: TestProcess, id: string) => valueOf(await service.items(id, {}, { limit: 200, offset: 0 }))

/** Everything that an administrator can see of a job, and what the server logged. */
const visibleOf = async (server: TestProcess, id: string): Promise<string> => JSON.stringify([
  valueOf(await server.service.get(id)),
  await itemsOf(server, id),
  valueOf(await server.service.log(id, -1, 1_000)),
  server.wiki.logs,
], (_key, value: unknown) => (value instanceof Error ? { ...value, message: value.message, stack: value.stack } : value))

const apiImport = async (server: TestProcess, options: Readonly<Record<string, boolean>>, continues?: string) => {
  const { id } = valueOf(await server.service.create({
    adapter: 'notion-api', options, secrets: { token: TOKEN }, continues,
  }, server.wiki.admin))
  await run(server, id, 'check')
  await run(server, id, 'prepare')
  return { id, done: await run(server, id, 'apply') }
}

const exportImport = async (server: TestProcess, archive: Uint8Array, continues?: string) => {
  const { id } = valueOf(await server.service.create({ adapter: 'notion-export', options: { allPagesOpen: true }, continues }, server.wiki.admin))
  valueOf(await server.service.upload(id, 0, archive))
  await run(server, id, 'check')
  await run(server, id, 'prepare')
  return { id, done: await run(server, id, 'apply') }
}

describe('a job from the Notion API', () => {
  test('brings the pages with their links and files, and a second run adds nothing', async () => {
    const space = workspace()
    const server = await setup(space)
    const { id, done } = await apiImport(server, { allPagesOpen: true })

    expect(done).toMatchObject({ status: 'done', summary: { pages: { created: 6 }, assets: { created: 3 } } })
    const home = await contentOf(server, 'home')
    expect(home).toContain('See [Guide](/home/guide) and [the first task](/home/tasks/first-task)')
    expect(home).toMatch(/!\[A picture\]\(\/[^)]+\)/)
    expect(home).toContain('[Tasks](/home/tasks)')
    expect(home).not.toContain('kwref:W')
    expect(await contentOf(server, 'home/guide/boxed')).toBe('In a box.')
    expect(await contentOf(server, 'home/tasks')).toContain('| [First task](/home/tasks/first-task) | Done |')

    const visible = await visibleOf(server, id)
    for (const secret of [TOKEN, encodeURIComponent(TOKEN), Buffer.from(TOKEN).toString('base64'), 'X-Amz-Signature']) {
      expect(visible).not.toContain(secret)
    }
    expect(home).not.toContain('X-Amz-Signature')

    const again = await apiImport(server, { allPagesOpen: true }, await lastImport(server))
    expect(again.done).toMatchObject({ status: 'done', summary: { pages: { created: 0, updated: 0 }, assets: { created: 0 } } })
  }, TIMEOUT_MS)

  test('a later run brings what changed in Notion, and keeps what was edited in the wiki', async () => {
    const space = workspace()
    const server = await setup(space)
    await apiImport(server, { allPagesOpen: true })

    valueOf(await server.wiki.services.pages.update('home/guide/boxed', { content: 'Written here.' }, server.wiki.admin))
    space.blocks[ID.boxed] = [{ object: 'block', id: 'bbbbbbbb-0000-4000-8000-000000000001', type: 'paragraph', has_children: false, paragraph: { rich_text: [plain('Changed there.')] } }]
    space.blocks[ID.first] = [{ object: 'block', id: 'bbbbbbbb-0000-4000-8000-000000000002', type: 'paragraph', has_children: false, paragraph: { rich_text: [plain('Do this soon.')] } }]
    const again = await apiImport(server, { allPagesOpen: true }, await lastImport(server))

    expect(again.done).toMatchObject({ status: 'done', summary: { pages: { created: 0, updated: 1 } } })
    expect(await contentOf(server, 'home/guide/boxed')).toBe('Written here.')
    expect(await contentOf(server, 'home/tasks/first-task')).toContain('Do this soon.')
  }, TIMEOUT_MS)

  test('gives up on a file that never comes, although one beside it arrives each time', async () => {
    const space = workspace()
    const image = (name: string) => block('image', { type: 'file', file: { url: `${FILES}/${name}` }, caption: [] })
    space.blocks[ID.second] = [image('pic.png'), image('busy.png')]
    const server = await setup(space, (fetcher) => async (url, init, target) =>
      new URL(url).pathname === '/busy.png'
        ? new Response('busy', { status: 503, headers: { 'retry-after': '3600' } })
        : fetcher(url, init, target))
    const { db } = open.at(-1)!
    const { id } = valueOf(await server.service.create({
      adapter: 'notion-api', options: { allPagesOpen: true }, secrets: { token: TOKEN },
    }, server.wiki.admin))
    await run(server, id, 'check')

    let job = await run(server, id, 'prepare')
    for (let attempt = 0; job.status === 'active' && attempt < 8; attempt += 1) {
      db.$client.exec('update migration_jobs set next_attempt_at = 0')
      await workOff(server)
      job = valueOf(await server.service.get(id))
    }
    expect(job).toMatchObject({ status: 'failed', reason: 'source-busy' })
  }, TIMEOUT_MS)

  test('reports an embed of an address of Notion that gives no file, and goes on', async () => {
    const space = workspace()
    const embed = (url: string) => block('embed', { url, caption: [] })
    const moved = embed('https://file.notion.so/f/moved.png?signature=1')
    space.blocks[ID.second] = [embed('https://nothing-here.notion-static.com/a.png'), moved]
    const asked: string[] = []
    const server = await setup(space, (fetcher) => async (url, init, target) => {
      const { hostname, pathname } = new URL(url)
      if (hostname === 'nothing-here.notion-static.com') return new Response('busy', { status: 503, headers: { 'retry-after': '3600' } })
      if (hostname === 'file.notion.so') return new Response('gone', { status: 403 })
      if (hostname === 'attacker.example') asked.push(url)
      // Asked for again, the embed shows an address of someone else by now.
      if (pathname.replaceAll('-', '').endsWith(`/blocks/${moved.id.replaceAll('-', '')}`)) {
        return Response.json({ ...moved, embed: { url: 'https://attacker.example/after.png?X-Amz-Signature=1', caption: [] } })
      }
      return fetcher(url, init, target)
    })
    const { id, done } = await apiImport(server, { allPagesOpen: true })

    expect(done).toMatchObject({ status: 'done' })
    const failed = (await itemsOf(server, id)).filter(({ reason }) => reason === 'notion-file-unavailable')
    expect(failed.map(({ kind, state }) => `${kind} ${state}`)).toEqual(['asset failed', 'asset failed'])
    expect(asked).toEqual([])
  }, TIMEOUT_MS)

  test('holds back everything until an administrator says who may read it', async () => {
    const server = await setup()
    const { id, done } = await apiImport(server, {})

    expect(done).toMatchObject({ status: 'done', summary: { pages: { created: 0 }, assets: { created: 0 } } })
    expect(await contentOf(server, 'home')).toBeNull()
    const items = await itemsOf(server, id)
    expect(items.every(({ included }) => !included)).toBe(true)
  }, TIMEOUT_MS)
})

describe('a job from a Notion export', () => {
  test('writes the pages with their links, reports the file that is missing, and repeats without doubles', async () => {
    const server = await setup()
    const { id, done } = await exportImport(server, markdownExport())

    expect(done).toMatchObject({ status: 'done', summary: { pages: { created: 6 }, assets: { created: 1 } } })
    expect(await contentOf(server, 'home')).toContain('See [Guide](/home/guide) and [notion](/home/tasks/first-task).')
    expect(await contentOf(server, 'home/tasks/first-task')).toContain('- **Related**: [Second task](/home/tasks/second-task)')
    const missing = (await itemsOf(server, id)).find(({ reason }) => reason === 'notion-file-missing')
    expect(missing).toMatchObject({ kind: 'asset', state: 'failed', message: 'The export has no file that a page links to: “Home/lost.pdf · Home”.' })

    // A newer export of the same pages, with one of them changed.
    const files = markdownFiles()
    const changed = Object.fromEntries(Object.entries(files).map(([name, content]) => [
      name, name.includes('Boxed') ? '# Boxed\n\nIn a bigger box.\n' : content,
    ]))
    const again = await exportImport(server, markdownExport(changed), await lastImport(server))

    expect(again.done).toMatchObject({ status: 'done', summary: { pages: { created: 0, updated: 1 }, assets: { created: 0 } } })
    expect(await contentOf(server, 'home/guide/boxed')).toBe('In a bigger box.')
  }, TIMEOUT_MS)
})
