/**
 * Golden fixtures of Confluence sites, one file for Cloud and one for each
 * version of Data Center: what the site answers, and what the preview of an
 * import makes of it. The ones here are made from Atlassian's published formats
 * with invented content; none was captured from a real server. A recording of
 * `scripts/verify-confluence.ts` put into the same folder is replayed as well.
 *
 * `UPDATE_GOLDEN=1 bun test <this file>` writes the made ones anew.
 */
import { describe, expect, test } from 'bun:test'
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { createThrowawayWiki, replaySite, unwrap } from './preview.ts'
import { createRecorder, exchangesOf, fixtureText, type SiteFixture } from './recording.ts'
import { CLOUD, cloudSite, DATA_CENTER, dataCenterSite, EMAIL, type Requests } from './test-space.ts'

const TIMEOUT_MS = 60_000
const SITES = join(import.meta.dir, 'fixtures', 'sites')

const MADE_FROM = 'with invented content. Not captured from a real server.'

interface Made {
  readonly adapter: string
  readonly options: Record<string, string | boolean>
  readonly site: () => Requests
  readonly provenance: string
}

const dataCenter = (version: string, described: string): Made => ({
  adapter: 'confluence-datacenter',
  options: { baseUrl: DATA_CENTER, spaces: 'DOCS', history: true },
  site: () => dataCenterSite({ version }),
  provenance: `Data Center ${version}: built from ${described}, ${MADE_FROM}`,
})
const OPENAPI = "the OpenAPI description of Atlassian's Data Center REST API"
const REFERENCE = "Atlassian's REST reference of that version (no server information; the application links manifest)"

const MADE: Readonly<Record<string, Made>> = {
  'cloud-2026-12': {
    adapter: 'confluence-cloud',
    options: { baseUrl: CLOUD, spaces: 'DOCS', email: EMAIL, history: true },
    site: () => cloudSite(),
    provenance: `Cloud: built from the OpenAPI description of Atlassian's REST API v2 as of December 2026, ${MADE_FROM}`,
  },
  'datacenter-7.19': dataCenter('7.19.30', REFERENCE),
  'datacenter-8.5': dataCenter('8.5.31', REFERENCE),
  'datacenter-9.2': dataCenter('9.2.4', OPENAPI),
  'datacenter-10.2': dataCenter('10.2.1', OPENAPI),
}

/** Asks a made site everything that the check and the preview ask, and keeps the answers. */
const record = async ({ adapter, options, site, provenance }: Made): Promise<SiteFixture> => {
  const recorder = createRecorder(site().fetcher)
  const wiki = await createThrowawayWiki({ fetcher: recorder.fetcher, resolver: async () => ['93.184.216.34'], requestsPerSecond: 1_000 })
  try {
    const id = unwrap(await wiki.create({ adapter, options, secrets: { token: 'replay' }, target: { mapRestrictions: true } }))
    await wiki.check(id)
    await wiki.prepare(id)
  } finally {
    wiki.close()
  }
  const exchanges = await exchangesOf(recorder.answers(), [String(options.baseUrl)])
  const recorded = { adapter, options, exchanges }
  return { ...recorded, provenance, expected: (await replaySite(recorded)).preview }
}

if (process.env.UPDATE_GOLDEN) {
  mkdirSync(SITES, { recursive: true })
  for (const [name, made] of Object.entries(MADE)) writeFileSync(join(SITES, `${name}.json`), fixtureText(await record(made)))
}

const files = readdirSync(SITES).filter((file) => file.endsWith('.json')).sort()
const read = (file: string) => JSON.parse(readFileSync(join(SITES, file), 'utf8')) as SiteFixture

describe('golden fixtures of sites', () => {
  test('there is one for Cloud and several for Data Center, each saying where it comes from', () => {
    expect(files).toEqual(expect.arrayContaining(Object.keys(MADE).map((name) => `${name}.json`)))
    for (const file of files) expect(read(file).provenance).toMatch(/Not captured from a real server|Recorded from a real site/)
  })

  test.each(files)('%s gives the preview that is written beside it', async (file) => {
    const fixture = read(file)
    const { preview, missing } = await replaySite(fixture)
    expect(missing).toEqual([])
    expect(preview).toEqual(fixture.expected as typeof preview)
  }, TIMEOUT_MS)

  test('the versions differ only in what they say of themselves', () => {
    const expected = (name: string) => read(`${name}.json`).expected as Awaited<ReturnType<typeof replaySite>>['preview']
    const newest = expected('datacenter-10.2')
    for (const [name, warned] of [['datacenter-7.19', true], ['datacenter-8.5', true], ['datacenter-9.2', false]] as const) {
      const found = expected(name)
      expect(found.items).toEqual(newest.items)
      expect(found.source.version).toContain(name.slice('datacenter-'.length))
      expect(found.source.findings.includes('warning version-old')).toBe(warned)
      expect(found.source.findings.filter((finding) => finding.startsWith('blocker'))).toEqual([])
    }
  })
})
