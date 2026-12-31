/** What every driver must do for import jobs. Called from each driver's own test files. */
import { expect } from 'bun:test'
import type { DatabaseAdapter } from '../http/database-adapter.ts'
import { migrationAdapters } from '../migration/adapters/index.ts'
import { xmlExport } from '../migration/confluence/test-space.ts'
import { createTestProcess, createTestWiki, lastImport, PNG, run, stageArchive, valueOf, workOff, zipOf } from '../migration/test-support.ts'
import type {
  ContentOriginRecord, ContentOriginRepository, MigrationItemRecord, MigrationJobRecord, MigrationRepository,
} from '../repositories/migrations.ts'

const job = (id: string, more: Partial<MigrationJobRecord> = {}): MigrationJobRecord => ({
  id, adapter: 'markdown-zip', adapterVersion: 1, name: id, options: '{}', phase: 'source', status: 'waiting', outcome: null,
  sourceKey: `key-${id}`, sourceSize: 0, sourceParts: '[]', sourceHash: null, source: null, fingerprint: null, inventory: null, checkpoint: null,
  credentials: null, reason: null, message: null, cancelRequested: false, attempts: 0, nextAttemptAt: 0, claimId: null, actorId: null,
  createdBy: null, createdAt: 1, updatedAt: 1, finishedAt: null, cleanedAt: null, ...more,
})

const item = (jobId: string, position: number, more: Partial<MigrationItemRecord> = {}): MigrationItemRecord => ({
  id: `${jobId}-${position}`, jobId, position, kind: 'page', externalId: `page:${position}`, title: `Page ${position}`, url: null,
  targetId: `target-${position}`, targetPath: null, sourceHash: 'hash', size: 10, issues: '[]', issueCount: 0, fidelity: 'exact', included: true,
  action: 'create', state: 'staged', reason: null, message: null, retryable: false, updatedAt: 1, data: '{}', previous: null, ...more,
})

const ids = (rows: ReadonlyArray<{ readonly id: string }>): string[] => rows.map(({ id }) => id)

const checkJobs = async (jobs: MigrationRepository): Promise<void> => {
  const large = 'あ'.repeat(200_000)
  const full = job('full', { createdAt: 5, checkpoint: large, inventory: large, credentials: 'sealed', fingerprint: 'same', sourceSize: 6_000_000_000 })
  await jobs.insertJob(full)
  await jobs.insertJob(job('other', { createdAt: 7, fingerprint: 'same' }))
  await jobs.insertJob(job('third', { createdAt: 3 }))
  expect(await jobs.findJob('full')).toEqual(full)
  expect(await jobs.findJob('none')).toBeUndefined()
  expect(ids(await jobs.listJobs(2, 0))).toEqual(['other', 'full'])
  expect(ids(await jobs.listJobs(2, 2))).toEqual(['third'])
  expect(await jobs.countJobs()).toBe(3)
  expect(ids(await jobs.listByFingerprint('same'))).toEqual(['other', 'full'])

  // A change needs the job to be as the caller saw it, also when the change is to the same values.
  expect(await jobs.changeJob('full', { phase: 'stage' }, { name: 'x' })).toBe(false)
  expect(await jobs.changeJob('full', { sourceSize: 1 }, { name: 'x' })).toBe(false)
  expect(await jobs.changeJob('full', { claimId: 'someone' }, { name: 'x' })).toBe(false)
  expect(await jobs.changeJob('full', { phase: 'source', status: 'waiting', claimId: null, sourceSize: 6_000_000_000 }, { name: 'x' })).toBe(true)
  expect(await jobs.changeJob('full', {}, { name: 'x' })).toBe(true)
  expect((await jobs.findJob('full'))?.name).toBe('x')
}

const checkClaims = async (jobs: MigrationRepository): Promise<void> => {
  await jobs.changeJob('full', {}, { status: 'active', nextAttemptAt: 100 })
  await jobs.changeJob('other', {}, { status: 'active', nextAttemptAt: 50 })
  expect(await jobs.listDue(49, 10)).toEqual([])
  expect(ids(await jobs.listDue(100, 10))).toEqual(['other', 'full'])

  // Only one process gets it, until its time is up.
  const claims = await Promise.all(['a', 'b', 'c'].map((claimId) => jobs.claim('full', claimId, 100, 200)))
  expect(claims.filter(Boolean)).toHaveLength(1)
  const first = (await jobs.findJob('full'))!
  expect(first).toMatchObject({ attempts: 1, nextAttemptAt: 200 })
  expect(await jobs.claim('full', 'd', 199, 300)).toBe(false)
  expect(await jobs.claim('full', 'd', 200, 300)).toBe(true)
  expect(await jobs.changeJob('full', { claimId: first.claimId }, { name: 'late' })).toBe(false)
  expect(await jobs.claim('third', 'd', 1_000, 2_000)).toBe(false)

  await jobs.changeJob('third', {}, { status: 'done', updatedAt: 10 })
  await jobs.changeJob('other', {}, { status: 'failed', updatedAt: 20 })
  expect(ids(await jobs.listIdle(15, 10))).toEqual(['third'])
  await jobs.changeJob('third', {}, { cleanedAt: 1 })
  expect(ids(await jobs.listIdle(30, 10))).toEqual(['other'])
}

const checkItems = async (jobs: MigrationRepository): Promise<void> => {
  const text = `絵文字 😀 ${'x'.repeat(100_000)}`
  const items = [
    item('full', 0, { data: text, targetPath: 'docs/a', previous: text }),
    item('full', 1, { kind: 'asset', size: 3_000_000_000, issues: '[{}]', issueCount: 1, fidelity: 'lossy', targetPath: 'docs/a' }),
    item('full', 2, { state: 'failed', reason: 'write-failed', retryable: true, targetPath: 'docs/b' }),
    item('full', 3, { state: 'failed', reason: 'invalid', action: 'none', externalId: 'x'.repeat(2_000) }),
  ]
  expect(await jobs.addItems('full', 'lost', items, { checkpoint: 'no' })).toBe(false)
  expect(await jobs.countItems('full')).toEqual([])
  expect(await jobs.addItems('full', 'd', items, { checkpoint: 'one' })).toBe(true)
  // The same batch once more, after the process has died in between.
  expect(await jobs.addItems('full', 'd', [item('full', 0, { title: 'Other' }), item('full', 4)], { checkpoint: 'two' })).toBe(true)
  expect((await jobs.findJob('full'))?.checkpoint).toBe('two')
  expect(await jobs.findItem('full-0')).toEqual(items[0])
  const [summary] = await jobs.findItems(['full-0'])
  expect(summary).not.toHaveProperty('data')
  expect(await jobs.findItems([])).toEqual([])

  const list = async (filter: Parameters<MigrationRepository['listItems']>[1], page = {}) =>
    (await jobs.listItems('full', filter, { limit: 10, ...page })).map(({ position }) => position)
  expect(await list({})).toEqual([0, 1, 2, 3, 4])
  expect(await list({}, { after: 1, limit: 2 })).toEqual([2, 3])
  expect(await list({}, { offset: 3 })).toEqual([3, 4])
  expect(await list({ states: ['staged'], kind: 'page' })).toEqual([0, 4])
  expect(await list({ withIssues: true })).toEqual([1])
  expect(await list({ action: 'none' })).toEqual([3])
  expect(await list({ reason: 'write-failed' })).toEqual([2])
  expect(await list({ targetPath: 'docs/a', kind: 'page' })).toEqual([0])
  expect(await jobs.isPathTaken('full', 'docs/a', 'full-4')).toBe(true)
  expect(await jobs.isPathTaken('full', 'docs/a', 'full-0')).toBe(false)
  expect(await jobs.isPathTaken('other', 'docs/a', 'full-4')).toBe(false)
  expect(await list({ sourceHash: items[0]!.sourceHash, targetPath: 'docs/a' })).toContain(0)
  expect(await list({ sourceHash: 'nothing' })).toEqual([])

  const counts = await jobs.countItems('full')
  expect(counts).toContainEqual({ kind: 'asset', state: 'staged', action: 'create', fidelity: 'lossy', reason: null, retryable: false, items: 1, bytes: 3_000_000_000 })
  expect(counts).toContainEqual({ kind: 'page', state: 'staged', action: 'create', fidelity: 'exact', reason: null, retryable: false, items: 2, bytes: 20 })

  expect(await jobs.changeItem('full', 'lost', 'full-0', { state: 'writing' })).toBe(false)
  expect(await jobs.changeItem('full', 'd', 'full-0', { state: 'writing' })).toBe(true)
  expect(await jobs.changeItem('full', 'd', 'full-0', { state: 'writing' })).toBe(true)
  expect(await jobs.decideItem('full', 'full-4', { included: false })).toBe(false)
  await jobs.changeJob('full', {}, { phase: 'stage', status: 'waiting' })
  expect(await jobs.decideItem('full', 'full-4', { included: false })).toBe(true)
  expect(await jobs.decideItem('full', 'full-0', { included: false })).toBe(false)
  expect(await jobs.findItem('full-4')).toMatchObject({ included: false })

  expect(await jobs.retryItems('full', 9)).toBe(1)
  expect(await jobs.findItem('full-2')).toMatchObject({ state: 'staged', reason: null, updatedAt: 9 })
  await jobs.clearItems('full')
  expect(await jobs.findItem('full-0')).toMatchObject({ data: '', previous: null, title: 'Page 0' })
  expect(await jobs.removeItems('full', 'lost')).toBe(false)
  expect(await list({})).toHaveLength(5)
  // Only the items from the given place on, when a source is read again from there.
  expect(await jobs.removeItems('full', 'd', 3)).toBe(true)
  expect(await list({})).toHaveLength(3)
}

const checkLog = async (jobs: MigrationRepository): Promise<void> => {
  for (const code of ['one', 'two', 'three']) await jobs.addLog({ jobId: 'full', level: 'info', code, message: '日本語', createdAt: 1 })
  await jobs.addLog({ jobId: 'other', level: 'error', code: 'four', message: '', createdAt: 1 })
  const [first, ...rest] = await jobs.listLog('full', 0, 2)
  expect(first).toMatchObject({ code: 'one', message: '日本語', level: 'info' })
  expect(rest.map(({ code }) => code)).toEqual(['two'])
  expect((await jobs.listLog('full', rest[0]!.id, 10)).map(({ code }) => code)).toEqual(['three'])

  await jobs.removeJob('full')
  expect(await jobs.findJob('full')).toBeUndefined()
  expect(await jobs.countItems('full')).toEqual([])
  expect(await jobs.listLog('full', 0, 10)).toEqual([])
  expect(await jobs.listLog('other', 0, 10)).toHaveLength(1)
}

const checkOrigins = async (origins: ContentOriginRepository): Promise<void> => {
  const origin: ContentOriginRecord = {
    id: 'o1', source: 'markdown-zip::', externalId: 'x'.repeat(2_000), kind: 'page', targetId: 'p1', targetVersion: 1_790_000_000_000, sourceHash: 's',
    appliedHash: 'a', url: `https://example.com/${'u'.repeat(1_900)}`, metadata: '{"author":"名前"}', jobId: null, importedAt: 5,
  }
  await origins.save(origin)
  await origins.save({ ...origin, id: 'o2', targetId: 'p2' })
  await origins.save({ ...origin, targetVersion: 7, jobId: 'j' })
  expect(await origins.find(['o1', 'none'])).toEqual([{ ...origin, targetVersion: 7, jobId: 'j' }])
  expect(await origins.find([])).toEqual([])
  expect(ids(await origins.listByTargets(['p1', 'p2']))).toEqual(['o1', 'o2'])
  expect(await origins.listByTargets([])).toEqual([])
  await origins.save({ ...origin, id: 'o3', kind: 'asset', importedAt: 1_790_000_000_000 })
  await origins.save({ ...origin, id: 'o4', source: 'other' })
  // A second record of a file, such as that of a copy, is not a second file.
  await origins.save({ ...origin, id: 'o5', kind: 'asset', importedAt: 4 })
  const sources = await origins.listSources()
  expect(sources).toHaveLength(3)
  expect(sources).toContainEqual({ source: 'markdown-zip::', kind: 'page', items: 2, importedAt: 5 })
  expect(sources).toContainEqual({ source: 'markdown-zip::', kind: 'asset', items: 1, importedAt: 1_790_000_000_000 })
  expect(sources).toContainEqual({ source: 'other', kind: 'page', items: 1, importedAt: 5 })
  expect((await origins.listBySource('markdown-zip::', 'page')).map(({ id }) => id)).toHaveLength(2)
  expect(await origins.listBySource('nowhere', 'page')).toEqual([])
  await origins.remove('o1')
  await origins.remove('o1')
  expect(await origins.find(['o1'])).toEqual([])
}

export const checkMigrationRepositories = async (jobs: MigrationRepository, origins: ContentOriginRepository): Promise<void> => {
  await checkJobs(jobs)
  await checkClaims(jobs)
  await checkItems(jobs)
  await checkLog(jobs)
  await checkOrigins(origins)
}

const NOTES = {
  'home.md': '# Home\n\n[Guide](guide.md) ![Logo](logo.png)\n',
  'guide.md': '# Guide\n',
  'old.md': '# From the import\n',
  'row.md': 'A page that becomes a row of a Base',
  'table.md': 'A page that gets a Base',
  'logo.png': PNG,
  'cover.png': PNG,
  'comment.png': PNG,
  'trash.png': PNG,
}

/** A whole import, with two processes that share the work, a comment that keeps a page, and a rollback. */
export const checkMigrationJobs = async (database: DatabaseAdapter, dir: string): Promise<void> => {
  const wiki = await createTestWiki(database, dir)
  const { services, admin } = wiki
  const [one, two] = [createTestProcess(wiki), createTestProcess(wiki)]
  valueOf(await services.pages.create({ path: 'old', title: 'Old', content: 'As it was' }, admin))
  const contentOf = async (path: string): Promise<string | null> => {
    const page = await services.pages.getByPath(path)
    return page.ok ? page.value.content : null
  }

  const input = { target: { conflicts: 'replace' as const } }
  const staged = await stageArchive(one, zipOf(NOTES), input)
  expect(staged.summary).toMatchObject({ pages: { created: 4, updated: 1 }, assets: { created: 4 } })
  expect(await contentOf('home')).toBeNull()
  valueOf(await one.service.apply(staged.id, true, admin))
  await Promise.all([one, two].map(workOff))
  expect(valueOf(await two.service.get(staged.id))).toMatchObject({ status: 'done', outcome: 'complete' })
  expect(await contentOf('old')).toBe('# From the import\n')
  expect(await contentOf('home')).toMatch(/^# Home\n\n\[Guide\]\(\/guide\) !\[Logo\]\(\/assets\//)

  const again = await stageArchive(two, zipOf(NOTES), { ...input, continues: await lastImport(two) })
  expect(again.summary).toMatchObject({ pages: { unchanged: 5 }, assets: { unchanged: 4 } })

  valueOf(await services.comments.create('guide', { body: 'Thanks' }, admin))
  const base = valueOf(await services.bases.create(admin, { page: 'table', name: 'Table' }))
  valueOf(await services.bases.adoptPage(admin, base.id, 'row'))
  const urls = new Map(valueOf(await services.assets.list(admin)).map(({ filename, url }) => [filename, url]))
  valueOf(await services.pages.create({ path: 'mine', title: 'Mine', content: 'Mine', coverUrl: urls.get('cover.png')! }, admin))
  valueOf(await services.comments.create('mine', { body: `![](${urls.get('comment.png')})` }, admin))
  valueOf(await services.pages.create({ path: 'trashed', title: 'Trashed', content: `![](${urls.get('trash.png')})` }, admin))
  valueOf(await services.pages.archive('trashed', admin))
  const withdrawn = await run(one, staged.id, 'rollBack')
  expect(withdrawn).toMatchObject({ outcome: 'partial', summary: { pages: { withdrawn: 2, kept: 3 }, assets: { withdrawn: 1, kept: 3 } } })
  const kept = async (kind: 'page' | 'asset') => valueOf(await one.service.items(staged.id, { states: ['kept'], kind }, { limit: 10, offset: 0 }))
  expect((await kept('asset')).map(({ title, reason }) => [title, reason]).sort())
    .toEqual([['comment.png', 'in-use'], ['cover.png', 'in-use'], ['trash.png', 'in-use']])
  expect((await kept('page')).map(({ path, reason, message }) => [path, reason, message]))
    .toEqual([['guide', 'in-use', 'comment'], ['row', 'in-use', 'base'], ['table', 'in-use', 'base']])
  expect(await Promise.all(['home', 'guide', 'old'].map(contentOf))).toEqual([null, '# Guide\n', 'As it was'])
}

/** A Confluence import with its people, earlier versions and comments: stored, connected to an account, and taken back. */
export const checkImportedContent = async (database: DatabaseAdapter, dir: string): Promise<void> => {
  const wiki = await createTestWiki(database, dir)
  const { services, admin } = wiki
  const server = createTestProcess(wiki, { adapters: migrationAdapters })
  const account = valueOf(await services.users.create({ email: 'ren@example.com', name: 'Ren Here', password: 'a long enough password', role: 'editor' }))
  const input = { adapter: 'confluence-xml', options: { history: true } }
  const importAll = async (more: { continues?: string } = {}): Promise<string> => {
    const { id } = await stageArchive(server, xmlExport(), { ...input, ...more })
    expect((await run(server, id, 'apply')).status).toBe('done')
    return id
  }
  const written = async () => ({
    versions: valueOf(await services.pages.history('docs/guide')).map(({ authorId, authorName }) => [authorId, authorName]),
    comments: valueOf(await services.comments.list('docs/guide')).map(({ authorId, authorName }) => `${authorId} ${authorName}`).sort(),
  })
  const fromSource = {
    versions: [[null, 'Ren'], [null, 'Ren'], [null, 'Aoi']],
    comments: ['null Aoi', 'null Aoi', 'null Ren'],
  }

  const first = await importAll()
  expect(await written()).toEqual(fromSource)
  const people = async () => (await server.service.identities({ limit: 10, offset: 0 }))
  const { total, identities } = await people()
  expect(total).toBe(2)
  expect(identities.map(({ name, deactivated, userId }) => [name, deactivated, userId])).toEqual([['Aoi', false, null], ['Ren', true, null]])
  const ren = identities[1]!
  expect(ren.contributions).toBeGreaterThan(0)

  valueOf(await server.service.mapIdentity(ren.id, account.id, admin))
  expect((await people()).identities[1]).toMatchObject({ userId: account.id, userName: 'Ren Here' })
  expect(await written()).toEqual({
    versions: [[account.id, 'Ren Here'], [account.id, 'Ren Here'], [null, 'Aoi']],
    comments: [`${account.id} Ren Here`, 'null Aoi', 'null Aoi'].sort(),
  })
  valueOf(await server.service.mapIdentity(ren.id, null, admin))
  expect(await written()).toEqual(fromSource)

  const page = valueOf(await services.pages.getByPath('docs/guide'))
  expect((await run(server, first, 'rollBack')).status).toBe('done')
  expect((await services.pages.getByPath('docs/guide')).ok).toBe(false)
  expect(await database.importedContent.listByPage(page.id)).toEqual([])

  // The names stay after a rollback. A newer version of one export then adds nobody and nothing twice.
  await importAll()
  const known = (await people()).total
  await importAll({ continues: await lastImport(server) })
  expect(await written()).toEqual(fromSource)
  expect((await people()).total).toBe(known)

  await checkImportedGroups(wiki)
}

/** The groups that permissions of a source name, and the group of this wiki that each one is connected to. */
const checkImportedGroups = async ({ database, services, admin }: Awaited<ReturnType<typeof createTestWiki>>): Promise<void> => {
  const content = database.importedContent
  const [wikiGroup] = valueOf(await services.authz.listGroups(admin)).filter(({ key }) => key !== 'guests')
  const group = (id: string, name: string) =>
    ({ id, site: 'confluence-xml', externalId: id, name, groupKey: null, mappedBy: null, mappedAt: null, createdAt: 1 })
  const before = await content.countGroups()
  await content.saveGroups([group('contract-b', 'aaa-b'), group('contract-a', 'aaa-a')])
  expect(await content.countGroups()).toBe(before + 2)
  expect((await content.listGroups(2, 0)).map(({ id, groupName }) => [id, groupName])).toEqual([['contract-a', null], ['contract-b', null]])

  await content.mapGroup('contract-a', wikiGroup!.key, admin.id, 5)
  // A later read that does not know the name keeps it, and the connection stays.
  await content.saveGroups([group('contract-a', '')])
  expect(await content.findGroups(['contract-a', 'nothing']))
    .toEqual([{ ...group('contract-a', 'aaa-a'), groupKey: wikiGroup!.key, mappedBy: admin.id, mappedAt: 5 }])
  expect((await content.listGroups(1, 0))[0]!.groupName).toBe(wikiGroup!.name)
  await content.saveGroups([group('contract-a', 'aaa-0')])
  expect((await content.findGroups(['contract-a']))[0]!.name).toBe('aaa-0')

  await content.mapGroup('contract-a', null, admin.id, 6)
  expect((await content.findGroups(['contract-a']))[0]).toMatchObject({ groupKey: null, mappedBy: null, mappedAt: null })
}
