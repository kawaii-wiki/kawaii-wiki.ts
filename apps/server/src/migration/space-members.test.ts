/**
 * The space permissions of a source become the members of a space of this
 * wiki: who gets in, what is held back where that cannot be done exactly, and
 * what a later run and a rollback keep of what was changed here.
 */
import { afterEach, describe, expect, test } from 'bun:test'
import { can } from '@kawaii-wiki/core'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createDb, type DB } from '../db/client.ts'
import { createSqliteDatabaseAdapter } from '../http/database-adapter.ts'
import type { UserRecord } from '../repositories/users.ts'
import { migrationAdapters } from './adapters/index.ts'
import { CLOUD, cloudSite, DATA_CENTER, dataCenterSite, EMAIL, TOKEN } from './confluence/test-space.ts'
import type { MigrationChecks } from './checks.ts'
import type { MigrationJobInput } from './service.ts'
import { mergedMembers, undoneMembers } from './space-members.ts'
import type { MigrationTarget } from './target.ts'
import {
  createTestProcess, createTestWiki, PNG, run, valueOf, workOff, type ProcessOptions, type TestProcess, zipOf,
} from './test-support.ts'

const TIMEOUT_MS = 60_000
const open: Array<{ db: DB; dir: string }> = []

interface People {
  readonly ren: UserRecord
  readonly mia: UserRecord
  readonly sam: UserRecord
  readonly eve: UserRecord
}

type Setup = TestProcess & People

/** The database of the last wiki, so that a test can make a waiting job due at once. */
let database: DB

const setup = async (options: ProcessOptions = {}): Promise<Setup> => {
  const dir = mkdtempSync(join(tmpdir(), 'migration-spaces-'))
  const db = database = createDb(':memory:')
  open.push({ db, dir })
  const wiki = await createTestWiki(createSqliteDatabaseAdapter(db), dir)
  const account = async (name: string) =>
    valueOf(await wiki.services.users.create({ email: `${name}@example.com`, name, password: 'a long enough password', role: 'editor' }))
  const people = { ren: await account('ren'), mia: await account('mia'), sam: await account('sam'), eve: await account('eve') }
  valueOf(await wiki.services.authz.createGroup(wiki.admin, { key: 'hr-team', name: 'HR team' }))
  return { ...createTestProcess(wiki, { adapters: migrationAdapters, ...options }), ...people }
}

afterEach(() => {
  for (const { db, dir } of open.splice(0)) {
    db.$client.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

// --- a space of an XML export, with its permissions ------------------------------

const id = (value: string) => `<id name="id">${value}</id>`
const text = (name: string, value: string) => `<property name="${name}"><![CDATA[${value}]]></property>`
const reference = (name: string, kind: string, value: string) => `<property name="${name}" class="${kind}" package="x">${id(value)}</property>`
const object = (kind: string, value: string, ...inside: string[]) => `<object class="${kind}" package="x">${id(value)}${inside.join('')}</object>`
const list = (name: string, kind: string, values: readonly string[]) =>
  `<collection name="${name}" class="java.util.Collection">${values.map((value) => `<element class="${kind}" package="x">${id(value)}</element>`).join('')}</collection>`

/** `user:ren`, `group:hr`, `anonymous` or `signed-in`, and what they may do. */
type Allowed = Readonly<Record<string, readonly string[]>>

const VIEW = ['VIEWSPACE']
const EDITOR = ['VIEWSPACE', 'EDITSPACE', 'REMOVEPAGE', 'CREATEATTACHMENT', 'COMMENT']
const ADMIN = [...EDITOR, 'SETSPACEPERMISSIONS']
const PERMISSIONS: Allowed = { 'group:hr': VIEW, 'user:ren': EDITOR, 'user:sam': ADMIN }
const NAMES: Readonly<Record<string, string>> = { ren: 'Ren', sam: 'Sam', mia: 'Mia' }

interface Written {
  readonly id: string
  readonly title: string
  readonly body?: string
  readonly onlyFor?: string
}

const PAGES: readonly Written[] = [{ id: '101', title: 'Guide' }, { id: '102', title: 'Notes' }]

const exportOf = (permissions: Allowed | null = PERMISSIONS, pages: readonly Written[] = PAGES): Uint8Array => {
  let number = 800
  const granted = Object.entries(permissions ?? {}).flatMap(([who, types]) => types.map((type) => {
    const [kind, name = ''] = who.split(':')
    number += 1
    return object(
      'SpacePermission', String(number), reference('space', 'Space', '1'), text('type', type),
      kind === 'user' ? reference('userSubject', 'ConfluenceUserImpl', `user-${name}`)
        : kind === 'group' ? text('group', name) : kind === 'signed-in' ? text('allUsersSubject', 'authenticated-users') : '',
    )
  }))
  return zipOf({
    'exportDescriptor.properties': 'source=server\ncreatedByVersionNumber=9.2.4\nexportType=space\nspaceKey=DOCS\n',
    'entities.xml': `<?xml version="1.0" encoding="UTF-8"?>
<hibernate-generic datetime="2026-12-30 00:00:00.000">
${object('Space', '1', text('key', 'DOCS'), text('name', 'Documentation'), reference('homePage', 'Page', '100'))}
${[{ id: '100', title: 'Home' }, ...pages].map((page: Written) => [
    object('BodyContent', `9${page.id}`, text('body', page.body ?? `<p>Words of ${page.title}.</p>`), reference('content', 'Page', page.id), text('bodyType', '2')),
    object(
      'Page', page.id, text('title', page.title), reference('space', 'Space', '1'), page.id === '100' ? '' : reference('parent', 'Page', '100'),
      list('bodyContents', 'BodyContent', [`9${page.id}`]), text('version', '1'), text('creationDate', '2026-12-01 09:00:00.000'),
      text('lastModificationDate', '2026-12-02 10:30:00.000'), text('contentStatus', 'current'),
    ),
    page.onlyFor ? [
      object('ContentPermissionSet', `6${page.id}`, text('type', 'View'), reference('owningContent', 'Page', page.id), list('contentPermissions', 'ContentPermission', [`7${page.id}`])),
      object('ContentPermission', `7${page.id}`, text('type', 'View'), text('groupName', page.onlyFor)),
    ].join('\n') : '',
  ].join('\n')).join('\n')}
${Object.entries(NAMES).map(([name, shown], at) => [
    object('ConfluenceUserImpl', `user-${name}`, text('name', name)),
    object('InternalUser', `${900 + at}`, text('name', name), text('displayName', shown)),
  ].join('\n')).join('\n')}
${object('Attachment', '310', text('title', 'chart.png'), text('version', '1'), reference('containerContent', 'Page', '101'), text('contentStatus', 'current'), list('contentProperties', 'ContentProperty', ['311']))}
${object('ContentProperty', '311', text('name', 'MEDIA_TYPE'), text('stringValue', 'image/png'))}
${granted.join('\n')}
</hibernate-generic>
`,
    'attachments/101/310/1': PNG,
  })
}

// --- what a job does --------------------------------------------------------------

const MAPPING: Partial<MigrationJobInput> = { target: { mapSpacePermissions: true, defaultStatus: 'verified' } }

const plan = async (server: TestProcess, archive = exportOf(), input: Partial<MigrationJobInput> = MAPPING) => {
  const { id: jobId } = valueOf(await server.service.create({ adapter: 'confluence-xml', options: {}, ...input }, server.wiki.admin))
  valueOf(await server.service.upload(jobId, 0, archive))
  await run(server, jobId, 'check')
  return await run(server, jobId, 'prepare')
}

/** What an administrator does between the preview and the import. */
const connect = async (server: Setup, names: ReadonlyArray<'ren' | 'sam' | 'mia' | 'hr'> = ['ren', 'sam', 'mia', 'hr']): Promise<void> => {
  const { admin } = server.wiki
  const { identities } = await server.service.identities({ limit: 50, offset: 0 })
  const { groups } = await server.service.groups({ limit: 50, offset: 0 })
  // Each export without an earlier one to continue is a source of its own, with people of its own.
  for (const name of names) {
    if (name === 'hr') {
      for (const group of groups.filter((each) => each.name === 'hr')) valueOf(await server.service.mapGroup(group.id, 'hr-team', admin))
    } else {
      for (const person of identities.filter((each) => each.name === NAMES[name])) valueOf(await server.service.mapIdentity(person.id, server[name].id, admin))
    }
  }
}

/** Plans, connects, plans again and imports, as a newer version of what was imported before. */
const imported = async (
  server: Setup, archive = exportOf(), who?: Parameters<typeof connect>[1], input = MAPPING, planned?: (jobId: string) => Promise<void>,
) => {
  const [earlier] = await server.service.imported()
  const { id: jobId } = await plan(server, archive, { ...input, ...(earlier ? { continues: earlier.id } : {}) })
  await connect(server, who)
  await run(server, jobId, 'prepare')
  await planned?.(jobId)
  return await run(server, jobId, 'apply')
}

const itemOf = async ({ service }: TestProcess, jobId: string, externalId: string) =>
  valueOf(await service.items(jobId, {}, { limit: 200, offset: 0 })).find((item) => item.externalId === externalId)!
const codes = async (server: TestProcess, jobId: string, externalId: string) =>
  (await itemOf(server, jobId, externalId)).issues.map(({ code }) => code).sort()

const exists = async ({ wiki }: TestProcess, path: string): Promise<boolean> => (await wiki.services.pages.getByPath(path)).ok
const principal = ({ wiki }: TestProcess, user: UserRecord) => wiki.services.authz.principalForUser(user)
const sees = async (server: TestProcess, user: UserRecord | null, path = 'docs/guide'): Promise<boolean> =>
  !await server.wiki.services.authz.hides(user && await principal(server, user), path)
const edits = async (server: TestProcess, user: UserRecord, path = 'docs/guide'): Promise<boolean> =>
  can(await principal(server, user), 'page:update', { path })

const checksOf = async ({ service }: TestProcess, jobId: string): Promise<MigrationChecks> => {
  let text = ''
  for await (const part of valueOf(await service.report(jobId, 'json', 'en', { section: 'checks' })).parts) text += part
  return (JSON.parse(text) as { checks: MigrationChecks }).checks
}
/** What the checks say of who opens the one space of the export, as short lines. */
const opening = async (server: TestProcess, jobId: string) => {
  const { spaceAccess = [], findings } = await checksOf(server, jobId)
  return {
    spaces: spaceAccess.map(({ key, name, pages, held, readers, members: found }) =>
      `${key} ${name} ${pages}+${held} ${readers} ${found.map((member) => `${member.name ?? member.type}:${member.role}`).sort().join(' ')}`.trim()),
    missing: spaceAccess.flatMap(({ missing }) => missing.map(({ name, isConnected }) => `${name}${isConnected ? '' : '?'}`)).sort(),
    findings: findings.filter(({ code }) => code.includes('space')).map(({ code, count }) => `${code} ${count}`),
  }
}
const space = async ({ wiki }: TestProcess) => (await wiki.services.spaces.imports.look('docs')).space
/** The members of the space, as who has which role. */
const members = async (server: Setup): Promise<string[]> => {
  const names = new Map<string | null, string>([[server.ren.id, 'ren'], [server.sam.id, 'sam'], [server.mia.id, 'mia'], [server.eve.id, 'eve']])
  return (await space(server))!.members
    .map(({ subjectType, subjectId, role }) => `${subjectType === 'user' ? names.get(subjectId) : subjectId}:${role}`).sort()
}
const setMember = async (server: Setup, user: UserRecord, role: string): Promise<void> => {
  valueOf(await server.wiki.services.spaces.setMember(server.wiki.admin, 'docs', { subjectType: 'user', subjectId: user.id }, role))
}
const removeMember = async (server: Setup, user: UserRecord): Promise<void> => {
  valueOf(await server.wiki.services.spaces.removeMember(server.wiki.admin, 'docs', { subjectType: 'user', subjectId: user.id }))
}

describe('what a later run and a rollback make of the members', () => {
  const user = (name: string, role: 'viewer' | 'editor' | 'full' = 'viewer') => ({ subjectType: 'user' as const, subjectId: name, role })
  const shown = (found: ReturnType<typeof mergedMembers>) => found.map(({ subjectId, role }) => `${subjectId}:${role}`)

  test('keeps what was changed here, follows the source elsewhere, and always takes away what it took away', () => {
    const base = [user('same'), user('raised'), user('gone-here'), user('revoked'), user('revoked-raised')]
    const current = [user('same'), user('raised', 'full'), user('revoked'), user('revoked-raised', 'editor'), user('added-here')]
    const wanted = [user('same', 'editor'), user('raised'), user('gone-here'), user('new')]
    expect(shown(mergedMembers(base, current, wanted))).toEqual(['added-here:viewer', 'new:viewer', 'raised:full', 'same:editor'])
    // Nothing changes when it is done again.
    expect(mergedMembers(wanted, mergedMembers(base, current, wanted), wanted)).toEqual(mergedMembers(base, current, wanted))
  })

  test('takes back what a job wrote where it still stands', () => {
    const previous = [user('kept'), user('raised'), user('removed')]
    const written = [user('kept'), user('raised', 'full'), user('added'), user('touched')]
    const current = [user('kept'), user('raised', 'full'), user('added'), user('touched', 'editor'), user('here')]
    expect(shown(undoneMembers(written, current, previous))).toEqual(['here:viewer', 'kept:viewer', 'raised:viewer', 'removed:viewer', 'touched:editor'])
  })
})

describe('an import that carries space permissions over', () => {
  test('makes the space for members only, with the role that each has in the source', async () => {
    const server = await setup()
    const job = await imported(server, exportOf({ ...PERMISSIONS, 'user:mia': ['VIEWSPACE', 'EDITSPACE'] }))
    expect(job.status).toBe('done')
    expect(await space(server)).toMatchObject({ isClosed: true })
    expect(await members(server)).toEqual(['hr-team:viewer', 'mia:viewer', 'ren:editor', 'sam:full'])
    expect(await codes(server, job.id, 'page:100')).toEqual(['space-members', 'space-members-narrowed'])
    for (const path of ['docs', 'docs/guide', 'docs/notes']) {
      expect(await sees(server, server.ren, path)).toBe(true)
      expect(await sees(server, server.mia, path)).toBe(true)
      expect(await sees(server, server.eve, path)).toBe(false)
      expect(await sees(server, null, path)).toBe(false)
    }
    expect(await edits(server, server.ren)).toBe(true)
    expect(await edits(server, server.mia)).toBe(false)
    // The file of a page is reached by those who reach the page.
    const item = await itemOf(server, job.id, 'attachment:101/chart.png')
    expect(item.state).toBe('applied')
    const file = (await server.wiki.database.migrations.findItem(item.id))!.targetPath!
    expect(await server.wiki.services.assets.accessPaths(file)).toEqual(['docs/guide'])
    const opens = async (user: UserRecord | null) => server.wiki.services.assets.canOpen(user && await principal(server, user), file)
    expect(await opens(server.ren)).toBe(true)
    expect(await opens(server.eve)).toBe(false)
    expect(await opens(null)).toBe(false)
  }, TIMEOUT_MS)

  test('leaves out whom it cannot say, names them, and keeps the space closed to them', async () => {
    const server = await setup()
    const job = await imported(server, exportOf({ ...PERMISSIONS, anonymous: VIEW, 'signed-in': VIEW }), ['ren'])
    expect(await members(server)).toEqual(['admins:full', 'ren:editor'])
    expect(await codes(server, job.id, 'page:100'))
      .toEqual(['space-members', 'space-members-anonymous', 'space-members-left-out', 'space-members-signed-in'])
    const report = (await itemOf(server, job.id, 'page:100')).issues.find(({ code }) => code === 'space-members-left-out')!
    expect(report.message).toContain('Sam')
    expect(report.message).toContain('hr')
    expect(await sees(server, server.eve)).toBe(false)
    expect(await sees(server, server.sam)).toBe(false)
    expect(await sees(server, null)).toBe(false)
  }, TIMEOUT_MS)

  test('keeps the space to administrators when nobody is connected, or the source does not say', async () => {
    for (const archive of [exportOf(), exportOf(null)]) {
      const server = await setup()
      const job = await imported(server, archive, [])
      expect(await members(server)).toEqual(['admins:full'])
      expect(await exists(server, 'docs/guide')).toBe(true)
      for (const user of [server.ren, server.eve, null]) expect(await sees(server, user)).toBe(false)
      expect((await codes(server, job.id, 'page:100'))[0]).toStartWith('space-members-')
    }
  }, TIMEOUT_MS)

  test('does nothing to spaces unless it is asked to', async () => {
    const server = await setup()
    await imported(server, exportOf(), undefined, { target: { defaultStatus: 'verified' } })
    expect(await space(server)).toBeUndefined()
    expect(await sees(server, server.eve)).toBe(true)
  }, TIMEOUT_MS)

  test('is refused with a folder, below which a space of the source cannot be a space', async () => {
    const server = await setup()
    const made = await server.service.create({ adapter: 'confluence-xml', target: { mapSpacePermissions: true, pathPrefix: 'archive' } }, server.wiki.admin)
    expect(made.ok).toBe(false)
  })

  test('holds everything back where the space is there and lets in others, until an administrator takes a page', async () => {
    const server = await setup()
    valueOf(await server.wiki.services.spaces.create(server.wiki.admin, { key: 'docs', name: 'Ours' }))
    const { id: jobId } = await plan(server)
    for (const externalId of ['page:100', 'page:101', 'page:102']) {
      expect(await itemOf(server, jobId, externalId)).toMatchObject({ included: false, reason: 'restricted' })
      expect(await codes(server, jobId, externalId)).toContain('space-other-members')
    }
    await run(server, jobId, 'apply')
    expect(await exists(server, 'docs/guide')).toBe(false)
    expect((await space(server))!.isClosed).toBe(false)

    const again = await plan(server)
    const item = await itemOf(server, again.id, 'page:101')
    valueOf(await server.service.decide(again.id, item.id, { included: true }, server.wiki.admin))
    await run(server, again.id, 'apply')
    expect(await exists(server, 'docs/guide')).toBe(true)
    expect(await exists(server, 'docs/notes')).toBe(false)
    expect((await space(server))!.isClosed).toBe(false)
  }, TIMEOUT_MS)

  test('still takes away in the space it made what the source takes away, when the home page was moved out of it here', async () => {
    const server = await setup()
    await imported(server)
    expect(await sees(server, server.ren)).toBe(true)
    valueOf(await server.wiki.services.pages.move('docs', 'archive/docs-home', server.wiki.admin))
    await imported(server, exportOf({ 'user:sam': ADMIN }))
    expect(await sees(server, server.ren)).toBe(false)
    expect(await sees(server, server.sam)).toBe(true)
  }, TIMEOUT_MS)

  test('uses a space for members only that lets in nobody else, and leaves its members alone', async () => {
    for (const [extra, isTaken] of [[false, true], [true, false]] as const) {
      const server = await setup()
      valueOf(await server.wiki.services.spaces.create(server.wiki.admin, { key: 'docs', name: 'Ours', access: 'members' }))
      valueOf(await server.wiki.services.spaces.setMember(server.wiki.admin, 'docs', { subjectType: 'user', subjectId: server.ren.id }, 'full'))
      if (extra) await setMember(server, server.eve, 'viewer')
      const before = await members(server)
      // The people and groups are known from an earlier look at the source.
      await plan(server)
      await connect(server)
      const job = await imported(server)
      expect(await exists(server, 'docs/guide')).toBe(isTaken)
      expect((await itemOf(server, job.id, 'attachment:101/chart.png')).state).toBe(isTaken ? 'applied' : 'skipped')
      expect(await members(server)).toEqual(before)
      expect(await codes(server, job.id, 'page:100')).toContain(isTaken ? 'space-members-existing' : 'space-other-members')
      expect(await sees(server, server.sam)).toBe(false)
    }
  }, TIMEOUT_MS)

  test('says that not everybody who was signed in can open a space, where the source let them all', async () => {
    const server = await setup()
    const jobId = (await imported(server, exportOf({ ...PERMISSIONS, 'signed-in': VIEW }), ['ren'])).id
    const [found] = (await checksOf(server, jobId)).spaceAccess!
    expect(found!.isForAllLeftOut).toBe(true)
    expect((await checksOf(server, jobId)).findings.map(({ code }) => code)).toContain('space-members-missing')
    valueOf(await server.wiki.services.spaces.setMember(server.wiki.admin, 'docs', { subjectType: 'everyone', subjectId: null }, 'viewer'))
    expect((await checksOf(server, jobId)).spaceAccess![0]!.isForAllLeftOut).toBe(false)
  }, TIMEOUT_MS)

  test('takes whoever is in a space for members only, where everybody who was signed in could view it', async () => {
    for (const other of ['signed-in', 'anonymous']) {
      const server = await setup()
      valueOf(await server.wiki.services.spaces.create(server.wiki.admin, { key: 'docs', name: 'Ours', access: 'members' }))
      valueOf(await server.wiki.services.spaces.setMember(server.wiki.admin, 'docs', { subjectType: 'everyone', subjectId: null }, 'viewer'))
      const job = await imported(server, exportOf({ ...PERMISSIONS, [other]: VIEW }))
      expect(await codes(server, job.id, 'page:100')).toContain('space-members-existing')
      expect(await sees(server, server.eve)).toBe(true)
      expect(await sees(server, null)).toBe(false)
    }
    // Where only some could view it, everyone is more than the source lets in.
    const server = await setup()
    valueOf(await server.wiki.services.spaces.create(server.wiki.admin, { key: 'docs', name: 'Ours', access: 'members' }))
    valueOf(await server.wiki.services.spaces.setMember(server.wiki.admin, 'docs', { subjectType: 'everyone', subjectId: null }, 'viewer'))
    const job = await imported(server)
    expect(await codes(server, job.id, 'page:101')).toContain('space-other-members')
    expect(await exists(server, 'docs/guide')).toBe(false)
  }, TIMEOUT_MS)

  test('tells who will be able to open each space, before anything is written and after', async () => {
    const server = await setup()
    const { id: jobId } = await plan(server)
    // Nobody is connected yet: the administrators have it, and those whom the source let in are named.
    expect(await opening(server, jobId)).toEqual({
      spaces: ['docs Documentation 3+0 members'], missing: ['Ren?', 'Sam?', 'hr?'], findings: ['space-members-missing 1'],
    })
    await connect(server)
    await run(server, jobId, 'prepare')
    const expected = { spaces: ['docs Documentation 3+0 members HR team:viewer ren:editor sam:full'], missing: [], findings: [] }
    expect(await opening(server, jobId)).toEqual(expected)
    await run(server, jobId, 'apply')
    expect(await opening(server, jobId)).toEqual(expected)
    expect((await server.wiki.services.spaces.imports.look('docs')).space).toBeDefined()
    // What somebody changes here afterwards is what is told.
    await setMember(server, server.eve, 'viewer')
    expect((await opening(server, jobId)).spaces[0]).toContain('eve:viewer')
  }, TIMEOUT_MS)

  test('names whom the source let in and who is not a member, after a late connection and in a space that was there', async () => {
    // Connecting somebody after the import adds nobody to the space, and that is said until a newer version does.
    const late = await setup()
    const job = await imported(late, exportOf(), [])
    await connect(late)
    expect(await opening(late, job.id)).toEqual({
      spaces: ['docs Documentation 3+0 members'], missing: ['HR team', 'ren', 'sam'], findings: ['space-members-missing 1'],
    })
    expect(await sees(late, late.ren)).toBe(false)
    const newer = await imported(late)
    expect((await opening(late, newer.id)).missing).toEqual([])
    expect(await sees(late, late.ren)).toBe(true)

    // A space that was there keeps its members, so those of the source who are not among them are named.
    const there = await setup()
    valueOf(await there.wiki.services.spaces.create(there.wiki.admin, { key: 'docs', name: 'Ours', access: 'members' }))
    await setMember(there, there.ren, 'viewer')
    await plan(there)
    await connect(there)
    const used = await imported(there)
    expect(await opening(there, used.id)).toEqual({
      spaces: ['docs Documentation 3+0 members ren:viewer'], missing: ['HR team', 'sam'], findings: ['space-members-missing 1'],
    })
    // And one in it whom the source did not let in is named as what holds it back.
    await setMember(there, there.eve, 'viewer')
    const { id: heldId } = await plan(there, exportOf(), { ...MAPPING, continues: (await there.service.imported())[0]!.id })
    expect((await checksOf(there, heldId)).spaceAccess![0]!.extra).toEqual([{ type: 'user', name: 'eve' }])
  }, TIMEOUT_MS)

  test('says who can open a space until a change of members alone is applied, and applies it', async () => {
    const server = await setup()
    valueOf(await server.wiki.services.authz.createGroup(server.wiki.admin, { key: 'all-staff', name: 'All staff' }))
    const reconnect = async (groupKey: string) => {
      const { groups } = await server.service.groups({ limit: 50, offset: 0 })
      for (const group of groups.filter((each) => each.name === 'hr')) valueOf(await server.service.mapGroup(group.id, groupKey, server.wiki.admin))
    }
    const shown = (list: ReadonlyArray<{ readonly name: string | null }>) => list.map(({ name }) => name).sort()
    const readers = async (jobId: string) => {
      const found = (await checksOf(server, jobId)).spaceAccess![0]!
      return { after: shown(found.members), ...(found.current ? { now: shown(found.current) } : {}), extra: shown(found.extra) }
    }
    await imported(server, exportOf({ 'group:hr': VIEW }))
    // The group is connected to everybody by mistake, and a newer version with the same pages applies that.
    const [first] = await server.service.imported()
    const { id: mistake } = await plan(server, exportOf({ 'group:hr': VIEW }), { ...MAPPING, continues: first!.id })
    await reconnect('all-staff')
    expect(await readers(mistake)).toEqual({ after: ['All staff'], now: ['HR team'], extra: [] })
    await run(server, mistake, 'apply')
    expect(await members(server)).toEqual(['admins:full', 'all-staff:viewer'])
    // Put right: the screen says who is in it now, and whom the source does not let in.
    await reconnect('hr-team')
    expect(await readers(mistake)).toEqual({ after: ['All staff'], extra: ['All staff'] })
    expect((await checksOf(server, mistake)).findings.map(({ code }) => code)).toContain('space-members-extra')
    const [second] = await server.service.imported()
    const { id: fix } = await plan(server, exportOf({ 'group:hr': VIEW }), { ...MAPPING, continues: second!.id })
    expect(await readers(fix)).toEqual({ after: ['HR team'], now: ['All staff'], extra: [] })
    // No page changes, and the members still do.
    expect((await run(server, fix, 'apply')).status).toBe('done')
    expect(await members(server)).toEqual(['admins:full', 'hr-team:viewer'])
    expect(await readers(fix)).toEqual({ after: ['HR team'], extra: [] })
  }, TIMEOUT_MS)

  test('asks to apply a newer version that changes only what the members are compared with next time', async () => {
    const server = await setup()
    await imported(server, exportOf({ 'user:ren': EDITOR }), ['ren'])
    // Somebody is added here by hand, whom the source then lets in as well.
    await setMember(server, server.sam, 'editor')
    const [first] = await server.service.imported()
    const { id: newer } = await plan(server, exportOf({ 'user:ren': EDITOR, 'user:sam': EDITOR }), { ...MAPPING, continues: first!.id })
    await connect(server, ['ren', 'sam'])
    await run(server, newer, 'prepare')
    const [found] = (await checksOf(server, newer)).spaceAccess!
    expect([found!.isToWrite, found!.current]).toEqual([true, undefined])
    await run(server, newer, 'apply')
    expect((await checksOf(server, newer)).spaceAccess![0]!.isToWrite).toBe(false)
    // Recorded, so that they leave when the source no longer lets them in.
    await imported(server, exportOf({ 'user:ren': EDITOR }), ['ren', 'sam'])
    expect(await members(server)).toEqual(['admins:full', 'ren:editor'])
  }, TIMEOUT_MS)

  test('counts the restricted pages of a space, and the pages of other spaces that show its content', async () => {
    const server = await setup()
    const archive = exportOf(PERMISSIONS, [...PAGES, { id: '103', title: 'Pay', onlyFor: 'hr' }])
    const { id: jobId } = await plan(server, archive, { target: { ...MAPPING.target, mapRestrictions: true } })
    await connect(server)
    await run(server, jobId, 'prepare')
    expect((await checksOf(server, jobId)).spaceAccess).toMatchObject([{ pages: 4, restricted: 1, shownElsewhere: 0 }])
  }, TIMEOUT_MS)

  test('tells apart what is held back for its space from what is restricted', async () => {
    const server = await setup()
    valueOf(await server.wiki.services.spaces.create(server.wiki.admin, { key: 'docs', name: 'Ours' }))
    const { id: jobId } = await plan(server)
    // Whom the source let in is named, to make the space by hand.
    expect(await opening(server, jobId))
      .toEqual({ spaces: ['docs Documentation 0+3 none'], missing: ['Ren?', 'Sam?', 'hr?'], findings: ['space-left-out 4'] })
    // The file says why, as its page does.
    expect(await codes(server, jobId, 'attachment:101/chart.png')).toContain('space-other-members')
    // A page that an administrator takes all the same is read by whoever reads where it goes, which is said and not published.
    valueOf(await server.service.decide(jobId, (await itemOf(server, jobId, 'page:100')).id, { included: true }, server.wiki.admin))
    valueOf(await server.service.decide(jobId, (await itemOf(server, jobId, 'page:101')).id, { included: true }, server.wiki.admin))
    const after = await opening(server, jobId)
    expect(after.spaces).toEqual(['docs Documentation 2+1 open'])
    expect(after.findings).toContain('space-readers-wider 2')
    // Once the space is for members only, the file is no longer held, and says so no more.
    valueOf(await server.wiki.services.spaces.update(server.wiki.admin, 'docs', { access: 'members' }))
    await run(server, jobId, 'prepare')
    expect(await codes(server, jobId, 'attachment:101/chart.png')).not.toContain('space-other-members')
    expect(await opening(server, jobId)).toEqual({
      spaces: ['docs Documentation 3+0 members'], missing: ['Ren?', 'Sam?', 'hr?'], findings: ['space-members-missing 1'],
    })
  }, TIMEOUT_MS)

  test('does not close a space around pages that are not of this source, or the space of the home page', async () => {
    const used = await setup()
    valueOf(await used.wiki.services.pages.create({ path: 'docs/ours', title: 'Ours', content: 'Ours.' }, used.wiki.admin))
    const job = await imported(used)
    expect(await codes(used, job.id, 'page:101')).toContain('space-in-use')
    expect(await exists(used, 'docs/guide')).toBe(false)
    expect(await space(used)).toBeUndefined()
    expect(await sees(used, used.eve, 'docs/ours')).toBe(true)

    const home = await setup()
    const boss = valueOf(await home.wiki.services.users.create({ email: 'boss@example.com', name: 'boss', password: 'a long enough password', role: 'admin' }))
    valueOf(await home.wiki.services.settings.update((await home.wiki.services.authz.principalsForUsers([boss], []))[0]!, { homePath: 'docs' }))
    const held = await imported(home)
    expect(await codes(home, held.id, 'page:101')).toContain('space-not-closable')
    expect(await exists(home, 'docs/guide')).toBe(false)
  }, TIMEOUT_MS)

  test('holds back a page that would go out of its space', async () => {
    const server = await setup()
    const { id: jobId } = await plan(server)
    const item = await itemOf(server, jobId, 'page:101')
    valueOf(await server.service.decide(jobId, item.id, { included: true, path: 'elsewhere/guide' }, server.wiki.admin))
    expect(await codes(server, jobId, 'page:101')).toContain('space-outside')
    await run(server, jobId, 'apply')
    expect(await exists(server, 'elsewhere/guide')).toBe(false)
    expect(await exists(server, 'docs/notes')).toBe(true)
  }, TIMEOUT_MS)

  test('restricts a page within the space as the source does', async () => {
    const server = await setup()
    await imported(server, exportOf(PERMISSIONS, [...PAGES, { id: '103', title: 'Pay', onlyFor: 'hr' }]), undefined, {
      target: { mapSpacePermissions: true, mapRestrictions: true, defaultStatus: 'verified' },
    })
    valueOf(await server.wiki.services.authz.addUserToGroup(server.wiki.admin, server.mia.id, 'hr-team'))
    expect(await sees(server, server.mia, 'docs/pay')).toBe(true)
    expect(await sees(server, server.ren, 'docs/pay')).toBe(false)
    expect(await sees(server, server.ren, 'docs/guide')).toBe(true)
    expect(await sees(server, server.eve, 'docs/pay')).toBe(false)
  }, TIMEOUT_MS)

  test('goes on after a stop between the closing of the space and what follows, and writes nothing into an open one', async () => {
    for (const stopAt of ['before', 'after'] as const) {
      let stops = 1
      const server = await setup({
        wrap: (part, name) => (name !== 'target' ? part : {
          ...part,
          spaces: {
            ...(part as unknown as MigrationTarget).spaces,
            create: async (...args: Parameters<MigrationTarget['spaces']['create']>) => {
              const stop = stops > 0
              stops -= 1
              if (stop && stopAt === 'before') throw new Error('stopped')
              const made = await (part as unknown as MigrationTarget).spaces.create(...args)
              if (stop) throw new Error('stopped')
              return made
            },
          },
        }),
      })
      const { id: jobId } = await plan(server)
      await connect(server)
      await run(server, jobId, 'prepare')
      await run(server, jobId, 'apply')
      expect(await exists(server, 'docs/guide')).toBe(false)
      database.$client.exec('UPDATE migration_jobs SET next_attempt_at = 0')
      await workOff(server)
      expect(valueOf(await server.service.get(jobId))).toMatchObject({ status: 'done', outcome: 'complete' })
      expect(await exists(server, 'docs/guide')).toBe(true)
      expect(await members(server)).toEqual(['hr-team:viewer', 'ren:editor', 'sam:full'])
      expect(await sees(server, server.eve)).toBe(false)
      await run(server, jobId, 'rollBack')
      expect(await space(server)).toBeUndefined()
    }
  }, TIMEOUT_MS)

  test('follows the source at a later run, and keeps what was changed here', async () => {
    const server = await setup()
    await imported(server, exportOf({ ...PERMISSIONS, 'user:mia': VIEW }))
    expect(await members(server)).toEqual(['hr-team:viewer', 'mia:viewer', 'ren:editor', 'sam:full'])
    await removeMember(server, server.mia)
    await setMember(server, server.eve, 'editor')
    await setMember(server, server.ren, 'viewer')
    const before = await space(server)

    const same = await imported(server, exportOf({ ...PERMISSIONS, 'user:mia': VIEW }))
    expect(await members(server)).toEqual(['eve:editor', 'hr-team:viewer', 'ren:viewer', 'sam:full'])
    expect((await space(server))!.version).toBe(before!.version)
    expect(await codes(server, same.id, 'page:100')).toContain('space-members-kept-changes')
    expect((await itemOf(server, same.id, 'page:101')).reason).toBe('unchanged')

    // Sam loses the permission in the source, and so does Ren, whose role somebody changed here.
    await imported(server, exportOf({ 'group:hr': VIEW, 'user:mia': VIEW }))
    expect(await members(server)).toEqual(['admins:full', 'eve:editor', 'hr-team:viewer'])
    expect(await sees(server, server.ren)).toBe(false)
    expect(await sees(server, server.sam)).toBe(false)
  }, TIMEOUT_MS)

  test('brings nothing more into a space that was opened here', async () => {
    const server = await setup()
    await imported(server)
    valueOf(await server.wiki.services.spaces.update(server.wiki.admin, 'docs', { access: 'site' }))
    const job = await imported(server, exportOf(PERMISSIONS, [...PAGES, { id: '103', title: 'Later' }]))
    expect(await codes(server, job.id, 'page:103')).toContain('space-opened')
    expect(await exists(server, 'docs/later')).toBe(false)
    expect((await space(server))!.isClosed).toBe(false)
  }, TIMEOUT_MS)

  test('makes no space for a source space of which nothing is taken', async () => {
    const server = await setup()
    const { id: jobId } = await plan(server)
    for (const externalId of ['page:100', 'page:101', 'page:102']) {
      valueOf(await server.service.decide(jobId, (await itemOf(server, jobId, externalId)).id, { included: false }, server.wiki.admin))
    }
    await run(server, jobId, 'apply')
    expect(await space(server)).toBeUndefined()
  }, TIMEOUT_MS)

  test('takes the space away again in a rollback, unless something is in it', async () => {
    const server = await setup()
    const first = await imported(server)
    await run(server, first.id, 'rollBack')
    expect(await space(server)).toBeUndefined()
    expect(await exists(server, 'docs/guide')).toBe(false)

    const second = await imported(server)
    expect((await space(server))!.isClosed).toBe(true)
    valueOf(await server.wiki.services.pages.create({ path: 'docs/ours', title: 'Ours', content: 'Ours.' }, server.wiki.admin))
    await run(server, second.id, 'rollBack')
    expect((await space(server))!.isClosed).toBe(true)
    expect(await sees(server, server.eve, 'docs/ours')).toBe(false)
  }, TIMEOUT_MS)

  test('takes back in a rollback what a later run made of the members', async () => {
    const server = await setup()
    const first = await imported(server)
    const before = await members(server)
    const second = await imported(server, exportOf({ 'user:ren': VIEW, 'user:mia': VIEW }))
    expect(await members(server)).toEqual(['admins:full', 'mia:viewer', 'ren:viewer'])
    await setMember(server, server.eve, 'viewer')
    await run(server, second.id, 'rollBack')
    expect(await members(server)).toEqual([...before, 'eve:viewer'].sort())
    await run(server, first.id, 'rollBack')
    // Somebody has had a hand in the space since, so it stays, and closed.
    expect((await space(server))!.isClosed).toBe(true)
  }, TIMEOUT_MS)
})

// --- what a connection to a site says ----------------------------------------------

describe('a connection to a Confluence site', () => {
  const grant = (kind: string, name: string, operation: string, targetType: string) =>
    ({ operation: { operationKey: operation, targetType }, subject: { type: kind, name, displayName: name, ...(kind === 'known' ? { userKey: `key-${name}` } : {}) } })

  test('reads the roles of a Data Center space', async () => {
    const answers = {
      '/rest/api/space/DOCS/permissions': () => Response.json([
        grant('group', 'staff', 'read', 'space'),
        ...['read/space', 'create/page', 'delete/page', 'create/attachment'].map((each) => grant('group', 'writers', ...each.split('/') as [string, string])),
        grant('known', 'boss', 'read', 'space'), grant('known', 'boss', 'administer', 'space'),
        grant('anonymous', '', 'read', 'space'),
      ]),
    }
    const server = await setup({ fetcher: dataCenterSite({ answers }).fetcher })
    valueOf(await server.wiki.services.authz.createGroup(server.wiki.admin, { key: 'staff', name: 'Staff' }))
    valueOf(await server.wiki.services.authz.createGroup(server.wiki.admin, { key: 'writers', name: 'Writers' }))
    const input = { adapter: 'confluence-datacenter', options: { baseUrl: DATA_CENTER, spaces: 'DOCS' }, secrets: { token: TOKEN }, ...MAPPING }
    const made = valueOf(await server.service.create(input, server.wiki.admin))
    await run(server, made.id, 'check')
    await run(server, made.id, 'prepare')
    const { groups } = await server.service.groups({ limit: 50, offset: 0 })
    for (const key of ['staff', 'writers']) {
      valueOf(await server.service.mapGroup(groups.find(({ name }) => name === key)!.id, key, server.wiki.admin))
    }
    await run(server, made.id, 'prepare')
    await run(server, made.id, 'apply')
    expect(await members(server)).toEqual(['admins:full', 'staff:viewer', 'writers:editor'])
    expect(await codes(server, made.id, 'page:100')).toEqual(['space-members', 'space-members-anonymous', 'space-members-left-out'])
  }, TIMEOUT_MS)

  test('reads the roles of a Cloud space', async () => {
    const grantOf = (type: string, subject: string, operation: string) => {
      const [key, targetType] = operation.split('/')
      return { principal: { type, id: subject }, operation: { key, targetType } }
    }
    const answers = {
      '/api/v2/spaces/1/permissions': () => Response.json({
        results: [
          grantOf('group', 'group-1', 'read/space'), grantOf('group', 'group-1', 'administer/space'),
          grantOf('user', 'user-2', 'read/space'), grantOf('role', 'role-9', 'read/space'),
          grantOf('user', 'authenticated-users', 'read/space'),
        ],
        _links: {},
      }),
    }
    const server = await setup({ fetcher: cloudSite({ answers }).fetcher })
    const input = { adapter: 'confluence-cloud', options: { baseUrl: CLOUD, spaces: 'DOCS', email: EMAIL }, secrets: { token: TOKEN }, ...MAPPING }
    const made = valueOf(await server.service.create(input, server.wiki.admin))
    await run(server, made.id, 'check')
    await run(server, made.id, 'prepare')
    const { groups } = await server.service.groups({ limit: 50, offset: 0 })
    const { identities } = await server.service.identities({ limit: 50, offset: 0 })
    expect(groups.length).toBeGreaterThan(0)
    expect(identities.length).toBeGreaterThan(0)
    await run(server, made.id, 'apply')
    expect(await members(server)).toEqual(['admins:full'])
    expect(await codes(server, made.id, 'page:100'))
      .toEqual(['space-members-left-out', 'space-members-none', 'space-members-signed-in', 'space-members-unnamed'])
    expect(await sees(server, server.eve)).toBe(false)
  }, TIMEOUT_MS)
})

// --- whatever is done in whatever order ---------------------------------------------

const numbers = (seed: number): ((below: number) => number) => {
  let state = seed * 7919 + 1
  return (below) => {
    state = (state * 48_271) % 2_147_483_647
    return state % below
  }
}

describe('whatever is done in whatever order', () => {
  // Ren and Mia may be let in by the source; Sam and Eve never are.
  test.each([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12])('seed %i', async (seed) => {
    const random = numbers(seed)
    const server = await setup()
    const done: string[] = []
    const addedHere = new Set<string>()
    const applied: string[] = []
    let isOpened = false
    let next = 200
    const pages: Written[] = [...PAGES]
    for (let step = 0; step < 8; step += 1) {
      const what = step === 0 ? 0 : random(7)
      if (what <= 1) {
        next += 1
        pages.push({ id: String(next), title: `Page ${next}` })
        const allowed: Record<string, readonly string[]> = {}
        if (random(2)) allowed['user:ren'] = random(2) ? VIEW : EDITOR
        if (random(2)) allowed['user:mia'] = random(2) ? VIEW : ADMIN
        if (!Object.keys(allowed).length) allowed['group:nobody-connects-this'] = VIEW
        done.push(`import ${next} ${Object.keys(allowed).join(' ')}`)
        const there = await space(server)
        const before = new Set((await server.wiki.services.pages.list()).map(({ path }) => path))
        let foretold: string[] = []
        const job = await imported(server, exportOf(allowed, pages), ['ren', 'mia'], MAPPING, async (jobId) => {
          foretold = (await opening(server, jobId)).spaces
        })
        expect(job.status).toBe('done')
        applied.push(job.id)
        // Whom the preview named for a space that takes pages is who can open it afterwards.
        const told = (await opening(server, job.id)).spaces
        if (foretold[0]?.includes(' members')) expect({ seed, done, told: told[0]?.split(' members')[1] }).toEqual({ seed, done, told: foretold[0].split(' members')[1] })
        const brought = (await server.wiki.services.pages.list()).map(({ path }) => path).filter((path) => !before.has(path))
        // Nothing comes into a space that is open.
        if (there && !there.isClosed) expect({ seed, done, brought }).toEqual({ seed, done, brought: [] })
        // What the source let in and nobody here changed is who gets in.
        const now = await space(server)
        if (now?.isClosed && !addedHere.has('ren') && !allowed['user:ren'] && brought.length) {
          expect({ seed, done, ren: await sees(server, server.ren, brought[0]!) }).toEqual({ seed, done, ren: false })
        }
      } else if (what === 2 && applied.length) {
        done.push('roll back')
        await run(server, applied.pop()!, 'rollBack')
      } else if (what === 3 && await space(server)) {
        const user = random(2) ? 'eve' : 'ren'
        done.push(`add ${user}`)
        await setMember(server, server[user], 'viewer')
        addedHere.add(user)
      } else if (what === 4 && (await space(server))?.members.some(({ subjectId }) => subjectId === server.ren.id)) {
        done.push('remove ren')
        await removeMember(server, server.ren)
      } else if (what === 5 && await space(server)) {
        isOpened = !isOpened
        done.push(isOpened ? 'open' : 'close')
        valueOf(await server.wiki.services.spaces.update(server.wiki.admin, 'docs', { access: isOpened ? 'site' : 'members' }))
      }
      const now = await space(server)
      if (!now) isOpened = false
      const told = `seed ${seed}: ${done.join(', ')}`
      for (const { path } of (await server.wiki.services.pages.list()).filter((page) => page.path.startsWith('docs'))) {
        // While the space is there and nobody opened it, those whom neither the source nor anybody here let in see nothing.
        if (isOpened) continue
        expect({ told, path, closed: now?.isClosed }).toEqual({ told, path, closed: true })
        expect({ told, path, sam: await sees(server, server.sam, path) }).toEqual({ told, path, sam: false })
        expect({ told, path, anybody: await sees(server, null, path) }).toEqual({ told, path, anybody: false })
        if (!addedHere.has('eve')) expect({ told, path, eve: await sees(server, server.eve, path) }).toEqual({ told, path, eve: false })
      }
    }
  }, TIMEOUT_MS)
})
