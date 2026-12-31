/** What is left after an import wrote: publishing its drafts, knowing what a rollback does, and comparing a conflict. */
import { afterEach, describe, expect, test } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Principal } from '@kawaii-wiki/core'
import { createDb, type DB } from '../db/client.ts'
import { createSqliteDatabaseAdapter } from '../http/database-adapter.ts'
import type { MigrationChecks } from './checks.ts'
import { ID, markdownExport } from './notion/test-workspace.ts'
import type { MigrationJobInput } from './service.ts'
import {
  createTestProcess, createTestWiki, lastImport, run, stageArchive, valueOf, zipOf, type TestProcess,
} from './test-support.ts'

const TIMEOUT_MS = 120_000
const open: Array<{ db: DB; dir: string }> = []

const setup = async (): Promise<TestProcess> => {
  const dir = mkdtempSync(join(tmpdir(), 'migration-finish-'))
  const db = createDb(':memory:')
  open.push({ db, dir })
  return createTestProcess(await createTestWiki(createSqliteDatabaseAdapter(db), dir))
}

afterEach(() => {
  for (const { db, dir } of open.splice(0)) {
    db.$client.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

type Files = Readonly<Record<string, string | Uint8Array>>

const imported = async (server: TestProcess, files: Files, target: MigrationJobInput['target'] = {}, continues?: string) =>
  await run(server, (await stageArchive(server, zipOf(files), { target, continues })).id, 'apply')

const page = async (server: TestProcess, path: string) => valueOf(await server.wiki.services.pages.getByPath(path))
const statusesOf = async (server: TestProcess, paths: readonly string[]) =>
  Object.fromEntries(await Promise.all(paths.map(async (path) => [path, (await page(server, path)).status])))
const itemsOf = async ({ service }: TestProcess, id: string) => valueOf(await service.items(id, {}, { limit: 200, offset: 0 }))
const checksOf = async ({ service }: TestProcess, id: string): Promise<MigrationChecks> => {
  let text = ''
  for await (const part of valueOf(await service.report(id, 'json', 'en', { section: 'checks' })).parts) text += part
  return (JSON.parse(text) as { checks: MigrationChecks }).checks
}
const publishAll = async ({ service, wiki }: TestProcess, id: string, changedUntil?: number) => {
  const total = { published: 0, failed: 0, steps: 0 }
  for (let after = -1; ;) {
    const step = valueOf(await service.publish(id, after, wiki.admin, changedUntil))
    total.published += step.published
    total.failed += step.failed
    total.steps += 1
    if (step.next === null) return total
    after = step.next
  }
}

describe('publishing the drafts of an import', () => {
  test('opens them a few at a time, keeps drafts of the source, and leaves a rollback whole', async () => {
    const server = await setup()
    const files: Record<string, string> = { 'wip.md': '---\nstatus: draft\n---\nNot ready' }
    for (let index = 0; index < 30; index += 1) files[`p${String(index).padStart(2, '0')}.md`] = `Page ${index}`
    const job = await imported(server, files)
    const { admin } = server.wiki
    // Somebody fixes one page before publishing. It is named apart, and publishing leaves it unless asked.
    valueOf(await server.wiki.services.pages.update('p01', { content: 'Fixed here' }, admin))
    const listed = await checksOf(server, job.id)
    expect(listed.publishable).toBe(29)
    expect(listed.changedDrafts).toEqual({ count: 1, pages: [{ title: 'p01', path: 'p01' }] })

    const done = await publishAll(server, job.id)
    expect(done).toMatchObject({ published: 29, failed: 0 })
    expect(done.steps).toBeGreaterThan(1)
    expect(await statusesOf(server, ['p00', 'p01', 'p29', 'wip'])).toEqual({ p00: 'verified', p01: 'draft', p29: 'verified', wip: 'draft' })
    expect(await publishAll(server, job.id, listed.generatedAt)).toMatchObject({ published: 1, failed: 0 })
    expect((await page(server, 'p01')).status).toBe('verified')
    expect((await page(server, 'p01')).content).toBe('Fixed here')
    expect((await checksOf(server, job.id)).publishable).toBe(0)
    // Again changes nothing.
    expect(await publishAll(server, job.id)).toMatchObject({ published: 0 })

    // Publishing is not a change made here: the source still updates these pages, and a rollback takes them.
    const newer = await imported(server, { ...files, 'p00.md': 'Page 0, again' }, {}, await lastImport(server))
    expect(newer).toMatchObject({ summary: { pages: { updated: 1, conflicts: 0 } } })
    expect((await page(server, 'p00')).status).toBe('verified')
    await run(server, newer.id, 'rollBack')
    const forecast = valueOf(await server.service.forecastRollBack(job.id))
    expect(forecast.pages).toEqual({ removed: 30, restored: 0 })
    expect(forecast.kept).toEqual([{ reason: 'changed-here', count: 1, examples: [{ title: 'p01', path: 'p01' }] }])
    const back = await run(server, job.id, 'rollBack')
    expect(back.summary?.pages).toMatchObject({ withdrawn: 30, kept: 1 })
  }, TIMEOUT_MS)

  test('leaves a page a draft that was taken back to draft after an import wrote it as verified', async () => {
    const server = await setup()
    const job = await imported(server, { 'a.md': 'A', 'b.md': 'B' }, { defaultStatus: 'verified' })
    valueOf(await server.wiki.services.pages.update('b', { status: 'draft' }, server.wiki.admin))
    const found = await checksOf(server, job.id)
    expect(found.publishable).toBe(0)
    expect(found.changedDrafts).toEqual({ count: 1, pages: [{ title: 'b', path: 'b' }] })
    expect(await publishAll(server, job.id)).toMatchObject({ published: 0 })
    expect((await page(server, 'b')).status).toBe('draft')
  }, TIMEOUT_MS)

  test('leaves a page that was published and then taken back, also with a list made before that', async () => {
    const server = await setup()
    const job = await imported(server, { 'a.md': 'A', 'b.md': 'B' })
    await publishAll(server, job.id)
    const listed = await checksOf(server, job.id)
    await Bun.sleep(5)
    valueOf(await server.wiki.services.pages.update('b', { status: 'draft', content: 'B, and what is not for everyone yet' }, server.wiki.admin))

    expect(await publishAll(server, job.id)).toMatchObject({ published: 0 })
    expect(await publishAll(server, job.id, listed.generatedAt)).toMatchObject({ published: 0 })
    expect((await page(server, 'b')).status).toBe('draft')
    expect((await checksOf(server, job.id)).changedDrafts.count).toBe(1)
  }, TIMEOUT_MS)

  test('publishes only from the newest import, and not what that one left as it is here', async () => {
    const server = await setup()
    const { admin } = server.wiki
    const first = await imported(server, { 'a.md': 'A', 'b.md': 'B' }, { defaultStatus: 'verified' })
    valueOf(await server.wiki.services.pages.update('a', { status: 'draft', content: 'Being rewritten' }, admin))
    const newer = await imported(server, { 'a.md': 'A, newer', 'b.md': 'B' }, { defaultStatus: 'verified' }, await lastImport(server))
    expect(newer.summary?.pages).toMatchObject({ conflicts: 1 })

    expect(await server.service.publish(first.id, -1, admin)).toMatchObject({ ok: false, error: { kind: 'conflict' } })
    expect((await checksOf(server, newer.id)).changedDrafts.pages).toEqual([{ title: 'a', path: 'a' }])
    expect(await publishAll(server, newer.id)).toMatchObject({ published: 0 })
    expect((await page(server, 'a')).status).toBe('draft')
  }, TIMEOUT_MS)

  test('leaves a page a draft when publishing it would let more people read it than the source did', async () => {
    const server = await setup()
    const { admin } = server.wiki
    valueOf(await server.wiki.services.spaces.create(admin, { name: 'Vault', key: 'vault', access: 'members' }))
    const { id } = valueOf(await server.service.create({ adapter: 'notion-export', target: { restrictedSpace: 'vault' } }, admin))
    valueOf(await server.service.upload(id, 0, markdownExport()))
    await run(server, id, 'check')
    await run(server, id, 'prepare')
    const guide = (await itemsOf(server, id)).find(({ externalId }) => externalId === `notion:${ID.guide.replaceAll('-', '')}`)!
    // An administrator takes one page out of the space for restricted content.
    valueOf(await server.service.decide(id, guide.id, { path: 'open/guide' }, admin))
    await run(server, id, 'apply')

    const checks = await checksOf(server, id)
    expect(checks.findings.map(({ code }) => code)).toContain('readable-by-more')
    await publishAll(server, id)
    expect((await page(server, 'open/guide')).status).toBe('draft')
    const others = (await itemsOf(server, id)).filter((item) => item.kind === 'page' && item.id !== guide.id && item.state === 'applied')
    expect(others.length).toBeGreaterThan(0)
    for (const { path } of others) expect((await page(server, path!)).status).toBe('verified')
  }, TIMEOUT_MS)

  test('does not call a link cut in the preview when its target is on the way into the space for restricted content', async () => {
    const server = await setup()
    const { admin } = server.wiki
    valueOf(await server.wiki.services.spaces.create(admin, { name: 'Vault', key: 'vault', access: 'members' }))
    const [first, last] = [ID.home, ID.guide].map((id) => id.replaceAll('-', '')) as [string, string]
    const files = { [`A first ${first}.md`]: `# A first\n\n[Later](Z%20later%20${last}.md)`, [`Z later ${last}.md`]: '# Z later\n\nText' }
    const { id } = valueOf(await server.service.create({ adapter: 'notion-export', target: { restrictedSpace: 'vault' } }, admin))
    valueOf(await server.service.upload(id, 0, markdownExport(files)))
    await run(server, id, 'check')
    await run(server, id, 'prepare')
    const codes = async () => (await itemsOf(server, id)).flatMap(({ issues }) => issues.map(({ code }) => code))
    expect(await codes()).not.toContain('link-restricted')
    await run(server, id, 'apply')
    expect(await codes()).not.toContain('link-restricted')
    expect((await page(server, 'vault/a-first')).content).toContain('(/vault/z-later)')
  }, TIMEOUT_MS)

  test('names the words of a link that leads nowhere, before and after writing', async () => {
    const server = await setup()
    const [id, gone] = [ID.home, ID.guide].map((value) => value.replaceAll('-', '')) as [string, string]
    const files = { [`Rules ${id}.md`]: `# Rules\n\nSee [the old rules](Old%20${gone}.md).` }
    const job = valueOf(await server.service.create({ adapter: 'notion-export', options: { allPagesOpen: true } }, server.wiki.admin))
    valueOf(await server.service.upload(job.id, 0, markdownExport(files)))
    await run(server, job.id, 'check')
    await run(server, job.id, 'prepare')
    const linksOf = async () => (await checksOf(server, job.id)).findings.find(({ code }) => code === 'broken-link')?.examples[0]?.links
    expect(await linksOf()).toEqual(['the old rules'])
    await run(server, job.id, 'apply')
    expect(await linksOf()).toEqual(['the old rules'])
    // The list of items says the words too, not an address that nobody knows.
    expect((await itemsOf(server, job.id)).flatMap(({ issues }) => issues.map(({ message }) => message)))
      .toContain('The target of a link did not come with this import: “the old rules”')
  }, TIMEOUT_MS)

  test('names the link that lost its file, not another file of the same page', async () => {
    const server = await setup()
    const id = ID.home.replaceAll('-', '')
    const files = {
      [`Costs ${id}.md`]: '# Costs\n\n[The form](Costs/form.pdf) and [how to scan](Costs/guide.pdf).',
      'Costs/form.pdf': '%PDF-1.4 form',
    }
    const job = valueOf(await server.service.create({ adapter: 'notion-export', options: { allPagesOpen: true } }, server.wiki.admin))
    valueOf(await server.service.upload(job.id, 0, markdownExport(files)))
    await run(server, job.id, 'check')
    await run(server, job.id, 'prepare')
    const linksOf = async () => (await checksOf(server, job.id)).findings.find(({ code }) => code === 'broken-link')?.examples[0]?.links
    expect(await linksOf()).toEqual(['how to scan'])
    await run(server, job.id, 'apply')
    expect(await linksOf()).toEqual(['how to scan'])
  }, TIMEOUT_MS)

  test('publishes nothing while a conflict waits to be decided, when the job was told to wait', async () => {
    const server = await setup()
    const { admin } = server.wiki
    await imported(server, { 'a.md': 'A' })
    valueOf(await server.wiki.services.pages.update('a', { content: 'A here' }, admin))
    const newer = await imported(server, { 'a.md': 'A from the source', 'b.md': 'B' }, { conflicts: 'review' }, await lastImport(server))
    expect((await server.service.publish(newer.id, -1, admin)).ok).toBe(false)
    expect((await page(server, 'b')).status).toBe('draft')

    // Told to leave what is here, the same conflict stops nothing.
    const left = await imported(server, { 'a.md': 'A once more', 'c.md': 'C' }, {}, await lastImport(server))
    expect((await publishAll(server, left.id)).published).toBeGreaterThan(0)
  }, TIMEOUT_MS)

  test('says before a rollback which pages are drafts again after it, and after it that a newer job exists', async () => {
    const server = await setup()
    const first = await imported(server, { 'a.md': 'A', 'b.md': 'B' })
    const second = await imported(server, { 'a.md': 'A, newer', 'b.md': 'B' }, {}, await lastImport(server))
    await publishAll(server, second.id)
    expect((await page(server, 'a')).status).toBe('verified')
    expect(valueOf(await server.service.get(first.id)).newer).toEqual({ id: second.id, name: second.name, createdAt: second.createdAt })
    expect(valueOf(await server.service.get(second.id)).newer).toBeNull()

    const forecast = valueOf(await server.service.forecastRollBack(second.id))
    expect(forecast.pages).toEqual({ removed: 0, restored: 1 })
    expect(forecast.unpublished).toEqual({ count: 1, examples: [{ title: 'a', path: 'a' }] })
    await run(server, second.id, 'rollBack')
    expect((await page(server, 'a')).status).toBe('draft')
  }, TIMEOUT_MS)

  test('gives other requests a turn while it counts what a rollback would do', async () => {
    const server = await setup()
    const job = await imported(server, { 'a.md': 'A' })
    let hadTurn = false
    setImmediate(() => { hadTurn = true })
    expect((await server.service.forecastRollBack(job.id)).ok).toBe(true)
    expect(hadTurn).toBe(true)
  }, TIMEOUT_MS)

  test('is refused before anything is written', async () => {
    const server = await setup()
    const job = await stageArchive(server, zipOf({ 'a.md': 'A' }))
    expect((await server.service.publish(job.id, -1, server.wiki.admin)).ok).toBe(false)
    expect((await server.service.forecastRollBack(job.id)).ok).toBe(false)
  }, TIMEOUT_MS)
})

/** A tiny generator, so that a failing order can be run again from its number. */
const randomly = (seed: number) => (below: number): number => {
  seed = (seed * 48_271) % 2_147_483_647
  return seed % below
}

describe('what a rollback is said to do', () => {
  test.each([1, 7, 20_261_231])('is what it does, whatever people did in between (seed %d)', async (seed) => {
    const server = await setup()
    const { admin, services } = server.wiki
    const pick = randomly(seed)
    const names = Array.from({ length: 12 }, (_, index) => `n${index}`)
    valueOf(await services.pages.create({ path: 'n0', title: 'n0', content: 'Mine' }, admin))
    const files = Object.fromEntries(names.map((name) => [`${name}.md`, `Source of ${name}`]))
    await imported(server, { ...files, 'n1.md': 'first' })
    // A second run updates one page, and adds three.
    const newer = { ...files, 'x1.md': 'x', 'x2.md': 'y', 'x3.md': 'z' }
    const job = await imported(server, newer, {}, await lastImport(server))
    const added = ['x1', 'x2', 'x3', 'n1']
    const viewer: Principal = { id: 'admin', role: 'admin' }
    for (let step = 0; step < 8; step += 1) {
      const path = added[pick(added.length)]!
      const existing = await services.pages.getByPath(path)
      if (!existing.ok) continue
      const act = pick(4)
      if (act === 0) valueOf(await services.pages.update(path, { content: `Edited ${step}` }, viewer))
      else if (act === 1) valueOf(await services.comments.create(existing.value.path, { body: 'Seen' }, viewer))
      else if (act === 2) valueOf(await services.pages.remove(path, viewer))
    }
    const forecast = valueOf(await server.service.forecastRollBack(job.id))
    const back = await run(server, job.id, 'rollBack')
    const items = await itemsOf(server, job.id)
    const kept = items.filter((item) => item.kind === 'page' && item.state === 'kept')
    const counted = Object.fromEntries(forecast.kept.map(({ reason, count }) => [reason, count]))
    expect(counted).toEqual(kept.reduce<Record<string, number>>((all, { reason }) => ({ ...all, [reason!]: (all[reason!] ?? 0) + 1 }), {}))
    const withdrawn = items.filter((item) => item.kind === 'page' && item.state === 'withdrawn' && item.reason === null)
    expect(forecast.pages.removed + forecast.pages.restored).toBe(withdrawn.length)
    expect(back.status).toBe('done')
  }, TIMEOUT_MS)
})

describe('comparing a conflict', () => {
  test('shows the page of this wiki beside what would be written', async () => {
    const server = await setup()
    await imported(server, { 'a.md': 'One\n\nTwo' })
    valueOf(await server.wiki.services.pages.update('a', { content: 'One here\n\nTwo' }, server.wiki.admin))
    const job = await stageArchive(server, zipOf({ 'a.md': 'One\n\nTwo from the source' }), {
      target: { conflicts: 'review' }, continues: await lastImport(server),
    })
    const [item] = await itemsOf(server, job.id)
    expect(valueOf(await server.service.compare(job.id, item!.id))).toEqual({
      wiki: { path: 'a', title: 'a', content: 'One here\n\nTwo' },
      source: { title: 'a', content: 'One\n\nTwo from the source' },
      cells: [],
    })
    expect((await server.service.compare(job.id, 'nothing')).ok).toBe(false)
  }, TIMEOUT_MS)
})
