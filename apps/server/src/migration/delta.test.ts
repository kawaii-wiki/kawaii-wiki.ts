/** Running an import again: only what changed is written, and nothing that people did here is undone. */
import { afterEach, describe, expect, test } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createDb, type DB } from '../db/client.ts'
import { createSqliteDatabaseAdapter } from '../http/database-adapter.ts'
import { restrictionRecord } from '../repositories/page-restrictions.ts'
import { migrationAdapters } from './adapters/index.ts'
import { CLOUD, cloudSite, EMAIL, entitiesXml, TOKEN, xmlExport } from './confluence/test-space.ts'
import type { MigrationJobInput } from './service.ts'
import {
  createTestProcess, createTestWiki, lastImport, PNG, run, stageArchive, valueOf, zipOf, type ProcessOptions, type TestProcess,
} from './test-support.ts'
import type { MigrationItemView } from './views.ts'

const TIMEOUT_MS = 60_000
const open: Array<{ db: DB; dir: string }> = []

type Setup = TestProcess & { readonly db: DB }

const setup = async (options: ProcessOptions = {}): Promise<Setup> => {
  const dir = mkdtempSync(join(tmpdir(), 'migration-delta-'))
  const db = createDb(':memory:')
  open.push({ db, dir })
  const wiki = await createTestWiki(createSqliteDatabaseAdapter(db), dir)
  return { ...createTestProcess(wiki, options), db }
}

afterEach(() => {
  for (const { db, dir } of open.splice(0)) {
    db.$client.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

type Files = Readonly<Record<string, string | Uint8Array>>

const importArchive = async (server: Setup, files: Files, target: MigrationJobInput['target'] = {}, continues?: string) =>
  await run(server, (await stageArchive(server, zipOf(files), { target, continues })).id, 'apply')
const planNewer = async (server: Setup, files: Files, target: MigrationJobInput['target'] = {}) =>
  await stageArchive(server, zipOf(files), { target, continues: await lastImport(server) })
const importNewer = async (server: Setup, files: Files, target: MigrationJobInput['target'] = {}) =>
  await run(server, (await planNewer(server, files, target)).id, 'apply')

const itemsOf = async ({ service }: TestProcess, id: string): Promise<MigrationItemView[]> =>
  valueOf(await service.items(id, {}, { limit: 200, offset: 0 }))
const outcomeOf = async (server: TestProcess, id: string): Promise<Record<string, string>> =>
  Object.fromEntries((await itemsOf(server, id)).map(({ title, result, reason, issues }) =>
    [title, [result, reason, ...issues.map(({ code }) => code)].filter(Boolean).join(' ')]))
const itemNamed = async (server: TestProcess, id: string, title: string): Promise<MigrationItemView> =>
  (await itemsOf(server, id)).find((item) => item.title === title)!

const pageOf = async ({ wiki }: Setup, path: string) => {
  const page = await wiki.services.pages.getByPath(path)
  return page.ok ? page.value : null
}
const contentOf = async (server: Setup, path: string): Promise<string | null> => (await pageOf(server, path))?.content ?? null
const edit = async ({ wiki }: Setup, path: string, content: string) => valueOf(await wiki.services.pages.update(path, { content }, wiki.admin))
const rows = ({ db }: Setup, sql: string): Array<Record<string, unknown>> => db.$client.prepare(sql).all() as Array<Record<string, unknown>>
const filesOf = (server: Setup): unknown[] => rows(server, 'SELECT filename, deleted_at IS NULL AS live FROM assets ORDER BY filename, live')

/** Everything that an import could add to: pages, their versions, comments, files, restrictions and who is told. */
const tracesOf = (server: Setup): Record<string, unknown> => Object.fromEntries([
  'pages', 'page_revisions', 'page_comments', 'assets', 'page_restrictions', 'content_attributions', 'content_origins', 'notifications',
  'page_redirects', 'page_reviews',
].map((table) => [table, rows(server, `SELECT * FROM ${table} ORDER BY 1, 2`).map((row) => ({ ...row, imported_at: 0, job_id: '' }))]))

/** The XML export with one more attachment, on the home page (100) or on the guide (101). */
const withAttachment = (
  pageId: string, name: string, xml = entitiesXml(), bytes: Uint8Array = PNG, more: Files = {},
): Uint8Array => xmlExport({
  'entities.xml': xml.replace('</hibernate-generic>', [
    `<object class="Attachment" package="x"><id name="id">320</id><property name="title"><![CDATA[${name}]]></property>`,
    `<property name="version"><![CDATA[1]]></property><property name="containerContent" class="Page" package="x"><id name="id">${pageId}</id></property>`,
    '<property name="contentStatus"><![CDATA[current]]></property></object></hibernate-generic>',
  ].join('')),
  [`attachments/${pageId}/320/1`]: bytes,
  ...more,
})

/** The export in which the home page shows the picture of the guide as well, from a copy of its own. */
const SHOWN = '<p><ac:image><ri:attachment ri:filename="diagram.png" /></ac:image></p>'
const sharing = (xml = entitiesXml(), bytes: Uint8Array = PNG, more: Files = {}): Uint8Array => withAttachment(
  '100', 'diagram.png', xml.replace('<p>Welcome. See', `${SHOWN}<p>Welcome. See`), bytes, { 'attachments/101/300/2': bytes, ...more },
)
const PICTURE = /!\[diagram\.png\]\(\/assets\/[^)]+\)/

/** The export with one more page, which has a copy of the picture too. */
const withCopy = (xml: string): string => xml.replace('</hibernate-generic>', [
  `<object class="BodyContent" package="x"><id name="id">9130</id><property name="body"><![CDATA[${SHOWN}]]></property>`,
  '<property name="content" class="Page" package="x"><id name="id">130</id></property><property name="bodyType"><![CDATA[2]]></property></object>',
  '<object class="Page" package="x"><id name="id">130</id><property name="title"><![CDATA[Copy]]></property>',
  '<property name="space" class="Space" package="x"><id name="id">1</id></property><collection name="bodyContents" class="java.util.Collection">',
  '<element class="BodyContent" package="x"><id name="id">9130</id></element></collection><property name="version"><![CDATA[1]]></property>',
  '<property name="contentStatus"><![CDATA[current]]></property></object>',
  '<object class="Attachment" package="x"><id name="id">330</id><property name="title"><![CDATA[diagram.png]]></property>',
  '<property name="version"><![CDATA[1]]></property><property name="containerContent" class="Page" package="x"><id name="id">130</id></property>',
  '<property name="contentStatus"><![CDATA[current]]></property></object></hibernate-generic>',
].join(''))

describe('an unchanged re-run', () => {
  test.each([false, true])('of a Confluence site writes no version and tells nobody (restrictions carried over: %p)', async (mapRestrictions) => {
    const server = await setup({ adapters: migrationAdapters, fetcher: cloudSite().fetcher })
    const job = async () => {
      const { id } = valueOf(await server.service.create({
        adapter: 'confluence-cloud',
        options: { baseUrl: CLOUD, spaces: 'DOCS', email: EMAIL, history: true },
        secrets: { token: TOKEN },
        target: { mapRestrictions },
      }, server.wiki.admin))
      await run(server, id, 'check')
      await run(server, id, 'prepare')
      return await run(server, id, 'apply')
    }
    await job()
    const before = tracesOf(server)
    expect((before.page_comments as unknown[]).length).toBe(3)
    expect(server.wiki.announcements.length).toBeGreaterThan(0)
    server.wiki.announcements.length = 0

    const again = await job()
    expect(again.summary).toMatchObject({ pages: { created: 0, updated: 0 }, assets: { created: 0, updated: 0 } })
    expect(server.wiki.announcements).toEqual([])
    expect(tracesOf(server)).toEqual(before)
  }, TIMEOUT_MS)
})

describe('what was deleted here', () => {
  const FIRST = { 'a.md': 'See [b](b.md) and [c](c.md). ![x](x.png)', 'b.md': 'B', 'c.md': 'C', 'x.png': PNG }
  const NEWER = { ...FIRST, 'b.md': 'B, changed', 'c.md': 'C, changed', 'x.png': new Uint8Array([...PNG, 0]), 'd.md': 'New' }

  test.each(['keep', 'replace', 'review'] as const)('is not brought back, whatever the source changes (%s)', async (conflicts) => {
    const server = await setup()
    const { services, admin } = server.wiki
    await importArchive(server, FIRST)
    // One in the trash, one gone for good, and a file that was thrown away.
    valueOf(await services.pages.remove('b', admin))
    valueOf(await services.pages.remove('c', admin))
    valueOf(await services.pages.purge('c', admin))
    valueOf(await services.assets.remove(String(rows(server, 'SELECT id FROM assets')[0]!.id), admin))
    const before = await contentOf(server, 'a')

    const staged = await planNewer(server, NEWER, { conflicts })
    const expected = {
      a: 'unchanged unchanged link-removed link-removed link-removed', b: 'conflicts target-deleted', c: 'conflicts target-deleted', d: 'created',
      'x.png': 'conflicts target-deleted',
    }
    // The preview says so already, also about the links of the page that comes first.
    expect(await outcomeOf(server, staged.id)).toMatchObject({ b: expected.b, c: expected.c, 'x.png': expected['x.png'] })
    const done = await run(server, staged.id, 'apply')
    expect(await outcomeOf(server, done.id)).toEqual(expected)
    expect(done.outcome).toBe('partial')
    expect(await contentOf(server, 'a')).toBe(before)
    expect(await pageOf(server, 'b')).toBeNull()
    expect(await pageOf(server, 'c')).toBeNull()
    expect(filesOf(server)).toEqual([{ filename: 'x.png', live: 0 }])
  }, TIMEOUT_MS)

  test('is not brought back as a new file of a deleted page, or as a copy of a deleted file', async () => {
    const server = await setup({ adapters: migrationAdapters })
    const { services, admin } = server.wiki
    const stage = async (archive: Uint8Array, continues?: string) => await stageArchive(server, archive, { adapter: 'confluence-xml', continues })
    const filesIn = async (id: string) =>
      (await itemsOf(server, id)).filter(({ kind }) => kind === 'asset').map(({ title, reason }) => `${title} ${reason}`).sort()
    // The home page and the guide have the same file, and one copy does for both.
    const twice = withAttachment('100', 'diagram.png')
    await run(server, (await stage(twice)).id, 'apply')
    expect(filesOf(server)).toEqual([{ filename: 'diagram.png', live: 1 }])

    // It is thrown away here: the copy does not stand in for it.
    valueOf(await services.assets.remove(String(rows(server, 'SELECT id FROM assets')[0]!.id), admin))
    const copy = await run(server, (await stage(twice, await lastImport(server))).id, 'apply')
    expect(await filesIn(copy.id)).toEqual(['diagram.png target-deleted', 'diagram.png target-deleted'])

    // The page is deleted here, and the source has a new file on it.
    valueOf(await services.pages.remove('docs/guide', admin))
    const added = await run(server, (await stage(withAttachment('101', 'other.png'), await lastImport(server))).id, 'apply')
    expect(await filesIn(added.id)).toEqual(['diagram.png target-deleted', 'other.png target-deleted'])
    expect(filesOf(server)).toEqual([{ filename: 'diagram.png', live: 0 }])
  }, TIMEOUT_MS)

  test('does not take the picture from the pages that stay, when another page with it is deleted here', async () => {
    const server = await setup({ adapters: migrationAdapters })
    const { services, admin } = server.wiki
    const stage = async (archive: Uint8Array, continues?: string) => await stageArchive(server, archive, { adapter: 'confluence-xml', continues })
    await run(server, (await stage(sharing())).id, 'apply')
    const picture = PICTURE.exec(await contentOf(server, 'docs/guide') ?? '')![0]
    valueOf(await services.pages.remove('docs', admin))

    // The guide changes, and a new page shows the same picture.
    const newer = sharing(withCopy(entitiesXml().replace('<p>Back ', '<p>News.</p><p>Back ')), PNG, { 'attachments/130/330/1': PNG })
    const done = await run(server, (await stage(newer, await lastImport(server))).id, 'apply')
    expect((await itemsOf(server, done.id)).filter(({ kind }) => kind === 'asset').map(({ reason }) => reason).sort())
      .toEqual(['duplicate', 'duplicate', 'target-deleted'])
    expect(await contentOf(server, 'docs/guide')).toContain('News.')
    expect(await contentOf(server, 'docs/guide')).toContain(picture)
    expect(await contentOf(server, 'docs/copy')).toContain(picture)
    expect(filesOf(server)).toEqual([{ filename: 'diagram.png', live: 1 }])
  }, TIMEOUT_MS)

  test('keeps no older picture in place of a newer one for a page that stays', async () => {
    const server = await setup({ adapters: migrationAdapters })
    const { services, admin } = server.wiki
    const stage = async (archive: Uint8Array, continues?: string) => await stageArchive(server, archive, { adapter: 'confluence-xml', continues })
    await run(server, (await stage(sharing())).id, 'apply')
    const picture = PICTURE.exec(await contentOf(server, 'docs/guide') ?? '')![0]
    valueOf(await services.pages.remove('docs', admin))

    const done = await run(server, (await stage(sharing(entitiesXml(), new Uint8Array([...PNG, 0])), await lastImport(server))).id, 'apply')
    expect((await itemsOf(server, done.id)).filter(({ kind }) => kind === 'asset').map(({ result }) => result).sort())
      .toEqual(['conflicts', 'created'])
    const guide = await contentOf(server, 'docs/guide')
    expect(PICTURE.exec(guide ?? '')![0]).not.toBe(picture)
    expect(filesOf(server)).toEqual([{ filename: 'diagram.png', live: 1 }, { filename: 'diagram.png', live: 1 }])
  }, TIMEOUT_MS)

  test('does not keep a page from getting a new version of its picture, when what it links to was deleted here', async () => {
    const server = await setup()
    const { services, admin } = server.wiki
    const files = { 'a.md': 'See [b](b.md). ![x](x.png)', 'b.md': 'B', 'x.png': PNG }
    await importArchive(server, files)
    const before = await contentOf(server, 'a')
    valueOf(await services.pages.remove('b', admin))

    const newer = { ...files, 'x.png': new Uint8Array([...PNG, 0]) }
    expect(await outcomeOf(server, (await importNewer(server, newer)).id)).toMatchObject({ a: 'updated link-removed', 'x.png': 'created' })
    expect(await contentOf(server, 'a')).not.toBe(before)
    // And the next run leaves it alone.
    expect(await outcomeOf(server, (await importNewer(server, newer)).id)).toMatchObject({ a: 'unchanged unchanged link-removed' })
  }, TIMEOUT_MS)

  test('can be imported anew once the import that brought it is rolled back', async () => {
    const server = await setup()
    const { services, admin } = server.wiki
    const first = await importArchive(server, { 'a.md': 'A' })
    valueOf(await services.pages.remove('a', admin))
    valueOf(await services.pages.purge('a', admin))
    expect((await importNewer(server, { 'a.md': 'A' })).summary?.pages).toMatchObject({ conflicts: 1 })
    expect(await outcomeOf(server, (await run(server, first.id, 'rollBack')).id)).toEqual({ a: 'withdrawn already-gone' })
    expect((await importArchive(server, { 'a.md': 'A' })).summary?.pages).toMatchObject({ created: 1 })
    expect(await contentOf(server, 'a')).toBe('A')
  }, TIMEOUT_MS)
})

describe('a conflict', () => {
  const FIRST = { 'a.md': 'A', 'b.md': 'B', 'c.md': 'C' }
  const NEWER = { 'a.md': 'A of the source', 'b.md': 'B of the source', 'c.md': 'C of the source' }
  const conflicting = async (conflicts: 'keep' | 'review') => {
    const server = await setup()
    await importArchive(server, FIRST)
    for (const path of ['a', 'b', 'c']) await edit(server, path, `${path.toUpperCase()} of this wiki`)
    return { server, staged: await planNewer(server, NEWER, { conflicts }) }
  }
  const decide = async (server: Setup, id: string, title: string, resolution: 'source' | 'target' | null) =>
    await server.service.decide(id, (await itemNamed(server, id, title)).id, { resolution }, server.wiki.admin)
  const texts = async (server: Setup) => await Promise.all(['a', 'b', 'c'].map((path) => contentOf(server, path)))

  test.each(['keep', 'review'] as const)('is not overwritten and waits to be decided (%s)', async (conflicts) => {
    const { server, staged } = await conflicting(conflicts)
    expect(await outcomeOf(server, staged.id)).toEqual({ a: 'conflicts changed-here', b: 'conflicts changed-here', c: 'conflicts changed-here' })
    const queue = valueOf(await server.service.items(staged.id, { reasons: ['changed-here'] }, { limit: 10, offset: 0 }))
    expect(queue).toHaveLength(3)
    await run(server, staged.id, 'apply')
    expect(await texts(server)).toEqual(['A of this wiki', 'B of this wiki', 'C of this wiki'])
    // And asks again the next time.
    expect((await planNewer(server, NEWER, { conflicts })).summary?.pages).toMatchObject({ conflicts: 3 })
  }, TIMEOUT_MS)

  test('takes what an administrator chose, page by page, and remembers a page that was kept', async () => {
    const { server, staged } = await conflicting('review')
    expect(valueOf(await decide(server, staged.id, 'a', 'source'))).toMatchObject({ result: 'updated' })
    expect(valueOf(await decide(server, staged.id, 'b', 'target'))).toMatchObject({ result: 'conflicts', reason: 'kept-by-review' })
    // Taken back, and decided again.
    valueOf(await decide(server, staged.id, 'c', 'source'))
    expect(valueOf(await decide(server, staged.id, 'c', null))).toMatchObject({ result: 'conflicts', reason: 'changed-here' })

    const done = await run(server, staged.id, 'apply')
    expect(await texts(server)).toEqual(['A of the source', 'B of this wiki', 'C of this wiki'])
    expect(await outcomeOf(server, done.id)).toEqual({ a: 'updated replaced-by-review', b: 'conflicts kept-by-review', c: 'conflicts changed-here' })

    // The next run asks about what is still open, not about what was kept.
    const next = await planNewer(server, NEWER, { conflicts: 'review' })
    expect(await outcomeOf(server, next.id)).toEqual({ a: 'unchanged unchanged', b: 'unchanged unchanged', c: 'conflicts changed-here' })
    // A newer source is a new question.
    const later = await planNewer(server, { ...NEWER, 'b.md': 'B, later' }, { conflicts: 'review' })
    expect(await outcomeOf(server, later.id)).toMatchObject({ b: 'conflicts changed-here' })

    // Rolling the run back gives the page back that the source replaced.
    expect((await run(server, done.id, 'rollBack')).status).toBe('done')
    expect(await contentOf(server, 'a')).toBe('A of this wiki')
    // The decision to keep goes with it: what the source changed is asked about again, not passed over.
    const after = await planNewer(server, NEWER, { conflicts: 'review' })
    expect(await outcomeOf(server, after.id)).toEqual({ a: 'conflicts changed-here', b: 'conflicts changed-here', c: 'conflicts changed-here' })
  }, TIMEOUT_MS)

  test('is not one when only the place of the page among the others moved', async () => {
    const server = await setup()
    // The order of pages comes with the details of an export.
    const ordered = (places: Readonly<Record<string, number>>): Files => ({
      'manifest.json': JSON.stringify({ manifestVersion: 1, pages: Object.entries(places).map(([path, navOrder]) => ({ path, navOrder })) }),
      ...Object.fromEntries(Object.keys(places).map((path) => [`${path}.md`, path.toUpperCase()])),
    })
    await importArchive(server, ordered({ a: 1, b: 2 }))
    await edit(server, 'a', 'A of this wiki')
    const moved = ordered({ new: 1, a: 2, b: 3 })
    for (const conflicts of ['review', 'replace'] as const) {
      const staged = await planNewer(server, moved, { conflicts })
      expect(await outcomeOf(server, staged.id)).toEqual({ a: 'unchanged unchanged', b: 'updated', new: 'created' })
    }
    await importNewer(server, moved, { conflicts: 'replace' })
    expect(await contentOf(server, 'a')).toBe('A of this wiki')
  }, TIMEOUT_MS)

  test('keeps the links to a page that stays at a path the source wanted', async () => {
    const server = await setup()
    valueOf(await server.wiki.services.pages.create({ path: 'a', title: 'a', content: 'Written here', status: 'verified' }, server.wiki.admin))
    const files = { 'a.md': 'From the source', 'b.md': 'See [a](a.md).' }
    const staged = await stageArchive(server, zipOf(files), { target: { conflicts: 'review' } })
    valueOf(await decide(server, staged.id, 'a', 'target'))
    const done = await run(server, staged.id, 'apply')
    expect(await outcomeOf(server, done.id)).toEqual({ a: 'conflicts kept-by-review', b: 'created' })
    expect(await contentOf(server, 'a')).toBe('Written here')
    expect(await contentOf(server, 'b')).toBe('See [a](/a).')
    // No import brought the page, so a newer one asks again; the link stays as it is.
    expect(await outcomeOf(server, (await planNewer(server, files, { conflicts: 'review' })).id))
      .toEqual({ a: 'conflicts path-taken', b: 'unchanged unchanged' })
  }, TIMEOUT_MS)

  test('that changed again after it was decided is not overwritten', async () => {
    const { server, staged } = await conflicting('review')
    valueOf(await decide(server, staged.id, 'a', 'source'))
    await edit(server, 'a', 'A, edited after the decision')
    const done = await run(server, staged.id, 'apply')
    expect(await contentOf(server, 'a')).toBe('A, edited after the decision')
    expect(await outcomeOf(server, done.id)).toMatchObject({ a: 'conflicts changed-here' })
  }, TIMEOUT_MS)

  test('is the only thing that can be decided that way', async () => {
    const server = await setup()
    await importArchive(server, FIRST)
    valueOf(await server.wiki.services.pages.remove('b', server.wiki.admin))
    const staged = await planNewer(server, NEWER, { conflicts: 'review' })
    for (const title of ['a', 'b']) {
      expect(await decide(server, staged.id, title, 'source')).toMatchObject({ ok: false, error: { kind: 'validation', field: 'resolution' } })
    }
    // A page that is not from an import, at the path of one that is new.
    valueOf(await server.wiki.services.pages.create({ path: 'd', title: 'Mine', content: 'Mine' }, server.wiki.admin))
    const taken = await planNewer(server, { ...NEWER, 'd.md': 'Theirs' }, { conflicts: 'review' })
    valueOf(await decide(server, taken.id, 'd', 'source'))
    await run(server, taken.id, 'apply')
    expect(await contentOf(server, 'd')).toBe('Theirs')
  }, TIMEOUT_MS)
})

describe('a page that somebody restricted here', () => {
  const restrict = async ({ wiki }: Setup, path: string) => wiki.services.restrictions.place(path, [restrictionRecord(
    { path, scope: 'page', members: [{ subjectType: 'group', subjectId: 'admins', role: 'editor' }] }, wiki.admin.id, Date.now(),
  )])
  const openable = async ({ wiki }: Setup, filename: string): Promise<boolean> => {
    const [viewer] = await wiki.services.authz.principalsForUsers([{ id: 'viewer', role: 'viewer' }], [])
    const file = valueOf(await wiki.services.assets.list(wiki.admin)).find((asset) => asset.filename === filename)!
    return await wiki.services.assets.canOpen(viewer!, file.storageName)
  }
  /** The export once more, in which the guide may also show a new picture. */
  const newer = (isShown: boolean): Uint8Array => {
    const xml = entitiesXml()
    const changed = isShown ? xml.replace('</ac:image></p>', '</ac:image><ac:image><ri:attachment ri:filename="other.png" /></ac:image></p>') : xml
    return withAttachment('101', 'other.png', changed, new Uint8Array([...PNG, 0]))
  }
  const restricted = async () => {
    const server = await setup({ adapters: migrationAdapters })
    await run(server, (await stageArchive(server, xmlExport(), { adapter: 'confluence-xml' })).id, 'apply')
    return server
  }
  const importAgain = async (server: Setup, archive: Uint8Array) =>
    await run(server, (await stageArchive(server, archive, { adapter: 'confluence-xml', continues: await lastImport(server) })).id, 'apply')

  test('gets a new file with its new text, which only those who may read the page can open', async () => {
    const server = await restricted()
    await restrict(server, 'docs/guide')
    const done = await importAgain(server, newer(true))
    expect(done.summary).toMatchObject({ pages: { updated: 1 }, assets: { created: 1 } })
    expect(await openable(server, 'other.png')).toBe(false)
  }, TIMEOUT_MS)

  test('gets no new file when its text stays as it was made here, where the file would be open', async () => {
    const server = await restricted()
    await edit(server, 'docs/guide', 'Rewritten here')
    await restrict(server, 'docs/guide')
    const done = await importAgain(server, newer(true))
    expect(await outcomeOf(server, done.id)).toMatchObject({ Guide: 'conflicts changed-here link-restricted-source', 'other.png': 'leftOut restricted' })
    expect(filesOf(server)).toEqual([{ filename: 'diagram.png', live: 1 }])
  }, TIMEOUT_MS)
})
