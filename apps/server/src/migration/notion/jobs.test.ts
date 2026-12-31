/** Notion sources through the whole job platform: what reaches the wiki, and where the token must not appear. */
import { afterEach, describe, expect, test } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { extractSyncedContent, type BaseProperty, type Json, type Principal } from '@kawaii-wiki/core'
import { createDb, type DB } from '../../db/client.ts'
import { createSqliteDatabaseAdapter } from '../../http/database-adapter.ts'
import { restrictionRecord } from '../../repositories/page-restrictions.ts'
import type { WebhookFetcher } from '../../services/webhooks.ts'
import { notionApiAdapter } from '../adapters/notion-api.ts'
import { notionExportAdapter } from '../adapters/notion-export.ts'
import type { MigrationChecks } from '../checks.ts'
import { createTestProcess, createTestWiki, lastImport, run, valueOf, workOff, type ProcessOptions, type TestProcess } from '../test-support.ts'
import { block, FILES, hex, ID, markdownExport, markdownFiles, notion, plain, TOKEN, type Workspace, workspace } from './test-workspace.ts'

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

describe('a database of an export that reads a column as another kind the next time', () => {
  const rowFile = (index: number): string => `row ${index} ${String(index).padStart(32, 'b')}`
  const database = `Work ${hex(ID.tasks)}`
  const linkTo = (index: number, from: string): string => `row ${index} (${from}${encodeURIComponent(`${rowFile(index)}.md`)})`
  /** Six rows, each with a state and the row that comes after it. `changed` is written over the first. */
  const archive = (changed: { state?: string; next?: string } = {}): Uint8Array => {
    const rows = [1, 2, 3, 4, 5, 6].map((index) => ({
      name: `row ${index}`,
      state: (index === 1 && changed.state) || (index % 2 ? 'Open' : 'Done'),
      next: (index === 1 && changed.next) || linkTo((index % 6) + 1, `${encodeURIComponent(database)}/`),
      own: (index === 1 && changed.next) || linkTo((index % 6) + 1, ''),
    }))
    return markdownExport({
      [`${database}.csv`]: ['Name,State,Next', ...rows.map(({ name, state, next }) => `${name},"${state}",${next}`), ''].join('\r\n'),
      ...Object.fromEntries(rows.map(({ name, state, own }, index) => [
        `${database}/${rowFile(index + 1)}.md`, `# ${name}\n\nState: ${state}\nNext: ${own}\n`,
      ])),
    })
  }

  test('leaves the cells that it cannot say in the kind that they have here', async () => {
    const server = await setup()
    await exportImport(server, archive())
    const { admin } = server.wiki
    const first = await baseIn(server, admin)
    expect(first.base.properties.map(({ name, type }) => [name, type])).toEqual([['State', 'select'], ['Next', 'relation']])
    expect(first.rows[0]!.values).toEqual({ State: 'Open', Next: ['row 2'] })
    expect(first.rows).toHaveLength(6)

    // A comma makes the states text, and a note in place of a link makes the links text.
    const again = await exportImport(server, archive({ state: 'Open, later', next: 'ask first' }), await lastImport(server))
    expect(again.done).toMatchObject({ status: 'done' })
    const second = await baseIn(server, admin)
    expect(second.base.properties.map(({ name, type }) => [name, type])).toEqual([['State', 'select'], ['Next', 'relation']])
    expect(second.rows.map(({ values }) => values)).toEqual(first.rows.map(({ values }) => values))
  }, TIMEOUT_MS)

  /** An import whose first row was then edited here, and which was rolled back: the table and two rows stay. */
  const rolledBack = async (): Promise<{ server: TestProcess; first: Awaited<ReturnType<typeof baseIn>>; source: string }> => {
    const server = await setup()
    const { id } = await exportImport(server, archive())
    const { admin } = server.wiki
    const first = await baseIn(server, admin)
    expect((await itemsOf(server, id)).find(({ kind }) => kind === 'base')!.issues)
      .toContainEqual({ severity: 'info', code: 'base-rows-held', message: 'The Base held 6 rows.' })
    const state = propertyOf(first.base, 'State')
    const done = state.config.options!.find(({ name }) => name === 'Done')!
    valueOf(await server.wiki.services.bases.updateRow(admin, first.base.id, first.rows[0]!.id, { values: { [state.id]: done.id } }))
    const source = await lastImport(server)
    expect(await run(server, id, 'rollBack')).toMatchObject({ status: 'done', summary: { bases: { kept: 1 } } })
    return { server, first, source }
  }

  test('sets the links again that its rollback took from a row that stayed', async () => {
    const { server, first, source } = await rolledBack()
    expect((await baseIn(server, server.wiki.admin)).rows.map(({ values }) => values.Next)).toEqual([['row 2'], undefined])

    await exportImport(server, archive(), source)

    const again = await baseIn(server, server.wiki.admin)
    expect(again.base.id).toBe(first.base.id)
    expect(again.rows.map(({ values }) => values.Next)).toEqual(first.rows.map(({ values }) => values.Next))
    expect(again.rows.map(({ values }) => values.State)).toEqual(['Done', 'Done', 'Open', 'Done', 'Open', 'Done'])
  }, TIMEOUT_MS)

  test('makes no second table on a page that holds one of this database from another import', async () => {
    const { server, first } = await rolledBack()
    const { admin } = server.wiki
    const kept = await baseIn(server, admin)

    const { id } = valueOf(await server.service.create({ adapter: 'notion-export', options: { allPagesOpen: true }, target: { conflicts: 'replace' } }, admin))
    valueOf(await server.service.upload(id, 0, archive()))
    await run(server, id, 'check')
    await run(server, id, 'prepare')
    const planned = (await itemsOf(server, id)).find(({ kind }) => kind === 'base')
    expect(planned).toMatchObject({ action: 'none', reason: 'base-already-here' })
    expect(await run(server, id, 'apply')).toMatchObject({ status: 'done', summary: { bases: { created: 0, leftOut: 1 } } })

    const after = await baseIn(server, admin)
    expect([after.base.id, after.rows.map(({ values }) => values)]).toEqual([first.base.id, kept.rows.map(({ values }) => values)])
  }, TIMEOUT_MS)
})

describe('the options that an export names', () => {
  /** Nine rows, three of each state but for the first, which alone says `Secret`. */
  const archive = (): Uint8Array => {
    const rows = [1, 2, 3, 4, 5, 6, 7, 8, 9].map((index) => ({ name: `row ${index}`, state: index === 1 ? 'Secret' : index % 2 ? 'Open' : 'Done' }))
    const database = `Work ${hex(ID.tasks)}`
    return markdownExport({
      [`${database}.csv`]: ['Name,State', ...rows.map(({ name, state }) => `${name},${state}`), ''].join('\r\n'),
      ...Object.fromEntries(rows.map(({ name, state }, index) => [
        `${database}/${name} ${String(index).padStart(32, 'd')}.md`, `# ${name}\n\nState: ${state}\n`,
      ])),
    })
  }
  const statesOf = async (server: TestProcess) => {
    const { base } = await baseIn(server, server.wiki.admin)
    return propertyOf(base, 'State').config.options!.map(({ name, color }) => [name, color])
  }

  test('come with the rows that have them, so that a row left out names none', async () => {
    const server = await setup()
    const { admin } = server.wiki
    const { id } = valueOf(await server.service.create({ adapter: 'notion-export', options: { allPagesOpen: true } }, admin))
    valueOf(await server.service.upload(id, 0, archive()))
    await run(server, id, 'check')
    await run(server, id, 'prepare')
    const left = (await itemsOf(server, id)).find(({ title }) => title === 'row 1')!
    valueOf(await server.service.decide(id, left.id, { included: false }, admin))
    await run(server, id, 'apply')
    expect(await statesOf(server)).toEqual([['Done', 'gray'], ['Open', 'gray']])

    // The row is taken the next time, and brings its option.
    const later = await exportImport(server, archive(), await lastImport(server))
    expect(await statesOf(server)).toEqual([['Done', 'gray'], ['Open', 'gray'], ['Secret', 'gray']])

    // Nobody changed anything here, so the two rollbacks leave nothing.
    await run(server, later.id, 'rollBack')
    await run(server, id, 'rollBack')
    expect(valueOf(await server.wiki.services.bases.list(admin))).toEqual([])
  }, TIMEOUT_MS)

  test('that come with a row written at a second attempt do not count as a change made here', async () => {
    const space = workspace()
    const server = await setup(space)
    const { admin } = server.wiki
    const { id } = valueOf(await server.service.create({ adapter: 'notion-export', options: { allPagesOpen: true } }, admin))
    valueOf(await server.service.upload(id, 0, archive()))
    await run(server, id, 'check')
    await run(server, id, 'prepare')
    valueOf(await server.service.apply(id, true, admin))
    // The page of the one row that says `Secret` is not stored at the first attempt.
    let failed = false
    const wrap = <T extends object>(part: T, name: string): T => (name !== 'target' ? part : new Proxy(part, {
      get(object, key) {
        const value = Reflect.get(object, key) as unknown
        if (key !== 'createPage') return value
        return (...args: unknown[]) => {
          if (failed || (args[1] as { title: string }).title !== 'row 1') return (value as (...all: unknown[]) => unknown).apply(object, args)
          failed = true
          return Promise.resolve({ ok: false, error: { kind: 'internal', message: 'The disk is full for a moment' } })
        }
      },
    }))
    await workOff(createTestProcess(server.wiki, { adapters: ADAPTERS, fetcher: notion(space).fetcher, wrap }))
    expect((await statesOf(server)).map(([name]) => name)).toEqual(['Done', 'Open'])
    await run(server, id, 'resume')
    expect((await statesOf(server)).map(([name]) => name)).toEqual(['Done', 'Open', 'Secret'])

    expect(await run(server, id, 'rollBack')).toMatchObject({ status: 'done', summary: { bases: { withdrawn: 1, kept: 0 } } })
    expect(valueOf(await server.wiki.services.bases.list(admin))).toEqual([])
  }, TIMEOUT_MS)
})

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
    expect(await contentOf(server, 'home/tasks')).toBe('What is left to do.')

    const visible = await visibleOf(server, id)
    for (const secret of [TOKEN, encodeURIComponent(TOKEN), Buffer.from(TOKEN).toString('base64'), 'X-Amz-Signature']) {
      expect(visible).not.toContain(secret)
    }
    expect(home).not.toContain('X-Amz-Signature')

    const again = await apiImport(server, { allPagesOpen: true }, await lastImport(server))
    expect(again.done).toMatchObject({ status: 'done', summary: { pages: { created: 0, updated: 0 }, assets: { created: 0 } } })
  }, TIMEOUT_MS)

  test('shows synced content from the page of the original, to those who may read that page', async () => {
    const server = await setup()
    await apiImport(server, { allPagesOpen: true })
    const page = async (path: string) => valueOf(await server.wiki.services.pages.getByPath(path))
    const shown = async () => {
      const { uses } = extractSyncedContent((await page('home/guide')).content)
      return await server.wiki.services.syncedBlocks.resolve(server.wiki.admin, uses)
    }
    const home = await page('home')
    expect(extractSyncedContent(home.content).blocks).toHaveLength(1)
    expect(await contentOf(server, 'home/guide')).not.toContain('Shared words')
    expect(await shown()).toMatchObject([{ state: 'shown', page: home.id }])
    expect((await shown())[0]).toHaveProperty('markdown', 'Shared words')

    valueOf(await server.wiki.services.pages.update('home', { content: home.content.replace('Shared words', 'Changed once') }, server.wiki.admin))
    expect((await shown())[0]).toHaveProperty('markdown', 'Changed once')
  }, TIMEOUT_MS)

  test('brings no synced content of an original that is left out, and a link stands there', async () => {
    const server = await setup()
    const { id } = valueOf(await server.service.create({ adapter: 'notion-api', options: { allPagesOpen: true }, secrets: { token: TOKEN } }, server.wiki.admin))
    await run(server, id, 'check')
    await run(server, id, 'prepare')
    const home = (await itemsOf(server, id)).find(({ title }) => title === 'Home')!
    valueOf(await server.service.decide(id, home.id, { included: false }, server.wiki.admin))
    await run(server, id, 'apply')

    const guide = await contentOf(server, 'home/guide')
    expect(guide).toContain('Synced content of [another page](')
    expect(guide).not.toContain('Shared words')
    expect(guide).not.toContain('```synced')
    expect((await itemsOf(server, id)).find(({ title }) => title === 'Guide')!.issues.map(({ code }) => code)).toContain('synced-linked')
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
    expect(items.filter(({ kind }) => kind !== 'base').every(({ included }) => !included)).toBe(true)
    expect(await server.wiki.services.bases.list(server.wiki.admin)).toMatchObject({ ok: true, value: [] })
  }, TIMEOUT_MS)
})

class Killed extends Error {}

/**
 * Ends the process right after one of its writes to a Base: the write happened, and nothing that the
 * process does after it has an effect.
 */
const killedAt = (call: number): { wrap: NonNullable<ProcessOptions['wrap']>; isDead: () => boolean } => {
  let writes = 0
  let isDead = false
  const reads = new Set(['schema', 'rows', 'basesOf', 'takes', 'rowCount', 'relationsInto'])
  const guard = <T extends object>(part: T, isBase: boolean): T => new Proxy(part, {
    get(object, name) {
      const value: unknown = Reflect.get(object, name)
      if (name === 'bases') return guard(value as object, true)
      if (typeof value !== 'function') return value
      return (...args: unknown[]) => {
        if (isDead) throw new Killed()
        const result: unknown = value.apply(object, args)
        if (!isBase || reads.has(String(name)) || (writes += 1) !== call) return result
        return (result as Promise<unknown>).then(() => {
          isDead = true
          throw new Killed()
        })
      }
    },
  })
  return { wrap: <T extends object>(part: T): T => guard(part, false), isDead: () => isDead }
}

/** The one Base, with the values of its rows by the names of the properties, and what they name by title. */
const baseIn = async ({ wiki }: TestProcess, principal: Principal | null) => {
  const [summary, ...others] = valueOf(await wiki.services.bases.list(principal))
  expect(others).toEqual([])
  const base = valueOf(await wiki.services.bases.get(principal, summary!.id))
  const answer = valueOf(await wiki.services.bases.query(principal, base.id, {}))
  const options = new Map(base.properties.flatMap((property) => (property.config.options ?? []).map(({ id, name }) => [id, name] as const)))
  const shown = (value: unknown): unknown => (Array.isArray(value)
    ? value.map((part) => answer.references.pages[String(part)]?.title ?? part)
    : typeof value === 'string' ? options.get(value) ?? value : value)
  return {
    base,
    rows: answer.rows.map((row) => ({
      id: row.id, title: row.title, path: row.path,
      values: Object.fromEntries(base.properties.map(({ id, name }) => [name, shown(row.values[id])])) as Record<string, unknown>,
    })),
  }
}

const propertyOf = (base: { readonly properties: readonly BaseProperty[] }, name: string): BaseProperty =>
  base.properties.find((property) => property.name === name)!

describe('a database that becomes a Base', () => {
  test('arrives with its properties, rows, relations and views, and a second run adds nothing', async () => {
    const server = await setup()
    const { id, done } = await apiImport(server, { allPagesOpen: true })
    const { admin } = server.wiki

    expect(done).toMatchObject({ status: 'done', summary: { bases: { total: 1, created: 1 } } })
    const { base, rows } = await baseIn(server, admin)
    expect(base.name).toBe('Tasks')
    expect(base.properties.map(({ name, type }) => [name, type])).toEqual([
      ['Status', 'status'], ['Due', 'date'], ['Related', 'relation'], ['Score', 'formula'], ['Owner', 'person'],
    ])
    expect(rows.map(({ title, values }) => [title, values.Status, values.Due, values.Related, values.Score])).toEqual([
      ['First task', 'Done', { start: '2026-03-04' }, ['Second task'], 42],
      ['Second task', 'Open', { start: '2026-03-04' }, undefined, 42],
    ])
    expect(base.views.map(({ name, type }) => [name, type])).toEqual([['Open tasks', 'table'], ['By status', 'board'], ['Last year', 'list']])
    const openTasks = valueOf(await server.wiki.services.bases.query(admin, base.id, { view: base.views[0]!.id }))
    expect(openTasks.rows.map(({ title }) => title)).toEqual(['Second task'])

    // The relation to a page that is no row of the database is reported, by its id alone.
    const items = await itemsOf(server, id)
    const first = items.find(({ externalId }) => externalId === `notion:${hex(ID.first)}`)!
    expect(first.issues.map(({ code }) => code)).toContain('relation-unresolved')
    expect(items.find(({ kind }) => kind === 'base')).toMatchObject({ state: 'applied', result: 'created', path: 'home/tasks' })
    expect((await visibleOf(server, id))).not.toContain(TOKEN)

    // The report says what each property and view became, to check the import against the source.
    let report = ''
    for await (const part of valueOf(await server.service.report(id, 'json', 'en')).parts) report += part
    const { database } = (JSON.parse(report) as { items: Array<{ kind: string; database?: any }> }).items.find(({ kind }) => kind === 'base')!
    expect(database).toMatchObject({ sourceRows: 2, rows: 2, opaque: [{ kind: 'view', name: 'Intake', type: 'form' }] })
    expect(database.properties.map(({ sourceKey, targetId }: any) => [sourceKey, targetId])).toEqual(
      ['id:st', 'id:du', 'id:re', 'id:sc', 'id:ow'].map((key, index) => [key, base.properties[index]!.id]),
    )

    const again = await apiImport(server, { allPagesOpen: true }, await lastImport(server))
    expect(again.done).toMatchObject({ status: 'done', summary: { bases: { created: 0, updated: 0 }, pages: { created: 0 } } })
    const after = await baseIn(server, admin)
    expect(after.base).toEqual(base)
    expect(after.rows).toEqual(rows)
  }, TIMEOUT_MS)

  test('keeps what was changed or removed here when it is imported again', async () => {
    const space = workspace()
    const server = await setup(space)
    await apiImport(server, { allPagesOpen: true })
    const { admin } = server.wiki
    const before = await baseIn(server, admin)
    const [first, second] = before.rows
    const due = propertyOf(before.base, 'Due')

    valueOf(await server.wiki.services.bases.updateRow(admin, before.base.id, first!.id, { values: { [due.id]: { start: '2026-05-05' } } }))
    valueOf(await server.wiki.services.bases.releaseRow(admin, before.base.id, second!.id))
    const properties = (page: string) => space.pages.find((item) => item.id === page)!.properties as Record<string, any>
    properties(ID.first).Due.date = { start: '2026-06-06', end: null }
    properties(ID.first).Status.status = { id: 's-open', name: 'Open', color: 'blue' }

    const again = await apiImport(server, { allPagesOpen: true }, await lastImport(server))

    expect(again.done.status).toBe('done')
    const after = await baseIn(server, admin)
    expect(after.rows.map(({ title, values }) => [title, values.Status, values.Due])).toEqual([['First task', 'Open', { start: '2026-05-05' }]])
    const codes = (await itemsOf(server, again.id)).flatMap(({ issues }) => issues.map(({ code }) => code))
    expect(codes).toEqual(expect.arrayContaining(['cell-changed-here', 'row-removed-here']))

    // Taking the second run back puts back what it changed, and leaves what was changed here.
    expect((await run(server, again.id, 'rollBack')).status).toBe('done')
    expect((await baseIn(server, admin)).rows.map(({ title, values }) => [title, values.Status, values.Due, values.Related]))
      .toEqual([['First task', 'Done', { start: '2026-05-05' }, undefined]])
  }, TIMEOUT_MS)

  test('says before applying that the source\u2019s version writes over cells changed here, and what a rollback keeps', async () => {
    const space = workspace()
    const server = await setup(space)
    const first = await apiImport(server, { allPagesOpen: true })
    const { admin } = server.wiki
    const before = await baseIn(server, admin)
    const [row] = before.rows
    const due = propertyOf(before.base, 'Due')
    valueOf(await server.wiki.services.bases.updateRow(admin, before.base.id, row!.id, { values: { [due.id]: { start: '2026-05-05' } } }))

    // The source did not change the row, and replacing still writes its values.
    const { id } = valueOf(await server.service.create({
      adapter: 'notion-api', options: { allPagesOpen: true }, secrets: { token: TOKEN }, continues: await lastImport(server),
      target: { conflicts: 'replace' },
    }, admin))
    await run(server, id, 'check')
    await run(server, id, 'prepare')
    let report = ''
    for await (const part of valueOf(await server.service.report(id, 'json', 'en', { section: 'checks' })).parts) report += part
    const { checks } = JSON.parse(report) as { checks: MigrationChecks }
    const overwritten = checks.findings.find(({ code }) => code === 'overwrites-changed')
    expect(overwritten?.count).toBe(1)
    const itemId = overwritten!.examples[0]!.itemId!
    expect(valueOf(await server.service.compare(id, itemId)).cells).toEqual(['Due'])

    // Rows that an import added and somebody changed keep their page and their database.
    const forecast = valueOf(await server.service.forecastRollBack(first.id))
    const back = await run(server, first.id, 'rollBack')
    const kept = (await itemsOf(server, first.id)).filter(({ state }) => state === 'kept')
    expect(forecast.kept.reduce((sum, { count }) => sum + count, 0)).toBe(kept.filter(({ kind }) => kind === 'page').length)
    expect(forecast.databases).toEqual({ removed: 0, kept: 1 })
    expect(kept.filter(({ kind }) => kind === 'base')).toHaveLength(1)
    expect(forecast.pages.removed).toBe(back.summary!.pages.withdrawn)
  }, TIMEOUT_MS)

  test('forecasts a rollback of databases that nobody touched as taking everything', async () => {
    const server = await setup()
    const { id, done } = await apiImport(server, { allPagesOpen: true })
    const forecast = valueOf(await server.service.forecastRollBack(id))
    expect(forecast.kept).toEqual([])
    expect(forecast.databases).toEqual({ removed: 1, kept: 0 })
    expect(forecast.pages.removed).toBe(done.summary!.pages.created)
    expect((await run(server, id, 'rollBack')).summary).toMatchObject({ pages: { kept: 0 }, bases: { kept: 0 } })
  }, TIMEOUT_MS)

  test('brings rows without values when the database is left out, and their values when a later import takes it', async () => {
    const server = await setup()
    const { admin } = server.wiki
    const { id } = valueOf(await server.service.create({ adapter: 'notion-api', options: { allPagesOpen: true }, secrets: { token: TOKEN } }, admin))
    await run(server, id, 'check')
    await run(server, id, 'prepare')
    const base = (await itemsOf(server, id)).find(({ kind }) => kind === 'base')!
    valueOf(await server.service.decide(id, base.id, { included: false }, admin))

    expect(await run(server, id, 'apply')).toMatchObject({ status: 'done', summary: { pages: { created: 6 }, bases: { leftOut: 1 } } })
    expect(valueOf(await server.wiki.services.bases.list(admin))).toEqual([])
    const first = (await itemsOf(server, id)).find(({ externalId }) => externalId === `notion:${hex(ID.first)}`)!
    expect(first.issues.map(({ code }) => code)).toContain('row-base-missing')

    const again = await apiImport(server, { allPagesOpen: true }, await lastImport(server))
    expect(again.done).toMatchObject({ status: 'done', summary: { bases: { created: 1 }, pages: { created: 0 } } })
    expect((await baseIn(server, admin)).rows.map(({ title, values }) => [title, values.Status, values.Related])).toEqual([
      ['First task', 'Done', ['Second task']], ['Second task', 'Open', undefined],
    ])
  }, TIMEOUT_MS)

  test('goes on after a stop at any moment of writing the Base, without doing anything twice', async () => {
    const whole = async (server: TestProcess) => {
      const { base, rows } = await baseIn(server, server.wiki.admin)
      return {
        properties: base.properties.map(({ name, type }) => [name, type]),
        views: base.views.map(({ name }) => name),
        rows: rows.map(({ title, values }) => [title, values]),
      }
    }
    const clean = await setup()
    await apiImport(clean, { allPagesOpen: true })
    const expected = await whole(clean)

    let stops = 0
    for (let call = 1; ; call += 1) {
      const space = workspace()
      const server = await setup(space)
      const { db } = open.at(-1)!
      const { id } = valueOf(await server.service.create({
        adapter: 'notion-api', options: { allPagesOpen: true }, secrets: { token: TOKEN },
      }, server.wiki.admin))
      await run(server, id, 'check')
      await run(server, id, 'prepare')
      valueOf(await server.service.apply(id, true, server.wiki.admin))

      const { wrap, isDead } = killedAt(call)
      const mortal = createTestProcess(server.wiki, { adapters: ADAPTERS, fetcher: notion(space).fetcher, wrap })
      await workOff(mortal).catch((error: unknown) => { if (!(error instanceof Killed)) throw error })
      if (!isDead()) break
      stops += 1
      db.$client.exec("update migration_jobs set next_attempt_at = 0 where status = 'active'")
      await workOff(server)

      expect(valueOf(await server.service.get(id))).toMatchObject({ status: 'done' })
      expect({ call, ...await whole(server) }).toEqual({ call, ...expected })
    }
    expect(stops).toBeGreaterThan(10)
  }, 4 * TIMEOUT_MS)

  test('leaves out a row that was taken out here, also when the same job runs again', async () => {
    const space = workspace()
    const server = await setup(space)
    const { admin } = server.wiki
    const { id } = valueOf(await server.service.create({ adapter: 'notion-api', options: { allPagesOpen: true }, secrets: { token: TOKEN } }, admin))
    await run(server, id, 'check')
    await run(server, id, 'prepare')
    valueOf(await server.service.apply(id, true, admin))
    // One file is not stored at the first attempt, so that the job can be run again.
    let failed = false
    const wrap = <T extends object>(part: T, name: string): T => (name !== 'target' ? part : new Proxy(part, {
      get(object, key) {
        const value = Reflect.get(object, key) as unknown
        if (key !== 'createAsset' || failed) return value
        return async () => {
          failed = true
          return { ok: false, error: { kind: 'internal', message: 'The disk is full for a moment' } }
        }
      },
    }))
    await workOff(createTestProcess(server.wiki, { adapters: ADAPTERS, fetcher: notion(space).fetcher, wrap }))
    // The first task names a row that is not imported, so its links are looked at again.
    const before = await baseIn(server, admin)
    expect(before.rows.map(({ title }) => title)).toEqual(['First task', 'Second task'])
    valueOf(await server.wiki.services.bases.releaseRow(admin, before.base.id, before.rows[0]!.id))

    expect((await run(server, id, 'resume')).status).toBe('done')

    expect((await baseIn(server, admin)).rows.map(({ title }) => title)).toEqual(['Second task'])
    const codes = (await itemsOf(server, id)).flatMap(({ issues }) => issues.map(({ code }) => code))
    expect(codes).toContain('row-removed-here')
  }, TIMEOUT_MS)

  test('does not make a Base again that was deleted here before the job went on', async () => {
    const space = workspace()
    const server = await setup(space)
    const { db } = open.at(-1)!
    const { admin } = server.wiki
    const { id } = valueOf(await server.service.create({ adapter: 'notion-api', options: { allPagesOpen: true }, secrets: { token: TOKEN } }, admin))
    await run(server, id, 'check')
    await run(server, id, 'prepare')
    valueOf(await server.service.apply(id, true, admin))
    // Stops once the Base and its first properties are there.
    const { wrap } = killedAt(2)
    await workOff(createTestProcess(server.wiki, { adapters: ADAPTERS, fetcher: notion(space).fetcher, wrap }))
      .catch((error: unknown) => { if (!(error instanceof Killed)) throw error })
    const [made] = valueOf(await server.wiki.services.bases.list(admin))
    valueOf(await server.wiki.services.bases.remove(admin, made!.id))

    db.$client.exec("update migration_jobs set next_attempt_at = 0 where status = 'active'")
    await workOff(server)

    expect(valueOf(await server.service.get(id))).toMatchObject({ status: 'done' })
    expect(valueOf(await server.wiki.services.bases.list(admin))).toEqual([])
    expect((await itemsOf(server, id)).find(({ kind }) => kind === 'base')).toMatchObject({ state: 'skipped', reason: 'target-deleted' })
  }, TIMEOUT_MS)

  test('does not bring back, after a rollback, a row that had been taken out before it', async () => {
    const server = await setup()
    const { admin } = server.wiki
    const { id } = await apiImport(server, { allPagesOpen: true })
    const { base, rows } = await baseIn(server, admin)
    valueOf(await server.wiki.services.bases.releaseRow(admin, base.id, rows[1]!.id))
    // Written on since, so the rollback keeps the page.
    valueOf(await server.wiki.services.pages.update(rows[1]!.path, { content: 'Written here.' }, admin))
    const source = await lastImport(server)
    await run(server, id, 'rollBack')

    await apiImport(server, { allPagesOpen: true }, source)

    expect((await baseIn(server, admin)).rows.map(({ title }) => title)).toEqual(['First task'])
  }, TIMEOUT_MS)

  test('takes a row whose page a rollback kept into a new Base, when the whole Base had been deleted here', async () => {
    const server = await setup()
    const { admin } = server.wiki
    const { id } = await apiImport(server, { allPagesOpen: true })
    const { base, rows } = await baseIn(server, admin)
    valueOf(await server.wiki.services.pages.update(rows[0]!.path, { content: 'Written here.' }, admin))
    valueOf(await server.wiki.services.bases.remove(admin, base.id))
    const source = await lastImport(server)
    await run(server, id, 'rollBack')

    await apiImport(server, { allPagesOpen: true }, source)

    expect((await baseIn(server, admin)).rows.map(({ title }) => title)).toEqual(['First task', 'Second task'])
  }, TIMEOUT_MS)

  test('is taken back with its pages, but not where it was worked on since', async () => {
    const server = await setup()
    const { id } = await apiImport(server, { allPagesOpen: true })
    const rolled = await run(server, id, 'rollBack')

    expect(rolled).toMatchObject({ status: 'done', summary: { bases: { withdrawn: 1, kept: 0 }, pages: { withdrawn: 6 } } })
    expect(valueOf(await server.wiki.services.bases.list(server.wiki.admin))).toEqual([])
    expect(await contentOf(server, 'home/tasks')).toBeNull()

    const kept = await setup()
    const second = await apiImport(kept, { allPagesOpen: true })
    const { admin } = kept.wiki
    const before = await baseIn(kept, admin)
    valueOf(await kept.wiki.services.bases.addRow(admin, before.base.id, { title: 'Written here' }))

    expect(await run(kept, second.id, 'rollBack')).toMatchObject({ status: 'done', summary: { bases: { withdrawn: 0, kept: 1 } } })
    const after = await baseIn(kept, admin)
    expect(after.rows.map(({ title }) => title)).toContain('Written here')

    // The Base alone was changed here.
    const renamed = await setup()
    const third = await apiImport(renamed, { allPagesOpen: true })
    const made = await baseIn(renamed, renamed.wiki.admin)
    valueOf(await renamed.wiki.services.bases.update(renamed.wiki.admin, made.base.id, { name: 'Ours' }))
    await run(renamed, third.id, 'rollBack')
    expect((await itemsOf(renamed, third.id)).find(({ kind }) => kind === 'base')).toMatchObject({ state: 'kept', reason: 'changed-here' })
  }, TIMEOUT_MS)

  test('brings no row and no value of a page that is held back, and names no hidden page to others', async () => {
    const server = await setup()
    const { id } = valueOf(await server.service.create({ adapter: 'notion-api', options: {}, secrets: { token: TOKEN } }, server.wiki.admin))
    const { admin } = server.wiki
    await run(server, id, 'check')
    await run(server, id, 'prepare')
    // Everything on the way to the database and one of its two rows.
    const items = await itemsOf(server, id)
    for (const external of [ID.home, ID.tasks, ID.first]) {
      const item = items.find(({ externalId }) => externalId === `notion:${hex(external)}`)!
      valueOf(await server.service.decide(id, item.id, { included: true }, admin))
    }
    expect((await run(server, id, 'apply')).status).toBe('done')

    const { base, rows } = await baseIn(server, admin)
    expect(rows.map(({ title }) => title)).toEqual(['First task'])
    expect(rows[0]!.values.Related).toBeUndefined()
    // Computed from other pages, so not copied without the word of an administrator; the formula is made again here.
    expect(JSON.stringify(rows)).not.toContain('Second task')
    expect(base.properties.map(({ name }) => name)).toContain('Score')

    const space = workspace()
    Object.assign(space.sources[0]!.properties, {
      Linked: {
        id: 'ro', type: 'rollup',
        rollup: { relation_property_id: 're', relation_property_name: 'Related', rollup_property_id: 'title', rollup_property_name: 'Name', function: 'show_original' },
      },
    })
    const open = await setup(space)
    await apiImport(open, { allPagesOpen: true })
    // It is worked out here, not copied.
    expect((await baseIn(open, open.wiki.admin)).rows[0]!.values.Linked).toEqual(['Second task'])
    const reader = valueOf(await open.wiki.services.users.create({
      email: 'ren@example.com', name: 'ren', password: 'a long enough password', role: 'editor',
    }))
    const other = valueOf(await open.wiki.services.users.create({
      email: 'mia@example.com', name: 'mia', password: 'a long enough password', role: 'editor',
    }))
    await open.wiki.services.restrictions.place('home/tasks/second-task', [restrictionRecord(
      { path: 'home/tasks/second-task', scope: 'subtree', members: [{ subjectType: 'user', subjectId: reader.id, role: 'viewer' }] },
      open.wiki.admin.id, Date.now(),
    )])
    const seen = await baseIn(open, await open.wiki.services.authz.principalForUser(other))
    expect(seen.rows.map(({ title }) => title)).toEqual(['First task'])
    // Neither the relation nor the rollup through it names the row that this reader cannot see.
    expect([seen.rows[0]!.values.Related ?? [], seen.rows[0]!.values.Linked ?? []]).toEqual([[], []])
    expect(JSON.stringify(seen.rows)).not.toContain('Second task')
  }, TIMEOUT_MS)
})

describe('a database beside the checks and decisions of a newer import', () => {
  const checksOf = async ({ service }: TestProcess, id: string) => {
    let report = ''
    for await (const part of valueOf(await service.report(id, 'json', 'en', { section: 'checks' })).parts) report += part
    const { checks } = JSON.parse(report) as { checks: MigrationChecks }
    return {
      counts: Object.fromEntries(checks.expectations.map(({ of, expected, read, present, status }) => [of, `${expected} ${read} ${present} ${status}`])),
      findings: checks.findings.map(({ code }) => code),
      people: checks.expectations.find(({ of }) => of === 'people')!,
    }
  }
  /** A newer import that holds each conflict for a decision, up to its preview. */
  const reviewed = async (server: TestProcess, earlier: string): Promise<string> => {
    const { id } = valueOf(await server.service.create({
      adapter: 'notion-api', options: { allPagesOpen: true }, secrets: { token: TOKEN }, target: { conflicts: 'review' }, continues: earlier,
    }, server.wiki.admin))
    await run(server, id, 'check')
    await run(server, id, 'prepare')
    return id
  }
  const itemOf = async (server: TestProcess, id: string, external: string, kind = 'page') =>
    (await itemsOf(server, id)).find((item) => item.kind === kind && item.externalId.includes(hex(external)))!
  const propertiesOf = (space: Workspace, page: string) => space.pages.find((item) => item.id === page)!.properties as Record<string, any>
  const blockOf = (words: string) => [{
    object: 'block', id: 'bbbbbbbb-0000-4000-8000-000000000003', type: 'paragraph', has_children: false, paragraph: { rich_text: [plain(words)] },
  }]
  /** The values of the first row, by the names of the properties. */
  const firstRow = async (server: TestProcess) => (await baseIn(server, server.wiki.admin)).rows.find(({ title }) => title === 'First task')!
  /** Somebody in the wiki changes cells of the first row. */
  const edit = async (server: TestProcess, values: Readonly<Record<string, Json | null>>): Promise<void> => {
    const { admin } = server.wiki
    const { base } = await baseIn(server, admin)
    const byId = Object.fromEntries(Object.entries(values).map(([name, value]) => [propertyOf(base, name).id, value]))
    valueOf(await server.wiki.services.bases.updateRow(admin, base.id, (await firstRow(server)).id, { values: byId }))
  }

  test('counts databases apart from pages and files, and the people that only their cells name', async () => {
    const space = workspace()
    const owner = { object: 'user', id: 'dddddddd-0000-4000-8000-000000000001', type: 'person', name: 'Bo' }
    space.users[owner.id] = owner
    propertiesOf(space, ID.first).Owner.people = [owner]
    const server = await setup(space)
    const { id } = await apiImport(server, { allPagesOpen: true })

    const { counts, findings, people } = await checksOf(server, id)

    expect([counts.databases, counts.files, counts.pages]).toEqual(['1 1 1 matched', '3 3 3 matched', '6 6 6 matched'])
    // The one who writes the pages, and the one whom only a cell names.
    expect(people.expected).toBe(2)
    expect(findings).not.toContain('database-failed')
    valueOf(await server.wiki.services.bases.remove(server.wiki.admin, (await baseIn(server, server.wiki.admin)).base.id))
    const after = await checksOf(server, id)
    expect([after.counts.databases, after.findings.includes('deleted-after-import')]).toEqual(['1 1 0 short', true])
  }, TIMEOUT_MS)

  test('does not hold the release for an archived database, which nobody can decide', async () => {
    const server = await setup()
    const first = await apiImport(server, { allPagesOpen: true })
    const { admin } = server.wiki
    const { base } = await baseIn(server, admin)
    valueOf(await server.wiki.services.bases.update(admin, base.id, { lifecycle: 'archived' }))

    const id = await reviewed(server, await lastImport(server))

    expect(await itemOf(server, id, ID.source, 'base')).toMatchObject({ reason: 'changed-here', result: 'conflicts' })
    const { findings } = await checksOf(server, id)
    expect(findings).toContain('conflict')
    expect(findings).not.toContain('needs-review')
    expect(first.done.status).toBe('done')
  }, TIMEOUT_MS)

  test('says how many rows get other values where no page changes, before writing and afterwards', async () => {
    const space = workspace()
    const server = await setup(space)
    await apiImport(server, { allPagesOpen: true })
    propertiesOf(space, ID.first).Due.date = { start: '2026-06-06', end: null }

    const id = await reviewed(server, await lastImport(server))
    const changedRows = async () => {
      let report = ''
      for await (const part of valueOf(await server.service.report(id, 'json', 'en', { section: 'checks' })).parts) report += part
      const { checks } = JSON.parse(report) as { checks: MigrationChecks }
      // Counted, and the row named so that somebody can open it.
      return [...Object.values(checks.changedRows), ...Object.values(checks.changedRowPages).map((pages) => pages.length)]
    }
    expect((await itemOf(server, id, ID.first)).result).toBe('unchanged')
    expect(await changedRows()).toEqual([1, 1])
    expect((await run(server, id, 'apply')).status).toBe('done')
    expect(await changedRows()).toEqual([1, 1])
  }, TIMEOUT_MS)

  for (const resolution of ['source', 'target'] as const) {
    test(`brings the values of a row whose conflict was decided for the ${resolution}`, async () => {
      const space = workspace()
      const server = await setup(space)
      await apiImport(server, { allPagesOpen: true })
      const { admin } = server.wiki
      const before = await baseIn(server, admin)
      const due = propertyOf(before.base, 'Due')
      valueOf(await server.wiki.services.pages.update(before.rows[0]!.path, { content: 'Written here.' }, admin))
      valueOf(await server.wiki.services.bases.updateRow(admin, before.base.id, before.rows[0]!.id, { values: { [due.id]: { start: '2026-05-05' } } }))
      space.blocks[ID.first] = [{ object: 'block', id: 'bbbbbbbb-0000-4000-8000-000000000003', type: 'paragraph', has_children: false, paragraph: { rich_text: [plain('Changed there.')] } }]
      propertiesOf(space, ID.first).Due.date = { start: '2026-06-06', end: null }
      propertiesOf(space, ID.first).Status.status = { id: 's-open', name: 'Open', color: 'blue' }

      const id = await reviewed(server, await lastImport(server))
      const page = await itemOf(server, id, ID.first)
      expect(page).toMatchObject({ reason: 'changed-here' })
      expect((await checksOf(server, id)).findings).toContain('needs-review')
      valueOf(await server.service.decide(id, page.id, { resolution }, admin))
      expect((await run(server, id, 'apply')).status).toBe('done')

      const row = async () => (await baseIn(server, admin)).rows.map(({ title, values }) => [title, values.Status, values.Due])[0]
      const second = ['First task', 'Open', { start: resolution === 'source' ? '2026-06-06' : '2026-05-05' }]
      expect(await row()).toEqual(second)
      expect((await baseIn(server, admin)).rows).toHaveLength(2)
      expect(await contentOf(server, 'home/tasks/first-task')).toBe(resolution === 'source' ? 'Changed there.' : 'Written here.')
      const { findings } = await checksOf(server, id)
      expect(findings.includes('conflict')).toBe(resolution === 'target')
      expect(findings).not.toContain('needs-review')

      await run(server, id, 'rollBack')
      expect(await row()).toEqual(['First task', 'Done', { start: '2026-05-05' }])
    }, TIMEOUT_MS)
  }

  test('keeps a cell that was changed between the decision for the source and the apply', async () => {
    const space = workspace()
    const server = await setup(space)
    await apiImport(server, { allPagesOpen: true })
    const { admin } = server.wiki
    valueOf(await server.wiki.services.pages.update((await firstRow(server)).path, { content: 'Written here.' }, admin))
    await edit(server, { Due: { start: '2026-05-05' } })
    space.blocks[ID.first] = blockOf('Changed there.')
    propertiesOf(space, ID.first).Due.date = { start: '2026-06-06', end: null }
    propertiesOf(space, ID.first).Status.status = { id: 's-open', name: 'Open', color: 'blue' }
    const id = await reviewed(server, await lastImport(server))
    valueOf(await server.service.decide(id, (await itemOf(server, id, ID.first)).id, { resolution: 'source' }, admin))

    await edit(server, { Status: null })
    expect((await run(server, id, 'apply')).status).toBe('done')

    // What was changed here before the decision gets what the source has, what was changed after it stays.
    expect((await firstRow(server)).values).toMatchObject({ Status: undefined, Due: { start: '2026-06-06' } })
    expect((await itemOf(server, id, ID.first)).issues.map(({ code }) => code)).toContain('cell-changed-here')
    await run(server, id, 'rollBack')
    expect((await firstRow(server)).values).toMatchObject({ Status: undefined, Due: { start: '2026-05-05' } })
  }, TIMEOUT_MS)

  for (const conflicts of ['review', 'replace'] as const) {
    test(`keeps what was changed between two attempts of a job that takes the source (${conflicts})`, async () => {
      const space = workspace()
      const server = await setup(space)
      await apiImport(server, { allPagesOpen: true })
      const { admin } = server.wiki
      const { id: first, path } = await firstRow(server)
      valueOf(await server.wiki.services.pages.update(path, { content: 'Written here.' }, admin))
      await edit(server, { Due: { start: '2026-05-05' }, Related: [first] })
      space.blocks[ID.first] = blockOf('Changed there.')
      space.blocks[ID.second] = blockOf('Also changed there.')
      propertiesOf(space, ID.first).Due.date = { start: '2026-06-06', end: null }
      const { id } = valueOf(await server.service.create({
        adapter: 'notion-api', options: { allPagesOpen: true }, secrets: { token: TOKEN }, target: { conflicts }, continues: await lastImport(server),
      }, admin))
      await run(server, id, 'check')
      await run(server, id, 'prepare')
      if (conflicts === 'review') {
        valueOf(await server.service.decide(id, (await itemOf(server, id, ID.first)).id, { resolution: 'source' }, admin))
      }
      // One other page is not written at the first attempt. The row of the first names a row that is not
      // imported, so it is looked at again.
      let failed = false
      const wrap = <T extends object>(part: T, name: string): T => (name !== 'target' ? part : new Proxy(part, {
        get(object, key) {
          const value = Reflect.get(object, key) as (...args: any[]) => unknown
          if (key !== 'updatePage') return value
          return (...args: any[]) => {
            if (failed || args[0].title !== 'Second task') return value.apply(object, args)
            failed = true
            return Promise.resolve({ ok: false, error: { kind: 'internal', message: 'Not now' } })
          }
        },
      }))
      valueOf(await server.service.apply(id, true, admin))
      await workOff(createTestProcess(server.wiki, { adapters: ADAPTERS, fetcher: notion(space).fetcher, wrap }))
      expect((await firstRow(server)).values).toMatchObject({ Status: 'Done', Due: { start: '2026-06-06' }, Related: ['Second task'] })

      await edit(server, { Status: null, Due: { start: '2026-09-09' }, Related: [first] })
      expect((await run(server, id, 'resume')).status).toBe('done')

      const edited = { Status: undefined, Due: { start: '2026-09-09' }, Related: ['First task'] }
      expect((await firstRow(server)).values).toMatchObject(edited)
      expect(await contentOf(server, 'home/tasks/second-task')).toBe('Also changed there.')
      await run(server, id, 'rollBack')
      expect((await firstRow(server)).values).toMatchObject(edited)
    }, TIMEOUT_MS)
  }

  test('keeps what was changed after a stop right after a write, also in a job that replaces', async () => {
    let edits = 0
    for (let call = 1; ; call += 1) {
      const space = workspace()
      const server = await setup(space)
      const { db } = open.at(-1)!
      await apiImport(server, { allPagesOpen: true })
      propertiesOf(space, ID.first).Due.date = { start: '2026-06-06', end: null }
      const { id } = valueOf(await server.service.create({
        adapter: 'notion-api', options: { allPagesOpen: true }, secrets: { token: TOKEN }, target: { conflicts: 'replace' },
        continues: await lastImport(server),
      }, server.wiki.admin))
      await run(server, id, 'check')
      await run(server, id, 'prepare')
      valueOf(await server.service.apply(id, true, server.wiki.admin))

      const { wrap, isDead } = killedAt(call)
      const mortal = createTestProcess(server.wiki, { adapters: ADAPTERS, fetcher: notion(space).fetcher, wrap })
      await workOff(mortal).catch((error: unknown) => { if (!(error instanceof Killed)) throw error })
      if (!isDead()) break
      const isWritten = ((await firstRow(server)).values.Due as { start: string }).start === '2026-06-06'
      if (isWritten) {
        edits += 1
        await edit(server, { Status: null, Due: { start: '2026-09-09' } })
      }
      db.$client.exec("update migration_jobs set next_attempt_at = 0 where status = 'active'")
      await workOff(server)

      expect(valueOf(await server.service.get(id))).toMatchObject({ status: 'done' })
      expect({ call, values: (await firstRow(server)).values }).toMatchObject({
        call, values: isWritten ? { Status: undefined, Due: { start: '2026-09-09' } } : { Status: 'Done', Due: { start: '2026-06-06' } },
      })
    }
    expect(edits).toBeGreaterThan(1)
  }, 4 * TIMEOUT_MS)

  test('gives a database its table on a page that was kept by decision', async () => {
    const space = workspace()
    const server = await setup(space)
    const { admin } = server.wiki
    const first = valueOf(await server.service.create({ adapter: 'notion-api', options: { allPagesOpen: true }, secrets: { token: TOKEN } }, admin)).id
    await run(server, first, 'check')
    await run(server, first, 'prepare')
    valueOf(await server.service.decide(first, (await itemOf(server, first, ID.source, 'base')).id, { included: false }, admin))
    await run(server, first, 'apply')
    valueOf(await server.wiki.services.pages.update('home/tasks', { content: 'Written here.' }, admin))
    space.databases[0]!.description = [plain('What is still to do.')]

    const id = await reviewed(server, await lastImport(server))
    const page = (await itemsOf(server, id)).find(({ externalId }) => externalId === `notion:${hex(ID.tasks)}`)!
    expect(page).toMatchObject({ reason: 'changed-here' })
    valueOf(await server.service.decide(id, page.id, { resolution: 'target' }, admin))
    expect(await run(server, id, 'apply')).toMatchObject({ status: 'done', summary: { bases: { created: 1, leftOut: 0 } } })

    expect((await baseIn(server, admin)).rows.map(({ title }) => title)).toEqual(['First task', 'Second task'])
    expect(await contentOf(server, 'home/tasks')).toBe('Written here.')
  }, TIMEOUT_MS)

  test('shares one file between the cells of two rows, and takes none from a cell while a newer one is held back', async () => {
    const space = workspace()
    const pdf = (words: string): Uint8Array => new Uint8Array(Buffer.from(`%PDF-1.4\n1 0 obj << /T (${words}) >> endobj\ntrailer << >>\n%%EOF\n`))
    const attached = (folder: string) => ({ id: 'at', type: 'files', files: [{ name: 'plan.pdf', type: 'file', file: { url: `${FILES}/${folder}/plan.pdf` } }] })
    Object.assign(space.sources[0]!.properties, { Attached: { id: 'at', type: 'files', files: {} } })
    propertiesOf(space, ID.first).Attached = attached('a')
    propertiesOf(space, ID.second).Attached = attached('b')
    Object.assign(space.files, { '/a/plan.pdf': pdf('one'), '/b/plan.pdf': pdf('one') })
    const server = await setup(space)
    await apiImport(server, { allPagesOpen: true })
    const { admin } = server.wiki
    const filesOf = async () => (await baseIn(server, admin)).rows.map(({ values }) => values.Attached as string[])
    const [first, second] = await filesOf()
    expect(first).toHaveLength(1)
    expect(second).toEqual(first!)

    // Restricted and written on here: the newer file has no text that shows it, so it is held back.
    const [row] = (await baseIn(server, admin)).rows
    await server.wiki.services.restrictions.place(row!.path, [restrictionRecord(
      { path: row!.path, scope: 'subtree', members: [{ subjectType: 'user', subjectId: admin.id, role: 'full' }] }, admin.id, Date.now(),
    )])
    valueOf(await server.wiki.services.pages.update(row!.path, { content: 'Written here.' }, admin))
    propertiesOf(space, ID.first).Attached = attached('c')
    space.files['/c/plan.pdf'] = pdf('two')
    const again = await apiImport(server, { allPagesOpen: true }, await lastImport(server))

    expect(again.done.status).toBe('done')
    expect((await itemsOf(server, again.id)).filter(({ kind, reason }) => kind === 'asset' && reason === 'restricted')).toHaveLength(1)
    expect(await filesOf()).toEqual([first!, second!])
    expect((await itemOf(server, again.id, ID.first)).issues.map(({ code }) => code)).toContain('cell-file-missing')
  }, TIMEOUT_MS)
})

describe('a job from a Notion export', () => {
  test('writes the pages with their links, reports the file that is missing, and repeats without doubles', async () => {
    const server = await setup()
    const { id, done } = await exportImport(server, markdownExport())

    expect(done).toMatchObject({ status: 'done', summary: { pages: { created: 6 }, assets: { created: 1 } } })
    expect(await contentOf(server, 'home')).toContain('See [Guide](/home/guide) and [notion](/home/tasks/first-task).')
    expect(await contentOf(server, 'home/tasks/first-task')).toBe('Do this first.')
    const { base, rows } = await baseIn(server, server.wiki.admin)
    expect(base.properties.map(({ name }) => name)).toEqual(['Status', 'Related', 'Score'])
    expect(rows.map(({ title, values }) => [title, values.Status, values.Score])).toEqual([['First task', 'Done', 42], ['Second task', 'Open', undefined]])
    expect(rows[0]!.values.Related).toEqual(['Second task'])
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
