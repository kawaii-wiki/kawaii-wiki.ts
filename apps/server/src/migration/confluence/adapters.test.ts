/** The four Confluence adapters: the contract of the platform, the same result from the same space, and what each refuses. */
import { describe, expect, test } from 'bun:test'
import { checkMigrationAdapter, type AdapterCase, type AdapterReading } from '../adapter-contract.ts'
import type { MigrationItem, SourcePage } from '../adapter.ts'
import { confluenceCloudAdapter } from '../adapters/confluence-cloud.ts'
import { confluenceDataCenterAdapter } from '../adapters/confluence-datacenter.ts'
import { confluenceHtmlAdapter } from '../adapters/confluence-html.ts'
import { confluenceXmlAdapter } from '../adapters/confluence-xml.ts'
import { migrationAdapters } from '../adapters/index.ts'
import { openArchive } from '../archive.ts'
import { replaceReferences } from '../references.ts'
import { runScript } from '../source.ts'
import { createSourceHttp } from '../source-http.ts'
import { PNG, zipOf } from '../test-support.ts'
import {
  CLOUD, cloudSite, DATA_CENTER, dataCenterSite, EMAIL, entitiesXml, htmlExport, TOKEN, xmlExport,
  type CloudSpace, type DataCenterSite, type Requests,
} from './test-space.ts'
import { readObjects } from './xml-objects.ts'

const cloud = (site: CloudSpace = {}, options: Record<string, string> = {}): AdapterCase & { requests: Requests } => {
  const requests = cloudSite(site)
  return {
    requests,
    adapter: confluenceCloudAdapter,
    fetcher: requests.fetcher,
    options: { baseUrl: CLOUD, spaces: 'DOCS', email: EMAIL, ...options },
    secrets: { token: TOKEN },
  }
}

const dataCenter = (site: DataCenterSite = {}, options: Record<string, string | boolean> = {}): AdapterCase & { requests: Requests } => {
  const requests = dataCenterSite(site)
  return {
    requests,
    adapter: confluenceDataCenterAdapter,
    fetcher: requests.fetcher,
    options: { baseUrl: DATA_CENTER, spaces: 'DOCS', ...options },
    secrets: { token: TOKEN },
  }
}

const xml = (archive = xmlExport()): AdapterCase => ({ adapter: confluenceXmlAdapter, archive })
const html = (archive = htmlExport()): AdapterCase => ({ adapter: confluenceHtmlAdapter, archive })

const readable = (content: string): string => replaceReferences(content, ({ kind, externalId }) => `ref:${kind}:${externalId}`)

const pages = ({ items }: AdapterReading): Record<string, SourcePage> =>
  Object.fromEntries(items.flatMap((item) => (item.kind === 'page' ? [[item.externalId, item]] : [])))

const item = ({ items }: AdapterReading, externalId: string): MigrationItem => items.find((one) => one.externalId === externalId)!

/** What the preflight alone says: a job with a blocker is never read. */
const findingCodes = async ({ adapter, options = {}, archive, fetcher, secrets = {} }: AdapterCase): Promise<Array<[string, string]>> => {
  const parsed = adapter.parseOptions(options)
  if (!parsed.ok) throw new Error(parsed.error.message)
  const signal = new AbortController().signal
  const base = { options: parsed.value, limits: { items: 10_000, pageBytes: 1024 * 1024, assetBytes: 1024 * 1024 }, signal, isolated: runScript(signal) }
  const context = adapter.input === 'archive'
    ? { ...base, archive: await openArchive(memory(archive!), { files: 1_000, expandedBytes: 2 ** 30, expansionRatio: 1_000 }) }
    : { ...base, secrets, http: createSourceHttp({ requestsPerSecond: 1_000, allowPrivate: false, signal, fetcher, resolver: async () => ['93.184.216.34'], sleep: async () => {} }) }
  const { findings } = await adapter.preflight(context as never)
  return findings.map(({ severity, code }) => [code, severity])
}

const memory = (bytes: Uint8Array) => ({
  size: bytes.byteLength, read: async (offset: number, length: number) => bytes.subarray(offset, offset + length),
})

describe('the same space, four ways', () => {
  const ways: ReadonlyArray<readonly [string, () => AdapterCase]> = [
    ['an XML export', () => xml()], ['an HTML export', () => html()], ['the API of Cloud', () => cloud()], ['the API of Data Center', () => dataCenter()],
  ]

  for (const [name, source] of ways) {
    test(`${name} keeps the contract and gives the common shape`, async () => {
      const reading = await checkMigrationAdapter(source())
      const found = pages(reading)
      expect(Object.keys(found).sort()).toEqual(expect.arrayContaining(['page:100', 'page:101', 'page:102', 'page:103']))
      expect([found['page:100']!.path, found['page:101']!.path, found['page:103']!.path]).toEqual(['DOCS', 'DOCS/Guide', 'DOCS/Secret/Inside'])
      expect(readable(found['page:100']!.content)).toBe('Welcome. See [Guide](ref:page:page:101).')
      expect(readable(found['page:101']!.content)).toBe('Back [Home](ref:page:page:100), ask @Aoi.\n\n![diagram.png](ref:asset:attachment:101/diagram.png)')
      // A restriction holds back the page and what is below it. An HTML export does not say who may read what,
      // so all of it is held back.
      const open = name === 'an HTML export' ? true : undefined
      expect([found['page:101']!.restricted, found['page:102']!.restricted, found['page:103']!.restricted]).toEqual([open, true, true])
      expect(found['page:101']!.metadata).toMatchObject({ confluenceId: '101', spaceKey: 'DOCS', parentId: '100', mentions: 'user-1' })
      // Pages keep their place by the page above them.
      expect([found['page:101']!.parent, found['page:103']!.parent]).toEqual([
        { externalId: 'page:100', rest: 'Guide' }, { externalId: 'page:102', rest: 'Inside' },
      ])
      // Who wrote it is what the source says, never an account of this wiki.
      expect(found['page:101']!.provenance!.author).toMatchObject({ name: 'Aoi' })
      const file = item(reading, 'attachment:101/diagram.png')
      expect(file).toMatchObject({ kind: 'asset', filename: 'diagram.png', folder: 'confluence/docs', mime: 'image/png' })
      expect(reading.files.get('attachment:101/diagram.png')).toEqual(Uint8Array.from(PNG))
      expect(reading.inventory.findings.filter(({ severity }) => severity === 'blocker')).toEqual([])
      expect(reading.inventory.findings).toContainEqual(expect.objectContaining({ code: 'space-permissions' }))
    })
  }

  test('blog posts, folders, labels and whiteboards, where the source has them', async () => {
    const reading = await checkMigrationAdapter(cloud())
    expect(pages(reading)['page:104']!.path).toBe('DOCS/blog/2026/12/01/Launch')
    expect(pages(reading)['page:107']!.path).toBe('DOCS/Folder/Boxed')
    expect(pages(reading)['page:101']!.labels).toEqual(['how-to'])
    expect(pages(reading)['page:101']!.metadata).toMatchObject({ version: 3, inlineComments: 2, footerComments: 1, 'property.editor': 'v2', author: 'Aoi' })
    // What has no place in this wiki becomes a page that says what it was and where the original is.
    expect(pages(reading)['whiteboard:105']).toMatchObject({
      path: 'DOCS/Board', issues: [expect.objectContaining({ code: 'confluence-whiteboard', severity: 'unsupported' })],
    })
    expect(pages(reading)['whiteboard:105']!.content).toContain('This was a whiteboard in Confluence.')
    expect(pages(reading)['whiteboard:105']!.content).toContain('- Confluence ID: 105')
    expect(reading.inventory).toMatchObject({ pages: 7, assets: 1, unsupported: 0, sourceId: `confluence:${CLOUD}/wiki` })
    expect(reading.inventory.findings).toContainEqual(expect.objectContaining({ code: 'stand-in-pages', count: 1 }))

    const exported = await checkMigrationAdapter(xml())
    expect(pages(exported)['page:104']!.path).toBe('DOCS/blog/2026/12/01/Launch')
    expect(pages(exported)['page:107']!.path).toBe('DOCS/Folder/Boxed')
    expect(pages(exported)['page:101']!.labels).toEqual(['how-to'])
    expect(pages(exported)['page:101']!.metadata).toMatchObject({ version: 3, inlineComments: 2, footerComments: 1 })
    expect(exported.inventory.findings.map(({ code }) => code)).toEqual(expect.arrayContaining(['drafts-skipped', 'history-skipped', 'space-readers']))
  })

  test('each mode says what it cannot bring', () => {
    const support = (adapter: string, feature: string) =>
      migrationAdapters.find(({ id: found }) => found === adapter)!.capabilities.find((capability) => capability.feature === feature)!.support
    expect(support('confluence-html', 'restrictions')).toBe('none')
    expect(support('confluence-html', 'comment-count')).toBe('partial')
    expect(support('confluence-html', 'labels')).toBe('none')
    expect(support('confluence-xml', 'restrictions')).toBe('full')
    expect([support('confluence-html', 'comments'), support('confluence-html', 'history')]).toEqual(['none', 'none'])
    for (const adapter of ['confluence-xml', 'confluence-cloud', 'confluence-datacenter']) {
      expect([support(adapter, 'comments'), support(adapter, 'history'), support(adapter, 'whiteboards')]).toEqual(['full', 'partial', 'none'])
    }
  })
})

describe('the REST sources', () => {
  test('only GET requests go out, and the credential stays on the configured site', async () => {
    const source = cloud()
    await checkMigrationAdapter(source)
    expect(new Set(source.requests.seen.map(({ method }) => method))).toEqual(new Set(['GET']))
    for (const { url, authorization } of source.requests.seen) {
      if (new URL(url).hostname === 'media.example.net') expect(authorization).toBe('')
      else {
        expect(new URL(url).origin).toBe(CLOUD)
        expect(authorization).toBe(`Basic ${Buffer.from(`${EMAIL}:${TOKEN}`).toString('base64')}`)
      }
    }
    expect(source.requests.seen.some(({ url }) => new URL(url).hostname === 'media.example.net')).toBe(true)
  })

  test('OAuth and personal access tokens are sent as bearer tokens', async () => {
    const source = cloud({}, { auth: 'bearer', cloudId: '11111111-2222-3333-4444-555555555555' })
    await checkMigrationAdapter(source)
    const api = source.requests.seen.filter(({ url }) => new URL(url).hostname !== 'media.example.net')
    expect(api.every(({ url, authorization }) => url.startsWith('https://api.atlassian.com/ex/confluence/11111111-') && authorization === `Bearer ${TOKEN}`)).toBe(true)
    const server = dataCenter()
    await checkMigrationAdapter(server)
    expect(server.requests.seen.every(({ authorization }) => authorization === `Bearer ${TOKEN}`)).toBe(true)
    const basic = dataCenter({}, { auth: 'basic', username: 'admin' })
    await checkMigrationAdapter(basic)
    expect(basic.requests.seen[0]!.authorization).toBe(`Basic ${Buffer.from(`admin:${TOKEN}`).toString('base64')}`)
  })

  test('batches say which page of the list they came from, so that a read can go on there', async () => {
    const site = cloud()
    await checkMigrationAdapter(site)
    expect(site.requests.seen.some(({ url }) => url.includes('/spaces/1/pages') && url.includes('body-format') && url.includes('cursor=2'))).toBe(true)
    const source = dataCenter()
    await checkMigrationAdapter(source)
    const scans = source.requests.seen.filter(({ url }) => url.includes('/content/scan') && url.includes('body.storage'))
    expect(scans.some(({ url }) => new URL(url).searchParams.get('cursor') === '2')).toBe(true)
  })

  test('Data Center without a list by cursor is read by position', async () => {
    const reading = await checkMigrationAdapter(dataCenter({ version: '8.5.1', scan: false }))
    expect(Object.keys(pages(reading))).toHaveLength(6)
    expect(reading.inventory.findings).toContainEqual(expect.objectContaining({ code: 'version-old', severity: 'warning' }))
  })

  test('a version that is not known stops the job unless it is allowed', async () => {
    await expect(checkMigrationAdapter(dataCenter({ version: '12.0.0' }))).rejects.toMatchObject({ code: 'version-unsupported' })
    for (const version of ['12.0.0', '6.15.1', null, 'next']) {
      expect(await findingCodes(dataCenter({ version }))).toContainEqual(['version-unsupported', 'blocker'])
      expect(await findingCodes(dataCenter({ version }, { allowUntested: true }))).toContainEqual(['version-untested', 'warning'])
    }
    expect(await findingCodes(dataCenter({ version: '10.2.0' }))).not.toContainEqual(expect.arrayContaining(['version-old']))
  })

  test('an answer of another shape, a refusal or an announced removal is not passed over', async () => {
    await expect(checkMigrationAdapter(cloud({ answers: { '/api/v2/spaces': () => ({ values: [] }) } }))).rejects.toMatchObject({ code: 'api-unknown' })
    await expect(checkMigrationAdapter(cloud({ answers: { '/api/v2/spaces/1/pages': () => ({ results: [], _links: { next: '/wiki/api/v2/pages?start=2' } }) } })))
      .rejects.toMatchObject({ code: 'api-unknown' })
    for (const [status, code] of [[401, 'source-unauthorized'], [403, 'source-forbidden'], [410, 'api-removed']] as const) {
      const refused = checkMigrationAdapter(cloud({ answers: { '/api/v2/spaces': () => new Response('no', { status }) } }))
      const error = await refused.catch((thrown: unknown) => thrown as Error)
      expect(error).toMatchObject({ code })
      expect((error as Error).message).not.toContain('example.atlassian.net')
      expect((error as Error).message).not.toContain(TOKEN)
    }
    const deprecated = cloud({ answers: { '/api/v2/spaces': () => Response.json(
      { results: [{ id: '1', key: 'DOCS', name: 'Documentation', homepageId: '100' }] }, { headers: { deprecation: '@1798588800' } },
    ) } })
    expect(await findingCodes(deprecated)).toContainEqual(['api-deprecated', 'warning'])
  })

  test('restrictions that cannot be read count as restrictions', async () => {
    const reading = await checkMigrationAdapter(cloud({ answers: { '/api/v2/pages/101/restriction-state': () => new Response('no', { status: 403 }) } }))
    expect(pages(reading)['page:101']!.restricted).toBe(true)
    expect(item(reading, 'attachment:101/diagram.png').restricted).toBe(true)
    expect(reading.inventory.findings).toContainEqual(expect.objectContaining({ code: 'restrictions-unknown', count: 1 }))
  })

  test('a restricted folder hides the pages below it, and so does one that cannot be asked', async () => {
    for (const answer of [() => ({ state: 'VIEW_RESTRICTED' }), () => new Response('no', { status: 403 }), () => new Response('gone', { status: 404 })]) {
      const source = cloud({ answers: { '/api/v2/folders/106/restriction-state': answer } })
      const reading = await checkMigrationAdapter(source)
      expect(pages(reading)['page:107']!.restricted).toBe(true)
      expect(pages(reading)['page:101']!.restricted).toBeUndefined()
    }
    const open = cloud()
    expect(pages(await checkMigrationAdapter(open))['page:107']!.restricted).toBeUndefined()
    expect(open.requests.seen.some(({ url }) => url.endsWith('/api/v2/whiteboards/105/restriction-state'))).toBe(true)
  })

  test('an ancestor that the lists do not give hides the page', async () => {
    // Data Center names every ancestor; one that no list holds cannot be asked who may see it.
    const written = (ancestors: ReadonlyArray<{ id: string }>) => ({
      id: '101', type: 'page', title: 'Guide', ancestors, body: { storage: { value: '<p>x</p>' } },
      restrictions: { read: { restrictions: { user: { results: [] }, group: { results: [] } } } },
    })
    for (const ancestors of [[{ id: '999' }], [{ id: '999' }, { id: '100' }]]) {
      const home = { ...written([]), id: '100', title: 'Home' }
      const reading = await checkMigrationAdapter(dataCenter({ answers: {
        '/rest/api/content/scan': () => ({ results: [home, written(ancestors)], _links: {} }),
      } }))
      expect([pages(reading)['page:100']!.restricted, pages(reading)['page:101']!.restricted]).toEqual([undefined, true])
    }
    // Nor can a page be read of which the server does not say what is above it.
    const { ancestors: _ancestors, ...silent } = written([])
    const unsaid = await checkMigrationAdapter(dataCenter({ answers: { '/rest/api/content/scan': () => ({ results: [silent], _links: {} }) } }))
    expect(pages(unsaid)['page:101']!.restricted).toBe(true)
    expect(unsaid.inventory.findings).toContainEqual(expect.objectContaining({ code: 'restrictions-unknown', count: 1 }))
    // Also when the page says who may view it itself: what is above may let in fewer, so whom to name is not known.
    const named = (results: readonly object[]) => ({ restrictions: { user: { results }, group: { results: [] } } })
    const own = { ...silent, restrictions: { read: named([{ type: 'known', userKey: 'user-2', displayName: 'Ren' }]), update: named([]) } }
    const unplaced = await checkMigrationAdapter(dataCenter({ answers: { '/rest/api/content/scan': () => ({ results: [own], _links: {} }) } }))
    expect(pages(unplaced)['page:101']!.restricted).toBe(true)
    expect(pages(unplaced)['page:101']!.restrictions).toBeUndefined()
    expect(unplaced.inventory.findings).toContainEqual(expect.objectContaining({ code: 'restrictions-unknown', count: 1 }))

    const orphan = zipOf({
      'exportDescriptor.properties': 'source=server\ncreatedByVersionNumber=9.2.4\n',
      'entities.xml': entitiesXml().replace(/(<id name="id">101<\/id><property name="title">[\s\S]*?<property name="parent" class="Page" package="x"><id name="id">)100</, '$1999<'),
      'attachments/101/300/2': PNG,
    })
    const reading = await checkMigrationAdapter(xml(orphan))
    expect(pages(reading)['page:101']!.restricted).toBe(true)
    expect(item(reading, 'attachment:101/diagram.png').restricted).toBe(true)
  })

  test('a site that lists the same content again and again is not followed for ever', async () => {
    const source = cloud({ answers: { '/api/v2/pages/100/descendants': () => ({
      results: [{ id: '106', type: 'folder', title: 'Folder', parentId: '100', depth: 10 }], _links: {},
    }), '/api/v2/folders/106/descendants': () => ({
      results: [{ id: '106', type: 'folder', title: 'Folder', parentId: '100', depth: 10 }], _links: {},
    }) } })
    await checkMigrationAdapter(source)
    expect(source.requests.seen.filter(({ url }) => url.includes('/folders/106/descendants')).length).toBeLessThan(10)
  })

  test('a space that is not there blocks the job', async () => {
    expect(await findingCodes(cloud({}, { spaces: 'DOCS, NOPE' }))).toContainEqual(['space-missing', 'blocker'])
  })

  test('addresses and options that could leak a credential are refused', () => {
    for (const baseUrl of ['http://example.atlassian.net', 'https://user:pass@example.atlassian.net', 'https://example.atlassian.net?token=1', 'file:///etc']) {
      expect(confluenceCloudAdapter.parseOptions({ baseUrl, spaces: 'DOCS', email: EMAIL }).ok).toBe(false)
    }
    expect(confluenceCloudAdapter.parseOptions({ baseUrl: CLOUD, spaces: 'DOCS' }).ok).toBe(false)
    expect(confluenceCloudAdapter.parseOptions({ baseUrl: CLOUD, spaces: '', email: EMAIL }).ok).toBe(false)
    expect(confluenceCloudAdapter.parseOptions({ baseUrl: CLOUD, spaces: '../x', email: EMAIL }).ok).toBe(false)
    expect(confluenceCloudAdapter.parseOptions({ baseUrl: CLOUD, spaces: 'DOCS', auth: 'bearer', cloudId: '../../x' }).ok).toBe(false)
    expect(confluenceDataCenterAdapter.parseOptions({ baseUrl: DATA_CENTER, spaces: 'DOCS', auth: 'basic' }).ok).toBe(false)
  })

  test('a download address that would leave the site is not asked for', async () => {
    const source = dataCenter({ answers: { '/rest/api/content/101/child/attachment': () => ({
      results: [{ id: 'att1', title: 'x.png', _links: { download: '@evil.example.net/x.png' } }], _links: {},
    }) } })
    await expect(checkMigrationAdapter(source)).rejects.toMatchObject({ code: 'api-unknown' })
    expect(source.requests.seen.some(({ url }) => url.includes('evil'))).toBe(false)
  })
})

describe('the exports', () => {
  test('entities.xml is read piece by piece, whatever the pieces are', async () => {
    const source = Buffer.from(entitiesXml('<ac:structured-macro ac:name="code"><ac:plain-text-body><![CDATA[</object>]]></ac:plain-text-body></ac:structured-macro><p>é漢</p>'))
    const read = async (size: number, max?: number) => {
      let pulled = 0
      async function* chunks() {
        for (let at = 0; at < source.byteLength; at += size) {
          pulled = at + size
          yield source.subarray(at, at + size)
        }
      }
      const objects = []
      let pulledAtFirst = 0
      for await (const object of readObjects(chunks(), new AbortController().signal, max)) {
        pulledAtFirst ||= pulled
        objects.push(object)
      }
      return { objects, pulledAtFirst }
    }
    const whole = await read(source.byteLength)
    for (const size of [1, 7, 64]) {
      const pieces = await read(size)
      expect(pieces.objects).toEqual(whole.objects)
      // The first object is handed over long before the end of the file is read.
      expect(pieces.pulledAtFirst).toBeLessThan(source.byteLength / 2)
    }
    const body = whole.objects.find((object) => object.class === 'BodyContent' && object.id === '9101')!
    expect(body.values.get('body')).toContain('<![CDATA[</object>]] >')
    // An object that is too large keeps its name and nothing else, and the next ones are read.
    const limited = await read(16, 300)
    expect(limited.objects.map(({ id: found }) => found)).toEqual(whole.objects.map(({ id: found }) => found))
    expect(limited.objects.find((object) => object.id === '9101')).toMatchObject({ tooLarge: true })
  })

  test('a text in an XML export may hold the end of CDATA', async () => {
    const archive = zipOf({
      'exportDescriptor.properties': 'source=server\ncreatedByVersionNumber=9.2.4\n',
      'entities.xml': entitiesXml('<ac:structured-macro ac:name="code"><ac:plain-text-body><![CDATA[x = a[b[0]] ]]></ac:plain-text-body></ac:structured-macro><p>after</p>'),
      'attachments/101/300/2': PNG,
    })
    const reading = await checkMigrationAdapter(xml(archive))
    expect(readable(pages(reading)['page:101']!.content)).toStartWith('```\nx = a[b[0]] \n```\n\nafter\n')
    expect(item(reading, 'attachment:101/diagram.png')).toMatchObject({ kind: 'asset' })
  })

  test('the version that made an export decides whether it is read', async () => {
    const made = (descriptor: string) => xml(xmlExport({}, descriptor))
    expect(await findingCodes(made('source=server\ncreatedByVersionNumber=7.19.12\n'))).toContainEqual(['version-old', 'warning'])
    expect(await findingCodes(made('source=server\ncreatedByVersionNumber=12.1.0\n'))).toContainEqual(['version-unsupported', 'blocker'])
    expect(await findingCodes(made('exportType=space\n'))).toContainEqual(['version-unsupported', 'blocker'])
    expect(await findingCodes(made('source=cloud\ncreatedByVersionNumber=1000.0.0-abc\n'))).toContainEqual(['xml-cloud-deprecated', 'warning'])
  })

  test('a CSV backup and another kind of archive are refused with the reason', async () => {
    await expect(checkMigrationAdapter(xml(zipOf({ 'metadata.json': '{}', 'data/spaces.csv.gz': 'x' })))).rejects.toMatchObject({ code: 'csv-backup' })
    await expect(checkMigrationAdapter(xml(zipOf({ 'a.md': '# a' })))).rejects.toMatchObject({ code: 'not-confluence-export' })
    await expect(checkMigrationAdapter(html(zipOf({ 'a.md': '# a' })))).rejects.toMatchObject({ code: 'not-confluence-export' })
  })

  test('an HTML export says what it lacks', async () => {
    const reading = await checkMigrationAdapter(html())
    expect(reading.inventory.findings.map(({ code }) => code)).toEqual(expect.arrayContaining([
      'html-export-limits', 'comments-unavailable', 'history-unavailable', 'restrictions-unavailable',
    ]))
    expect(pages(reading)['page:101']!.metadata).toMatchObject({ author: 'Aoi', comments: 1 })
    expect(pages(reading)['page:101']!.issues).toContainEqual(expect.objectContaining({ code: 'comments-dropped' }))
    expect(pages(reading)['page:101']!.provenance).toMatchObject({ updatedAt: '2026-12-02T12:00:00Z' })
  })

  test('an HTML export is open only when the administrator says that all of it may be read', async () => {
    const reading = await checkMigrationAdapter({ ...html(), options: { allPagesOpen: true } })
    expect(reading.items.map(({ restricted }) => restricted)).toEqual(reading.items.map(() => undefined))
  })

  test('names in an export never leave it', async () => {
    const archive = zipOf({
      'index.html': '<table><tr><th>Key</th><td>../../etc</td></tr></table><ul><li><a href="1.html">..</a></li></ul>',
      '1.html': '<span id="title-text">x : ..</span><div id="main-content"><p><a href="attachments/../../etc/passwd">p</a><img src="attachments/1/%2e%2e%2f%2e%2e%2fpasswd"></p></div>',
    })
    const reading = await checkMigrationAdapter(html(archive))
    expect(reading.items).toHaveLength(1)
    // The only page is the home of its space, so it stands at the folder of the space.
    expect(reading.items[0]).toMatchObject({ kind: 'page', path: 'confluence' })
  })

  test('a file that the export lists and does not hold is counted', async () => {
    const archive = zipOf({ 'exportDescriptor.properties': 'source=server\ncreatedByVersionNumber=9.2.4\n', 'entities.xml': entitiesXml() })
    expect(await findingCodes(xml(archive))).toContainEqual(['files-missing', 'warning'])
  })
})
