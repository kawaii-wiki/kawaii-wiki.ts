/**
 * What an epic of Confluence migration asks of every way in: a dry run, staging,
 * a checkpoint, cancel, resume and rollback, a second run and a delta, figures
 * that can be reconciled, and a source that is only read. Each way runs all of
 * it over a space that takes several batches.
 */
import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import type { WebhookFetcher } from '../../services/webhooks.ts'
import type { MigrationRepository } from '../../repositories/migrations.ts'
import { sha256Hex } from '../files.ts'
import type { MigrationJobInput } from '../service.ts'
import type { MigrationTarget } from '../target.ts'
import { lastImport, PNG, run, valueOf, workOff, type ProcessOptions } from '../test-support.ts'
import { closeSetups, rows, setup, snapshotOf, type Setup } from './test-runs.ts'
import {
  CLOUD, cloudSite, DATA_CENTER, dataCenterSite, EMAIL, htmlExport, noteId, TOKEN, xmlExport, type Extra, type Requests,
} from './test-space.ts'

const TIMEOUT_MS = 120_000
/** Enough for three batches. */
const NOTES = 24
const RESTRICTED_GROUP = { mapRestrictions: true }

interface Mode {
  readonly input: Pick<MigrationJobInput, 'adapter' | 'options' | 'target'>
  /** A REST source that answers requests. */
  readonly site?: (extra: Extra) => Requests
  /** The file of an export. */
  readonly archive?: (extra: Extra) => Uint8Array
}

/** With everything switched on that reads more from the source. */
const MODES: Readonly<Record<string, Mode>> = {
  'Cloud REST API v2': {
    input: { adapter: 'confluence-cloud', options: { baseUrl: CLOUD, spaces: 'DOCS', email: EMAIL, history: true }, target: RESTRICTED_GROUP },
    site: (extra) => cloudSite(extra),
  },
  'Data Center REST': {
    input: { adapter: 'confluence-datacenter', options: { baseUrl: DATA_CENTER, spaces: 'DOCS', history: true }, target: RESTRICTED_GROUP },
    site: (extra) => dataCenterSite(extra),
  },
  'XML space archive': {
    input: { adapter: 'confluence-xml', options: { history: true }, target: RESTRICTED_GROUP },
    archive: (extra) => xmlExport({}, undefined, extra),
  },
  // Without `allPagesOpen` all of an HTML export is held back: it does not say who may read what.
  'Cloud HTML ZIP': {
    input: { adapter: 'confluence-html', options: { allPagesOpen: true } },
    archive: (extra) => htmlExport({}, extra),
  },
}

/** Every request that was not a plain read. */
let writes: string[] = []
/** Requests to anywhere, for the sources that are files. */
let asked: string[] = []
const realFetch = globalThis.fetch

beforeEach(() => {
  writes = []
  asked = []
  // Nothing may reach the network around the client of the platform.
  globalThis.fetch = (async (address: unknown) => {
    writes.push(`fetch ${String(address)}`)
    throw new Error('Tests of imports do not use the network')
  }) as unknown as typeof fetch
})

afterEach(() => {
  globalThis.fetch = realFetch
  closeSetups()
  expect(writes).toEqual([])
})

const readOnly = (fetcher: () => WebhookFetcher): WebhookFetcher => async (address, init) => {
  const method = init.method ?? 'GET'
  asked.push(address)
  if (method !== 'GET' || (init.body !== undefined && init.body !== null)) {
    writes.push(`${method} ${address}`)
    throw new Error('A source of an import is only read')
  }
  return await fetcher()(address, init)
}

const world = async (mode: Mode, wrap?: ProcessOptions['wrap'], extra: Extra = { notes: NOTES }) => {
  let now = extra
  let site = mode.site?.(now)
  const server = await setup({ fetcher: readOnly(() => site?.fetcher ?? (async () => new Response('', { status: 404 }))), wrap })
  const create = async (continues?: string): Promise<string> => {
    const { id } = valueOf(await server.service.create(
      { ...mode.input, continues, ...(mode.site ? { secrets: { token: TOKEN } } : {}) }, server.wiki.admin,
    ))
    if (mode.archive) valueOf(await server.service.upload(id, 0, mode.archive(now)))
    return id
  }
  return {
    server,
    create,
    /** What the source has from now on. */
    change: (next: Extra): void => {
      now = next
      site = mode.site?.(now)
    },
    seen: () => site?.seen ?? [],
    /** A whole import that nothing interrupts. */
    importAll: async (continues?: string) => {
      const id = await create(continues)
      await run(server, id, 'check')
      await run(server, id, 'prepare')
      return await run(server, id, 'apply')
    },
  }
}

/** Rows of every table that is not the job's own: what a step that only reads must leave as it is. */
// `external_*` is what the import knows of the people and groups of the source, for an administrator to
// connect before anything is written; the wiki itself does not use it until then.
const wikiOf = (server: Setup): Record<string, number> => Object.fromEntries(
  rows<{ name: string }>(server, `
    SELECT name FROM sqlite_master WHERE type = 'table'
    AND name NOT LIKE 'migration%' AND name NOT LIKE 'sqlite%' AND name NOT LIKE 'external_%' ORDER BY name`)
    .map(({ name }) => [name, rows<{ n: number }>(server, `SELECT count(*) AS n FROM "${name}"`)[0]!.n]),
)

const reportOf = async (server: Setup, id: string, format: 'json' | 'html'): Promise<string> => {
  let text = ''
  for await (const part of valueOf(await server.service.report(id, format, 'en', { hashFiles: true })).parts) text += part
  return text
}

const checkpointOf = (server: Setup, id: string): string | null =>
  rows<{ checkpoint: string | null }>(server, `SELECT checkpoint FROM migration_jobs WHERE id = '${id}'`)[0]!.checkpoint

/** Cancels a job from inside its own work, at a place that the test names. */
const interrupter = () => {
  let server: Setup | undefined
  let job = ''
  let onRead = false
  let afterWrites = 0
  /** Positions that were recorded while the source was read. */
  const recorded: number[] = []
  const cancel = async (): Promise<void> => { valueOf(await server!.service.cancel(job, server!.wiki.admin)) }
  const wrap: NonNullable<ProcessOptions['wrap']> = (part, name) => {
    if (name === 'jobs') {
      const jobs = part as unknown as MigrationRepository
      const addItems: MigrationRepository['addItems'] = async (jobId, claimId, items, changes) => {
        recorded.push(...items.map(({ position }) => position))
        const added = await jobs.addItems(jobId, claimId, items, changes)
        const checkpoint = JSON.parse(changes?.checkpoint ?? 'null') as { step?: string; cursor?: string | null } | null
        if (onRead && checkpoint?.step === 'read' && checkpoint.cursor) {
          onRead = false
          await cancel()
        }
        return added
      }
      return { ...part, addItems }
    }
    if (name === 'target') {
      const target = part as unknown as MigrationTarget
      const createPage: MigrationTarget['createPage'] = async (...args) => {
        const created = await target.createPage(...args)
        // The page is in the wiki and the job has not noted it yet: the worst place to stop.
        if (afterWrites > 0 && (afterWrites -= 1) === 0) await cancel()
        return created
      }
      return { ...part, createPage }
    }
    return part
  }
  return {
    wrap,
    recorded,
    arm: (from: Setup, id: string) => { server = from; job = id },
    atNextCheckpoint: () => { onRead = true },
    afterPages: (count: number) => { afterWrites = count },
  }
}

describe.each(Object.keys(MODES))('%s', (name) => {
  const mode = MODES[name]!

  test('dry run, staging, checkpoint, cancel, resume and rollback', async () => {
    const reference = await world(mode)
    const whole = await reference.importAll()
    const expected = await snapshotOf(reference.server, whole.id)
    const stagedRequests = (seen: Requests['seen']) => seen.filter(({ url }) => /\/propert(y|ies)\b/.test(url)).length

    const stop = interrupter()
    const { server, create, seen } = await world(mode, stop.wrap)
    const id = await create()
    stop.arm(server, id)
    const empty = wikiOf(server)

    // Dry run: the check reads the source and writes nothing.
    const checked = await run(server, id, 'check')
    expect(checked).toMatchObject({ phase: 'preflight', status: 'waiting' })
    expect(checked.inventory!.pages).toBeGreaterThan(NOTES)
    expect(wikiOf(server)).toEqual(empty)

    // A step that has not begun is cancelled at once.
    valueOf(await server.service.prepare(id, server.wiki.admin))
    expect(valueOf(await server.service.cancel(id, server.wiki.admin)).status).toBe('cancelled')

    // Cancelled after the first batch: the checkpoint says where the reading got to.
    stop.atNextCheckpoint()
    expect(await run(server, id, 'resume')).toMatchObject({ phase: 'stage', status: 'cancelled' })
    const checkpoint = JSON.parse(checkpointOf(server, id)!) as { step: string; cursor: string | null; position: number }
    expect(checkpoint).toMatchObject({ step: 'read', cursor: expect.any(String) })
    expect(checkpoint.position).toBeGreaterThan(0)
    expect(wikiOf(server)).toEqual(empty)

    // Resume goes on from there: nothing before it is recorded again.
    stop.recorded.length = 0
    expect(await run(server, id, 'resume')).toMatchObject({ phase: 'stage', status: 'waiting' })
    expect(stop.recorded.length).toBeGreaterThan(0)
    expect(Math.min(...stop.recorded)).toBeGreaterThanOrEqual(checkpoint.position)
    // Staging: all of it is planned, and still nothing is written.
    expect(valueOf(await server.service.items(id, {}, { limit: 200, offset: 0 })).length).toBeGreaterThan(NOTES)
    expect(wikiOf(server)).toEqual(empty)
    if (mode.site) {
      expect(stagedRequests(seen())).toBe(stagedRequests(reference.seen()))
    }

    // Cancelled while it writes, then resumed: the same wiki as without the interruptions.
    stop.afterPages(7)
    expect(await run(server, id, 'apply')).toMatchObject({ phase: 'apply', status: 'cancelled' })
    const half = wikiOf(server).pages!
    expect(half).toBeGreaterThanOrEqual(7)
    expect(half).toBeLessThan(expected.pages.length)
    expect(await run(server, id, 'resume')).toMatchObject({ phase: 'apply', status: 'done' })
    expect(await snapshotOf(server, id)).toEqual(expected)

    // Counts, hashes, links and files can be reconciled, and nothing that came in part only goes unsaid.
    const json = JSON.parse(await reportOf(server, id, 'json')) as {
      items: Array<{ kind: string; title: string; result: string; fidelity: string; sha256?: string; sourceHash: string | null }>
      checks: { findings: Array<{ code: string }> }
    }
    expect(json.items.filter(({ kind }) => kind === 'asset').map(({ sha256 }) => sha256)).toEqual([sha256Hex(PNG)])
    expect(json.items.filter(({ kind, result }) => kind === 'page' && result === 'created').every(({ sourceHash }) => sourceHash)).toBe(true)
    expect(json.checks.findings.map(({ code }) => code).filter((code) => ['file-missing', 'readable-by-more', 'link-dead'].includes(code))).toEqual([])
    expect(expected.checks.expectations.filter((line) => /^(files|bytes) /.test(line)).every((line) => line.endsWith(' matched'))).toBe(true)
    const html = await reportOf(server, id, 'html')
    const inPartOnly = json.items.filter(({ fidelity, result }) => fidelity !== 'exact' || result === 'leftOut')
    for (const { title } of inPartOnly) expect(html).toContain(title)

    // Rollback takes back every page, file, comment and origin.
    expect(await run(server, id, 'rollBack')).toMatchObject({ phase: 'rollback', status: 'done', outcome: 'complete' })
    await workOff(server)
    const left = wikiOf(server)
    expect(left).toMatchObject({ pages: 0, page_comments: 0, content_origins: 0 })
    expect(rows(server, 'SELECT count(*) AS n FROM assets WHERE deleted_at IS NULL')).toEqual([{ n: 0 }])
    if (!mode.site) expect(asked).toEqual([])
    else expect(asked.length).toBeGreaterThan(0)
  }, TIMEOUT_MS)

  test('a second run writes nothing, and a delta only what changed in the source', async () => {
    const { server, importAll, change } = await world(mode)
    await importAll()
    const pages = () => rows<{ path: string; content: string; versions: number }>(server, `
      SELECT path, content, (SELECT count(*) FROM page_revisions r WHERE r.page_id = pages.id) AS versions FROM pages ORDER BY path`)
    const first = pages()
    const before = wikiOf(server)
    // A connection is known by its address; a file says which import it is newer than.
    const continued = async () => (mode.archive ? await lastImport(server) : undefined)

    const again = await importAll(await continued())
    expect(again.summary).toMatchObject({ pages: { created: 0, updated: 0, failed: 0 }, assets: { created: 0, updated: 0 } })
    expect(pages()).toEqual(first)
    expect({ ...wikiOf(server), audit_events: 0 }).toEqual({ ...before, audit_events: 0 })

    change({ notes: NOTES + 1, edited: { [noteId(0)]: '<p>Changed in Confluence.</p>' } })
    const delta = await importAll(await continued())
    expect(delta.summary).toMatchObject({ pages: { created: 1, failed: 0 }, assets: { created: 0, updated: 0 } })
    // The only new text is that of the page that was edited and of the one that is new. A new page may move
    // those beside it that have no position of their own, which counts as updated.
    const after = pages()
    const changed = after.filter((page) => !first.some((old) => old.path === page.path && old.content === page.content))
    expect(changed.map(({ path }) => path.split('/').at(-1)).sort()).toEqual(['note-0', 'note-24'])
    expect(after.find(({ path }) => path === 'docs/note-0')!.content).toBe('Changed in Confluence.')
  }, TIMEOUT_MS)
})
