/**
 * The compatibility corpus: what a whole import of the same invented space
 * leaves in the wiki, from each way of getting it out of Confluence. The files
 * in `fixtures/golden/` are the expected result, including how many requests a
 * REST source is asked. `UPDATE_GOLDEN=1 bun test <this file>` writes them
 * anew, and the diff is what has to be looked at.
 *
 * All of it is made up (`test-space.ts`); nothing is recorded from a real site.
 */
import { afterEach, describe, expect, test } from 'bun:test'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createDb, type DB } from '../../db/client.ts'
import { createSqliteDatabaseAdapter } from '../../http/database-adapter.ts'
import type { WebhookFetcher } from '../../webhooks/delivery.ts'
import { migrationAdapters } from '../adapters/index.ts'
import type { MigrationChecks } from '../checks.ts'
import {
  createTestProcess, createTestWiki, run, valueOf, workOff, type TestProcess,
} from '../test-support.ts'
import {
  CLOUD, cloudSite, DATA_CENTER, dataCenterSite, EMAIL, htmlExport, TOKEN, xmlExport, type Requests,
} from './test-space.ts'

const TIMEOUT_MS = 120_000
const GOLDEN = join(import.meta.dir, 'fixtures', 'golden')
const open: Array<{ db: DB; dir: string }> = []

type Setup = TestProcess & { readonly db: DB }

const setup = async (fetcher?: WebhookFetcher): Promise<Setup> => {
  const dir = mkdtempSync(join(tmpdir(), 'migration-golden-'))
  const db = createDb(':memory:')
  open.push({ db, dir })
  const wiki = await createTestWiki(createSqliteDatabaseAdapter(db), dir)
  return { ...createTestProcess(wiki, { adapters: migrationAdapters, fetcher }), db }
}

afterEach(() => {
  for (const { db, dir } of open.splice(0)) {
    db.$client.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

interface Way {
  readonly adapter: string
  readonly options: Record<string, string | boolean>
  readonly site?: () => Requests
  readonly archive?: () => Uint8Array
}

const cloud: Way = { adapter: 'confluence-cloud', options: { baseUrl: CLOUD, spaces: 'DOCS', email: EMAIL, history: true }, site: () => cloudSite() }
const dataCenter = (site: Parameters<typeof dataCenterSite>[0] = {}): Way => ({
  adapter: 'confluence-datacenter', options: { baseUrl: DATA_CENTER, spaces: 'DOCS', history: true }, site: () => dataCenterSite(site),
})
const WAYS: Readonly<Record<string, Way>> = {
  cloud,
  datacenter: dataCenter(),
  'xml-export': { adapter: 'confluence-xml', options: { history: true }, archive: () => xmlExport() },
  // Without that, an HTML export says nothing about who may read what, and all of it is held back.
  'html-export': { adapter: 'confluence-html', options: { allPagesOpen: true }, archive: () => htmlExport() },
}

/** Ids that the wiki makes up, so that two runs compare. */
const stable = (text: string): string =>
  text.replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g, '<id>')

const rows = <Row>({ db }: Setup, sql: string): Row[] => db.$client.prepare(sql).all() as Row[]

/** Everything of a finished import that a person could see, without what differs from run to run. */
const snapshotOf = async (server: Setup, id: string) => {
  const job = valueOf(await server.service.get(id))
  const items = valueOf(await server.service.items(id, {}, { limit: 200, offset: 0 }))
  let report = ''
  for await (const part of valueOf(await server.service.report(id, 'json', 'en', { section: 'checks', hashFiles: true })).parts) report += part
  const { checks } = JSON.parse(report) as { checks: MigrationChecks }
  return {
    source: {
      version: job.inventory?.sourceVersion ?? null,
      pages: job.inventory?.pages,
      files: job.inventory?.assets,
      bytes: job.inventory?.bytes,
      findings: (job.inventory?.findings ?? []).map(({ severity, code }) => `${severity} ${code}`).sort(),
    },
    items: Object.fromEntries(items.map(({ externalId, result, reason, issues }) =>
      [externalId, [result, reason, ...issues.map(({ code }) => code)].filter(Boolean).join(' ')]).sort()),
    pages: rows<{ path: string; title: string; content: string; versions: number; comments: number }>(server, `
      SELECT path, title, content,
        (SELECT count(*) FROM page_revisions r WHERE r.page_id = pages.id) AS versions,
        (SELECT count(*) FROM page_comments c WHERE c.page_id = pages.id) AS comments
      FROM pages ORDER BY path`).map((page) => ({ ...page, content: stable(page.content) })),
    files: rows<{ folder: string; filename: string; size: number }>(server, 'SELECT folder, filename, size FROM assets ORDER BY folder, filename')
      .map(({ folder, filename, size }) => `${folder}/${filename} ${size}`),
    checks: {
      verdict: checks.verdict,
      expectations: checks.expectations.map(({ of, expected, read, present, status }) => `${of} ${expected} ${read} ${present} ${status}`),
      findings: checks.findings.map(({ severity, code, count }) => `${severity} ${code} ${count}`),
    },
  }
}

const start = async (server: Setup, { adapter, options, archive }: Way): Promise<string> => {
  const { id } = valueOf(await server.service.create({ adapter, options, ...(archive ? {} : { secrets: { token: TOKEN } }) }, server.wiki.admin))
  if (archive) valueOf(await server.service.upload(id, 0, archive()))
  return id
}

const imported = async (way: Way, fetcher?: WebhookFetcher) => {
  const site = way.site?.()
  const server = await setup(fetcher ?? site?.fetcher)
  const id = await start(server, way)
  await run(server, id, 'check')
  await run(server, id, 'prepare')
  await run(server, id, 'apply')
  return { ...await snapshotOf(server, id), ...(site ? { requests: site.seen.length } : {}) }
}

const golden = (name: string, found: unknown): unknown => {
  const file = join(GOLDEN, `${name}.json`)
  if (process.env.UPDATE_GOLDEN) {
    mkdirSync(GOLDEN, { recursive: true })
    writeFileSync(file, `${JSON.stringify(found, null, 2)}\n`)
  }
  return JSON.parse(readFileSync(file, 'utf8'))
}

describe('golden corpus of whole imports', () => {
  test.each(Object.keys(WAYS))('%s', async (name) => {
    const found = await imported(WAYS[name]!)
    expect(found).toEqual(golden(name, found) as typeof found)
  }, TIMEOUT_MS)

  // What differs between these in the simulation is the version that the site names, and how old ones list content.
  test.each([
    ['7.19.0', false, ['warning version-old']],
    ['8.5.4', true, ['warning version-old']],
    ['10.2.1', true, []],
  ] as const)('Data Center %s gives the same pages and files, and says what it cannot vouch for', async (version, scan, warnings) => {
    const found = await imported(dataCenter({ version, scan }))
    const expected = JSON.parse(readFileSync(join(GOLDEN, 'datacenter.json'), 'utf8')) as typeof found
    expect(found.pages).toEqual(expected.pages)
    expect(found.files).toEqual(expected.files)
    expect(found.items).toEqual(expected.items)
    expect(found.source.version).toContain(version)
    expect(found.source.findings.filter((finding) => finding.includes('version'))).toEqual([...warnings])
  }, TIMEOUT_MS)
})

/** A site that turns every `every`th request away once, as a rate limit does. */
const limited = (site: Requests, every: number, retryAfter: () => string): { fetcher: WebhookFetcher; turnedAway: () => number } => {
  let asked = 0
  let turnedAway = 0
  return {
    turnedAway: () => turnedAway,
    fetcher: async (address, init) => {
      asked += 1
      if (asked % every === 0) {
        turnedAway += 1
        return new Response('', { status: 429, headers: { 'retry-after': retryAfter() } })
      }
      return await site.fetcher(address, init)
    },
  }
}

describe('when the source limits how fast it may be asked', () => {
  const expected = () => JSON.parse(readFileSync(join(GOLDEN, 'cloud.json'), 'utf8')) as Awaited<ReturnType<typeof imported>>

  test('the import is the same, and no request is asked more often than it was turned away', async () => {
    const site = cloudSite()
    const limit = limited(site, 5, () => '0')
    const found = await imported({ ...cloud, site: undefined }, limit.fetcher)
    expect(limit.turnedAway()).toBeGreaterThan(10)
    expect(site.seen).toHaveLength(expected().requests!)
    const { requests: _requests, ...rest } = expected()
    expect(found).toEqual(rest)
  }, TIMEOUT_MS)

  test('the job waits as long as it is told, and then goes on without writing anything twice', async () => {
    const site = cloudSite()
    let isLimited = false
    const server = await setup(async (address, init) => (isLimited
      ? new Response('', { status: 429, headers: { 'retry-after': '3600' } })
      : await site.fetcher(address, init)))
    const id = await start(server, cloud)
    await run(server, id, 'check')
    // The limit starts in the middle of the reading.
    const checked = site.seen.length
    const { fetcher } = site
    Object.assign(site, {
      fetcher: async (...request: Parameters<WebhookFetcher>) => {
        isLimited = site.seen.length >= checked + 40
        return await fetcher(...request)
      },
    })
    const before = Date.now()
    const waiting = await run(server, id, 'prepare')
    expect(waiting).toMatchObject({ phase: 'stage', status: 'active', reason: 'source-busy' })
    expect(waiting.retryAt!).toBeGreaterThanOrEqual(before + 3_600_000)

    isLimited = false
    Object.assign(site, { fetcher })
    server.db.$client.prepare('UPDATE migration_jobs SET next_attempt_at = 0').run()
    await workOff(server)
    expect(valueOf(await server.service.get(id))).toMatchObject({ phase: 'stage', status: 'waiting' })
    await run(server, id, 'apply')
    const found = await snapshotOf(server, id)
    expect(found.pages).toEqual(expected().pages)
    expect(found.files).toEqual(expected().files)
    expect(found.items).toEqual(expected().items)
  }, TIMEOUT_MS)
})

/** A space of Cloud with `count` pages, each with a line of text and nothing else. */
const largeCloudSite = (count: number): Requests => {
  const ids = Array.from({ length: count }, (_, index) => String(1_000 + index))
  const empty = { results: [], _links: {} }
  const answers = Object.fromEntries(ids.flatMap((id) => [
    [`/api/v2/pages/${id}/restriction-state`, () => ({ state: 'OPEN' })],
    ...['labels', 'properties', 'footer-comments', 'inline-comments', 'attachments'].map((part) => [`/api/v2/pages/${id}/${part}`, () => empty]),
  ]))
  const listed = (url: URL) => {
    const at = Number(url.searchParams.get('cursor') ?? 0)
    const size = Number(url.searchParams.get('limit'))
    const format = url.searchParams.get('body-format')
    return {
      results: ids.slice(at, at + size).map((id) => ({
        id, status: 'current', title: `Note ${id}`, spaceId: '1', position: Number(id), authorId: 'user-1', createdAt: '2026-12-01T09:00:00.000Z',
        version: { number: 1, createdAt: '2026-12-01T09:00:00.000Z' }, _links: { webui: `/spaces/DOCS/pages/${id}` },
        ...(format ? { body: { [format]: { representation: format, value: `<p>Line ${id}.</p>` } } } : {}),
      })),
      _links: at + size < ids.length ? { next: `${url.pathname}?cursor=${at + size}&limit=${size}${format ? `&body-format=${format}` : ''}` } : {},
    }
  }
  return cloudSite({ answers: { ...answers, '/api/v2/spaces/1/pages': listed } })
}

describe('budgets', () => {
  test('a space of 500 pages is read with a few requests for each page, and no more for writing it', async () => {
    const count = 500
    const site = largeCloudSite(count)
    const server = await setup(site.fetcher)
    const id = await start(server, { ...cloud, options: { ...cloud.options, history: false } })
    const began = performance.now()
    await run(server, id, 'check')
    const afterCheck = site.seen.length
    // The check asks for the restriction and the files of each page, to count them.
    expect(afterCheck).toBeLessThanOrEqual(2 * count + 30)
    await run(server, id, 'prepare')
    // Six for a page: its restriction, labels, properties, two lists of comments and its files. Bodies come ten pages at a time.
    expect(site.seen.length - afterCheck).toBeLessThanOrEqual(6 * count + count / 10 + 40)
    const read = site.seen.length
    const done = await run(server, id, 'apply')
    expect(site.seen.length).toBe(read)
    expect(done.summary).toMatchObject({ pages: { failed: 0 } })
    expect(done.summary!.pages.created).toBeGreaterThanOrEqual(count)
    // Far more than it takes: this catches work that grows with the square of the size.
    expect(performance.now() - began).toBeLessThan(90_000)
  }, TIMEOUT_MS)
})
