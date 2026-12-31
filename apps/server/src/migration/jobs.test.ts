/** What an import job does to the wiki, and what it leaves alone. */
import { afterEach, describe, expect, test } from 'bun:test'
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ok } from '@kawaii-wiki/core'
import { createDb, type DB } from '../db/client.ts'
import { createSqliteDatabaseAdapter } from '../http/database-adapter.ts'
import type { ConnectionAdapter, MigrationItem } from './adapter.ts'
import { MigrationSourceError } from './errors.ts'
import { SOURCE_PART_BYTES } from './files.ts'
import {
  createTestProcess, createTestWiki, lastImport, PNG, run, stageArchive, valueOf, workOff, zipOf, type ProcessOptions, type TestProcess, type TestWiki,
} from './test-support.ts'
import type { MigrationItemView } from './views.ts'

const TIMEOUT_MS = 30_000
const open: Array<{ db: DB; dir: string }> = []

interface Setup extends TestProcess { readonly db: DB; readonly wiki: TestWiki }

const setup = async (options: ProcessOptions = {}): Promise<Setup> => {
  const dir = mkdtempSync(join(tmpdir(), 'migration-jobs-'))
  const db = createDb(':memory:')
  open.push({ db, dir })
  const wiki = await createTestWiki(createSqliteDatabaseAdapter(db), dir)
  return { ...createTestProcess(wiki, options), db, wiki }
}

afterEach(() => {
  for (const { db, dir } of open.splice(0)) {
    db.$client.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

const rows = ({ db }: Setup, sql: string): Array<Record<string, unknown>> => db.$client.prepare(sql).all() as Array<Record<string, unknown>>
const tablesOf = (server: Setup, except = /^(migration_|sqlite_)/): string[] =>
  rows(server, "SELECT name FROM sqlite_master WHERE type = 'table'").map(({ name }) => String(name)).filter((name) => !except.test(name))
const wikiState = (server: Setup): string => JSON.stringify(tablesOf(server).map((name) => [name, rows(server, `SELECT * FROM "${name}"`)]))
const filesOf = (dir: string): string[] => (existsSync(dir) ? readdirSync(dir, { recursive: true }).map(String).sort() : [])
const contentOf = async ({ wiki }: Setup, path: string): Promise<string | null> => {
  const page = await wiki.services.pages.getByPath(path)
  return page.ok ? page.value.content : null
}
const create = async ({ wiki }: Setup, path: string, content: string) => valueOf(await wiki.services.pages.create({ path, title: path, content }, wiki.admin))
const edit = async ({ wiki }: Setup, path: string, content: string) => valueOf(await wiki.services.pages.update(path, { content }, wiki.admin))
const itemsOf = async ({ service }: TestProcess, id: string): Promise<MigrationItemView[]> => valueOf(await service.items(id, {}, { limit: 200, offset: 0 }))
const results = async (server: TestProcess, id: string): Promise<Record<string, string | null>> =>
  Object.fromEntries((await itemsOf(server, id)).map(({ title, state, reason }) => [title, reason ? `${state}: ${reason}` : state]))
const remarksOf = async (server: TestProcess, id: string): Promise<Array<[string, string[]]>> =>
  (await itemsOf(server, id)).flatMap(({ title, issues }) => (issues.length ? [[title, issues.map(({ code }) => code)]] : []))
type Files = Readonly<Record<string, string | Uint8Array>>
const importArchive = async (server: Setup, files: Files, target = {}, continues?: string) =>
  await run(server, (await stageArchive(server, zipOf(files), { target, continues })).id, 'apply')
/** A newer version of the archive that was imported last. */
const importNewer = async (server: Setup, files: Files, target = {}) => await importArchive(server, files, target, await lastImport(server))

describe('a dry run', () => {
  test('changes neither the wiki nor the source', async () => {
    const server = await setup()
    await create(server, 'taken', 'Mine')
    const before = wikiState(server)
    const archive = zipOf({ 'a.md': 'A [t](taken.md)', 'taken.md': 'Theirs', 'x.png': PNG })
    const job = await stageArchive(server, archive)
    expect(job).toMatchObject({ phase: 'stage', status: 'waiting', summary: { pages: { total: 2, created: 1, conflicts: 1 }, assets: { created: 1 } } })
    expect(wikiState(server)).toBe(before)
    expect(server.wiki.announcements).toEqual([])
    expect(filesOf(join(server.wiki.dir, 'assets'))).toEqual([])
    const stored = join(server.wiki.dir, 'migrations')
    const part = filesOf(stored).find((name) => name.endsWith('part-0'))!
    expect(readFileSync(join(stored, part)).equals(archive)).toBe(true)
  }, TIMEOUT_MS)
})

describe('importing again', () => {
  test('writes only what has changed in the source', async () => {
    const server = await setup()
    await importArchive(server, { 'a.md': 'A', 'b.md': 'B', 'c.md': 'C' })
    const revisions = rows(server, 'SELECT count(*) AS n FROM page_revisions')
    server.wiki.announcements.length = 0
    const same = await importNewer(server, { 'a.md': 'A', 'b.md': 'B', 'c.md': 'C' })
    expect(same.summary?.pages).toMatchObject({ total: 3, unchanged: 3, updated: 0, created: 0 })
    expect(rows(server, 'SELECT count(*) AS n FROM page_revisions')).toEqual(revisions)
    expect(server.wiki.announcements).toEqual([])

    const next = await importNewer(server, { 'a.md': 'A', 'b.md': 'B, longer', 'd.md': 'D' })
    expect(next.summary?.pages).toMatchObject({ total: 3, unchanged: 1, updated: 1, created: 1 })
    expect(server.wiki.announcements.map(({ action, path }) => `${action} ${path}`)).toEqual(['updated b', 'created d'])
    // It is no longer in the source, but deleting it is a decision for people.
    expect(await contentOf(server, 'c')).toBe('C')
  }, TIMEOUT_MS)

  test('finds pages that were moved here, and keeps what people wrote', async () => {
    const server = await setup()
    await importArchive(server, { 'a.md': 'A', 'b.md': 'B', 'gone.md': 'G' })
    valueOf(await server.wiki.services.pages.move('a', 'team/a', server.wiki.admin))
    await edit(server, 'b', 'B, by a person')
    valueOf(await server.wiki.services.pages.archive('gone', server.wiki.admin))
    const files = { 'a.md': 'A2', 'b.md': 'B2', 'gone.md': 'G2' }
    const kept = await importNewer(server, files)
    expect(await results(server, kept.id)).toEqual({ a: 'skipped: changed-here', b: 'skipped: changed-here', gone: 'skipped: target-deleted' })
    expect(kept.outcome).toBe('partial')
    expect(await contentOf(server, 'b')).toBe('B, by a person')

    await importNewer(server, files, { conflicts: 'replace' })
    expect(await contentOf(server, 'team/a')).toBe('A2')
    expect(await contentOf(server, 'a')).toBeNull()
    expect(await contentOf(server, 'b')).toBe('B2')
    expect(await contentOf(server, 'gone')).toBeNull()
  }, TIMEOUT_MS)

  test('leaves other pages alone unless it may replace them', async () => {
    const server = await setup()
    await create(server, 'a', 'Mine')
    await create(server, 'b', 'In the trash')
    valueOf(await server.wiki.services.pages.archive('b', server.wiki.admin))
    const kept = await importArchive(server, { 'a.md': 'Theirs', 'b.md': 'Theirs' })
    expect(await results(server, kept.id)).toEqual({ a: 'skipped: path-taken', b: 'skipped: path-in-trash' })
    expect(await contentOf(server, 'a')).toBe('Mine')
    const replaced = await importArchive(server, { 'a.md': 'Theirs', 'b.md': 'Theirs' }, { conflicts: 'replace' })
    expect(await results(server, replaced.id)).toEqual({ a: 'applied', b: 'skipped: path-in-trash' })
    expect(await contentOf(server, 'a')).toBe('Theirs')
  }, TIMEOUT_MS)
})

describe('an archive', () => {
  test('is another source unless an administrator says that it continues an earlier one', async () => {
    const server = await setup()
    const { service, wiki } = server
    const first = await importArchive(server, { 'README.md': 'Team A', 'logo.png': PNG }, { pathPrefix: 'team' })
    const other = await stageArchive(server, zipOf({ 'README.md': 'Team B', 'logo.png': PNG }), { target: { pathPrefix: 'team' } })
    expect(other).toMatchObject({ continues: null, summary: { pages: { conflicts: 1, updated: 0 }, assets: { created: 1, unchanged: 0 } } })
    await run(server, other.id, 'apply')
    expect(await results(server, other.id)).toEqual({ README: 'skipped: path-taken', 'logo.png': 'applied' })
    expect(await contentOf(server, 'team/readme')).toBe('Team A')

    const [, earlier] = await service.imported()
    expect(earlier).toMatchObject({ adapter: 'markdown-zip', name: first.name, pathPrefix: 'team', pages: 1, assets: 1 })
    const newer = await stageArchive(server, zipOf({ 'README.md': 'Team A, newer', 'logo.png': PNG }), { target: { pathPrefix: 'team' }, continues: earlier!.id })
    expect(newer).toMatchObject({ continues: { name: first.name }, summary: { pages: { updated: 1 }, assets: { unchanged: 1 } } })
    await run(server, newer.id, 'apply')
    expect(await contentOf(server, 'team/readme')).toBe('Team A, newer')
    expect(await service.create({ adapter: 'markdown-zip', continues: 'unknown' }, wiki.admin)).toMatchObject({ ok: false, error: { kind: 'validation', field: 'continues' } })
  }, TIMEOUT_MS)

  test('that replaced a page of another one gives it back as that one left it', async () => {
    const server = await setup()
    const first = await importArchive(server, { 'README.md': 'Team A' })
    const second = await importArchive(server, { 'README.md': 'Team B' }, { conflicts: 'replace' })
    expect(await contentOf(server, 'readme')).toBe('Team B')
    expect(await results(server, (await run(server, second.id, 'rollBack')).id)).toEqual({ README: 'withdrawn' })
    expect(await contentOf(server, 'readme')).toBe('Team A')
    expect(await results(server, (await run(server, first.id, 'rollBack')).id)).toEqual({ README: 'withdrawn' })
    expect(await contentOf(server, 'readme')).toBeNull()
  }, TIMEOUT_MS)

  test('does not bring back a file that was deleted here since the preview, or ever', async () => {
    const server = await setup()
    const files = { 'a.md': '![x](x.png)', 'x.png': PNG }
    await importArchive(server, files)
    const job = await stageArchive(server, zipOf(files), { continues: await lastImport(server) })
    expect(job.summary?.assets).toMatchObject({ unchanged: 1 })
    const { id: old } = rows(server, 'SELECT id FROM assets')[0]!
    valueOf(await server.wiki.services.assets.remove(String(old), server.wiki.admin))
    const before = await contentOf(server, 'a')
    expect(await run(server, job.id, 'apply')).toMatchObject({ outcome: 'partial', summary: { pages: { unchanged: 1 }, assets: { conflicts: 1, created: 0 } } })
    expect(rows(server, 'SELECT id FROM assets WHERE deleted_at IS NULL')).toEqual([])
    expect(await contentOf(server, 'a')).toBe(before)
    // The page is not written again, and the report says what its link has lost.
    expect(await remarksOf(server, job.id)).toContainEqual(['a', ['link-removed']])
  }, TIMEOUT_MS)
})

describe('a rollback', () => {
  test('takes back only what nobody has touched, and says what it left', async () => {
    const server = await setup()
    const { services, admin } = server.wiki
    await create(server, 'mine', 'Mine')
    await create(server, 'both', 'Before')
    await create(server, 'later', 'Before')
    const names = ['clean', 'edited', 'commented', 'moved', 'trashed', 'labelled', 'purged', 'both', 'later']
    const job = await importArchive(server, {
      ...Object.fromEntries(names.map((name) => [`${name}.md`, `Imported ${name}`])), 'used.png': PNG, 'other.png': Uint8Array.from([...PNG, 0]),
    }, { conflicts: 'replace' })
    expect(job.outcome).toBe('complete')

    await edit(server, 'edited', 'Better')
    valueOf(await services.comments.create('commented', { body: 'Thanks' }, admin))
    valueOf(await services.pages.move('moved', 'elsewhere', admin))
    valueOf(await services.pages.archive('trashed', admin))
    valueOf(await services.pages.update('labelled', { labels: ['important'] }, admin))
    valueOf(await services.pages.purge('purged', admin))
    await edit(server, 'later', 'Even later')
    const used = rows(server, "SELECT storage_name FROM assets WHERE filename = 'used.png'")[0]!.storage_name
    await edit(server, 'mine', `Mine ![](/assets/${used})`)

    const back = await run(server, job.id, 'rollBack')
    expect(await results(server, job.id)).toEqual({
      clean: 'withdrawn', both: 'withdrawn', 'other.png': 'withdrawn', purged: 'withdrawn: already-gone', edited: 'kept: changed-here',
      commented: 'kept: in-use', moved: 'kept: changed-here', trashed: 'kept: in-trash', labelled: 'kept: changed-here', later: 'kept: changed-here',
      'used.png': 'kept: in-use',
    })
    expect(back).toMatchObject({ outcome: 'partial', summary: { pages: { kept: 6, withdrawn: 3 }, assets: { kept: 1, withdrawn: 1 } } })
    expect(await contentOf(server, 'clean')).toBeNull()
    expect(await contentOf(server, 'edited')).toBe('Better')
    expect(await contentOf(server, 'elsewhere')).toBe('Imported moved')
    expect(await contentOf(server, 'both')).toBe('Before')
    expect(await contentOf(server, 'later')).toBe('Even later')
    expect(await contentOf(server, 'mine')).toStartWith('Mine')
  }, TIMEOUT_MS)

  test('keeps the files that something in the wiki still shows', async () => {
    const server = await setup()
    const { services, admin } = server.wiki
    const names = ['cover', 'comment', 'trash', 'template', 'logo', 'unused']
    const files = Object.fromEntries(names.map((name) => [`${name}.png`, PNG]))
    const job = await importArchive(server, { 'a.md': '---\ncoverUrl: cover.png\n---\nText', ...files })
    const urls = Object.fromEntries(rows(server, 'SELECT filename, storage_name FROM assets')
      .map(({ filename, storage_name: name }) => [String(filename).replace('.png', ''), `/assets/${name}`]))
    expect(valueOf(await services.pages.getByPath('a')).coverUrl).toBe(urls.cover!)
    await edit(server, 'a', 'By a person, with the same cover')
    await create(server, 'mine', 'Mine')
    valueOf(await services.comments.create('mine', { body: `See ![](${urls.comment})` }, admin))
    await create(server, 'old', `Old ![](${urls.trash})`)
    valueOf(await services.pages.archive('old', admin))
    valueOf(await services.templates.create(admin, { name: 'Template', content: `![](${urls.template})` }))
    valueOf(await services.settings.update(admin, { logoUrl: urls.logo }))

    const back = await run(server, job.id, 'rollBack')
    expect(await results(server, back.id)).toEqual({
      a: 'kept: changed-here', ...Object.fromEntries(names.map((name) => [`${name}.png`, 'kept: in-use'])), 'unused.png': 'withdrawn',
    })
    expect(rows(server, 'SELECT filename FROM assets WHERE deleted_at IS NOT NULL')).toEqual([{ filename: 'unused.png' }])
  }, TIMEOUT_MS)

  test('of a later job makes the earlier one current again', async () => {
    const server = await setup()
    const first = await importArchive(server, { 'a.md': 'One' })
    const second = await importNewer(server, { 'a.md': 'Two' })
    expect(await results(server, (await run(server, second.id, 'rollBack')).id)).toEqual({ a: 'withdrawn' })
    expect(await contentOf(server, 'a')).toBe('One')
    expect((await stageArchive(server, zipOf({ 'a.md': 'One' }), { continues: await lastImport(server) })).summary?.pages).toMatchObject({ unchanged: 1 })
    expect(await results(server, (await run(server, first.id, 'rollBack')).id)).toEqual({ a: 'withdrawn' })
    expect(await contentOf(server, 'a')).toBeNull()
  }, TIMEOUT_MS)

  test('of an earlier job leaves what a later one has written', async () => {
    const server = await setup()
    const first = await importArchive(server, { 'a.md': 'One' })
    await importNewer(server, { 'a.md': 'Two' })
    expect(await results(server, (await run(server, first.id, 'rollBack')).id)).toEqual({ a: 'kept: imported-again' })
    expect(await contentOf(server, 'a')).toBe('Two')
  }, TIMEOUT_MS)
})

describe('the plan', () => {
  test('can be changed page by page, and links follow', async () => {
    const server = await setup()
    const { service, wiki } = server
    const job = await stageArchive(server, zipOf({ 'a.md': '[B](b.md) [C](c.md)', 'b.md': 'B', 'c.md': 'C' }))
    const [, b, c] = await itemsOf(server, job.id)
    expect(valueOf(await service.decide(job.id, b!.id, { path: 'Moved Here/B' }, wiki.admin))).toMatchObject({ path: 'moved-here/b', action: 'create' })
    expect(valueOf(await service.decide(job.id, c!.id, { included: false }, wiki.admin))).toMatchObject({ included: false, action: 'none', reason: 'excluded' })
    expect(await service.decide(job.id, c!.id, { path: 'a' }, wiki.admin)).toMatchObject({ ok: false, error: { kind: 'conflict' } })
    expect(await service.decide('other', c!.id, { path: 'x' }, wiki.admin)).toMatchObject({ ok: false, error: { kind: 'not_found' } })
    const applied = await run(server, job.id, 'apply')
    expect(applied).toMatchObject({ outcome: 'partial', summary: { pages: { created: 2, leftOut: 1, lossy: 1 } } })
    expect(await contentOf(server, 'a')).toBe('[B](/moved-here/b) [C](c.md)')
    expect((await itemsOf(server, job.id))[0]?.issues).toMatchObject([{ code: 'link-excluded', position: 'c.md' }])
    expect(await service.decide(job.id, b!.id, { path: 'x' }, wiki.admin)).toMatchObject({ ok: false, error: { kind: 'conflict' } })
  }, TIMEOUT_MS)

  test('that sends an update to another path adds a page, and never touches the one that is there', async () => {
    const server = await setup()
    const { service, wiki } = server
    await create(server, 'docs/guide', 'By a person')
    const before = await wiki.services.pages.getByPath('docs/guide')
    const job = await stageArchive(server, zipOf({ 'guide.md': 'Imported' }), { target: { pathPrefix: 'docs', conflicts: 'replace' } })
    const [guide] = await itemsOf(server, job.id)
    expect(guide).toMatchObject({ path: 'docs/guide', action: 'update' })
    expect(valueOf(await service.decide(job.id, guide!.id, { path: 'docs/other' }, wiki.admin))).toMatchObject({ path: 'docs/other', action: 'create' })
    expect(await run(server, job.id, 'apply')).toMatchObject({ outcome: 'complete', summary: { pages: { created: 1, updated: 0 } } })
    expect(await contentOf(server, 'docs/other')).toBe('Imported')
    expect(await results(server, (await run(server, job.id, 'rollBack')).id)).toEqual({ guide: 'withdrawn' })
    expect(await contentOf(server, 'docs/other')).toBeNull()
    expect(await wiki.services.pages.getByPath('docs/guide')).toEqual(before)
  }, TIMEOUT_MS)

  test('adds a page when the one to update has been moved away since', async () => {
    const server = await setup()
    await create(server, 'docs/guide', 'By a person')
    const job = await stageArchive(server, zipOf({ 'guide.md': 'Imported' }), { target: { pathPrefix: 'docs', conflicts: 'replace' } })
    valueOf(await server.wiki.services.pages.move('docs/guide', 'docs/handbook', server.wiki.admin))
    expect(await run(server, job.id, 'apply')).toMatchObject({ outcome: 'complete', summary: { pages: { created: 1 } } })
    expect(await contentOf(server, 'docs/guide')).toBe('Imported')
    expect(await contentOf(server, 'docs/handbook')).toBe('By a person')
    expect(await results(server, (await run(server, job.id, 'rollBack')).id)).toEqual({ guide: 'withdrawn' })
    expect(await contentOf(server, 'docs/handbook')).toBe('By a person')
  }, TIMEOUT_MS)

  test('is made again right before writing, because the wiki may have changed', async () => {
    const server = await setup()
    const job = await stageArchive(server, zipOf({ 'a.md': 'Theirs' }))
    expect(job.summary?.pages.created).toBe(1)
    await create(server, 'a', 'Mine, just now')
    expect(await results(server, (await run(server, job.id, 'apply')).id)).toEqual({ a: 'skipped: path-taken' })
    expect(await contentOf(server, 'a')).toBe('Mine, just now')
  }, TIMEOUT_MS)

  test('gives pages of the same name different paths', async () => {
    const server = await setup()
    const job = await importArchive(server, { 'My Note.md': '1 [2](my-note.md)', 'my-note.md': '2' }, { pathPrefix: 'Team A' })
    expect((await itemsOf(server, job.id)).map(({ path }) => path)).toEqual(['team-a/my-note', 'team-a/my-note-2'])
    expect(await contentOf(server, 'team-a/my-note')).toBe('1 [2](/team-a/my-note-2)')
  }, TIMEOUT_MS)
})

describe('the outcome', () => {
  test('tells complete, lossy and partial apart', async () => {
    const outcomeOf = async (files: Record<string, string | Uint8Array>) => {
      const job = await importArchive(await setup(), files)
      return [job.status, job.outcome]
    }
    expect(await outcomeOf({ 'a.md': 'A' })).toEqual(['done', 'complete'])
    expect(await outcomeOf({ 'a.md': 'A', 'b.exe': 'x' })).toEqual(['done', 'lossy'])
    expect(await outcomeOf({ 'a.md': '---\naliases: x\n---\nA' })).toEqual(['done', 'lossy'])
    expect(await outcomeOf({ 'a.md': 'A', 'broken.png': 'not a picture' })).toEqual(['done', 'partial'])
  }, TIMEOUT_MS)
})

test('imported pages are cleaned like any other', async () => {
  const server = await setup()
  await importArchive(server, { 'a.md': 'Hi <script>alert(1)</script><img src=x onerror=alert(2)> [x](javascript:alert(3))\n\n<iframe src="https://example.com"></iframe>' })
  const page = valueOf(await server.wiki.services.pages.getByPath('a'))
  expect(page.renderedHtml).toContain('Hi')
  expect(page.renderedHtml).not.toMatch(/<(script|img|iframe)|href="javascript/i)
  expect(page.status).toBe('draft')
}, TIMEOUT_MS)

describe('uploads', () => {
  test('continue where they stopped, part by part', async () => {
    const server = await setup()
    const { service, wiki } = server
    const noise = crypto.getRandomValues(new Uint8Array(65_536))
    const archive = zipOf({ 'a.md': 'A', ...Object.fromEntries(Array.from({ length: 180 }, (_, index) => [`f${index}.txt`, Uint8Array.from([index, ...noise.map((byte) => byte ^ index)])])) })
    expect(archive.byteLength).toBeGreaterThan(SOURCE_PART_BYTES)
    const [first, second] = [archive.subarray(0, SOURCE_PART_BYTES), archive.subarray(SOURCE_PART_BYTES)]
    const { id } = valueOf(await service.create({ adapter: 'markdown-zip' }, wiki.admin))
    expect(await service.upload(id, SOURCE_PART_BYTES, second)).toMatchObject({ ok: false, error: { kind: 'conflict' } })
    expect(await service.upload(id, 5, second)).toMatchObject({ ok: false, error: { kind: 'validation' } })
    expect(valueOf(await service.upload(id, 0, first)).sourceSize).toBe(SOURCE_PART_BYTES)
    // The answer got lost, so the part comes again.
    expect(valueOf(await service.upload(id, 0, first)).sourceSize).toBe(SOURCE_PART_BYTES)
    expect(valueOf(await service.upload(id, SOURCE_PART_BYTES, second)).sourceSize).toBe(archive.byteLength)
    const checked = await run(server, id, 'check')
    expect(checked).toMatchObject({ status: 'waiting', inventory: { pages: 1, assets: 180 }, sourceHash: new Bun.CryptoHasher('sha256').update(archive).digest('hex') })
    expect(await service.upload(id, 0, first)).toMatchObject({ ok: false, error: { kind: 'conflict' } })
  }, TIMEOUT_MS)

  test('are refused above the limit, and noticed when they were changed on the disk', async () => {
    const small = await setup({ env: { maxSourceBytes: 100 } })
    const { id } = valueOf(await small.service.create({ adapter: 'markdown-zip' }, small.wiki.admin))
    expect(await small.service.upload(id, 0, new Uint8Array(101))).toMatchObject({ ok: false, error: { kind: 'validation' } })

    const server = await setup()
    const job = await stageArchive(server, zipOf({ 'a.md': 'A' }))
    const other = valueOf(await server.service.create({ adapter: 'markdown-zip' }, server.wiki.admin))
    valueOf(await server.service.upload(other.id, 0, zipOf({ 'a.md': 'A' })))
    const stored = join(server.wiki.dir, 'migrations')
    for (const name of filesOf(stored).filter((file) => file.endsWith('part-0'))) await Bun.write(join(stored, name), zipOf({ 'evil.md': 'E' }))
    expect(await run(server, other.id, 'check')).toMatchObject({ status: 'failed', reason: 'source-changed' })
    expect(job.status).toBe('waiting')
  }, TIMEOUT_MS)

  test('of a harmful archive end in the check', async () => {
    const server = await setup({ env: { maxItems: 1 } })
    const { service, wiki } = server
    const check = async (archive: Uint8Array) => {
      const { id } = valueOf(await service.create({ adapter: 'markdown-zip' }, wiki.admin))
      valueOf(await service.upload(id, 0, archive))
      return await run(server, id, 'check')
    }
    expect(await check(zipOf({ '../a.md': 'x' }))).toMatchObject({ status: 'failed', reason: 'unsafe-path', actions: ['resume', 'delete'] })
    expect(await check(zipOf({ 'a.md': 'x'.repeat(50 * 1024 * 1024) }))).toMatchObject({ status: 'failed', reason: 'expansion-ratio' })
    const nothing = await check(zipOf({ 'x.png': PNG }))
    expect(nothing).toMatchObject({ status: 'waiting', actions: ['delete'], inventory: { findings: [{ severity: 'blocker', code: 'no-pages' }] } })
    expect(await service.prepare(nothing.id, wiki.admin)).toMatchObject({ ok: false, error: { kind: 'conflict' } })
    const many = await check(zipOf({ 'a.md': 'x', 'b.md': 'x' }))
    expect(await run(server, many.id, 'prepare')).toMatchObject({ status: 'failed', reason: 'too-many-items' })
  }, TIMEOUT_MS)
})

interface Remote {
  readonly fail: { next: Error | null }
  readonly items: MigrationItem[]
}

const SECRET = 'ATATT-top/secret+token=='

/** A source behind an API whose adapter is careless with its credentials. */
const remoteAdapter = ({ fail, items }: Remote): ConnectionAdapter<null> => ({
  id: 'remote',
  version: 1,
  input: 'connection',
  fields: [{ name: 'address', kind: 'url', required: true }, { name: 'space', kind: 'text' }, { name: 'token', kind: 'secret', required: true }],
  capabilities: [],
  parseOptions: () => ok(null),
  async preflight({ http, secrets }) {
    await http.get(`https://example.com/?token=${secrets.token}`, { headers: { authorization: `Bearer ${secrets.token}` } })
    return {
      sourceId: 'remote-1', pages: items.length, assets: 0, unsupported: 0, bytes: 0,
      findings: [{ severity: 'info', code: 'hello', message: `Signed in with ${secrets.token}` }],
    }
  },
  async *read({ secrets }, cursor) {
    for (let at = Number(cursor ?? 0); at < items.length; at += 1) {
      const error = fail.next
      fail.next = null
      if (error) throw error
      yield { items: [items[at]!], cursor: `${at + 1}` }
    }
    if (secrets.token !== SECRET) throw new Error('No token')
  },
})

const remoteSetup = async (items: MigrationItem[], options: ProcessOptions = {}) => {
  const remote: Remote = { fail: { next: null }, items }
  const server = await setup({ adapters: [remoteAdapter(remote)], fetcher: async () => new Response('fine'), ...options })
  const create_ = async () => valueOf(await server.service.create({
    adapter: 'remote', name: 'Remote', options: { address: 'https://example.com' }, secrets: { token: SECRET },
  }, server.wiki.admin))
  return { ...server, remote, create: create_ }
}
const page = (id: string, more: object = {}): MigrationItem => ({ kind: 'page', externalId: id, title: id, path: id, content: id, ...more })
const dueNow = ({ db }: Setup): void => { db.$client.exec('UPDATE migration_jobs SET next_attempt_at = 0') }

describe('credentials', () => {
  test('are nowhere in plain text, whatever an adapter does with them', async () => {
    const link = `https://example.com/file?token=${encodeURIComponent(SECRET)}`
    const server = await remoteSetup([
      page('a', { content: `Copied: ${SECRET}`, url: link, issues: [{ severity: 'lossy', code: 'x', message: `Asked ${link}` }], metadata: { by: SECRET } }),
      { kind: 'unreadable', of: 'page', externalId: 'b', title: 'b', code: 'refused', message: `Bearer ${SECRET} was refused` },
      { kind: 'asset', externalId: 'c', title: 'c', filename: 'c.png', load: () => { throw new MigrationSourceError('gone', `No file at ${link}`) } },
    ])
    const { service, wiki } = server
    const { id } = await server.create()
    server.remote.fail.next = new MigrationSourceError('denied', `403 for ${link} with Basic ${Buffer.from(SECRET).toString('base64')}`)
    await run(server, id, 'check')
    expect(await run(server, id, 'prepare')).toMatchObject({ status: 'failed', reason: 'denied' })
    server.remote.fail.next = new Error(`socket closed, token ${SECRET}`)
    await run(server, id, 'resume')
    dueNow(server)
    await workOff(server)
    expect(valueOf(await service.get(id))).toMatchObject({ phase: 'stage', status: 'waiting' })

    const texts = async (): Promise<string> => {
      const parts = [JSON.stringify(wiki.logs), JSON.stringify(valueOf(await service.get(id))), JSON.stringify(await itemsOf(server, id))]
      for (const name of tablesOf(server, /^sqlite_/)) parts.push(JSON.stringify(rows(server, `SELECT * FROM "${name}"`)))
      for (const format of ['json', 'csv', 'html'] as const) for await (const part of valueOf(await service.report(id, format, 'en')).parts) parts.push(part)
      for await (const part of valueOf(await service.logText(id)).parts) parts.push(part)
      for (const file of filesOf(wiki.dir)) if (!['assets', 'migrations'].includes(file)) parts.push(readFileSync(join(wiki.dir, file), 'latin1'))
      return parts.join('\n')
    }
    const expectNoSecret = async () => {
      const all = await texts()
      expect(all).toContain('[redacted]')
      for (const form of [SECRET, encodeURIComponent(SECRET), Buffer.from(SECRET).toString('base64').slice(0, -4), Buffer.from(SECRET).toString('base64url').slice(0, -4)]) {
        expect(all).not.toContain(form)
      }
    }
    await expectNoSecret()
    expect(rows(server, 'SELECT credentials FROM migration_jobs')[0]!.credentials).toStartWith('v1.')
    await run(server, id, 'apply')
    await expectNoSecret()
    expect(await contentOf(server, 'a')).toBe('Copied: [redacted]')
    // Nothing needs them any more.
    expect(rows(server, 'SELECT credentials FROM migration_jobs')).toEqual([{ credentials: null }])
  }, TIMEOUT_MS)

  test('are refused in other fields, when they are too short, and without a lasting secret', async () => {
    const { service, wiki } = await remoteSetup([])
    const refused = async (input: object) => {
      const result = await service.create({ adapter: 'remote', options: { address: 'https://example.com' }, secrets: { token: SECRET }, ...input }, wiki.admin)
      return result.ok ? null : [result.error.kind, 'field' in result.error ? result.error.field : null]
    }
    expect(await refused({})).toBeNull()
    expect(await refused({ options: { address: 'https://me:pass@example.com' } })).toEqual(['validation', 'address'])
    expect(await refused({ options: { address: `https://example.com/?t=${encodeURIComponent(SECRET)}` } })).toEqual(['validation', 'address'])
    expect(await refused({ options: { address: 'https://example.com', space: SECRET } })).toEqual(['validation', 'space'])
    expect(await refused({ options: { address: 'https://example.com', token: SECRET } })).toEqual(['validation', 'token'])
    expect(await refused({ options: { address: 'ftp://example.com' } })).toEqual(['validation', 'address'])
    expect(await refused({ options: {} })).toEqual(['validation', 'address'])
    expect(await refused({ secrets: {} })).toEqual(['validation', 'token'])
    expect(await refused({ secrets: { token: 'abc' } })).toEqual(['validation', 'token'])
    const open_ = await remoteSetup([], { env: { secret: null } })
    expect(await open_.service.create({ adapter: 'remote', options: { address: 'https://example.com' }, secrets: { token: SECRET } }, open_.wiki.admin))
      .toMatchObject({ ok: false, error: { kind: 'conflict' } })
  }, TIMEOUT_MS)
})

describe('trouble', () => {
  test('that passes makes a job wait, longer each time, and then ask for a person', async () => {
    const server = await remoteSetup([page('a'), page('b')])
    const { id } = await server.create()
    await run(server, id, 'check')
    server.remote.fail.next = new MigrationSourceError('source-busy', 'Later', { retryable: true, retryAfterMs: 3_600_000 })
    const waiting = await run(server, id, 'prepare')
    expect(waiting).toMatchObject({ phase: 'stage', status: 'active', reason: 'source-busy' })
    expect(waiting.retryAt! - Date.now()).toBeGreaterThan(3_500_000)
    for (let attempt = 2; attempt <= 5; attempt += 1) {
      server.remote.fail.next = new MigrationSourceError('source-busy', 'Later', { retryable: true })
      dueNow(server)
      await workOff(server)
    }
    expect(valueOf(await server.service.get(id))).toMatchObject({ status: 'failed', reason: 'source-busy', actions: ['resume', 'delete'] })
    expect(await run(server, id, 'resume')).toMatchObject({ phase: 'stage', status: 'waiting', summary: { pages: { created: 2 } } })
  }, TIMEOUT_MS)

  test('with one page does not keep the others out', async () => {
    let isBroken = true
    const server = await setup({
      wrap: (part, name) => (name !== 'target' ? part : new Proxy(part, {
        get(object, key) {
          const value: unknown = Reflect.get(object, key)
          if (key !== 'createPage' || typeof value !== 'function') return value
          return (...args: unknown[]) => {
            if (isBroken && (args[1] as { path: string }).path === 'b') throw new Error('disk full')
            return value.apply(object, args) as unknown
          }
        },
      })),
    })
    const { id } = await stageArchive(server, zipOf({ 'a.md': 'A', 'b.md': 'B', 'c.md': 'C' }))
    await run(server, id, 'apply')
    for (let attempt = 0; attempt < 3; attempt += 1) {
      dueNow(server)
      await workOff(server)
    }
    const partial = valueOf(await server.service.get(id))
    expect(partial).toMatchObject({ status: 'done', outcome: 'partial', retryable: 1, summary: { pages: { created: 2, failed: 1 } } })
    expect(partial.actions).toEqual(['resume', 'roll-back', 'delete'])
    expect(await results(server, id)).toEqual({ a: 'applied', b: 'failed: write-failed', c: 'applied' })
    expect(valueOf(await server.service.log(id, 0, 100)).map(({ code }) => code)).toContain('item-failed')
    isBroken = false
    expect(await run(server, id, 'resume')).toMatchObject({ status: 'done', outcome: 'complete', retryable: 0 })
    expect(await contentOf(server, 'b')).toBe('B')
  }, TIMEOUT_MS)

  test('is reported when an administrator has lost the right to import', async () => {
    const server = await setup()
    const { id } = await stageArchive(server, zipOf({ 'a.md': 'A' }))
    valueOf(await server.service.apply(id, true, { id: 'former', role: 'admin' }))
    await workOff(server)
    expect(valueOf(await server.service.get(id))).toMatchObject({ phase: 'apply', status: 'failed', reason: 'actor' })
    expect(await contentOf(server, 'a')).toBeNull()
    expect(await run(server, id, 'resume')).toMatchObject({ status: 'done', outcome: 'complete' })
  }, TIMEOUT_MS)
})

describe('cancelling', () => {
  test('stops at once, keeps what is done, and can be undone or continued', async () => {
    const server = await setup()
    const { service, wiki, runner } = server
    const { id } = await stageArchive(server, zipOf(Object.fromEntries(Array.from({ length: 30 }, (_, index) => [`p${index + 10}.md`, `${index}`]))))
    valueOf(await service.apply(id, true, wiki.admin))
    const working = runner.runNext()
    while (wiki.announcements.length < 5) await Bun.sleep(1)
    valueOf(await service.cancel(id, wiki.admin))
    await working
    const cancelled = valueOf(await service.get(id))
    expect(cancelled).toMatchObject({ phase: 'apply', status: 'cancelled', actions: ['resume', 'roll-back', 'delete'] })
    const written = rows(server, 'SELECT count(*) AS n FROM pages')[0]!.n as number
    expect(written).toBeGreaterThanOrEqual(5)
    expect(written).toBeLessThan(30)
    expect(await run(server, id, 'resume')).toMatchObject({ status: 'done', outcome: 'complete', summary: { pages: { created: 30 } } })
    expect(new Set(wiki.announcements.map(({ eventId }) => eventId)).size).toBe(30)
  }, TIMEOUT_MS)

  test('and rolling back leaves the wiki as it was', async () => {
    const server = await setup()
    const { service, wiki, runner } = server
    await create(server, 'mine', 'Mine')
    const before = await contentOf(server, 'mine')
    const { id } = await stageArchive(server, zipOf(Object.fromEntries(Array.from({ length: 30 }, (_, index) => [`p${index + 10}.md`, `${index}`]))))
    valueOf(await service.apply(id, true, wiki.admin))
    // Nothing works on it yet.
    expect(valueOf(await service.cancel(id, wiki.admin)).status).toBe('cancelled')
    valueOf(await service.resume(id, wiki.admin))
    const working = runner.runNext()
    while (wiki.announcements.length < 5) await Bun.sleep(1)
    valueOf(await service.cancel(id, wiki.admin))
    await working
    expect(await run(server, id, 'rollBack')).toMatchObject({ status: 'done', outcome: 'complete', summary: { pages: { withdrawn: 30, created: 0 } } })
    expect(rows(server, 'SELECT path FROM pages')).toEqual([{ path: 'mine' }])
    expect(await contentOf(server, 'mine')).toBe(before)
  }, TIMEOUT_MS)
})

describe('what only some people may see in the source', () => {
  test('stays out until an administrator lets it in', async () => {
    const server = await remoteSetup([page('open'), page('secret', { restricted: true })])
    const { service, wiki } = server
    const { id } = await server.create()
    await run(server, id, 'check')
    expect((await run(server, id, 'prepare')).summary?.pages).toMatchObject({ created: 1, leftOut: 1 })
    expect(await results(server, id)).toEqual({ open: 'staged', secret: 'staged: restricted' })
    const applied = await run(server, id, 'apply')
    expect(applied.outcome).toBe('partial')
    expect(await contentOf(server, 'secret')).toBeNull()

    const again = await server.create()
    await run(server, again.id, 'check')
    await run(server, again.id, 'prepare')
    const secret = (await itemsOf(server, again.id)).find(({ title }) => title === 'secret')!
    expect(valueOf(await service.decide(again.id, secret.id, { included: true }, wiki.admin))).toMatchObject({ action: 'create', reason: null })
    expect((await run(server, again.id, 'apply')).summary?.pages).toMatchObject({ created: 1, unchanged: 1 })
    expect(await contentOf(server, 'secret')).toBe('secret')
  }, TIMEOUT_MS)
})

describe('jobs that are over', () => {
  test('lose their content after a while, but not their report', async () => {
    const server = await setup({ env: { retentionDays: 1 } })
    const { service, runner, wiki, db } = server
    const { id } = await importArchive(server, { 'a.md': 'A', 'x.png': PNG })
    const stored = join(wiki.dir, 'migrations')
    await runner.cleanUp()
    expect(filesOf(stored)).not.toEqual([])
    db.$client.exec(`UPDATE migration_jobs SET updated_at = ${Date.now() - 2 * 24 * 60 * 60_000}`)
    await runner.cleanUp()
    expect(filesOf(stored)).toEqual([])
    expect(rows(server, 'SELECT max(length(data)) AS n FROM migration_items')).toEqual([{ n: 0 }])
    const job = valueOf(await service.get(id))
    expect(job).toMatchObject({ outcome: 'complete', actions: ['delete'], summary: { pages: { created: 1 } } })
    expect(await service.rollBack(id, wiki.admin)).toMatchObject({ ok: false, error: { kind: 'conflict' } })
    expect(await contentOf(server, 'a')).toBe('A')
  }, TIMEOUT_MS)

  test('can be deleted, with their files but without their pages', async () => {
    const server = await setup()
    const { service, wiki } = server
    const { id } = await importArchive(server, { 'a.md': 'A' })
    const staged = await stageArchive(server, zipOf({ 'b.md': 'B', 'x.png': PNG }))
    expect(valueOf(await service.remove(id, wiki.admin))).toEqual({ id })
    expect(valueOf(await service.remove(staged.id, wiki.admin))).toEqual({ id: staged.id })
    expect(await service.list({ limit: 10, offset: 0 })).toEqual({ total: 0, jobs: [] })
    expect(filesOf(join(wiki.dir, 'migrations'))).toEqual([])
    expect(rows(server, 'SELECT count(*) AS n FROM migration_items')).toEqual([{ n: 0 }])
    expect(await contentOf(server, 'a')).toBe('A')
  }, TIMEOUT_MS)

  test('make room for new ones: only so many can be open', async () => {
    const { service, wiki } = await setup()
    for (let count = 0; count < 20; count += 1) valueOf(await service.create({ adapter: 'markdown-zip' }, wiki.admin))
    expect(await service.create({ adapter: 'markdown-zip' }, wiki.admin)).toMatchObject({ ok: false, error: { kind: 'conflict' } })
  }, TIMEOUT_MS)
})

test('the report names every item in three formats', async () => {
  const server = await setup()
  const { id } = await importArchive(server, { '=cmd().md': '---\ntitle: "=HYPERLINK(1)"\n---\n<b>&', 'b.exe': 'x', 'c.png': 'broken' })
  const read = async (format: 'json' | 'csv' | 'html', language: 'en' | 'ja' = 'en') => {
    let text = ''
    for await (const part of valueOf(await server.service.report(id, format, language)).parts) text += part
    return text
  }
  const json = JSON.parse(await read('json')) as { reportVersion: number; job: { outcome: string }; items: Array<{ result: string }> }
  expect(json).toMatchObject({ reportVersion: 1, job: { outcome: 'partial' } })
  expect(json.items.map(({ result }) => result)).toEqual(['created', 'unsupported', 'failed'])
  const csv = await read('csv')
  expect(csv.split('\r\n')).toHaveLength(5)
  expect(csv).toContain('"\'=HYPERLINK(1)"')
  const html = await read('html', 'ja')
  expect(html).toContain('<html lang="ja">')
  expect(html).toContain('インポートの報告')
  expect(html).toContain('=HYPERLINK(1)')
}, TIMEOUT_MS)
