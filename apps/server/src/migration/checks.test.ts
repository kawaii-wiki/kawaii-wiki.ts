/** What has to be seen to before a cut-over: how much is here, and what should stop the release. */
import { afterEach, describe, expect, test } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createDb, type DB } from '../db/client.ts'
import { createSqliteDatabaseAdapter } from '../http/database-adapter.ts'
import { migrationAdapters } from './adapters/index.ts'
import type { MigrationChecks } from './checks.ts'
import { CLOUD, cloudSite, EMAIL, entitiesXml, TOKEN, xmlExport } from './confluence/test-space.ts'
import { MigrationSourceError } from './errors.ts'
import type { ReportFormat, ReportLanguage, ReportSection } from './report.ts'
import type { MigrationJobInput } from './service.ts'
import {
  createTestProcess, createTestWiki, lastImport, PNG, run, stageArchive, valueOf, zipOf, type ProcessOptions, type TestProcess,
} from './test-support.ts'

const TIMEOUT_MS = 60_000
const open: Array<{ db: DB; dir: string }> = []

const setup = async (options: ProcessOptions = {}): Promise<TestProcess> => {
  const dir = mkdtempSync(join(tmpdir(), 'migration-checks-'))
  const db = createDb(':memory:')
  open.push({ db, dir })
  return createTestProcess(await createTestWiki(createSqliteDatabaseAdapter(db), dir), options)
}

afterEach(() => {
  for (const { db, dir } of open.splice(0)) {
    db.$client.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

type Files = Readonly<Record<string, string | Uint8Array>>

/** Verified, unless a test says otherwise: drafts are a finding of their own. */
const VERIFIED = { defaultStatus: 'verified' } as const

const plan = async (server: TestProcess, files: Files, target: MigrationJobInput['target'] = {}, continues?: string) =>
  await stageArchive(server, zipOf(files), { target: { ...VERIFIED, ...target }, continues })
const imported = async (server: TestProcess, files: Files, target: MigrationJobInput['target'] = {}) =>
  await run(server, (await plan(server, files, target)).id, 'apply')

const reportOf = async (
  { service }: TestProcess, id: string, format: ReportFormat = 'json', language: ReportLanguage = 'en',
  options: { section?: ReportSection; hashFiles?: boolean } = {},
): Promise<string> => {
  let text = ''
  for await (const part of valueOf(await service.report(id, format, language, options)).parts) text += part
  return text
}
const checksOf = async (server: TestProcess, id: string, hashFiles = false): Promise<MigrationChecks> =>
  (JSON.parse(await reportOf(server, id, 'json', 'en', { section: 'checks', hashFiles })) as { checks: MigrationChecks }).checks
const findingsOf = ({ findings }: MigrationChecks): string[] => findings.map(({ severity, code, count }) => `${severity} ${code} ${count}`)
const expectationsOf = ({ expectations }: MigrationChecks): Record<string, string> => Object.fromEntries(
  expectations.map(({ of, expected, read, present, status }) => [of, `${expected} ${read} ${present} ${status}`]))

const SITE = {
  'index.md': 'See [the guide](guide.md). ![logo](logo.png)',
  'guide.md': 'Back [home](index.md).',
  'logo.png': PNG,
}

/** A Confluence Cloud space, checked, planned and, when asked, applied. */
const cloudJob = async (server: TestProcess, target: MigrationJobInput['target'] = {}, apply = true): Promise<string> => {
  const { service, wiki } = server
  const { id } = valueOf(await service.create({
    adapter: 'confluence-cloud', options: { baseUrl: CLOUD, spaces: 'DOCS', email: EMAIL, history: true }, secrets: { token: TOKEN },
    target: { ...VERIFIED, ...target },
  }, wiki.admin))
  await run(server, id, 'check')
  await run(server, id, 'prepare')
  if (apply) await run(server, id, 'apply')
  return id
}

describe('an import that leaves nothing out', () => {
  test('has nothing to stop or look at, before and after it is applied', async () => {
    const server = await setup()
    const planned = await plan(server, SITE)
    const before = await checksOf(server, planned.id)
    expect(before).toMatchObject({ stage: 'plan', verdict: 'clear', findings: [] })

    await run(server, planned.id, 'apply')
    const after = await checksOf(server, planned.id, true)
    expect(after).toMatchObject({
      stage: 'result', verdict: 'clear', findings: [],
      delta: { pages: { new: 2, changed: 0, unchanged: 0, deletedHere: 0 }, files: { new: 1, changed: 0 }, deletedInSource: 0 },
    })
    expect(expectationsOf(after)).toMatchObject({
      pages: '2 2 2 matched', files: '1 1 1 matched', bytes: `${PNG.length} ${PNG.length} ${PNG.length} matched`,
      // A folder of Markdown files has neither, which is not the same as none of them being here.
      comments: '0 0 0 not-imported', versions: '0 0 0 not-imported', restrictions: '0 0 0 unknown',
    })
  }, TIMEOUT_MS)
})

describe('what the source has', () => {
  test('is counted by kind against what comes, and never as a share of the whole', async () => {
    const server = await setup({ adapters: migrationAdapters, fetcher: cloudSite().fetcher })
    const id = await cloudJob(server)
    const checks = await checksOf(server, id)

    // Two restricted pages are held back, so fewer pages are here than the source has.
    expect(expectationsOf(checks)).toEqual({
      pages: '7 7 5 short', files: '1 1 1 matched', bytes: '70 70 70 matched', comments: '3 3 3 matched', versions: '2 2 2 matched',
      restrictions: '2 2 0 short', people: '2 null 0 short', groups: '2 null 0 short',
    })
    expect(checks.types).toEqual([
      { type: 'blogpost', read: 1, present: 1 }, { type: 'page', read: 5, present: 3 }, { type: 'whiteboard', read: 1, present: 1 },
    ])
    expect(findingsOf(checks)).toEqual([
      'blocker space-readers-wider 1', 'warning restricted-left-out 2', 'warning simplified 1', 'warning unsupported 1',
      'warning source-space-permissions 1', 'info people-unconnected 2', 'info groups-unconnected 2',
    ])
    expect(checks.verdict).toBe('blocked')
    for (const format of ['json', 'csv', 'html'] as const) {
      const text = (await reportOf(server, id, format, 'en', { section: 'all' })).replace(/<style>.*?<\/style>/, '')
      expect(text).not.toMatch(/\d\s?%|100 percent/)
    }
  }, TIMEOUT_MS)
})

describe('what stops a release', () => {
  test('a link that leads nowhere, until somebody takes it out', async () => {
    const server = await setup()
    const planned = await plan(server, { 'a.md': 'See [gone](gone.md).' })
    expect(findingsOf(await checksOf(server, planned.id))).toEqual(['blocker broken-link 1'])
    await run(server, planned.id, 'apply')
    expect((await checksOf(server, planned.id)).verdict).toBe('blocked')

    valueOf(await server.wiki.services.pages.update('a', { content: 'No link.' }, server.wiki.admin))
    expect(findingsOf(await checksOf(server, planned.id))).toEqual(['info changed-after-import 1'])
  }, TIMEOUT_MS)

  test('a link that had no target in the source, until the page is edited here', async () => {
    const server = await setup()
    const xml = entitiesXml('<p>See <ac:link><ri:page ri:content-title="Nowhere" /></ac:link>.</p>')
    const planned = await stageArchive(server, xmlExport({ 'entities.xml': xml }), { adapter: 'confluence-xml', target: VERIFIED })
    expect(findingsOf(await checksOf(server, planned.id))).toContain('blocker broken-link 1')
    await run(server, planned.id, 'apply')
    const applied = await checksOf(server, planned.id)
    expect(findingsOf(applied)).toContain('blocker broken-link 1')

    // It is text in the page, so only somebody who edits the page can say that it has been seen to.
    const [path] = applied.findings.find(({ code }) => code === 'broken-link')!.examples.map((example) => example.path!)
    valueOf(await server.wiki.services.pages.update(path!, { content: 'See nothing.' }, server.wiki.admin))
    expect(findingsOf(await checksOf(server, planned.id)).join()).not.toContain('broken-link')
    const newer = await stageArchive(server, xmlExport({ 'entities.xml': xml }), {
      adapter: 'confluence-xml', target: VERIFIED, continues: await lastImport(server),
    })
    expect(findingsOf(await checksOf(server, newer.id)).join()).not.toContain('broken-link')
  }, TIMEOUT_MS)

  test('not a link to a page that the preview decides about later', async () => {
    const server = await setup()
    const { services, admin } = server.wiki
    valueOf(await services.authz.createGroup(admin, { key: 'hr-team', name: 'HR team' }))
    // A restricted page that links to the one below it, which the preview decides about after it.
    const xml = entitiesXml().replace('<p>Salaries.</p>', '<p>See <ac:link><ri:page ri:content-title="Inside" /></ac:link>.</p>')
    const { id } = await stageArchive(server, xmlExport({ 'entities.xml': xml }), {
      adapter: 'confluence-xml', target: { ...VERIFIED, mapRestrictions: true },
    })
    // Whom the source names is connected, so that the pages can be restricted here.
    const { groups } = await server.service.groups({ limit: 50, offset: 0 })
    valueOf(await server.service.mapGroup(groups.find(({ name }) => name === 'hr')!.id, 'hr-team', admin))
    await run(server, id, 'prepare')
    const planned = valueOf(await server.service.items(id, {}, { limit: 50, offset: 0 }))
    // The list of the preview still has the remark that was made when the page was reached.
    expect(planned.find(({ title }) => title === 'Secret')!.issues.map(({ code }) => code)).toContain('link-restricted')
    expect(findingsOf(await checksOf(server, id)).join()).not.toContain('broken-link')
    await run(server, id, 'apply')
    expect(findingsOf(await checksOf(server, id)).join()).not.toContain('broken-link')
  }, TIMEOUT_MS)

  test('a link taken out here of a page that a newer import leaves alone', async () => {
    const server = await setup()
    const files = { 'index.md': 'See [the guide](nope.md).' }
    await imported(server, files)
    expect(findingsOf(await checksOf(server, (await plan(server, files, {}, await lastImport(server))).id))).toEqual(['blocker broken-link 1'])
    valueOf(await server.wiki.services.pages.update('index', { content: 'See nothing.' }, server.wiki.admin))
    const newer = await plan(server, files, {}, await lastImport(server))
    expect(findingsOf(await checksOf(server, newer.id)).join()).not.toContain('broken-link')
  }, TIMEOUT_MS)

  test('a source that was not read to the end', async () => {
    const server = await setup()
    const { service, wiki } = server
    const { id } = valueOf(await service.create({ adapter: 'markdown-zip', target: VERIFIED }, wiki.admin))
    valueOf(await service.upload(id, 0, zipOf(SITE)))
    await run(server, id, 'check')
    const checks = await checksOf(server, id)
    expect(findingsOf(checks)).toContain('blocker reading-incomplete 1')
    expect(checks.verdict).toBe('blocked')
  }, TIMEOUT_MS)

  test('drafts, which others cannot read, and changes made here that applying would replace', async () => {
    const server = await setup()
    const first = await imported(server, SITE, { defaultStatus: 'draft' })
    expect(findingsOf(await checksOf(server, first.id))).toEqual(['warning drafts 2'])
    valueOf(await server.wiki.services.pages.update('guide', { content: 'Written here.' }, server.wiki.admin))
    const newer = { ...SITE, 'guide.md': 'Back [home](index.md), and more.' }
    const replacing = await plan(server, newer, { conflicts: 'replace' }, await lastImport(server))
    expect(findingsOf(await checksOf(server, replacing.id))).toContain('warning overwrites-changed 1')
    // A page that is updated keeps the status that it has here.
    expect(findingsOf(await checksOf(server, replacing.id))).toContain('warning drafts 2')
    const keeping = await plan(server, newer, {}, await lastImport(server))
    expect(findingsOf(await checksOf(server, keeping.id)).join()).not.toContain('overwrites-changed')
  }, TIMEOUT_MS)

  test('a file that is not in the wiki as it was read', async () => {
    const server = await setup()
    const { services, storage, admin } = server.wiki
    const { id } = await imported(server, SITE)
    const [asset] = valueOf(await services.assets.list(admin))
    // Same size, other bytes: only reading it back can tell.
    const other = new Uint8Array(PNG)
    other[other.length - 1] = other.at(-1)! ^ 0xff
    await storage.put({ storageName: asset!.storageName, file: new File([other], asset!.filename), contentType: asset!.mime })
    expect((await checksOf(server, id)).verdict).toBe('clear')
    expect(findingsOf(await checksOf(server, id, true))).toEqual(['blocker file-missing 1'])

    valueOf(await services.assets.remove(asset!.id, admin))
    const checks = await checksOf(server, id)
    expect(findingsOf(checks)).toEqual(['blocker file-missing 1'])
    expect(expectationsOf(checks).files).toBe('1 1 0 short')
  }, TIMEOUT_MS)

  test('a job whose content was deleted, about which finding nothing says nothing', async () => {
    const server = await setup()
    const { id } = await imported(server, SITE, { defaultStatus: 'draft' })
    expect(findingsOf(await checksOf(server, id))).toEqual(['warning drafts 2'])

    // What the clean-up does to a job that nobody has used for 30 days.
    await server.wiki.database.migrations.clearItems(id)
    const checks = await checksOf(server, id)
    expect(findingsOf(checks)).toEqual(['blocker details-removed 1'])
    expect(checks.verdict).toBe('blocked')
    expect(expectationsOf(checks)).toMatchObject({
      pages: '2 2 null unknown', files: '1 1 null unknown', bytes: 'null null null unknown', restrictions: 'null null null unknown',
    })
  }, TIMEOUT_MS)

  test('not a page that stays at a path the source wanted, as one that was imported and is gone', async () => {
    const server = await setup()
    const { services, admin } = server.wiki
    valueOf(await services.pages.create({ path: 'guide', title: 'guide', content: 'Written here.', status: 'verified' }, admin))
    const job = await plan(server, SITE, { conflicts: 'review' })
    const guide = valueOf(await server.service.items(job.id, {}, { limit: 10, offset: 0 })).find(({ title }) => title === 'guide')!
    valueOf(await server.service.decide(job.id, guide.id, { resolution: 'target' }, admin))
    await run(server, job.id, 'apply')
    expect(findingsOf(await checksOf(server, job.id))).toEqual(['info kept-by-decision 1'])
  }, TIMEOUT_MS)

  test('a restricted page that more people can read than in the source', async () => {
    const server = await setup({ adapters: migrationAdapters, fetcher: cloudSite().fetcher })
    const { services, admin } = server.wiki
    // The restricted pages are taken along, into a space for members only.
    valueOf(await services.spaces.create(admin, { key: 'vault', name: 'Vault', access: 'members' }))
    const id = await cloudJob(server, { restrictedSpace: 'vault' })
    const checks = await checksOf(server, id)
    expect(findingsOf(checks).join()).not.toContain('readable-by-more')
    expect(expectationsOf(checks).restrictions).toBe('2 2 2 matched')

    valueOf(await services.spaces.update(admin, 'vault', { access: 'site' }))
    const opened = await checksOf(server, id)
    expect(findingsOf(opened)).toContain('blocker readable-by-more 2')
    expect(opened.findings.find(({ code }) => code === 'readable-by-more')!.examples.map(({ path }) => path))
      .toEqual(['vault/docs/secret', 'vault/docs/secret/inside'])
    expect(expectationsOf(opened).restrictions).toBe('2 2 0 short')
  }, TIMEOUT_MS)

  test('a restriction that was taken off a page that needs it', async () => {
    const server = await setup({ adapters: migrationAdapters, fetcher: cloudSite().fetcher })
    const { services, admin } = server.wiki
    const ren = valueOf(await services.users.create({
      email: 'ren@example.com', name: 'ren', password: 'a long enough password', role: 'editor',
    }))
    valueOf(await services.authz.createGroup(admin, { key: 'hr-team', name: 'HR team' }))
    const id = await cloudJob(server, { mapRestrictions: true }, false)
    // Whom the source names is connected, so that the pages can be restricted here.
    const { identities } = await server.service.identities({ limit: 50, offset: 0 })
    const { groups } = await server.service.groups({ limit: 50, offset: 0 })
    valueOf(await server.service.mapIdentity(identities.find(({ name }) => name === 'Ren')!.id, ren.id, admin))
    valueOf(await server.service.mapGroup(groups.find(({ name }) => name === 'hr')!.id, 'hr-team', admin))
    await run(server, id, 'prepare')
    await run(server, id, 'apply')

    const checks = await checksOf(server, id)
    expect(findingsOf(checks).join()).not.toContain('readable-by-more')
    expect(expectationsOf(checks)).toMatchObject({
      restrictions: '2 2 2 matched', people: '2 null 1 short', groups: expect.stringMatching(/ 1 /),
    })

    valueOf(await services.restrictions.remove(admin, 'docs/secret', true))
    expect(findingsOf(await checksOf(server, id))).toContain('blocker readable-by-more 2')
    // The preview of a newer run looks at the wiki as it is, too, and says that applying it closes this.
    const again = await cloudJob(server, { mapRestrictions: true }, false)
    expect(findingsOf(await checksOf(server, again))).toContain('blocker restriction-pending 2')
    await run(server, again, 'apply')
    expect(findingsOf(await checksOf(server, again)).join()).not.toMatch(/restriction-pending|readable-by-more/)
  }, TIMEOUT_MS)

  test('a page imported in the open that the source has restricted since, although nothing new is written', async () => {
    let isRestricted = false
    const site = cloudSite()
    const restricted = cloudSite({
      answers: {
        '/api/v2/pages/101/restriction-state': () => ({ state: 'VIEW_RESTRICTED' }),
        '/api/v2/pages/101/permissions': () => ({
          results: [{ operation: 'read', principal: { principalType: 'user', principalId: 'user-2' } }], _links: {},
        }),
      },
    })
    const server = await setup({
      adapters: migrationAdapters,
      fetcher: async (address, init) => await (isRestricted ? restricted : site).fetcher(address, init),
    })
    await cloudJob(server)
    isRestricted = true
    const id = await cloudJob(server, {}, false)
    const preview = await checksOf(server, id)
    // The guide and the picture on it, which anybody can still open.
    expect(preview.findings.find(({ code }) => code === 'readable-by-more')).toMatchObject({ severity: 'blocker', count: 2 })
    await run(server, id, 'apply')
    expect(findingsOf(await checksOf(server, id))).toContain('blocker readable-by-more 2')

    valueOf(await server.wiki.services.pages.remove('docs/guide', server.wiki.admin))
    expect(findingsOf(await checksOf(server, id))).toContain('blocker readable-by-more 1')
  }, TIMEOUT_MS)

  test('until the job is applied, where applying restricts a page that it does not write', async () => {
    let isRestricted = false
    const site = cloudSite()
    const restricted = cloudSite({
      answers: {
        '/api/v2/pages/101/restriction-state': () => ({ state: 'VIEW_RESTRICTED' }),
        '/api/v2/pages/101/permissions': () => ({
          results: [{ operation: 'read', principal: { principalType: 'group', principalId: 'group-hr' } }], _links: {},
        }),
      },
    })
    const server = await setup({
      adapters: migrationAdapters,
      fetcher: async (address, init) => await (isRestricted ? restricted : site).fetcher(address, init),
    })
    const { services, admin } = server.wiki
    valueOf(await services.authz.createGroup(admin, { key: 'hr-team', name: 'HR team' }))
    await cloudJob(server, { mapRestrictions: true })
    const { groups } = await server.service.groups({ limit: 50, offset: 0 })
    valueOf(await server.service.mapGroup(groups.find(({ name }) => name === 'hr')!.id, 'hr-team', admin))
    isRestricted = true
    const id = await cloudJob(server, { mapRestrictions: true }, false)
    // The guide is as it was, so only the restriction is new to it, and to the picture that it shows.
    const preview = await checksOf(server, id)
    expect(findingsOf(preview)).toContain('blocker restriction-pending 2')
    expect(findingsOf(preview).join()).not.toContain('readable-by-more')
    expect(expectationsOf(preview).restrictions).toBe('3 3 3 matched')
    await run(server, id, 'apply')
    expect(findingsOf(await checksOf(server, id)).join()).not.toMatch(/restriction-pending|readable-by-more/)
  }, TIMEOUT_MS)

  test('not a link on a page that is left out of the import', async () => {
    const server = await setup()
    const { id } = await plan(server, { 'a.md': 'See [gone](gone.md).' })
    const [item] = valueOf(await server.service.items(id, {}, { limit: 10, offset: 0 }))
    valueOf(await server.service.decide(id, item!.id, { included: false }, server.wiki.admin))
    expect(findingsOf(await checksOf(server, id))).toEqual(['warning left-out 1'])
  }, TIMEOUT_MS)

  test('a conflict that waits for a decision, and only when the job was told to wait', async () => {
    const server = await setup()
    const { services, admin } = server.wiki
    await imported(server, SITE)
    valueOf(await services.pages.update('guide', { content: 'Written here.' }, admin))
    const newer = { ...SITE, 'guide.md': 'Written there.' }
    const conflicts = async (policy: 'keep' | 'review') => {
      const job = await plan(server, newer, { conflicts: policy }, await lastImport(server))
      return findingsOf(await checksOf(server, job.id))
    }
    expect(await conflicts('keep')).toEqual(['warning conflict 1'])
    expect(await conflicts('review')).toEqual(['blocker needs-review 1'])
  }, TIMEOUT_MS)

  test('but what was deleted here, or is gone from the source, is only to be looked at', async () => {
    const server = await setup({ adapters: migrationAdapters, fetcher: cloudSite().fetcher })
    const first = await cloudJob(server)
    valueOf(await server.wiki.services.pages.remove('docs/guide', server.wiki.admin))
    const again = await cloudJob(server)
    // The page, and the file that was on it.
    expect(findingsOf(await checksOf(server, again))).toContain('warning deleted-here 2')
    // Of the earlier import itself, the page is missing.
    expect(findingsOf(await checksOf(server, first))).toContain('warning deleted-after-import 1')
  }, TIMEOUT_MS)

  test('pages of an earlier import that the source no longer gives are named', async () => {
    const server = await setup({ adapters: migrationAdapters })
    const job = async (xml: string, continues?: string) =>
      await stageArchive(server, xmlExport({ 'entities.xml': xml }), { adapter: 'confluence-xml', continues })
    await run(server, (await job(entitiesXml())).id, 'apply')

    const newer = await job(entitiesXml().replace(/<object class="BlogPost" .*?<\/object>/, ''), await lastImport(server))
    const checks = await checksOf(server, newer.id)
    expect(findingsOf(checks)).toContain('warning gone-from-source 1')
    expect(checks.delta.deletedInSource).toBe(1)
    // By the title that the page has here.
    expect(checks.findings.find(({ code }) => code === 'gone-from-source')!.examples.map(({ title }) => title)).toEqual(['Launch'])
  }, TIMEOUT_MS)

  test('not pages that a reading which stopped has not come to', async () => {
    let isStopping = false
    const server = await setup({
      adapters: migrationAdapters,
      fetcher: cloudSite().fetcher,
      // The reading is refused after it has noted two pages of a batch.
      wrap: (part, name) => (name !== 'jobs' ? part : new Proxy(part, {
        get: (target, key, receiver) => (key !== 'addItems' ? Reflect.get(target, key, receiver) : async (
          jobId: string, claimId: string, items: readonly unknown[], changes: object,
        ) => {
          const add = Reflect.get(target, key) as (...given: unknown[]) => Promise<boolean>
          if (!isStopping || items.length < 3) return await add.call(target, jobId, claimId, items, changes)
          const pages = (items as ReadonlyArray<{ kind: string }>).filter(({ kind }) => kind === 'page').slice(0, 2)
          await add.call(target, jobId, claimId, pages, { message: null })
          throw new MigrationSourceError('source-unauthorized', 'The token was taken back.')
        }),
      })),
    })
    await cloudJob(server)
    isStopping = true
    const id = await cloudJob(server, {}, false)
    const job = valueOf(await server.service.get(id))
    expect(job.phase).toBe('stage')
    const noted = valueOf(await server.service.items(id, {}, { limit: 50, offset: 0 })).length
    expect(noted).toBeGreaterThan(0)
    expect(noted).toBeLessThan(6)
    const checks = await checksOf(server, id)
    expect(findingsOf(checks)).toContain('blocker reading-incomplete 1')
    expect(findingsOf(checks).join()).not.toContain('gone-from-source')
    expect(checks.delta.deletedInSource).toBe(0)
  }, TIMEOUT_MS)

  test('not pages that a later import brought, when an earlier job is looked at again', async () => {
    const server = await setup({ adapters: migrationAdapters })
    const job = async (xml: string, continues?: string) =>
      await run(server, (await stageArchive(server, xmlExport({ 'entities.xml': xml }), { adapter: 'confluence-xml', continues })).id, 'apply')
    const first = await job(entitiesXml())
    await job(entitiesXml().replace('</hibernate-generic>', [
      '<object class="BodyContent" package="x"><id name="id">9999</id><property name="body"><![CDATA[<p>Added.</p>]]></property></object>',
      '<object class="Page" package="x"><id name="id">999</id><property name="title"><![CDATA[Added]]></property>',
      '<property name="space" class="Space" package="x"><id name="id">1</id></property>',
      '<collection name="bodyContents" class="java.util.Collection"><element class="BodyContent" package="x"><id name="id">9999</id></element></collection>',
      '<property name="contentStatus"><![CDATA[current]]></property></object></hibernate-generic>',
    ].join('')), await lastImport(server))
    const checks = await checksOf(server, first.id)
    expect(findingsOf(checks).join()).not.toContain('gone-from-source')
    expect(checks.delta.deletedInSource).toBe(0)
  }, TIMEOUT_MS)

  test('and a page that stays restricted here is not said to be readable', async () => {
    const server = await setup({ adapters: migrationAdapters, fetcher: cloudSite().fetcher })
    const { services, admin } = server.wiki
    valueOf(await services.authz.createGroup(admin, { key: 'hr-team', name: 'HR team' }))
    const first = await cloudJob(server, { mapRestrictions: true }, false)
    const { groups } = await server.service.groups({ limit: 50, offset: 0 })
    valueOf(await server.service.mapGroup(groups.find(({ name }) => name === 'hr')!.id, 'hr-team', admin))
    await run(server, first, 'prepare')
    await run(server, first, 'apply')
    // A newer run that was not told to carry restrictions over leaves those pages out.
    const id = await cloudJob(server, {}, false)
    const items = valueOf(await server.service.items(id, {}, { limit: 50, offset: 0 }))
    const secret = items.find(({ title }) => title === 'Secret')!
    expect(secret.reason).toBe('restricted')
    expect(secret.issues.map(({ code }) => code)).not.toContain('restricted-since-import')
    expect(findingsOf(await checksOf(server, id)).join()).not.toContain('readable-by-more')
  }, TIMEOUT_MS)
})

describe('the report', () => {
  test('has the checks as JSON, CSV and HTML, in both languages', async () => {
    const server = await setup()
    const { id } = await imported(server, { 'a.md': 'See [gone](gone.md).', 'b.md': '=1+1' })

    const json = JSON.parse(await reportOf(server, id)) as { items: Array<Record<string, unknown>>; checks: MigrationChecks }
    expect(json.items.map(({ title, severity, checks }) => [title, severity, checks])).toEqual([
      ['a', 'blocker', ['broken-link']], ['b', null, []],
    ])
    expect(json.checks.verdict).toBe('blocked')
    expect(JSON.parse(await reportOf(server, id, 'json', 'en', { section: 'items' }))).not.toHaveProperty('checks')

    const csv = await reportOf(server, id, 'csv', 'en', { section: 'checks' })
    expect(csv).toContain('"verdict","blocked"')
    expect(csv).toContain('"expected","pages","","","2","2","2","matched","",""')
    expect(csv).toContain('"finding","broken-link","blocker","1"')

    const english = await reportOf(server, id, 'html', 'en', { section: 'all' })
    expect(english).toContain('<h2 id="checks">Checks before a cut-over</h2><p>Something stops the release.</p>')
    expect(english).toContain('Pages with links that lead nowhere. Open the page and put them right.')
    const japanese = await reportOf(server, id, 'html', 'ja', { section: 'checks' })
    expect(japanese).toContain('公開を止める問題があります。')
    expect(japanese).not.toContain('<h2>項目</h2>')
  }, TIMEOUT_MS)
})
