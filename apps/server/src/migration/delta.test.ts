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
import type { MigrationChecks } from './checks.ts'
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
const findingsOf = async ({ service }: Setup, id: string): Promise<MigrationChecks['findings']> => {
  let text = ''
  for await (const part of valueOf(await service.report(id, 'json', 'en', { section: 'checks' })).parts) text += part
  return (JSON.parse(text) as { checks: MigrationChecks }).checks.findings
}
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
      .toEqual(['duplicate', 'target-deleted', 'unchanged'])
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

  test('stays deleted after a newer version of it was taken back', async () => {
    const server = await setup()
    const { services, admin } = server.wiki
    const files = { 'a.md': '![x](x.png)', 'x.png': PNG }
    const newer = { ...files, 'x.png': new Uint8Array([...PNG, 0]) }
    await importArchive(server, files)
    await run(server, (await importNewer(server, newer)).id, 'rollBack')
    // The older version is all that is here now, and it is thrown away.
    valueOf(await services.assets.remove(valueOf(await services.assets.list(admin))[0]!.id, admin))
    expect(await outcomeOf(server, (await importNewer(server, newer)).id)).toMatchObject({ 'x.png': 'conflicts target-deleted' })
    expect(valueOf(await services.assets.list(admin))).toEqual([])
  }, TIMEOUT_MS)

  test.each([false, true])('leaves no record of a file once both imports of it are rolled back, the older one first (and off the list: %p)', async (isRemoved) => {
    const server = await setup()
    const files = { 'a.md': '![x](x.png)', 'x.png': PNG }
    const first = await importArchive(server, files)
    const second = await importNewer(server, { ...files, 'x.png': new Uint8Array([...PNG, 0]) })
    await run(server, first.id, 'rollBack')
    expect(rows(server, "SELECT job_id FROM content_origins WHERE kind = 'asset'")).toEqual([{ job_id: second.id }])
    if (isRemoved) valueOf(await server.service.remove(first.id, server.wiki.admin))
    await run(server, second.id, 'rollBack')
    expect(rows(server, "SELECT * FROM content_origins WHERE kind = 'asset'")).toEqual([])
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

describe('a file that several pages share', () => {
  const NEWER_PNG = new Uint8Array([...PNG, 0])
  const start = async () => {
    const server = await setup({ adapters: migrationAdapters })
    const stage = async (archive: Uint8Array, target: MigrationJobInput['target'] = {}, continues?: string) =>
      await stageArchive(server, archive, { adapter: 'confluence-xml', target, continues })
    const first = async (archive: Uint8Array, target: MigrationJobInput['target'] = {}) =>
      await run(server, (await stage(archive, target)).id, 'apply')
    const again = async (archive: Uint8Array, target: MigrationJobInput['target'] = {}) =>
      await run(server, (await stage(archive, target, await lastImport(server))).id, 'apply')
    return { server, stage, first, again }
  }
  const pictureOf = async (server: Setup, path: string): Promise<string | undefined> => PICTURE.exec(await contentOf(server, path) ?? '')?.[0]
  const recordsOf = (server: Setup) => rows(server, "SELECT target_id, job_id FROM content_origins WHERE kind = 'asset' AND external_id LIKE '%101/%'")
  const liveFile = async ({ wiki }: Setup): Promise<string> => valueOf(await wiki.services.assets.list(wiki.admin))[0]!.id
  /** Whether the file that a page shows is there. */
  const isStored = (server: Setup, picture: string | undefined): boolean => {
    const name = /\/assets\/([^)]+)/.exec(picture ?? '')?.[1]
    return rows(server, 'SELECT storage_name FROM assets WHERE deleted_at IS NULL').some((file) => file.storage_name === name)
  }
  /** Whether somebody who is signed in, and nothing more, gets the file that a page shows. */
  const isOpen = async ({ wiki }: Setup, picture: string): Promise<boolean> => {
    const [viewer] = await wiki.services.authz.principalsForUsers([{ id: 'viewer', role: 'viewer' }], [])
    return await wiki.services.assets.canOpen(viewer!, /\/assets\/([^)]+)/.exec(picture)![1]!)
  }
  /** Connects the one person whom the source lets see the guide, once it is restricted there. */
  const connectRen = async (server: Setup): Promise<void> => {
    const { services, admin } = server.wiki
    const ren = valueOf(await services.users.create({ email: 'ren@example.com', name: 'Ren', password: 'a long enough password', role: 'editor' }))
    const person = (await server.service.identities({ limit: 50, offset: 0 })).identities.find(({ name }) => name === 'Ren')!
    valueOf(await server.service.mapIdentity(person.id, ren.id, admin))
  }
  /** The guide of the source links to a page that is then deleted here. */
  const linking = entitiesXml().replace('<p>Back ', '<p><ac:link><ri:page ri:content-title="Boxed" /></ac:link></p><p>Back ')

  /** In the source, only Ren may view the guide. */
  const restrictGuide = (xml: string): string => xml.replace('</hibernate-generic>', [
    '<object class="ContentPermissionSet" package="x"><id name="id">610</id><property name="type"><![CDATA[View]]></property>',
    '<property name="owningContent" class="Page" package="x"><id name="id">101</id></property>',
    '<collection name="contentPermissions" class="java.util.Collection"><element class="ContentPermission" package="x"><id name="id">611</id>',
    '</element></collection></object><object class="ContentPermission" package="x"><id name="id">611</id>',
    '<property name="type"><![CDATA[View]]></property><property name="userSubject" class="ConfluenceUserImpl" package="x">',
    '<id name="id">user-2</id></property></object></hibernate-generic>',
  ].join(''))

  test('is one file, of which a run that changes nothing says so in the preview too', async () => {
    const { server, stage, first } = await start()
    await first(sharing())
    expect((await server.service.imported()).map(({ assets }) => assets)).toEqual([1])
    const preview = await stage(sharing(), {}, await lastImport(server))
    expect(preview.summary).toMatchObject({ pages: { updated: 0, created: 0 }, assets: { updated: 0, created: 0 } })
  }, TIMEOUT_MS)

  test('stays deleted for all of them, also once the first is gone from the source', async () => {
    const { server, first, again } = await start()
    await first(sharing())
    valueOf(await server.wiki.services.assets.remove(await liveFile(server), server.wiki.admin))
    await again(sharing())
    // The home page has no file any more, and the guide still has its own in the source.
    const done = await again(xmlExport())
    expect((await itemsOf(server, done.id)).filter(({ kind }) => kind === 'asset').map(({ reason }) => reason)).toEqual(['target-deleted'])
    expect(filesOf(server)).toEqual([{ filename: 'diagram.png', live: 0 }])
  }, TIMEOUT_MS)

  test('comes in its new version also to a page that links to something deleted here', async () => {
    const { server, stage, first, again } = await start()
    await first(sharing(linking))
    const picture = await pictureOf(server, 'docs/guide')
    valueOf(await server.wiki.services.pages.remove('docs/folder/boxed', server.wiki.admin))

    const newer = sharing(linking, NEWER_PNG)
    const preview = await stage(newer, {}, await lastImport(server))
    expect((await outcomeOf(server, preview.id)).Guide).toStartWith('updated')
    const done = await run(server, preview.id, 'apply')
    expect((await outcomeOf(server, done.id)).Guide).toStartWith('updated')
    expect(await pictureOf(server, 'docs/guide')).not.toBe(picture)
    expect(await pictureOf(server, 'docs/guide')).toBe(await pictureOf(server, 'docs'))
    expect((await outcomeOf(server, (await again(newer)).id)).Guide).toStartWith('unchanged')
  }, TIMEOUT_MS)

  test('leaves no dead picture behind when a copy that had a file of its own becomes the same again', async () => {
    const { server, first, again } = await start()
    const { services, admin } = server.wiki
    const both = (home: Uint8Array, guide: Uint8Array) => sharing(entitiesXml(), home, { 'attachments/101/300/2': guide })
    await first(both(PNG, PNG))
    await again(both(NEWER_PNG, PNG))
    await again(both(NEWER_PNG, NEWER_PNG))
    // What the guide had of its own, and nothing shows any more, is thrown away here.
    const shown = `${await contentOf(server, 'docs')}${await contentOf(server, 'docs/guide')}`
    for (const file of valueOf(await services.assets.list(admin))) {
      if (!shown.includes(file.storageName)) valueOf(await services.assets.remove(file.id, admin))
    }
    await again(both(NEWER_PNG, NEWER_PNG))
    const changed = entitiesXml().replace('<p>Back ', '<p>News.</p><p>Back ')
    await again(sharing(changed, NEWER_PNG))
    expect(await contentOf(server, 'docs/guide')).toContain('News.')
    expect(await pictureOf(server, 'docs/guide')).toBe(await pictureOf(server, 'docs'))
  }, TIMEOUT_MS)

  test('is brought anew once rolled back, also when it was deleted here', async () => {
    const { server, first } = await start()
    const job = await first(sharing())
    valueOf(await server.wiki.services.assets.remove(await liveFile(server), server.wiki.admin))
    await run(server, job.id, 'rollBack')
    expect(rows(server, "SELECT * FROM content_origins WHERE kind = 'asset'")).toEqual([])
  }, TIMEOUT_MS)

  test('is brought anew once rolled back, also for a page that a later run added to it', async () => {
    const { server, first, again } = await start()
    const job = await first(sharing())
    await again(sharing(withCopy(entitiesXml()), PNG, { 'attachments/130/330/1': PNG }))
    expect(filesOf(server)).toHaveLength(1)
    valueOf(await server.wiki.services.assets.remove(await liveFile(server), server.wiki.admin))
    await run(server, job.id, 'rollBack')
    expect(rows(server, "SELECT * FROM content_origins WHERE kind = 'asset'")).toEqual([])
  }, TIMEOUT_MS)

  test('is known as before once a later run that noted it anew is rolled back', async () => {
    const { server, first, again } = await start()
    await first(sharing())
    const before = recordsOf(server)
    expect(before).toHaveLength(1)
    const later = await again(sharing(entitiesXml(), NEWER_PNG))
    expect(recordsOf(server)).not.toEqual(before)
    await run(server, later.id, 'rollBack')
    expect(recordsOf(server)).toEqual(before)
  }, TIMEOUT_MS)

  test('is not reported as a file readable by more people, when the page that shares it is held back', async () => {
    const { server, first, again } = await start()
    await first(sharing(), { defaultStatus: 'verified' })
    const done = await again(sharing(restrictGuide(entitiesXml())), { defaultStatus: 'verified' })
    // The page is open here and restricted there. Its file is the one that the home page shows to everyone there.
    expect((await findingsOf(server, done.id)).find(({ code }) => code === 'readable-by-more')?.examples.map(({ title }) => title)).toEqual(['Guide'])
  }, TIMEOUT_MS)

  test('is not shared any more by a page that the source restricts', async () => {
    const { server, first, again } = await start()
    const { services, admin } = server.wiki
    // Verified, so that any reader here may open what nothing restricts.
    await first(sharing(linking), { defaultStatus: 'verified' })
    const picture = await pictureOf(server, 'docs/guide')
    valueOf(await services.pages.remove('docs/folder/boxed', admin))
    await connectRen(server)

    const restricted = restrictGuide(linking)
    await again(sharing(restricted), { mapRestrictions: true, defaultStatus: 'verified' })
    const own = await pictureOf(server, 'docs/guide')
    expect(own).not.toBe(picture)
    expect(await isOpen(server, own!)).toBe(false)
    expect(await isOpen(server, picture!)).toBe(true)
  }, TIMEOUT_MS)

  /** The guide and one more page have the same picture, and the guide's comes first. */
  const twice = (bytes: Uint8Array = PNG, xml = entitiesXml()): Uint8Array =>
    xmlExport({ 'entities.xml': withCopy(xml), 'attachments/101/300/2': bytes, 'attachments/130/330/1': bytes })

  const restrictHere = async ({ wiki }: Setup): Promise<void> => {
    valueOf(await wiki.services.authz.createGroup(wiki.admin, { key: 'hr-team', name: 'HR team' }))
    valueOf(await wiki.services.restrictions.set(wiki.admin, 'docs/guide', {
      scope: 'subtree', members: [{ subjectType: 'group', subjectId: 'hr-team', role: 'editor' }],
    }, true))
  }

  test('gets a copy of its own on the other page, when the source restricts the page whose file they share', async () => {
    const { server, first, again } = await start()
    await first(twice(), { defaultStatus: 'verified' })
    await connectRen(server)
    const shared = await pictureOf(server, 'docs/guide')
    expect(await pictureOf(server, 'docs/copy')).toBe(shared)

    const done = await again(twice(PNG, restrictGuide(entitiesXml())), { mapRestrictions: true, defaultStatus: 'verified' })
    expect(await pictureOf(server, 'docs/guide')).toBe(shared)
    const own = await pictureOf(server, 'docs/copy')
    expect(own).not.toBe(shared)
    expect(await isOpen(server, shared!)).toBe(false)
    expect(await isOpen(server, own!)).toBe(true)
    expect((await findingsOf(server, done.id)).map(({ code }) => code)).not.toContain('readable-by-more')
  }, TIMEOUT_MS)

  test('is not taken from a page restricted here, whose new file may be held back', async () => {
    const { server, first, again } = await start()
    await first(xmlExport())
    await restrictHere(server)
    await edit(server, 'docs/guide', `${await contentOf(server, 'docs/guide')}\n\nMine`)
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const done = await again(twice(NEWER_PNG))
      expect((await itemsOf(server, done.id)).filter(({ kind }) => kind === 'asset').map(({ reason }) => reason))
        .toEqual(['restricted', attempt ? 'unchanged' : null])
      expect(isStored(server, await pictureOf(server, 'docs/copy'))).toBe(true)
    }
  }, TIMEOUT_MS)

  test('is not given the id of the file of a page restricted here after the preview', async () => {
    const { server, stage, first } = await start()
    await first(xmlExport(), { defaultStatus: 'verified' })
    const preview = await stage(twice(NEWER_PNG), { defaultStatus: 'verified' }, await lastImport(server))
    await restrictHere(server)
    await run(server, preview.id, 'apply')
    const [own, other] = [await pictureOf(server, 'docs/guide'), await pictureOf(server, 'docs/copy')]
    expect(own).not.toBe(other)
    expect([isStored(server, own), isStored(server, other)]).toEqual([true, true])
    expect([await isOpen(server, own!), await isOpen(server, other!)]).toEqual([false, true])
  }, TIMEOUT_MS)

  test('leaves no note that names a file which a rollback took, whatever the order', async () => {
    const { server, first, again } = await start()
    const guide = (bytes: Uint8Array) => sharing(entitiesXml(), PNG, { 'attachments/101/300/2': bytes })
    const a = await first(guide(NEWER_PNG))
    await again(guide(PNG))
    const c = await again(guide(new Uint8Array([...PNG, 1, 2])))
    await run(server, a.id, 'rollBack')
    await run(server, c.id, 'rollBack')
    expect(rows(server, "SELECT * FROM content_origins o WHERE kind = 'asset' AND NOT EXISTS (SELECT 1 FROM assets WHERE id = o.target_id AND deleted_at IS NULL)")).toEqual([])
    const done = await again(guide(PNG))
    expect((await itemsOf(server, done.id)).filter(({ kind }) => kind === 'asset').map(({ reason }) => reason)).not.toContain('target-deleted')
    expect(isStored(server, await pictureOf(server, 'docs/guide'))).toBe(true)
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
  const preview = async (server: Setup, archive: Uint8Array) =>
    await stageArchive(server, archive, { adapter: 'confluence-xml', continues: await lastImport(server) })
  const importAgain = async (server: Setup, archive: Uint8Array) => await run(server, (await preview(server, archive)).id, 'apply')
  const brokenLinksOf = async (server: Setup, id: string): Promise<string[]> =>
    (await findingsOf(server, id)).find(({ code }) => code === 'broken-link')?.examples.map(({ title }) => title) ?? []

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

  /** The export in which the home page shows a file of the guide, which the text of the guide does not show. */
  const borrowing = (bytes: Uint8Array, xml = entitiesXml()): Uint8Array => withAttachment('101', 'other.png', xml.replace(
    '<p>Welcome. See', '<p><ac:image><ri:attachment ri:filename="other.png"><ri:page ri:content-title="Guide" /></ri:attachment></ac:image></p><p>Welcome. See',
  ), bytes)
  const NEWER_FILE = new Uint8Array([...PNG, 0])
  const shownAtHome = async (server: Setup): Promise<string | undefined> => /\/assets\/[^)]*other\.png/.exec(await contentOf(server, 'docs') ?? '')?.[0]
  const isThere = (server: Setup, address: string | undefined): boolean =>
    rows(server, 'SELECT storage_name FROM assets WHERE deleted_at IS NULL').some((file) => address === `/assets/${String(file.storage_name)}`)

  test('leaves the other pages with the earlier version of a file whose new one is held back', async () => {
    const server = await setup({ adapters: migrationAdapters })
    await run(server, (await stageArchive(server, borrowing(PNG), { adapter: 'confluence-xml' })).id, 'apply')
    const earlier = await shownAtHome(server)
    expect(isThere(server, earlier)).toBe(true)
    await edit(server, 'docs/guide', 'Rewritten here')
    await restrict(server, 'docs/guide')

    for (let attempt = 0; attempt < 2; attempt += 1) {
      const preview = await stageArchive(server, borrowing(NEWER_FILE), { adapter: 'confluence-xml', continues: await lastImport(server) })
      expect((await outcomeOf(server, preview.id)).Home).toStartWith('unchanged')
      const done = await run(server, preview.id, 'apply')
      expect(await outcomeOf(server, done.id)).toMatchObject({ 'other.png': 'leftOut restricted' })
      expect((await outcomeOf(server, done.id)).Home).toStartWith('unchanged')
      expect(await shownAtHome(server)).toBe(earlier)
    }

    valueOf(await server.wiki.services.restrictions.remove(server.wiki.admin, 'docs/guide', true))
    await importAgain(server, borrowing(NEWER_FILE))
    expect(await shownAtHome(server)).not.toBe(earlier)
    expect(isThere(server, await shownAtHome(server))).toBe(true)
  }, TIMEOUT_MS)

  test('gives the other pages no address of a new file that is held back', async () => {
    const server = await restricted()
    await edit(server, 'docs/guide', 'Rewritten here')
    await restrict(server, 'docs/guide')
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const planned = await preview(server, borrowing(PNG))
      expect(await brokenLinksOf(server, planned.id)).toEqual(['Home'])
      const done = await run(server, planned.id, 'apply')
      expect(await outcomeOf(server, done.id)).toMatchObject({ 'other.png': 'leftOut restricted' })
      expect(await contentOf(server, 'docs')).toContain('other.png')
      expect(await shownAtHome(server)).toBeUndefined()
    }
  }, TIMEOUT_MS)

  test('gives the other pages its new file in the same run, where the restricted page takes it', async () => {
    const server = await restricted()
    await restrict(server, 'docs/guide')
    const shownByBoth = entitiesXml().replace('</ac:image></p>', '</ac:image><ac:image><ri:attachment ri:filename="other.png" /></ac:image></p>')
    const planned = await preview(server, borrowing(PNG, shownByBoth))
    // Applying links it, so the preview does not say that the link leads nowhere.
    expect(await brokenLinksOf(server, planned.id)).toEqual([])
    await run(server, planned.id, 'apply')
    expect(isThere(server, await shownAtHome(server))).toBe(true)
    expect(await contentOf(server, 'docs/guide')).toContain((await shownAtHome(server))!)
  }, TIMEOUT_MS)

  /** The export with a comment on a page that links to a file of the guide. */
  const commented = (xml: string, pageId: string, of = ''): string => xml.replace('</hibernate-generic>', [
    `<object class="Comment" package="x"><id name="id">410</id><property name="containerContent" class="Page" package="x"><id name="id">${pageId}</id></property>`,
    '<property name="creationDate"><![CDATA[2026-12-03 09:00:00.000]]></property><collection name="bodyContents" class="java.util.Collection">',
    '<element class="BodyContent" package="x"><id name="id">9410</id></element></collection></object><object class="BodyContent" package="x"><id name="id">9410</id>',
    `<property name="body"><![CDATA[<p>See <ac:link><ri:attachment ri:filename="other.png">${of}</ri:attachment></ac:link></p>]]></property>`,
    '<property name="content" class="Comment" package="x"><id name="id">410</id></property><property name="bodyType"><![CDATA[2]]></property></object>',
    '</hibernate-generic>',
  ].join(''))
  /** The address of the file in the new comment of a page. */
  const namedIn = async ({ wiki }: Setup, path: string): Promise<string | undefined> => {
    const text = JSON.stringify(valueOf(await wiki.services.comments.list(path, wiki.admin)))
    expect(text).toContain('other.png')
    return /\/assets\/[^)"]*other\.png/.exec(text)?.[0]
  }

  test('names its new file in a new comment on it, which is written before the file is stored', async () => {
    const server = await restricted()
    await restrict(server, 'docs/guide')
    await importAgain(server, withAttachment('101', 'other.png', commented(entitiesXml(), '101'), NEWER_FILE))
    expect(isThere(server, await namedIn(server, 'docs/guide'))).toBe(true)
  }, TIMEOUT_MS)

  test('has its held-back file named by no new comment on another page', async () => {
    const server = await restricted()
    await edit(server, 'docs/guide', 'Rewritten here')
    await restrict(server, 'docs/guide')
    const xml = commented(entitiesXml().replace('<p>Welcome. See', '<p>News.</p><p>Welcome. See'), '100', '<ri:page ri:content-title="Guide" />')
    const done = await importAgain(server, withAttachment('101', 'other.png', xml, NEWER_FILE))
    expect(await outcomeOf(server, done.id)).toMatchObject({ 'other.png': 'leftOut restricted' })
    expect(await namedIn(server, 'docs')).toBeUndefined()
  }, TIMEOUT_MS)
})
