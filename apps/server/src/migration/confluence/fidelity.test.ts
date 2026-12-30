/**
 * What an import from Confluence keeps: the tree and its links, files and their
 * boundaries, who wrote what and when, earlier versions, comments, and what it
 * must not show to anyone.
 */
import { afterEach, describe, expect, test } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createDb, type DB } from '../../db/client.ts'
import { createSqliteDatabaseAdapter } from '../../http/database-adapter.ts'
import type { MigrationItemRecord, MigrationRepository } from '../../repositories/migrations.ts'
import type { PageRecord } from '../../repositories/pages.ts'
import { migrationAdapters } from '../adapters/index.ts'
import { createImportedWork } from '../imported.ts'
import type { JobRun } from '../run.ts'
import type { MigrationJobInput } from '../service.ts'
import { threadRootsOf } from '../staged.ts'
import type { MigrationTarget } from '../target.ts'
import {
  createTestProcess, createTestWiki, lastImport, PNG, run, valueOf, workOff, type ProcessOptions, type TestProcess,
} from '../test-support.ts'
import { CLOUD, cloudSite, EMAIL, entitiesXml, htmlExport, TOKEN, xmlExport } from './test-space.ts'

const TIMEOUT_MS = 30_000
const open: Array<{ db: DB; dir: string }> = []

interface Setup extends TestProcess { readonly db: DB }

const setup = async (options: ProcessOptions = {}): Promise<Setup> => {
  const dir = mkdtempSync(join(tmpdir(), 'confluence-fidelity-'))
  const db = createDb(':memory:')
  open.push({ db, dir })
  const wiki = await createTestWiki(createSqliteDatabaseAdapter(db), dir)
  return { ...createTestProcess(wiki, { adapters: migrationAdapters, ...options }), db }
}

afterEach(() => {
  for (const { db, dir } of open.splice(0)) {
    db.$client.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

const rows = ({ db }: Setup, sql: string): Array<Record<string, unknown>> => db.$client.prepare(sql).all() as Array<Record<string, unknown>>

/** Plans an XML export. */
const plan = async (server: Setup, input: Partial<MigrationJobInput> = {}, archive = xmlExport()) => {
  const { id } = valueOf(await server.service.create({ adapter: 'confluence-xml', options: { history: true }, ...input }, server.wiki.admin))
  valueOf(await server.service.upload(id, 0, archive))
  await run(server, id, 'check')
  return await run(server, id, 'prepare')
}

const imported = async (server: Setup, input: Partial<MigrationJobInput> = {}, archive = xmlExport()) => {
  const { id } = await plan(server, input, archive)
  return await run(server, id, 'apply')
}

const itemsOf = async ({ service }: TestProcess, id: string) => valueOf(await service.items(id, {}, { limit: 200, offset: 0 }))
const itemOf = async (server: TestProcess, id: string, externalId: string) =>
  (await itemsOf(server, id)).find((item) => item.externalId === externalId)!
const page = async ({ wiki }: TestProcess, path: string) => valueOf(await wiki.services.pages.getByPath(path))
const exists = async ({ wiki }: TestProcess, path: string): Promise<boolean> => (await wiki.services.pages.getByPath(path)).ok
const history = async ({ wiki }: TestProcess, path: string) => valueOf(await wiki.services.pages.history(path))
const comments = async ({ wiki }: TestProcess, path: string) => valueOf(await wiki.services.comments.list(path))

const report = async ({ service }: TestProcess, id: string, format: 'json' | 'csv'): Promise<string> => {
  let text = ''
  for await (const part of valueOf(await service.report(id, format, 'en')).parts) text += part
  return text
}

/** A space that only its members read, and that has none: administrators alone. */
const privateSpace = async ({ wiki }: TestProcess, key = 'vault'): Promise<string> => {
  valueOf(await wiki.services.spaces.create(wiki.admin, { name: key, key, access: 'members' }))
  return key
}

const AT = (value: string) => Date.parse(value)

describe('the tree and its links', () => {
  test('pages keep their place, and the report says which page here each one of the source became', async () => {
    const server = await setup()
    const done = await imported(server)
    const report_ = JSON.parse(await report(server, done.id, 'json')) as {
      items: Array<{ externalId: string; path: string | null; targetId: string; sourceParentId?: string; order?: number }>
    }
    const byId = new Map(report_.items.map((item) => [item.externalId, item]))
    expect(byId.get('page:101')).toMatchObject({ path: 'docs/guide', sourceParentId: '100', order: 1 })
    expect(byId.get('page:107')).toMatchObject({ path: 'docs/folder/boxed', sourceParentId: '106' })
    expect((await page(server, 'docs/guide')).id).toBe(byId.get('page:101')!.targetId)
    expect(rows(server, "SELECT target_id FROM content_origins WHERE external_id = 'page:101'")).toEqual([{ target_id: byId.get('page:101')!.targetId }])
    const csv = await report(server, done.id, 'csv')
    expect(csv.split('\r\n')[0]).toContain('"target_id","source_parent_id","order","source_hash"')
  }, TIMEOUT_MS)

  test('a page below one that was given another path goes below that path', async () => {
    const server = await setup()
    // Two titles that give the same path, and a page below the second.
    const more = entitiesXml().replace('</hibernate-generic>', `<object class="Page" package="x"><id name="id">108</id>
<property name="title"><![CDATA[Guide?]]></property><property name="space" class="Space" package="x"><id name="id">1</id></property>
<property name="parent" class="Page" package="x"><id name="id">100</id></property></object>
<object class="Page" package="x"><id name="id">109</id><property name="title"><![CDATA[Steps]]></property>
<property name="space" class="Space" package="x"><id name="id">1</id></property><property name="parent" class="Page" package="x"><id name="id">108</id></property></object>
</hibernate-generic>`)
    const job = await plan(server, {}, xmlExport({ 'entities.xml': more }))
    const paths = await Promise.all(['page:101', 'page:108', 'page:109'].map(async (id) => (await itemOf(server, job.id, id)).path))
    expect(paths).toEqual(['docs/guide', 'docs/guide-2', 'docs/guide-2/steps'])
  }, TIMEOUT_MS)

  test('links are made when every target is planned, and say why they lead nowhere', async () => {
    const server = await setup()
    const guide = '<p><ac:link><ri:page ri:content-title="Launch" ri:posting-day="2026/12/01" /></ac:link> '
      + '<ac:link><ri:page ri:content-title="Secret" /></ac:link> <ac:link><ri:page ri:content-title="Nowhere" /></ac:link> '
      + '<a href="https://example.org/x">out</a></p>'
    const job = await plan(server, {}, xmlExport({ 'entities.xml': entitiesXml(guide) }))
    const { issues } = await itemOf(server, job.id, 'page:101')
    expect(issues.map(({ code }) => code)).toContain('link-restricted-source')
    const done = await run(server, job.id, 'apply')
    expect(done.status).toBe('done')
    const { content } = await page(server, 'docs/guide')
    // The target was read after the page that links to it.
    expect(content).toContain('](/docs/blog/2026/12/01/launch)')
    expect(content).toContain('[out](https://example.org/x)')
    // A link to a page that not everyone may see tells neither its path here nor more than the text said.
    expect(content).not.toContain('/docs/secret')
    expect(content).toContain('Nowhere')
  }, TIMEOUT_MS)
})

/** A second file named diagram.png on the guide, with other bytes. */
const twoFiles = () => entitiesXml().replace('</hibernate-generic>', `<object class="Attachment" package="x"><id name="id">310</id>
<property name="title"><![CDATA[diagram.png]]></property><property name="version"><![CDATA[1]]></property>
<property name="containerContent" class="Page" package="x"><id name="id">101</id></property><property name="fileSize"><![CDATA[999]]></property></object>
</hibernate-generic>`)

describe('files', () => {
  test('two files of one name are both kept, each checked by size and hash', async () => {
    const server = await setup()
    const other = Uint8Array.from([...PNG, 0])
    const job = await plan(server, {}, xmlExport({ 'entities.xml': twoFiles(), 'attachments/101/310/1': other }))
    const second = await itemOf(server, job.id, 'attachment:101/diagram.png~310')
    // The export says 999 bytes and holds another number, which the preview says.
    expect(second).toMatchObject({ size: other.byteLength, fidelity: 'lossy' })
    expect(second.issues).toContainEqual(expect.objectContaining({ code: 'size-mismatch' }))
    expect((await itemOf(server, job.id, 'page:101')).issues).toContainEqual(expect.objectContaining({ code: 'duplicate-filename' }))
    const done = await run(server, job.id, 'apply')
    expect(done.summary?.assets).toMatchObject({ created: 2 })
    const stored = rows(server, "SELECT storage_name, size FROM assets ORDER BY size")
    expect(stored.map(({ size }) => size)).toEqual([PNG.byteLength, other.byteLength])
    expect(new Set(stored.map(({ storage_name }) => storage_name)).size).toBe(2)
    const metadata = rows(server, "SELECT metadata FROM content_origins WHERE kind = 'asset'").map(({ metadata: value }) => String(value))
    expect(metadata.every((value) => /"sha256":"[0-9a-f]{64}"/.test(value))).toBe(true)
  }, TIMEOUT_MS)

  test('a page and its files stay behind the same boundary', async () => {
    const withSecretFile = () => xmlExport({
      'entities.xml': entitiesXml().replace(
        '<object class="Attachment" package="x"><id name="id">300</id>',
        `<object class="Attachment" package="x"><id name="id">320</id><property name="title"><![CDATA[salaries.png]]></property>
<property name="containerContent" class="Page" package="x"><id name="id">103</id></property></object>
<object class="Attachment" package="x"><id name="id">300</id>`,
      ),
      'attachments/103/320/1': Uint8Array.from([...PNG, 1]),
    })
    const held = await setup()
    const job = await imported(held, {}, withSecretFile())
    expect(await itemOf(held, job.id, 'page:103')).toMatchObject({ state: 'skipped', reason: 'restricted' })
    expect(await itemOf(held, job.id, 'attachment:103/salaries.png')).toMatchObject({ state: 'skipped', reason: 'restricted' })
    expect(rows(held, "SELECT count(*) AS n FROM assets WHERE filename LIKE 'salaries%'")).toEqual([{ n: 0 }])

    const staged = await setup()
    const vault = await privateSpace(staged)
    await imported(staged, { target: { restrictedSpace: vault } }, withSecretFile())
    expect((await page(staged, 'vault/docs/secret/inside')).content).toStartWith('More salaries.')
    expect(rows(staged, "SELECT folder FROM assets WHERE filename LIKE 'salaries%'")).toEqual([{ folder: expect.stringMatching(/^vault(\/|$)/) }])
  }, TIMEOUT_MS)

  test('a download that ends early is asked for once more, and never stored short', async () => {
    const downloadOf = async (cut: (nth: number) => boolean) => {
      const site = cloudSite()
      let asked = 0
      const fetcher: typeof site.fetcher = async (address, init) => {
        const answer = await site.fetcher(address, init)
        // The bytes come from the address that the download was redirected to.
        if (!address.startsWith('https://media.example.net/') || !cut(++asked)) return answer
        return new Response((await answer.arrayBuffer()).slice(0, 4), { status: 200, headers: answer.headers })
      }
      const server = await setup({ fetcher })
      const { id } = valueOf(await server.service.create({
        adapter: 'confluence-cloud', options: { baseUrl: CLOUD, spaces: 'DOCS', email: EMAIL }, secrets: { token: TOKEN },
      }, server.wiki.admin))
      await run(server, id, 'check')
      await run(server, id, 'prepare')
      const file = (await itemsOf(server, id)).find((item) => item.kind === 'asset')!
      return { asked: () => asked, file }
    }

    const once = await downloadOf((nth) => nth === 1)
    expect(once.file).toMatchObject({ state: 'staged', size: PNG.byteLength })
    expect(once.asked()).toBe(2)

    const always = await downloadOf(() => true)
    expect(always.file).toMatchObject({ state: 'failed', reason: 'size-mismatch' })
    expect(always.asked()).toBe(2)
  }, TIMEOUT_MS)

  test('a file that a process has read is not read again when another goes on', async () => {
    const downloads: string[] = []
    const site = cloudSite()
    const fetcher: typeof site.fetcher = (address, init) => {
      if (address.includes('/download')) downloads.push(address)
      return site.fetcher(address, init)
    }
    let isDying = true
    const server = await setup({
      fetcher,
      wrap: (part, name) => (name !== 'jobs' ? part : new Proxy(part, {
        get(object, key) {
          const value: unknown = Reflect.get(object, key)
          if (key !== 'addItems' || typeof value !== 'function') return value
          return (...args: unknown[]) => {
            // The server stops after the file has arrived and before its batch is noted.
            const [, , records, changes] = args as [string, string, readonly unknown[], { checkpoint?: string }]
            if (isDying && changes.checkpoint && records.length > 1) {
              isDying = false
              throw new Error('the process died')
            }
            return value.apply(object, args) as unknown
          }
        },
      })),
    })
    const { id } = valueOf(await server.service.create({
      adapter: 'confluence-cloud', options: { baseUrl: CLOUD, spaces: 'DOCS', email: EMAIL }, secrets: { token: TOKEN },
    }, server.wiki.admin))
    await run(server, id, 'check')
    await run(server, id, 'prepare')
    server.db.$client.exec('UPDATE migration_jobs SET next_attempt_at = 0')
    await workOff(server)
    expect(isDying).toBe(false)
    expect(valueOf(await server.service.get(id))).toMatchObject({ status: 'waiting', summary: { assets: { created: 1 } } })
    expect(downloads.filter((address) => address.startsWith(CLOUD))).toHaveLength(1)
  }, TIMEOUT_MS)
})

describe('who wrote what, and when', () => {
  test('the page keeps the dates of the source, and no account here is taken for a person there', async () => {
    const server = await setup()
    // An account of the same name does not become the author.
    server.db.$client.exec("INSERT INTO users (id, email, name, password_hash, role, created_at) VALUES ('u1', 'aoi@example.com', 'Aoi', 'x', 'editor', 1)")
    await imported(server)
    const guide = await page(server, 'docs/guide')
    expect(guide).toMatchObject({ createdAt: AT('2026-12-01T09:00:00Z'), updatedAt: AT('2026-12-02T10:30:00Z'), authorId: null, ownerId: null })
    const [newest] = await history(server, 'docs/guide')
    expect(newest).toMatchObject({ authorId: null, authorName: 'Ren', imported: true })

    const { identities } = await server.service.identities({ limit: 10, offset: 0 })
    expect(identities.map(({ name, userId, deactivated }) => ({ name, userId, deactivated }))).toEqual(expect.arrayContaining([
      { name: 'Aoi', userId: null, deactivated: false }, { name: 'Ren', userId: null, deactivated: true },
    ]))

    // Mapping later moves what this person wrote to the account, and taking the mapping back undoes it.
    const ren = identities.find(({ name }) => name === 'Ren')!
    server.db.$client.exec("INSERT INTO users (id, email, name, password_hash, role, created_at) VALUES ('u2', 'ren@here.example', 'Ren Here', 'x', 'editor', 1)")
    valueOf(await server.service.mapIdentity(ren.id, 'u2', server.wiki.admin))
    expect((await history(server, 'docs/guide'))[0]).toMatchObject({ authorId: 'u2', authorName: 'Ren Here' })
    expect((await comments(server, 'docs/guide')).filter(({ authorId }) => authorId === 'u2')).toHaveLength(1)
    valueOf(await server.service.mapIdentity(ren.id, null, server.wiki.admin))
    expect((await history(server, 'docs/guide'))[0]).toMatchObject({ authorId: null, authorName: 'Ren' })
    expect(await server.service.mapIdentity(ren.id, 'nobody', server.wiki.admin)).toMatchObject({ ok: false, error: { kind: 'validation' } })
  }, TIMEOUT_MS)

  test('earlier versions keep their number, order, authors and times', async () => {
    const server = await setup()
    await imported(server)
    const revisions = await history(server, 'docs/guide')
    expect(revisions.map(({ content, authorName, createdAt }) => [content.split('\n')[0]!.slice(0, 13), authorName, createdAt])).toEqual([
      [expect.stringContaining('Back'), 'Ren', AT('2026-12-02T10:30:00Z')],
      ['Second words.', 'Ren', AT('2026-12-01T15:00:00Z')],
      ['First words.', 'Aoi', AT('2026-12-01T09:00:00Z')],
    ])
    expect(revisions.map(({ title }) => title)).toEqual(['Guide', 'Guide', 'Guide draft'])
    // A second import of the same source adds none of them again.
    await imported(server, { continues: await lastImport(server) })
    expect(await history(server, 'docs/guide')).toHaveLength(3)
  }, TIMEOUT_MS)

  test('without the option, earlier versions are not read and the preview says so', async () => {
    const server = await setup()
    const job = await imported(server, { options: {} })
    expect(job.inventory?.findings.map(({ code }) => code)).toContain('history-skipped')
    expect(await history(server, 'docs/guide')).toHaveLength(1)
  }, TIMEOUT_MS)
})

describe('comments', () => {
  test('come with their replies, authors and places, and name nobody here', async () => {
    const server = await setup()
    await imported(server)
    const found = await comments(server, 'docs/guide')
    expect(found).toHaveLength(3)
    const root = found.find(({ anchor }) => anchor)!
    const reply = found.find(({ threadId }) => threadId === root.id)!
    expect(root).toMatchObject({ authorId: null, authorName: 'Ren', createdAt: AT('2026-12-01T11:00:00Z'), mentions: [], mentionedUsers: [] })
    expect(root.anchor).toMatchObject({ quote: 'ask', lost: false })
    // Words of the source neither mention nor link anything here.
    expect(root.body).toContain('@\u200BAoi')
    expect(root.body).toContain('@\u200Badmin')
    expect(reply).toMatchObject({ body: 'Ren knows.', authorName: 'Aoi' })
    // The link in a comment does not tell where a restricted page would be.
    expect(found.map(({ body }) => body).join(' ')).not.toContain('/docs/secret')
  }, TIMEOUT_MS)

  test('an inline comment whose words are gone stays, with the words it was about', async () => {
    const server = await setup()
    await imported(server, {}, xmlExport({ 'entities.xml': entitiesXml('<p>Rewritten since.</p>') }))
    const root = (await comments(server, 'docs/guide')).find(({ anchor }) => anchor)!
    expect(root.anchor).toMatchObject({ quote: 'ask', lost: true })
  }, TIMEOUT_MS)

  test('a rollback removes what the import brought and keeps what people wrote', async () => {
    const server = await setup()
    const done = await imported(server)
    expect((await run(server, done.id, 'rollBack')).status).toBe('done')
    expect(await exists(server, 'docs/guide')).toBe(false)
    expect(rows(server, 'SELECT count(*) AS n FROM page_comments')).toEqual([{ n: 0 }])
    expect(rows(server, 'SELECT count(*) AS n FROM content_attributions')).toEqual([{ n: 0 }])

    const kept = await setup()
    const second = await imported(kept)
    valueOf(await kept.wiki.services.comments.create('docs/guide', { body: 'Mine' }, kept.wiki.admin))
    await run(kept, second.id, 'rollBack')
    // The page has a comment of a person, so it stays, with everything that stands on it.
    expect(await exists(kept, 'docs/guide')).toBe(true)
    expect((await comments(kept, 'docs/guide')).map(({ body }) => body)).toContain('Mine')
    expect(await exists(kept, 'docs/folder/boxed')).toBe(false)
  }, TIMEOUT_MS)
})

describe('what is private', () => {
  test('goes only where its members read, and never to where others could', async () => {
    const server = await setup()
    valueOf(await server.wiki.services.spaces.create(server.wiki.admin, { name: 'Open', key: 'open', access: 'site' }))
    const refused = await server.service.create({ adapter: 'confluence-xml', target: { restrictedSpace: 'open' } }, server.wiki.admin)
    expect(refused).toMatchObject({ ok: false, error: { kind: 'validation' } })
    expect(await server.service.create({ adapter: 'confluence-xml', target: { restrictedSpace: 'nowhere' } }, server.wiki.admin))
      .toMatchObject({ ok: false })

    const vault = await privateSpace(server)
    const job = await imported(server, { target: { restrictedSpace: vault } })
    expect(job.status).toBe('done')
    expect((await page(server, 'vault/docs/secret')).content).toStartWith('Salaries.')
    expect(await exists(server, 'docs/secret')).toBe(false)
    // Nothing outside the space names the restricted pages or leads to them.
    const outside = rows(server, "SELECT content FROM pages WHERE path NOT LIKE 'vault/%'").map(({ content }) => String(content)).join('\n')
    expect(outside).not.toMatch(/Salaries|vault\//i)
    // Nor does a comment on an open page: it has the words that its writer chose, and the address in the source.
    const said = (await comments(server, 'docs/guide')).map(({ body }) => body)
    expect(said.join('\n')).not.toMatch(/Salaries|vault\//i)
    // The person who reads the site does not read the space.
    const reader = await server.wiki.services.authz.renewed({ id: 'reader', role: 'editor' }, null)
    expect([await server.wiki.services.authz.hides(reader, 'vault/docs/secret'), await server.wiki.services.authz.hides(null, 'vault/docs/secret')])
      .toEqual([true, true])
    const metadata = String(rows(server, "SELECT metadata FROM content_origins WHERE external_id = 'page:102'")[0]!.metadata)
    expect(JSON.parse(metadata)).toMatchObject({ restrictedUsers: 'Ren', restrictedGroups: 'hr', restrictedBy: '102' })
  }, TIMEOUT_MS)

  test('a page that was imported in the open and is restricted since gets nothing new there, and the report says it', async () => {
    /** The guide is restricted now, and somebody has said something on it since. */
    const restrictGuide = (body?: string) => xmlExport({
      'entities.xml': entitiesXml(body).replace(
        '<object class="Attachment" package="x"><id name="id">300</id>',
        `<object class="ContentPermissionSet" package="x"><id name="id">610</id><property name="type"><![CDATA[View]]></property>
<property name="owningContent" class="Page" package="x"><id name="id">101</id></property></object>
<object class="Comment" package="x"><id name="id">499</id><property name="containerContent" class="Page" package="x"><id name="id">101</id></property>
<property name="creationDate">2026-12-20 09:00:00.000</property>
<collection name="bodyContents" class="java.util.Collection"><element class="BodyContent" package="x"><id name="id">9499</id></element></collection></object>
<object class="BodyContent" package="x"><id name="id">9499</id><property name="body"><![CDATA[<p>Said after it was closed.</p>]]></property>
<property name="content" class="Comment" package="x"><id name="id">499</id></property><property name="bodyType">2</property></object>
<object class="Attachment" package="x"><id name="id">300</id>`,
      ),
    })
    // With its words as they were, and with other words.
    for (const [body, reason] of [[undefined, 'unchanged'], ['<p>Now secret.</p>', 'restricted-target-open']] as const) {
      const server = await setup()
      await imported(server)
      const open = (await page(server, 'docs/guide')).content
      const said = await comments(server, 'docs/guide')
      const vault = await privateSpace(server)
      const job = await imported(server, { continues: await lastImport(server), target: { restrictedSpace: vault } }, restrictGuide(body))
      expect((await page(server, 'docs/guide')).content).toBe(open)
      expect((await comments(server, 'docs/guide')).map(({ body: text }) => text)).toEqual(said.map(({ body: text }) => text))
      const item = await itemOf(server, job.id, 'page:101')
      expect([item.reason, item.issues.map(({ code }) => code)])
        .toEqual([reason, expect.arrayContaining(['restricted-since-import'])])
    }
  }, TIMEOUT_MS)

  test('only administrators may be in the space for restricted content', async () => {
    const server = await setup()
    server.db.$client.exec("INSERT INTO users (id, email, name, password_hash, role, created_at) VALUES ('a1', 'admin@example.com', 'Admin', 'x', 'admin', 1)")
    server.db.$client.exec("INSERT INTO users (id, email, name, password_hash, role, created_at) VALUES ('e1', 'editor@example.com', 'Editor', 'x', 'editor', 1)")
    const { spaces, authz } = server.wiki.services
    const admin = await authz.renewed({ id: 'a1', role: 'admin' }, null)
    const usable = async () => (await server.service.create({ adapter: 'confluence-xml', target: { restrictedSpace: 'vault' } }, server.wiki.admin)).ok
    // As the web client makes it: whoever creates a space is in it.
    valueOf(await spaces.create(admin, { name: 'Vault', key: 'vault', access: 'members' }))
    expect((await spaces.members(admin, 'vault'))).toMatchObject({ ok: true, value: [{ subjectId: 'a1', role: 'full' }] })
    expect(await usable()).toBe(true)
    valueOf(await spaces.setMember(admin, 'vault', { subjectType: 'user', subjectId: 'e1' }, 'viewer'))
    expect(await usable()).toBe(false)
    valueOf(await spaces.removeMember(admin, 'vault', { subjectType: 'user', subjectId: 'e1' }))
    // Who is in a group can change without anybody looking at the space.
    valueOf(await spaces.setMember(admin, 'vault', { subjectType: 'group', subjectId: 'viewers' }, 'viewer'))
    expect(await usable()).toBe(false)
  }, TIMEOUT_MS)

  test('a space that was opened after the plan takes nothing restricted', async () => {
    const server = await setup()
    const vault = await privateSpace(server)
    const job = await plan(server, { target: { restrictedSpace: vault } })
    valueOf(await server.wiki.services.spaces.update(server.wiki.admin, vault, { access: 'site' }))
    await run(server, job.id, 'apply')
    expect(await exists(server, 'vault/docs/secret')).toBe(false)
    expect(await exists(server, 'vault/docs/secret/inside')).toBe(false)
  }, TIMEOUT_MS)
})

/** The test space with more objects in its export. */
const withObjects = (objects: string, xml = entitiesXml()) => xml.replace('</hibernate-generic>', `${objects}</hibernate-generic>`)

/** A file of the page "Inside", which only some may see because of the page above it. */
const withSecretFile = () => xmlExport({
  'entities.xml': withObjects(`<object class="Attachment" package="x"><id name="id">320</id><property name="title"><![CDATA[salaries.png]]></property>
<property name="containerContent" class="Page" package="x"><id name="id">103</id></property></object>`),
  'attachments/103/320/1': Uint8Array.from([...PNG, 1]),
})
const SECRET_FILE = 'attachment:103/salaries.png'
const storedSecrets = (server: Setup) => rows(server, "SELECT folder FROM assets WHERE filename = 'salaries.png'")

const openUp = async ({ wiki }: TestProcess, key: string): Promise<void> => {
  valueOf(await wiki.services.spaces.update(wiki.admin, key, { access: 'site' }))
}

describe('what is restricted stays so when a step is repeated or decided again', () => {
  test('a file that failed is not stored after the space was opened', async () => {
    let fails = true
    const server = await setup({
      wrap: (part, name) => (name !== 'target' ? part : {
        ...part,
        createAsset: async (...args: Parameters<MigrationTarget['createAsset']>) => {
          if (fails && args[0].filename === 'salaries.png') {
            fails = false
            return { ok: false, error: { kind: 'internal', message: 'The storage is away.' } }
          }
          return await (part as unknown as MigrationTarget).createAsset(...args)
        },
      }) as typeof part,
    })
    const vault = await privateSpace(server)
    const done = await imported(server, { target: { restrictedSpace: vault } }, withSecretFile())
    expect((await itemOf(server, done.id, SECRET_FILE)).state).toBe('failed')
    await openUp(server, vault)
    await run(server, done.id, 'resume')
    expect(await itemOf(server, done.id, SECRET_FILE)).toMatchObject({ state: 'skipped', reason: 'restricted-space-open' })
    expect(storedSecrets(server)).toEqual([])
  }, TIMEOUT_MS)

  test('a server that stopped while it stored a file asks about the space again', async () => {
    let stops = true
    const server = await setup({
      wrap: (part, name) => (name !== 'target' ? part : {
        ...part,
        createAsset: async (...args: Parameters<MigrationTarget['createAsset']>) => {
          if (stops && args[0].filename === 'salaries.png') {
            stops = false
            throw new Error('the server stopped')
          }
          return await (part as unknown as MigrationTarget).createAsset(...args)
        },
      }) as typeof part,
    })
    const vault = await privateSpace(server)
    const job = await plan(server, { target: { restrictedSpace: vault } }, withSecretFile())
    await run(server, job.id, 'apply')
    await openUp(server, vault)
    server.db.$client.exec('UPDATE migration_jobs SET next_attempt_at = 0')
    await workOff(server)
    expect(await itemOf(server, job.id, SECRET_FILE)).toMatchObject({ state: 'skipped', reason: 'restricted-space-open' })
    expect(storedSecrets(server)).toEqual([])
  }, TIMEOUT_MS)

  test('leaving a file out and taking it in again keeps it bound for the space', async () => {
    const server = await setup()
    const vault = await privateSpace(server)
    const job = await plan(server, { target: { restrictedSpace: vault } }, withSecretFile())
    const { id } = await itemOf(server, job.id, SECRET_FILE)
    valueOf(await server.service.decide(job.id, id, { included: false }, server.wiki.admin))
    valueOf(await server.service.decide(job.id, id, { included: true }, server.wiki.admin))
    await openUp(server, vault)
    await run(server, job.id, 'apply')
    expect((await itemOf(server, job.id, SECRET_FILE)).reason).toBe('restricted-space-open')
    expect(storedSecrets(server)).toEqual([])
  }, TIMEOUT_MS)

  test('a page that was moved into the open gets no new text, also when the write is tried again', async () => {
    let fails = false
    const server = await setup({
      wrap: (part, name) => (name !== 'target' ? part : {
        ...part,
        updatePage: async (...args: Parameters<MigrationTarget['updatePage']>) => {
          if (fails && args[0].path === 'vault/docs/secret') {
            fails = false
            return { ok: false, error: { kind: 'internal', message: 'The database is away.' } }
          }
          return await (part as unknown as MigrationTarget).updatePage(...args)
        },
      }) as typeof part,
    })
    const vault = await privateSpace(server)
    await imported(server, { target: { restrictedSpace: vault } })
    const newer = xmlExport({ 'entities.xml': entitiesXml().replace('<p>Salaries.</p>', '<p>New salary table.</p>') })
    const job = await plan(server, { target: { restrictedSpace: vault, conflicts: 'replace' }, continues: await lastImport(server) }, newer)
    fails = true
    await run(server, job.id, 'apply')
    valueOf(await server.wiki.services.pages.move('vault/docs/secret', 'docs/secret', server.wiki.admin))
    await run(server, job.id, 'resume')
    expect(await itemOf(server, job.id, 'page:102')).toMatchObject({ state: 'skipped', reason: 'restricted-target-open' })
    expect((await page(server, 'docs/secret')).content).not.toContain('New salary table.')
  }, TIMEOUT_MS)

  test('a path that an administrator gives such a page is where it and its files go', async () => {
    const server = await setup()
    const vault = await privateSpace(server)
    const job = await plan(server, { target: { restrictedSpace: vault } }, withSecretFile())
    const { id } = await itemOf(server, job.id, 'page:103')
    valueOf(await server.service.decide(job.id, id, { path: 'docs/no-longer-secret' }, server.wiki.admin))
    await run(server, job.id, 'apply')
    expect((await page(server, 'docs/no-longer-secret')).content).toBeTruthy()
    expect(storedSecrets(server)).toHaveLength(1)
    expect((await itemOf(server, job.id, SECRET_FILE)).state).toBe('applied')
    // The other restricted page was not spoken of, and is where it was bound for.
    expect(await exists(server, 'vault/docs/secret')).toBe(true)
  }, TIMEOUT_MS)

  test('a public link that takes in pages of the space keeps restricted pages and files out of it', async () => {
    const server = await setup()
    const vault = await privateSpace(server)
    const { pages, shares, spaces } = server.wiki.services
    // A space for members only has public links turned off until somebody turns them on.
    valueOf(await spaces.update(server.wiki.admin, vault, { publicSharing: true }))
    valueOf(await pages.create({ path: vault, title: 'Vault', content: 'Home.', status: 'verified' }, server.wiki.admin))
    valueOf(await shares.create({ path: vault, includeSubpages: true }, server.wiki.admin))
    const done = await imported(server, { target: { restrictedSpace: vault, defaultStatus: 'verified' } }, withSecretFile())
    for (const id of ['page:102', 'page:103', SECRET_FILE]) {
      expect(await itemOf(server, done.id, id)).toMatchObject({ state: 'skipped', reason: 'restricted-target-open' })
    }
    expect(await exists(server, 'vault/docs/secret')).toBe(false)
    expect(storedSecrets(server)).toEqual([])
    // What is open in the source is not held back by it.
    expect(await exists(server, 'docs/guide')).toBe(true)
  }, TIMEOUT_MS)

  test('a page with a public link gets no new restricted text, also while public links are turned off', async () => {
    const server = await setup()
    const vault = await privateSpace(server)
    await imported(server, { target: { restrictedSpace: vault } })
    const { shares, spaces } = server.wiki.services
    valueOf(await spaces.update(server.wiki.admin, vault, { publicSharing: true }))
    valueOf(await shares.create({ path: 'vault/docs/secret' }, server.wiki.admin))
    valueOf(await spaces.update(server.wiki.admin, vault, { publicSharing: false }))
    const newer = xmlExport({ 'entities.xml': entitiesXml().replace('<p>Salaries.</p>', '<p>New salary table.</p>') })
    const done = await imported(server, { target: { restrictedSpace: vault, conflicts: 'replace' }, continues: await lastImport(server) }, newer)
    expect(await itemOf(server, done.id, 'page:102')).toMatchObject({ state: 'skipped', reason: 'restricted-target-open' })
    expect((await page(server, 'vault/docs/secret')).content).not.toContain('New salary table.')
  }, TIMEOUT_MS)
})

describe('a source that changes while it is read', () => {
  /** A Cloud site whose answers can change, and a job store that is lost once, right before a batch is noted. */
  const interrupted = async (answers: Record<string, (url: URL) => unknown>, download?: () => Uint8Array<ArrayBuffer>) => {
    const site = cloudSite({ answers })
    let interrupts = true
    const server = await setup({
      fetcher: async (url, init) => (download && url.startsWith('https://media.example.net/')
        ? new Response(download()) : await site.fetcher(url, init)),
      wrap: (part, name) => (name !== 'jobs' ? part : {
        ...part,
        addItems: async (...args: Parameters<MigrationRepository['addItems']>) => {
          if (interrupts && args[2].length > 1) {
            interrupts = false
            throw new Error('the database went away')
          }
          return await (part as unknown as MigrationRepository).addItems(...args)
        },
      }) as typeof part,
    })
    const { id } = valueOf(await server.service.create(
      { adapter: 'confluence-cloud', options: { baseUrl: CLOUD, spaces: 'DOCS', email: EMAIL }, secrets: { token: TOKEN } }, server.wiki.admin,
    ))
    await run(server, id, 'check')
    await run(server, id, 'prepare')
    // The file of the batch was noted on its own, before the batch.
    expect((await itemsOf(server, id)).map(({ externalId }) => externalId)).toEqual(['attachment:101/diagram.png'])
    const goOn = async (): Promise<void> => {
      server.db.$client.exec('UPDATE migration_jobs SET next_attempt_at = 0')
      await workOff(server)
    }
    return { server, id, goOn }
  }

  test('a restriction that is added before the reading goes on holds the file back, too', async () => {
    let restricted = false
    const { server, id, goOn } = await interrupted({
      '/api/v2/pages/101/restriction-state': () => ({ state: restricted ? 'VIEW_RESTRICTED' : 'OPEN' }),
    })
    restricted = true
    await goOn()
    await run(server, id, 'apply')
    expect(await itemOf(server, id, 'attachment:101/diagram.png')).toMatchObject({ state: 'skipped', reason: 'restricted' })
    expect(rows(server, 'SELECT count(*) AS n FROM assets')).toEqual([{ n: 0 }])
  }, TIMEOUT_MS)

  test('a new version of a file that appears before the reading goes on is the one that arrives', async () => {
    let version = 2
    let bytes = Uint8Array.from(PNG)
    const { server, id, goOn } = await interrupted({
      '/api/v2/pages/101/attachments': () => ({
        results: [{ id: 'att300', title: 'diagram.png', mediaType: 'image/png', fileSize: bytes.byteLength, version: { number: version }, webuiLink: '/x' }],
        _links: {},
      }),
    }, () => bytes)
    version = 3
    bytes = Uint8Array.from([...PNG, 7])
    await goOn()
    await run(server, id, 'apply')
    expect(await itemOf(server, id, 'attachment:101/diagram.png')).toMatchObject({ state: 'applied', size: bytes.byteLength })
    expect(rows(server, 'SELECT count(*) AS n FROM migration_items GROUP BY position HAVING n > 1')).toEqual([])
  }, TIMEOUT_MS)
})

describe('what was never published, or was deleted here', () => {
  test('an unpublished draft is not taken for an earlier version', async () => {
    const server = await setup()
    const draft = `<object class="Page" package="x"><id name="id">299</id><property name="title"><![CDATA[Guide]]></property>
<property name="originalVersion" class="Page" package="x"><id name="id">101</id></property><property name="version"><![CDATA[1]]></property>
<property name="contentStatus"><![CDATA[draft]]></property><property name="lastModificationDate">2026-12-03 09:00:00.000</property>
<collection name="bodyContents" class="java.util.Collection"><element class="BodyContent" package="x"><id name="id">9299</id></element></collection></object>
<object class="BodyContent" package="x"><id name="id">9299</id><property name="body"><![CDATA[<p>Not to be read yet.</p>]]></property>
<property name="content" class="Page" package="x"><id name="id">299</id></property><property name="bodyType">2</property></object>`
    const job = await imported(server, {}, xmlExport({ 'entities.xml': withObjects(draft) }))
    const versions = await history(server, 'docs/guide')
    expect(versions.map(({ content }) => content).join('\n')).not.toContain('Not to be read yet.')
    // The version whose number the draft carries is there.
    expect(versions.map(({ content }) => content)).toContain('First words.')
    expect(job.inventory?.findings.map(({ code }) => code)).toContain('drafts-skipped')
  }, TIMEOUT_MS)

  test('a later import brings back no comment and no version that somebody removed here', async () => {
    const server = await setup()
    await imported(server)
    const found = await comments(server, 'docs/guide')
    const root = found.find(({ anchor }) => anchor)!
    const reply = found.find(({ threadId }) => threadId === root.id)!
    const other = found.find(({ id }) => id !== root.id && id !== reply.id)!
    valueOf(await server.wiki.services.comments.remove(reply.id, server.wiki.admin))
    valueOf(await server.wiki.services.comments.remove(other.id, server.wiki.admin))
    valueOf(await server.wiki.services.admin.purgeHistory(server.wiki.admin, { keepLatest: 0, olderThanDays: 1 }))
    const left = (await comments(server, 'docs/guide')).map(({ id }) => id)
    const versions = (await history(server, 'docs/guide')).length
    await imported(server, { continues: await lastImport(server) })
    expect((await comments(server, 'docs/guide')).map(({ id }) => id)).toEqual(left)
    expect(await history(server, 'docs/guide')).toHaveLength(versions)
  }, TIMEOUT_MS)

  test('nobody is named as the writer of a text when the source does not say who changed it', async () => {
    const server = await setup()
    // Version three, and no word of who made it: the creator is not taken for that person.
    const xml = entitiesXml().replace(/<property name="lastModifier" class="ConfluenceUserImpl"[^\n]*?<\/property>(?=\s*<property name="contentStatus"><!\[CDATA\[current\]\]><\/property>\s*<collection name="labellings")/, '')
    expect(xml).not.toBe(entitiesXml())
    await imported(server, {}, xmlExport({ 'entities.xml': xml }))
    expect((await history(server, 'docs/guide'))[0]!.authorName ?? null).toBeNull()

    const exported = await setup()
    const job = valueOf(await exported.service.create(
      { adapter: 'confluence-html', options: { allPagesOpen: true } }, exported.wiki.admin,
    ))
    valueOf(await exported.service.upload(job.id, 0, htmlExport()))
    await run(exported, job.id, 'check')
    await run(exported, job.id, 'prepare')
    await run(exported, job.id, 'apply')
    // "Created by Aoi, last modified on" names no one for the change.
    expect((await history(exported, 'docs/guide'))[0]!.authorName ?? null).toBeNull()
  }, TIMEOUT_MS)
})

describe('much in a small upload', () => {
  test('many comments that name one long text bring only so much of it', async () => {
    const server = await setup()
    const comments_ = Array.from({ length: 100 }, (_, at) => `<object class="Comment" package="x"><id name="id">c${at}</id>
<property name="containerContent" class="Page" package="x"><id name="id">101</id></property>
<collection name="bodyContents" class="java.util.Collection"><element class="BodyContent" package="x"><id name="id">9999</id></element></collection></object>`).join('')
    const long = `<object class="BodyContent" package="x"><id name="id">9999</id><property name="body"><![CDATA[<p>${'word '.repeat(30_000)}</p>]]></property><property name="bodyType">2</property></object>`
    const job = await plan(server, {}, xmlExport({ 'entities.xml': withObjects(long + comments_) }))
    // Ten mebibytes hold the three comments of the space and sixty-nine of these.
    expect((await itemOf(server, job.id, 'page:101')).issues).toContainEqual(expect.objectContaining({ code: 'comments-dropped', message: expect.stringContaining(': 31') }))
  }, TIMEOUT_MS)

  test('replies that hang on replies, and loops, are sorted into threads in one pass', () => {
    const chain = Array.from({ length: 100_000 }, (_, at) => ({ id: `${at}`, parent: at ? `${at - 1}` : undefined }))
    const started = performance.now()
    const roots = threadRootsOf(chain, ({ id }) => id, ({ parent }) => parent)
    expect(performance.now() - started).toBeLessThan(2_000)
    expect(roots.get('99999')!.id).toBe('0')
    const loop = threadRootsOf(
      [{ id: 'a', parent: 'b' }, { id: 'b', parent: 'a' }, { id: 'c', parent: 'b' }, { id: 'd', parent: 'gone' }],
      ({ id }) => id, ({ parent }) => parent,
    )
    // One of the two that name each other begins the thread of both.
    expect([loop.get('a')!.id, loop.get('b')!.id, loop.get('c')!.id, loop.get('d')!.id]).toEqual(['a', 'a', 'a', 'd'])
  })

  test('the words of one comment after the other are looked for, with room for the server in between', async () => {
    let pauses = 0
    let added = 0
    const work = createImportedWork(
      { job: { id: 'job', source: 'source', options: JSON.stringify({ target: {} }) }, pause: async () => { pauses += 1 } } as unknown as JobRun,
      {
        content: { findIdentities: async () => [], listByPage: async () => [], saveAttributions: async () => undefined },
        files: {},
        target: {
          accepts: async () => true, commentsOf: async () => [], isPrivateSpace: async () => false, isPrivatePlace: async () => false,
          addComments: async (_page: unknown, values: readonly unknown[]) => { added = values.length },
        },
      } as unknown as Parameters<typeof createImportedWork>[1],
      { resolve: async (texts) => [...texts], mapsRestrictions: false, accessOf: async () => ({ kind: 'open' }) },
    )
    const comments_ = Array.from({ length: 5 }, (_, at) => ({ key: `${at}`, body: 'Said.' }))
    await work.add(
      { data: JSON.stringify({ comments: comments_ }) } as MigrationItemRecord,
      { id: 'page', path: 'docs/page', renderedHtml: '<p>Text.</p>' } as PageRecord,
      { id: 'u', role: 'admin' }, false,
    )
    expect([pauses, added]).toEqual([5, 5])
  })
})
