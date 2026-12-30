/** A job that is stopped at any moment goes on without doing anything twice. */
import { afterEach, describe, expect, test } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { err, internal } from '@kawaii-wiki/core'
import { createDb, type DB } from '../db/client.ts'
import { createSqliteDatabaseAdapter } from '../http/database-adapter.ts'
import {
  createTestProcess, createTestWiki, lastImport, PNG, run, stageArchive, valueOf, workOff, zipOf, type ProcessOptions, type TestProcess, type TestWiki,
} from './test-support.ts'
import type { MigrationTarget } from './target.ts'

const TIMEOUT_MS = 120_000
const open: Array<{ db: DB; dir: string }> = []

const createWiki = async (): Promise<TestWiki & { readonly db: DB }> => {
  const dir = mkdtempSync(join(tmpdir(), 'migration-resume-'))
  const db = createDb(':memory:')
  open.push({ db, dir })
  return { ...await createTestWiki(createSqliteDatabaseAdapter(db), dir), db }
}
type Wiki = Awaited<ReturnType<typeof createWiki>>

afterEach(() => {
  for (const { db, dir } of open.splice(0)) {
    db.$client.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

class Killed extends Error {}

/** Ends the process at one of its calls to the database or the wiki. Nothing it does after that has an effect. */
const killAt = (call: number, when: 'before' | 'after'): { wrap: NonNullable<ProcessOptions['wrap']>; isDead: () => boolean } => {
  let calls = 0
  let isDead = false
  const kill = (): never => {
    isDead = true
    throw new Killed()
  }
  const wrap = <T extends object>(part: T): T => new Proxy(part, {
    get(object, name) {
      const value: unknown = Reflect.get(object, name)
      if (typeof value !== 'function') return value
      return (...args: unknown[]) => {
        if (isDead) throw new Killed()
        calls += 1
        const isLast = calls === call
        if (isLast && when === 'before') kill()
        const result: unknown = value.apply(object, args)
        if (!isLast) return result
        return result instanceof Promise ? result.then(kill) : kill()
      }
    },
  })
  return { wrap, isDead: () => isDead }
}

const leaseRunsOut = ({ db }: Wiki): void => { db.$client.exec("UPDATE migration_jobs SET next_attempt_at = 0 WHERE status = 'active'") }
const rows = ({ db }: Wiki, sql: string): unknown[] => db.$client.prepare(sql).all()
const pagesOf = (wiki: Wiki): unknown[] => rows(wiki, 'SELECT path, title, content, labels, status, lifecycle FROM pages ORDER BY path')

/** Works until the process dies. Returns false when it was not killed. */
const workUntilKilled = async (wiki: Wiki, id: string, call: number, when: 'before' | 'after'): Promise<boolean> => {
  const { wrap, isDead } = killAt(call, when)
  const mortal = createTestProcess(wiki, { wrap })
  await workOff(mortal).catch((error: unknown) => { if (!(error instanceof Killed)) throw error })
  if (!isDead()) return false
  leaseRunsOut(wiki)
  await workOff(createTestProcess(wiki))
  expect(valueOf(await createTestProcess(wiki).service.get(id)).status).not.toBe('active')
  return true
}

const NOTES = zipOf({
  'home.md': '# Home\n\n[Guide](guide.md) ![Logo](logo.png) [Old](old.md)\n',
  'guide.md': '# Guide\n\nBack [home](home.md).\n',
  'old.md': '# Old, but newer\n',
  'logo.png': PNG,
})

/** Someone writes `old` after the plan was made, so it gets updated. The other pages and the file are new. */
const prepare = async (wiki: Wiki): Promise<{ process: TestProcess; id: string }> => {
  const process = createTestProcess(wiki)
  const { id } = await stageArchive(process, NOTES, { target: { conflicts: 'replace' } })
  valueOf(await wiki.services.pages.create({ path: 'old', title: 'Old', content: 'As it was', labels: ['mine'] }, wiki.admin))
  return { process, id }
}

/** One event per item, however often it was sent: a webhook gets each id once. People are told at most once. */
const expectOneEventEach = ({ announcements }: Wiki, ids: number): void => {
  expect(new Set(announcements.map(({ eventId }) => eventId)).size).toBe(ids)
  const told = announcements.filter(({ repeated, path }) => !repeated && path).map(({ eventId }) => eventId)
  expect(told).toEqual([...new Set(told)])
}

describe.each(['before', 'after'] as const)('a process that dies %s any of its calls', (when) => {
  test('while it applies a job leaves nothing double and nothing out', async () => {
    let expected: unknown[] | null = null
    for (let call = 1; ; call += 1) {
      const wiki = await createWiki()
      const { process, id } = await prepare(wiki)
      valueOf(await process.service.apply(id, true, wiki.admin))
      const wasKilled = await workUntilKilled(wiki, id, call, when)

      const job = valueOf(await process.service.get(id))
      expect(job).toMatchObject({ phase: 'apply', status: 'done', outcome: 'complete', summary: { pages: { created: 2, updated: 1 }, assets: { created: 1 } } })
      const pages = pagesOf(wiki).map((page) => JSON.stringify(page).replaceAll(/\/assets\/[\w-]+/g, '/assets/x'))
      expected ??= pages
      expect(pages).toEqual(expected as string[])
      // One from before, and one from the import.
      expect(rows(wiki, "SELECT count(*) AS n FROM page_revisions r JOIN pages p ON p.id = r.page_id WHERE p.path = 'old'")).toEqual([{ n: 2 }])
      expect(rows(wiki, 'SELECT count(*) AS n FROM assets')).toEqual([{ n: 1 }])
      expect(rows(wiki, 'SELECT count(*) AS n FROM content_origins')).toEqual([{ n: 4 }])
      expectOneEventEach(wiki, 4)

      // Every page counts as imported, so another run changes nothing.
      const again = await stageArchive(process, NOTES, { target: { conflicts: 'replace' }, continues: await lastImport(process) })
      expect(again.summary).toMatchObject({ pages: { unchanged: 3 }, assets: { unchanged: 1 } })
      if (!wasKilled) return
    }
  }, TIMEOUT_MS)

  test('while it rolls a job back takes back everything once', async () => {
    for (let call = 1; ; call += 1) {
      const wiki = await createWiki()
      const before = pagesOf(wiki)
      const { process, id } = await prepare(wiki)
      const old = pagesOf(wiki)
      await run(process, id, 'apply')
      wiki.announcements.length = 0
      valueOf(await process.service.rollBack(id, wiki.admin))
      const wasKilled = await workUntilKilled(wiki, id, call, when)

      expect(valueOf(await process.service.get(id))).toMatchObject({
        phase: 'rollback', status: 'done', outcome: 'complete', summary: { pages: { withdrawn: 3, kept: 0 }, assets: { withdrawn: 1, kept: 0 } },
      })
      expect(before).toEqual([])
      expect(pagesOf(wiki)).toEqual(old)
      expect(rows(wiki, 'SELECT count(*) AS n FROM assets WHERE deleted_at IS NULL')).toEqual([{ n: 0 }])
      expect(rows(wiki, 'SELECT count(*) AS n FROM content_origins')).toEqual([{ n: 0 }])
      expectOneEventEach(wiki, 4)
      if (!wasKilled) return
    }
  }, TIMEOUT_MS)

  test('while it reads the source stages everything once', async () => {
    for (let call = 1; ; call += 1) {
      const wiki = await createWiki()
      const process = createTestProcess(wiki)
      const { id } = valueOf(await process.service.create({ adapter: 'markdown-zip' }, wiki.admin))
      valueOf(await process.service.upload(id, 0, NOTES))
      await run(process, id, 'check')
      valueOf(await process.service.prepare(id, wiki.admin))
      const wasKilled = await workUntilKilled(wiki, id, call, when)
      const staged = valueOf(await process.service.get(id))
      expect(staged).toMatchObject({ phase: 'stage', status: 'waiting', summary: { pages: { total: 3, created: 3 }, assets: { total: 1, created: 1 } } })
      expect(pagesOf(wiki)).toEqual([])
      expect(wiki.announcements).toEqual([])
      if (!wasKilled) return
    }
  }, TIMEOUT_MS)
})

/** Lets a method of the wiki fail, or do more than it should. */
const withTarget = (change: (target: MigrationTarget) => Partial<MigrationTarget>): ProcessOptions['wrap'] => (part, name) =>
  (name === 'target' ? { ...part, ...change(part as unknown as MigrationTarget) } : part)

describe('items that came only with another attempt', () => {
  const LINKED = zipOf({
    'a.md': '---\ntitle: A\ncoverUrl: x.png\n---\n![x](x.png) [Late](late.md) [Gone](gone.md)', 'edited.md': '![x](x.png)', 'late.md': 'Late', 'x.png': PNG,
  })
  const away = err(internal('The storage is away'))
  /** The file and one page cannot be stored at first, so two pages get links that lead nowhere. */
  const applyInPart = async (wiki: Wiki): Promise<string> => {
    const process = createTestProcess(wiki, {
      wrap: withTarget((target) => ({
        createAsset: async () => away,
        createPage: async (id, input, principal) => (input.path === 'late' ? away : await target.createPage(id, input, principal)),
      })),
    })
    // Links to a page that is still to be written count as good, so it has to come first.
    const { id } = await stageArchive(process, LINKED)
    wiki.db.$client.exec("UPDATE migration_items SET position = CASE target_path WHEN 'late' THEN 0 ELSE position + 10 END")
    expect(await run(process, id, 'apply')).toMatchObject({ outcome: 'partial', retryable: 2 })
    valueOf(await wiki.services.pages.update('edited', { content: 'By a person ![x](x.png)' }, wiki.admin))
    return id
  }
  const textOf = async ({ services }: Wiki, path: string): Promise<string> => valueOf(await services.pages.getByPath(path)).content

  test('get the links of the pages that nobody has changed since', async () => {
    const wiki = await createWiki()
    const id = await applyInPart(wiki)
    expect(await textOf(wiki, 'a')).toBe('![x](x.png) [Late](late.md) [Gone](gone.md)')
    wiki.announcements.length = 0
    const process = createTestProcess(wiki)
    expect(await run(process, id, 'resume')).toMatchObject({ outcome: 'lossy', summary: { pages: { created: 3, lossy: 2 }, assets: { created: 1 } } })
    expect(await textOf(wiki, 'a')).toMatch(/^!\[x\]\(\/assets\/[\w-]+\.png\) \[Late\]\(\/late\) \[Gone\]\(gone\.md\)$/)
    expect(valueOf(await wiki.services.pages.getByPath('a')).coverUrl).toStartWith('/assets/')
    expect(await textOf(wiki, 'edited')).toBe('By a person ![x](x.png)')
    expect(wiki.announcements.map(({ action, path }) => `${action} ${path}`.trim())).toEqual(['asset.uploaded', 'created late', 'updated a'])
    const items = valueOf(await process.service.items(id, { withIssues: true }, { limit: 10, offset: 0 }))
    expect(items.map(({ path, reason, issues }) => [path, reason, issues.map(({ position }) => position)])).toEqual([['a', null, ['gone.md']], ['edited', null, ['x.png']]])
  }, TIMEOUT_MS)

  test.each(['before', 'after'] as const)('are linked and taken back once when the process dies %s any of its calls', async (when) => {
    for (let call = 1; ; call += 1) {
      const wiki = await createWiki()
      const id = await applyInPart(wiki)
      wiki.announcements.length = 0
      const process = createTestProcess(wiki)
      valueOf(await process.service.resume(id, wiki.admin))
      const wasKilled = await workUntilKilled(wiki, id, call, when)
      expect(await textOf(wiki, 'a')).toMatch(/^!\[x\]\(\/assets\/[\w-]+\.png\) \[Late\]\(\/late\) \[Gone\]\(gone\.md\)$/)
      expect(rows(wiki, "SELECT count(*) AS n FROM page_revisions r JOIN pages p ON p.id = r.page_id WHERE p.path = 'a'")).toEqual([{ n: 2 }])
      expectOneEventEach(wiki, 3)
      expect(await run(process, id, 'rollBack')).toMatchObject({ outcome: 'partial', summary: { pages: { withdrawn: 2, kept: 1 }, assets: { withdrawn: 1 } } })
      expect(rows(wiki, 'SELECT path FROM pages')).toEqual([{ path: 'edited' }])
      if (!wasKilled) return
    }
  }, TIMEOUT_MS)
})

test('a page that people move while its import is interrupted is theirs', async () => {
  const wiki = await createWiki()
  const wrap = withTarget((target) => ({
    createPage: async (id, input, principal) => {
      await target.createPage(id, input, principal)
      valueOf(await wiki.services.pages.move('a', 'theirs', wiki.admin))
      throw new Error('The connection was lost')
    },
  }))
  const { id } = await stageArchive(createTestProcess(wiki), zipOf({ 'a.md': 'Imported' }))
  const process = createTestProcess(wiki)
  valueOf(await process.service.apply(id, true, wiki.admin))
  await workOff(createTestProcess(wiki, { wrap }))
  leaseRunsOut(wiki)
  await workOff(process)
  expect(valueOf(await process.service.get(id))).toMatchObject({ status: 'done', outcome: 'complete' })
  expect(rows(wiki, 'SELECT path FROM pages ORDER BY path')).toEqual([{ path: 'a' }, { path: 'theirs' }])
  await run(process, id, 'rollBack')
  expect(rows(wiki, 'SELECT path FROM pages')).toEqual([{ path: 'theirs' }])
}, TIMEOUT_MS)

describe('several processes', () => {
  test('share the jobs and never work on the same one', async () => {
    const wiki = await createWiki()
    const { id } = await prepare(wiki)
    const processes = [createTestProcess(wiki), createTestProcess(wiki), createTestProcess(wiki)]
    valueOf(await processes[0]!.service.apply(id, true, wiki.admin))
    await Promise.all(processes.map(workOff))
    expect(valueOf(await processes[1]!.service.get(id))).toMatchObject({ status: 'done', outcome: 'complete' })
    expect(rows(wiki, 'SELECT count(*) AS n FROM pages')).toEqual([{ n: 3 }])
    expect(wiki.announcements).toHaveLength(4)
    expect(wiki.announcements.every(({ repeated }) => !repeated)).toBe(true)
  }, TIMEOUT_MS)

  test('a process that was thought dead stops as soon as another has taken over', async () => {
    const wiki = await createWiki()
    const { id } = await prepare(wiki)
    let takeOver: (() => Promise<void>) | null = null
    const slow = createTestProcess(wiki, {
      wrap: (part, name) => (name !== 'target' ? part : new Proxy(part, {
        get(object, key) {
          const value: unknown = Reflect.get(object, key)
          if (key !== 'announcePage' || typeof value !== 'function') return value
          return async (...args: unknown[]) => {
            const action = takeOver
            takeOver = null
            await action?.()
            return await (value.apply(object, args) as Promise<unknown>)
          }
        },
      })),
    })
    valueOf(await slow.service.apply(id, true, wiki.admin))
    takeOver = async () => {
      leaseRunsOut(wiki)
      await workOff(createTestProcess(wiki))
    }
    await workOff(slow)
    expect(valueOf(await slow.service.get(id))).toMatchObject({ status: 'done', outcome: 'complete', summary: { pages: { created: 2, updated: 1 } } })
    expect(rows(wiki, 'SELECT count(*) AS n FROM pages')).toEqual([{ n: 3 }])
    expect(new Set(wiki.announcements.map(({ eventId }) => eventId)).size).toBe(4)
  }, TIMEOUT_MS)
})
