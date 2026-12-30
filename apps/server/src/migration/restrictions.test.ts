/** Restrictions of Confluence become restrictions of this wiki: who gets in, when they are set, and what is taken back. */
import { afterEach, describe, expect, test } from 'bun:test'
import { can, parseRestrictionMembers, type SpaceMember } from '@kawaii-wiki/core'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createDb, type DB } from '../db/client.ts'
import { createSqliteDatabaseAdapter } from '../http/database-adapter.ts'
import { restrictionRecord } from '../repositories/page-restrictions.ts'
import type { UserRecord } from '../repositories/users.ts'
import { migrationAdapters } from './adapters/index.ts'
import { CLOUD, cloudSite, DATA_CENTER, dataCenterSite, EMAIL, entitiesXml, htmlExport, TOKEN, xmlExport } from './confluence/test-space.ts'
import type { MigrationJobInput } from './service.ts'
import type { MigrationTarget } from './target.ts'
import {
  createTestProcess, createTestWiki, lastImport, PNG, run, valueOf, type ProcessOptions, type TestProcess,
} from './test-support.ts'

const TIMEOUT_MS = 30_000
const open: Array<{ db: DB; dir: string }> = []

interface People {
  readonly ren: UserRecord
  readonly mia: UserRecord
}

type Setup = TestProcess & People

const setup = async (options: ProcessOptions = {}): Promise<Setup> => {
  const dir = mkdtempSync(join(tmpdir(), 'migration-restrictions-'))
  const db = createDb(':memory:')
  open.push({ db, dir })
  const wiki = await createTestWiki(createSqliteDatabaseAdapter(db), dir)
  const account = async (name: string) =>
    valueOf(await wiki.services.users.create({ email: `${name}@example.com`, name, password: 'a long enough password', role: 'editor' }))
  const people = { ren: await account('ren'), mia: await account('mia') }
  valueOf(await wiki.services.authz.createGroup(wiki.admin, { key: 'hr-team', name: 'HR team' }))
  return { ...createTestProcess(wiki, { adapters: migrationAdapters, ...options }), ...people }
}

afterEach(() => {
  for (const { db, dir } of open.splice(0)) {
    db.$client.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

const id = (value: string) => `<id name="id">${value}</id>`
const text = (name: string, value: string) => `<property name="${name}"><![CDATA[${value}]]></property>`
const reference = (name: string, kind: string, value: string) => `<property name="${name}" class="${kind}" package="x">${id(value)}</property>`
const object = (kind: string, value: string, ...inside: string[]) => `<object class="${kind}" package="x">${id(value)}${inside.join('')}</object>`
const list = (name: string, kind: string, values: readonly string[]) =>
  `<collection name="${name}" class="java.util.Collection">${values.map((value) => `<element class="${kind}" package="x">${id(value)}</element>`).join('')}</collection>`

/** A file on the restricted page 102. */
const SECRET_FILE = [
  object('Attachment', '310', text('title', 'salaries.png'), text('version', '1'), reference('containerContent', 'Page', '102'), text('contentStatus', 'current'), list('contentProperties', 'ContentProperty', ['311'])),
  object('ContentProperty', '311', text('name', 'MEDIA_TYPE'), text('stringValue', 'image/png')),
]
/** Only Ren may edit page 101. */
const EDIT_RESTRICTION = [
  object('ContentPermissionSet', '620', text('type', 'Edit'), reference('owningContent', 'Page', '101'), list('contentPermissions', 'ContentPermission', ['621'])),
  object('ContentPermission', '621', text('type', 'Edit'), reference('userSubject', 'ConfluenceUserImpl', 'user-2')),
]

const archiveWith = (objects: readonly string[] = SECRET_FILE, entities = entitiesXml()): Uint8Array => xmlExport({
  'entities.xml': entities.replace('</hibernate-generic>', `${objects.join('\n')}\n</hibernate-generic>`),
  'attachments/102/310/1': PNG,
})

// Verified rather than drafts, so that those who may only view can open what is imported.
const MAPPING: Partial<MigrationJobInput> = { target: { mapRestrictions: true, defaultStatus: 'verified' } }

const plan = async (server: TestProcess, input: Partial<MigrationJobInput> = MAPPING, archive = archiveWith()) => {
  const { id: jobId } = valueOf(await server.service.create({ adapter: 'confluence-xml', options: { history: true }, ...input }, server.wiki.admin))
  valueOf(await server.service.upload(jobId, 0, archive))
  await run(server, jobId, 'check')
  return await run(server, jobId, 'prepare')
}

/** What an administrator does between the preview and the import. */
const connect = async (server: Setup, { ren = true, hr = true }: { ren?: boolean; hr?: boolean } = {}): Promise<void> => {
  const { admin } = server.wiki
  const { identities } = await server.service.identities({ limit: 50, offset: 0 })
  const { groups } = await server.service.groups({ limit: 50, offset: 0 })
  if (ren) valueOf(await server.service.mapIdentity(identities.find(({ name }) => name === 'Ren')!.id, server.ren.id, admin))
  if (hr) valueOf(await server.service.mapGroup(groups.find(({ name }) => name === 'hr')!.id, 'hr-team', admin))
}

/** Plans, connects, plans again and imports. */
const imported = async (server: Setup, who: Parameters<typeof connect>[1] = {}, input = MAPPING, archive = archiveWith()) => {
  const { id: jobId } = await plan(server, input, archive)
  await connect(server, who)
  await run(server, jobId, 'prepare')
  return await run(server, jobId, 'apply')
}

const itemOf = async ({ service }: TestProcess, jobId: string, externalId: string) =>
  valueOf(await service.items(jobId, {}, { limit: 200, offset: 0 })).find((item) => item.externalId === externalId)!
const codes = async (server: TestProcess, jobId: string, externalId: string) =>
  (await itemOf(server, jobId, externalId)).issues.map(({ code }) => code)

const exists = async ({ wiki }: TestProcess, path: string): Promise<boolean> => (await wiki.services.pages.getByPath(path)).ok
const principal = ({ wiki }: TestProcess, user: UserRecord) => wiki.services.authz.principalForUser(user)
const sees = async (server: TestProcess, user: UserRecord | null, path: string): Promise<boolean> =>
  !await server.wiki.services.authz.hides(user && await principal(server, user), path)
const edits = async (server: TestProcess, user: UserRecord, path: string): Promise<boolean> =>
  can(await principal(server, user), 'page:update', { path })

/** The restrictions that stand at exactly this path, as who may do what. */
const standing = async ({ wiki }: TestProcess, path: string) =>
  (await wiki.services.restrictions.standingAt(path)).map(({ scope, members }) => ({
    scope,
    members: parseRestrictionMembers(members).map(({ subjectType, subjectId, role }) => `${subjectType}:${subjectId ?? ''}:${role}`).sort(),
  }))
const members = (server: Setup, ...names: Array<'ren' | 'mia' | 'hr'>): string[] =>
  names.map((name) => (name === 'hr' ? 'group:hr-team:viewer' : `user:${server[name].id}:viewer`)).sort()

const opens = async (server: TestProcess, user: UserRecord | null, storageName: string): Promise<boolean> =>
  server.wiki.services.assets.canOpen(user && await principal(server, user), storageName)

/** Takes every connection of a person or group back. */
const disconnect = async (server: TestProcess): Promise<void> => {
  const { admin } = server.wiki
  const { identities } = await server.service.identities({ limit: 50, offset: 0 })
  const { groups } = await server.service.groups({ limit: 50, offset: 0 })
  for (const { id } of identities) valueOf(await server.service.mapIdentity(id, null, admin))
  for (const { id } of groups) valueOf(await server.service.mapGroup(id, null, admin))
}

/** What the preview's dialog does: it sends whether the item is taken along with every change. */
const decide = async (server: TestProcess, jobId: string, externalId: string, decision: { included: boolean; path?: string }) =>
  valueOf(await server.service.decide(jobId, (await itemOf(server, jobId, externalId)).id, decision, server.wiki.admin))

const FILE = 'attachment:102/salaries.png'
/** Page 103, which lies below 102, may also be viewed by Ren only. */
const NESTED = [
  object('ContentPermissionSet', '650', text('type', 'View'), reference('owningContent', 'Page', '103'), list('contentPermissions', 'ContentPermission', ['651'])),
  object('ContentPermission', '651', text('type', 'View'), reference('userSubject', 'ConfluenceUserImpl', 'user-2')),
]
/** Page 102 may be viewed by the group hr only, and no longer by Ren as well. */
const hrOnly = (): string => entitiesXml().replace('<element class="ContentPermission" package="x"><id name="id">602</id></element>', '')
/** Page 102 may be viewed only by Aoi, whom nobody has connected. */
const aoiOnly = (): string => entitiesXml()
  .replace('<property name="groupName"><![CDATA[hr]]></property>', '<property name="userSubject" class="ConfluenceUserImpl" package="x"><id name="id">user-1</id></property>')
  .replace(/(<id name="id">602<\/id>.*?)user-2/, '$1user-1')

/** Page 101 may be viewed by Aoi only. */
const GUIDE_AOI = [
  object('ContentPermissionSet', '660', text('type', 'View'), reference('owningContent', 'Page', '101'), list('contentPermissions', 'ContentPermission', ['661'])),
  object('ContentPermission', '661', text('type', 'View'), reference('userSubject', 'ConfluenceUserImpl', 'user-1')),
]

/** Puts a restriction there as somebody here would. */
const restrictByHand = async ({ wiki }: TestProcess, path: string, who: readonly SpaceMember[]): Promise<void> =>
  wiki.services.restrictions.place(path, [restrictionRecord({ path, scope: 'subtree', members: who }, wiki.admin.id, Date.now())])
const viewer = (user: UserRecord): SpaceMember => ({ subjectType: 'user', subjectId: user.id, role: 'viewer' })

describe('view restrictions', () => {
  test('hold a page back until those they name are connected, and then arrive with it', async () => {
    const server = await setup()
    const job = await plan(server)
    expect(await itemOf(server, job.id, 'page:102')).toMatchObject({ included: false, reason: 'restricted' })
    expect(await codes(server, job.id, 'page:102')).toContain('restriction-nobody')
    expect((await server.service.groups({ limit: 50, offset: 0 })).groups.map(({ name, groupKey }) => [name, groupKey]))
      // Also those who may view the space; nothing is connected by its name.
      .toEqual([['hr', null], ['staff', null]])

    await connect(server)
    await run(server, job.id, 'prepare')
    for (const page of ['page:102', 'page:103']) {
      expect(await itemOf(server, job.id, page)).toMatchObject({ included: true, reason: 'restriction-mapped' })
    }
    expect((await run(server, job.id, 'apply')).status).toBe('done')

    expect(await standing(server, 'docs/secret')).toEqual([{ scope: 'subtree', members: members(server, 'ren', 'hr') }])
    // What is below is held by the restriction above, as in the source.
    expect(await standing(server, 'docs/secret/inside')).toEqual([])
    for (const path of ['docs/secret', 'docs/secret/inside']) {
      expect([await sees(server, server.ren, path), await sees(server, server.mia, path), await sees(server, null, path)])
        .toEqual([true, false, false])
      // The source only says who may view; editing is for those it names for that.
      expect(await edits(server, server.ren, path)).toBe(false)
    }
    valueOf(await server.wiki.services.authz.addUserToGroup(server.wiki.admin, server.mia.id, 'hr-team'))
    expect(await sees(server, server.mia, 'docs/secret')).toBe(true)
  }, TIMEOUT_MS)

  test('stand before the page is written, and its files are never there without its readers', async () => {
    const written: string[] = []
    let server: Setup
    const watched = (target: MigrationTarget): MigrationTarget => ({
      ...target,
      async createPage(pageId, input, who, authorship) {
        if (input.path.startsWith('docs/secret')) written.push(`${input.path} held by ${(await target.restrictionsHolding(input.path)).length}`)
        return await target.createPage(pageId, input, who, authorship)
      },
      async createAsset(asset, who) {
        const created = await target.createAsset(asset, who)
        // Before anything else happens: the file is known to belong to its page the moment it is there.
        if (asset.filename === 'salaries.png') written.push(`file of ${(await server.wiki.services.assets.accessPaths(asset.storageName)).join()}`)
        return created
      },
    })
    server = await setup({
      wrap: <T extends object>(part: T, name: string): T => (name === 'target' ? watched(part as unknown as MigrationTarget) as unknown as T : part),
    })
    const job = await imported(server)
    expect(job.status).toBe('done')
    expect(written).toEqual(['docs/secret held by 1', 'docs/secret/inside held by 1', 'file of docs/secret'])

    const file = await itemOf(server, job.id, 'attachment:102/salaries.png')
    expect(file).toMatchObject({ state: 'applied', result: 'created' })
    const storageName = (await server.wiki.database.migrations.findItem(file.id))!.targetPath!
    expect(await server.wiki.services.assets.canOpen(await principal(server, server.ren), storageName)).toBe(true)
    expect(await server.wiki.services.assets.canOpen(await principal(server, server.mia), storageName)).toBe(false)
    expect(await server.wiki.services.assets.canOpen(null, storageName)).toBe(false)
  }, TIMEOUT_MS)

  test('leave out whom nobody has connected, and hold a page back that would have nobody', async () => {
    const server = await setup()
    const job = await imported(server, { hr: false })
    expect(await standing(server, 'docs/secret')).toEqual([{ scope: 'subtree', members: members(server, 'ren') }])
    expect(await codes(server, job.id, 'page:102')).toEqual(expect.arrayContaining(['view-restriction-mapped', 'restriction-narrowed']))

    const nobody = await setup()
    const held = await imported(nobody, { ren: false, hr: false })
    expect(held.status).toBe('done')
    for (const path of ['docs/secret', 'docs/secret/inside']) expect(await exists(nobody, path)).toBe(false)
    expect(await itemOf(nobody, held.id, 'attachment:102/salaries.png')).toMatchObject({ state: 'skipped', reason: 'restricted' })
  }, TIMEOUT_MS)

  test('connect no group to anonymous visitors, or to a group that is not here', async () => {
    const server = await setup()
    await plan(server)
    const { groups } = await server.service.groups({ limit: 50, offset: 0 })
    const hr = groups.find(({ name }) => name === 'hr')!
    for (const key of ['guests', 'nobody-here']) {
      expect((await server.service.mapGroup(hr.id, key, server.wiki.admin)).ok).toBe(false)
    }
    expect((await server.service.groups({ limit: 50, offset: 0 })).groups.every(({ groupKey }) => groupKey === null)).toBe(true)
  }, TIMEOUT_MS)

  test('take back what was planned when a connection is taken back', async () => {
    const server = await setup()
    const job = await plan(server)
    await connect(server)
    await run(server, job.id, 'prepare')
    const { identities } = await server.service.identities({ limit: 50, offset: 0 })
    valueOf(await server.service.mapIdentity(identities.find(({ name }) => name === 'Ren')!.id, null, server.wiki.admin))
    const { groups } = await server.service.groups({ limit: 50, offset: 0 })
    valueOf(await server.service.mapGroup(groups.find(({ name }) => name === 'hr')!.id, null, server.wiki.admin))
    // Also without planning again: applying asks anew who is connected.
    expect((await run(server, job.id, 'apply')).status).toBe('done')
    expect(await exists(server, 'docs/secret')).toBe(false)
  }, TIMEOUT_MS)

  test('put a page at its place once it can be restricted, out of the space for restricted content', async () => {
    const server = await setup()
    valueOf(await server.wiki.services.spaces.create(server.wiki.admin, { name: 'Vault', key: 'vault', access: 'members' }))
    const input = { target: { ...MAPPING.target, restrictedSpace: 'vault' } }
    const job = await plan(server, input)
    expect(await itemOf(server, job.id, 'page:102')).toMatchObject({ included: true, path: 'vault/docs/secret', reason: 'restricted-staging' })

    await connect(server)
    await run(server, job.id, 'prepare')
    expect(await itemOf(server, job.id, 'page:102')).toMatchObject({ path: 'docs/secret', reason: 'restriction-mapped' })
    expect(await itemOf(server, job.id, 'page:103')).toMatchObject({ path: 'docs/secret/inside' })
    expect((await run(server, job.id, 'apply')).status).toBe('done')
    expect(await sees(server, server.mia, 'docs/secret')).toBe(false)
    expect(await exists(server, 'vault/docs/secret')).toBe(false)
  }, TIMEOUT_MS)

  test('that an export does not name hold everything back', async () => {
    const server = await setup()
    const { id: jobId } = valueOf(await server.service.create({ adapter: 'confluence-html', ...MAPPING }, server.wiki.admin))
    valueOf(await server.service.upload(jobId, 0, htmlExport()))
    await run(server, jobId, 'check')
    await run(server, jobId, 'prepare')
    expect(await itemOf(server, jobId, 'page:102')).toMatchObject({ included: false, reason: 'restricted' })
    expect(await codes(server, jobId, 'page:102')).toContain('restriction-unknown')
    expect(await itemOf(server, jobId, 'page:101')).toMatchObject({ included: false })
  }, TIMEOUT_MS)
})

describe('the word of an administrator to import what is held back', () => {
  test('is not given by a new path, so a page that cannot be restricted there is held back', async () => {
    const server = await setup()
    const archive = archiveWith([...SECRET_FILE, ...NESTED], hrOnly())
    const job = await plan(server, MAPPING, archive)
    await connect(server)
    await run(server, job.id, 'prepare')
    expect(await itemOf(server, job.id, 'page:103')).toMatchObject({ included: true, reason: 'restriction-mapped' })
    // Away from the page above, one restriction would have to say both, and nobody is named by both.
    await decide(server, job.id, 'page:103', { included: true, path: 'team/inside' })
    expect(await itemOf(server, job.id, 'page:103')).toMatchObject({ included: false, reason: 'restricted' })
    expect((await run(server, job.id, 'apply')).status).toBe('done')
    expect(await exists(server, 'team/inside')).toBe(false)
    expect(await exists(server, 'docs/secret/inside')).toBe(false)

    // Ticking what is shown as held back says it.
    const again = await plan(server, MAPPING, archive)
    await decide(server, again.id, 'page:103', { included: true, path: 'team/inside' })
    await decide(server, again.id, 'page:103', { included: true })
    expect((await run(server, again.id, 'apply')).status).toBe('done')
    expect(await exists(server, 'team/inside')).toBe(true)
  }, TIMEOUT_MS)

  test('is not given by taking a page out and putting it back', async () => {
    const server = await setup()
    const job = await plan(server)
    await connect(server)
    await run(server, job.id, 'prepare')
    await decide(server, job.id, 'page:102', { included: false })
    await decide(server, job.id, 'page:102', { included: true })
    expect(await itemOf(server, job.id, 'page:102')).toMatchObject({ included: true, reason: 'restriction-mapped' })
    await disconnect(server)
    expect((await run(server, job.id, 'apply')).status).toBe('done')
    expect(await exists(server, 'docs/secret')).toBe(false)
  }, TIMEOUT_MS)

  test('is not kept when the restriction of the item can be set by the time it is ticked', async () => {
    const server = await setup()
    const job = await plan(server)
    await connect(server)
    // The list was planned before the connections, and still shows the page as held back.
    expect(await itemOf(server, job.id, 'page:102')).toMatchObject({ included: false, reason: 'restricted' })
    await decide(server, job.id, 'page:102', { included: true })
    expect(await itemOf(server, job.id, 'page:102')).toMatchObject({ included: true, reason: 'restriction-mapped' })
    await disconnect(server)
    expect((await run(server, job.id, 'apply')).status).toBe('done')
    expect(await exists(server, 'docs/secret')).toBe(false)
  }, TIMEOUT_MS)

  for (const [when, after] of [
    ['its page is taken out', async (server: Setup, jobId: string) => void await decide(server, jobId, 'page:102', { included: false })],
    ['the connections are taken back', async (server: Setup) => await disconnect(server)],
  ] as const) {
    test(`is not given for a file by taking it out and in again, so it is held when ${when}`, async () => {
      const server = await setup()
      const job = await plan(server)
      await connect(server)
      await run(server, job.id, 'prepare')
      await decide(server, job.id, FILE, { included: false })
      await decide(server, job.id, FILE, { included: true })
      await after(server, job.id)
      expect((await run(server, job.id, 'apply')).status).toBe('done')
      expect(await exists(server, 'docs/secret')).toBe(false)
      expect(await itemOf(server, job.id, FILE)).toMatchObject({ state: 'skipped', reason: 'restricted' })
      const listed = valueOf(await server.wiki.services.assets.list(await principal(server, server.mia)))
      expect(listed.map(({ filename }) => filename)).not.toContain('salaries.png')
    }, TIMEOUT_MS)
  }
})

describe('edit restrictions', () => {
  test('leave the page readable and let only those named edit it', async () => {
    const server = await setup()
    const archive = archiveWith([...SECRET_FILE, ...EDIT_RESTRICTION])
    const job = await imported(server, {}, MAPPING, archive)
    expect(job.status).toBe('done')
    expect(await standing(server, 'docs/guide')).toEqual([
      { scope: 'page', members: [`everyone::viewer`, `user:${server.ren.id}:editor`].sort() },
    ])
    expect([await sees(server, server.mia, 'docs/guide'), await edits(server, server.mia, 'docs/guide'), await edits(server, server.ren, 'docs/guide')])
      .toEqual([true, false, true])
  }, TIMEOUT_MS)

  test('that name nobody here leave nobody to edit', async () => {
    const server = await setup()
    await imported(server, { ren: false }, MAPPING, archiveWith([...SECRET_FILE, ...EDIT_RESTRICTION]))
    expect(await standing(server, 'docs/guide')).toEqual([{ scope: 'page', members: ['everyone::viewer'] }])
    expect(await edits(server, server.ren, 'docs/guide')).toBe(false)
  }, TIMEOUT_MS)

  test('are only mentioned when restrictions are not carried over', async () => {
    const server = await setup()
    const job = await plan(server, {}, archiveWith([...SECRET_FILE, ...EDIT_RESTRICTION]))
    expect(await codes(server, job.id, 'page:101')).toContain('edit-restriction-ignored')
    await run(server, job.id, 'apply')
    expect(await standing(server, 'docs/guide')).toEqual([])
    expect(await exists(server, 'docs/secret')).toBe(false)
  }, TIMEOUT_MS)
})

describe('another import of the same source', () => {
  test('only ever tightens what stands', async () => {
    const server = await setup()
    await imported(server)
    const again = async () => {
      const job = await plan(server, { ...MAPPING, continues: await lastImport(server) })
      expect((await run(server, job.id, 'apply')).status).toBe('done')
      expect(await itemOf(server, job.id, 'page:102')).toMatchObject({ reason: 'unchanged' })
    }

    await restrictByHand(server, 'docs/secret', [viewer(server.ren), viewer(server.mia)])
    await again()
    // Mia is not among those the source names; the group was taken out by hand and stays out.
    expect(await standing(server, 'docs/secret')).toEqual([{ scope: 'subtree', members: members(server, 'ren') }])
    await again()
    expect(await standing(server, 'docs/secret')).toEqual([{ scope: 'subtree', members: members(server, 'ren') }])
  }, TIMEOUT_MS)

  test('closes a restricted page when the source narrows it to people nobody has connected, until a rollback', async () => {
    const server = await setup()
    await imported(server)
    const job = await plan(server, { ...MAPPING, continues: await lastImport(server) }, archiveWith(SECRET_FILE, aoiOnly()))
    expect(await itemOf(server, job.id, 'page:102')).toMatchObject({ included: false, reason: 'restricted' })
    expect((await run(server, job.id, 'apply')).status).toBe('done')
    // Nobody is named: only those with full access to the space get in.
    expect(await standing(server, 'docs/secret')).toEqual([{ scope: 'subtree', members: [] }])
    expect(await sees(server, server.ren, 'docs/secret')).toBe(false)
    expect(await sees(server, server.ren, 'docs/secret/inside')).toBe(false)
    expect(await standing(server, 'docs/guide')).toEqual([])

    // With nothing below it any more, the page that the job did not write is not in the way of taking this back.
    valueOf(await server.wiki.services.pages.purge('docs/secret/inside', server.wiki.admin))
    expect((await run(server, job.id, 'rollBack')).status).toBe('done')
    expect(await standing(server, 'docs/secret')).toEqual([{ scope: 'subtree', members: members(server, 'ren', 'hr') }])
  }, TIMEOUT_MS)

  test('closes an open page too when the source now restricts it to people nobody has connected', async () => {
    const server = await setup()
    await imported(server)
    expect(await sees(server, server.mia, 'docs/guide')).toBe(true)
    const job = await plan(server, { ...MAPPING, continues: await lastImport(server) }, archiveWith([...SECRET_FILE, ...GUIDE_AOI]))
    expect((await run(server, job.id, 'apply')).status).toBe('done')
    expect(await standing(server, 'docs/guide')).toEqual([{ scope: 'subtree', members: [] }])
    expect(await sees(server, server.mia, 'docs/guide')).toBe(false)
  }, TIMEOUT_MS)

  test('restricts a page that the source has restricted since, and a rollback keeps that while its history holds the text', async () => {
    const server = await setup()
    await imported(server)
    const restricted = entitiesXml('<p>Now only for some.</p>')
    const archive = archiveWith([
      ...SECRET_FILE,
      object('ContentPermissionSet', '630', text('type', 'View'), reference('owningContent', 'Page', '101'), list('contentPermissions', 'ContentPermission', ['631'])),
      object('ContentPermission', '631', text('type', 'View'), reference('userSubject', 'ConfluenceUserImpl', 'user-2')),
    ], restricted)
    const job = await plan(server, { ...MAPPING, continues: await lastImport(server) }, archive)
    expect((await run(server, job.id, 'apply')).status).toBe('done')
    expect(await sees(server, server.mia, 'docs/guide')).toBe(false)

    expect((await run(server, job.id, 'rollBack')).status).toBe('done')
    expect(await exists(server, 'docs/guide')).toBe(true)
    expect(await sees(server, server.mia, 'docs/guide')).toBe(false)
    expect(valueOf(await server.service.log(job.id, 0, 500)).map(({ code }) => code)).toContain('restriction-kept')
  }, TIMEOUT_MS)
})

describe('a rollback', () => {
  test('takes back the restrictions that the job set, with its pages', async () => {
    const server = await setup()
    const job = await imported(server)
    expect((await run(server, job.id, 'rollBack')).status).toBe('done')
    expect(await exists(server, 'docs/secret')).toBe(false)
    expect(await standing(server, 'docs/secret')).toEqual([])
  }, TIMEOUT_MS)

  test('trashes a file of a restricted page that was renamed here or is only mentioned, rather than leave it open', async () => {
    for (const [change, isKeptPage] of [['rename', false], ['rename', true], ['mention', false]] as const) {
      const server = await setup()
      const job = await imported(server)
      const file = (await server.wiki.database.migrations.findItem((await itemOf(server, job.id, FILE)).id))!
      const { admin } = server.wiki
      if (change === 'rename') {
        valueOf(await server.wiki.services.assets.update(file.targetId, { filename: 'salaries-2026.png' }, admin))
      } else {
        valueOf(await server.wiki.services.pages.create({ path: 'team/notes', title: 'Notes', content: 'An open page.' }, admin))
        valueOf(await server.wiki.services.comments.create('team/notes', { body: `The sheet: /assets/${file.targetPath}` }, admin))
      }
      if (isKeptPage) valueOf(await server.wiki.services.comments.create('docs/secret', { body: 'Kept by this.' }, admin))
      expect((await run(server, job.id, 'rollBack')).status).toBe('done')
      expect(await exists(server, 'docs/secret')).toBe(isKeptPage)
      expect(await opens(server, null, file.targetPath!)).toBe(false)
      expect(await opens(server, server.mia, file.targetPath!)).toBe(false)
      // Where its page stays, the file stays with it, and is open to those of the page.
      expect(await opens(server, server.ren, file.targetPath!)).toBe(isKeptPage)
      const logged = valueOf(await server.service.log(job.id, 0, 500)).map(({ code }) => code)
      expect(logged.includes('restricted-file-trashed')).toBe(!isKeptPage)
    }
  }, TIMEOUT_MS)

  test('keeps a renamed file of a restricted page that an administrator had imported openly', async () => {
    const server = await setup()
    const job = await plan(server)
    for (const externalId of ['page:102', FILE]) await decide(server, job.id, externalId, { included: true })
    expect((await run(server, job.id, 'apply')).status).toBe('done')
    const file = (await server.wiki.database.migrations.findItem((await itemOf(server, job.id, FILE)).id))!
    valueOf(await server.wiki.services.assets.update(file.targetId, { filename: 'salaries-2026.png' }, server.wiki.admin))
    expect((await run(server, job.id, 'rollBack')).status).toBe('done')
    expect(await itemOf(server, job.id, FILE)).toMatchObject({ state: 'kept', reason: 'changed-here' })
    expect(await opens(server, server.mia, file.targetPath!)).toBe(true)
  }, TIMEOUT_MS)

  test('keeps a restriction while something is left where it holds, and one that was changed here', async () => {
    for (const change of [false, true]) {
      const server = await setup()
      const job = await imported(server)
      valueOf(await server.wiki.services.pages.create({ path: 'docs/secret/notes', title: 'Notes', content: 'Written here.' }, server.wiki.admin))
      if (change) await restrictByHand(server, 'docs/secret', [viewer(server.mia)])
      expect((await run(server, job.id, 'rollBack')).status).toBe('done')
      expect(await exists(server, 'docs/secret')).toBe(false)
      expect(await sees(server, server.mia, 'docs/secret/notes')).toBe(change)
      expect(await sees(server, server.ren, 'docs/secret/notes')).toBe(!change)
    }
  }, TIMEOUT_MS)
})

describe('the sources that answer by API', () => {
  test('name people by account and groups by name, and keep them out of pages until connected', async () => {
    const sources = [
      { adapter: 'confluence-cloud', fetcher: cloudSite().fetcher, options: { baseUrl: CLOUD, spaces: 'DOCS', email: EMAIL } as Record<string, string> },
      { adapter: 'confluence-datacenter', fetcher: dataCenterSite().fetcher, options: { baseUrl: DATA_CENTER, spaces: 'DOCS' } as Record<string, string> },
    ]
    for (const { adapter, fetcher, options } of sources) {
      const server = await setup({ fetcher })
      const { id: jobId } = valueOf(await server.service.create({ adapter, options, secrets: { token: TOKEN }, ...MAPPING }, server.wiki.admin))
      await run(server, jobId, 'check')
      await run(server, jobId, 'prepare')
      expect(await itemOf(server, jobId, 'page:102')).toMatchObject({ included: false, reason: 'restricted' })
      expect((await server.service.groups({ limit: 50, offset: 0 })).groups.map(({ name }) => name)).toEqual(['hr', 'staff'])

      await connect(server)
      await run(server, jobId, 'prepare')
      expect((await run(server, jobId, 'apply')).status).toBe('done')
      expect(await standing(server, 'docs/secret')).toEqual([{ scope: 'subtree', members: members(server, 'ren', 'hr') }])
      expect(await sees(server, server.mia, 'docs/secret/inside')).toBe(false)
    }
  }, TIMEOUT_MS)
})
