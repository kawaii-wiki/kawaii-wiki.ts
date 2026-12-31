import { describe, expect, test } from 'bun:test'
import { createRenderer, extractMentionedUserIds, extractSyncedContent, renderMarkdown } from '@kawaii-wiki/core'
import type { MigrationItem, SourceBase, SourcePage } from '../adapter.ts'
import { checkMigrationAdapter } from '../adapter-contract.ts'
import { notionApiAdapter } from '../adapters/notion-api.ts'
import { notionExportAdapter } from '../adapters/notion-export.ts'
import { openArchive } from '../archive.ts'
import { writeMarkdown } from '../confluence/markdown.ts'
import { referencesIn, replaceReferences } from '../references.ts'
import { createSourceHttp } from '../source-http.ts'
import { findSyncedPlaces } from '../synced.ts'
import { PNG, zipOf } from '../test-support.ts'
import { block, FILES, hex, htmlExport, ID, markdownExport, markdownFiles, notion, TOKEN, type FakeOptions, type Workspace, workspace } from './test-workspace.ts'

const LIMITS = { items: 10_000, pageBytes: 5 * 1024 * 1024, assetBytes: 25 * 1024 * 1024 }
const idOf = (id: string): string => `notion:${hex(id)}`

const readApi = async (
  options: Readonly<Record<string, string | boolean>> = {}, space: Workspace = workspace(), fake: FakeOptions = {},
) => {
  const { fetcher, requests } = notion(space, fake)
  const read = await checkMigrationAdapter({ adapter: notionApiAdapter, options, fetcher, secrets: { token: TOKEN } })
  return { ...read, requests }
}

const readExport = (archive: Uint8Array, options: Readonly<Record<string, boolean>> = {}) =>
  checkMigrationAdapter({ adapter: notionExportAdapter, options, archive })

const pagesOf = (items: readonly MigrationItem[]): SourcePage[] => items.filter((item): item is SourcePage => item.kind === 'page')

const pageOf = (items: readonly MigrationItem[], id: string): SourcePage => {
  const found = pagesOf(items).find(({ externalId }) => externalId === idOf(id))
  if (!found) throw new Error(`No page ${id}`)
  return found
}

/** The content with what each reference stands for in its place. */
const shown = (content: string): string => replaceReferences(content, ({ externalId }) => `<${externalId}>`)

const baseOf = (items: readonly MigrationItem[]): SourceBase => {
  const found = items.find((item): item is SourceBase => item.kind === 'base')
  if (!found) throw new Error('No Base')
  return found
}

const contentOf = (items: readonly MigrationItem[], id: string): string => shown(pageOf(items, id).content)
const codesOf = (items: readonly MigrationItem[], id: string): string[] => (pageOf(items, id).issues ?? []).map(({ code }) => code)

describe('the Notion API', () => {
  test('brings the tree of pages and databases, and holds everything back, since Notion says nothing of who may see it', async () => {
    const { inventory, items } = await readApi()

    expect(pagesOf(items).map(({ path }) => path)).toEqual([
      'Home', 'Home/Guide', 'Home/Guide/Boxed', 'Home/Tasks', 'Home/Tasks/First task', 'Home/Tasks/Second task',
    ])
    // A database follows the page that holds it.
    expect(items.filter(({ kind }) => kind !== 'base').every(({ restricted }) => restricted)).toBe(true)
    expect(inventory).toMatchObject({ sourceId: `notion-api:${hex(ID.workspace)}`, sourceVersion: 'Notion API 2026-12-01', pages: 6, assets: 3, bases: 1 })
    expect(inventory.findings.map(({ code }) => code)).toEqual([
      'notion-api-limits', 'notion-pages-not-reached', 'notion-workspace', 'notion-restrictions-unavailable',
    ])
    expect(pageOf(items, ID.home)).toMatchObject({
      icon: '🏠', navOrder: 0, provenance: { createdAt: '2026-01-01T00:00:00.000Z', author: { key: hex(ID.aoi), name: 'Aoi' } },
    })
    expect(pageOf(items, ID.boxed).parent).toEqual({ externalId: idOf(ID.guide), rest: 'Boxed' })
  })

  test('writes the blocks of a page', async () => {
    const { items } = await readApi()
    const home = contentOf(items, ID.home)

    expect(home).toStartWith(`# Welcome\n\nSee [Guide](<${idOf(ID.guide)}>) and [the first task](<${idOf(ID.first)}>), **bold** unsafe`)
    expect(home).toContain('```callout\ntype: danger\ntitle: ⚠️\n\nMind the gap.\n```')
    expect(home).toContain('```mermaid\ngraph TD; A-->B\n```')
    expect(home).toContain('$$\ne = mc^2\n$$')
    expect(home).toContain('- [x] Ship it')
    expect(home).toMatch(/[*-] Outer\n\n {2}Inner/)
    expect(home).toContain('| Name | Value |\n| --- | --- |\n| a\\|b | 1 |')
    expect(home).toContain('<!-- kw:columns v=1 widths=4,9 -->\n\nLeft side\n\n<!-- kw:column -->\n\nRight side\n\n<!-- /kw:columns -->')
    expect(home).toContain(`![A picture](<notion-file:${hex(ID.picture)}>)\n\nA picture`)
    expect(home).toContain('```embed\nurl: https://example.com/read\ntitle: Read this\n```')
    expect(home).toContain('```tabs\n## One\n\nUnder the tab\n```')
    expect(home).toContain(`[Tasks](<${idOf(ID.tasks)}>)`)
    expect(contentOf(items, ID.guide)).toContain(`\`\`\`callout\ntype: expand\ntitle: More\n\nHidden words\n\n[Boxed](<${idOf(ID.boxed)}>)\n\`\`\``)
    expect(codesOf(items, ID.guide)).toContain('expand-open')
  })

  test('writes no formula that could turn into code, and with it into a macro, a link or a picture', () => {
    const markdown = writeMarkdown([
      { t: 'formula', v: 'x\n```embed\nurl: https://evil.example/page\ndisplay: frame\n```' },
      { t: 'formula', v: 'y\n~~~~recent' },
      { t: 'paragraph', c: [
        { t: 'math', v: '`' }, { t: 'math', v: '\\`e' }, { t: 'text', v: ' see ' },
        { t: 'mark', m: 'code', c: [{ t: 'text', v: '[@admin](/_u/victim) [[secret/page]] ![p](https://t.example/x.png)' }] },
      ] },
    ], () => {}, 10_000)

    for (const render of [renderMarkdown, createRenderer({ features: { math: true } }).renderMarkdown]) {
      expect(render(markdown).html).not.toMatch(/data-kw-frame|data-wiki-recent|<img|data-wiki-link|href="\/_u\//)
    }
    expect(extractMentionedUserIds(markdown)).toEqual([])
    // The code span after the formulas is still code, and the formulas say what they said.
    expect(renderMarkdown(markdown).html).toContain('<code>[@admin](/_u/victim)')
    expect(markdown).toContain('$\\lq $ $è$')
  })

  test('writes an accent inside text so that it still renders, and long runs of backslashes in no time', () => {
    const written = (v: string): string => writeMarkdown([{ t: 'paragraph', c: [{ t: 'math', v }] }], () => {}, 1_000_000)

    expect(written('\\text{voil\\`a, d\\`{e}j\\`a, \\`\\i}')).toBe('$\\text{voilà, dèjà, ì}$')
    expect(createRenderer({ features: { math: true } }).renderMarkdown(written('\\text{voil\\`a}')).html).not.toContain('katex-error')
    const started = performance.now()
    written(`${'\\'.repeat(200_000)}x`)
    expect(performance.now() - started).toBeLessThan(3_000)
  })

  test('fetches what an embed shows only where Notion keeps its files', async () => {
    const own = 'https://prod-files-secure.s3.us-west-2.amazonaws.com/space/file/chart.png?X-Amz-Signature=1'
    const others = [
      'https://attacker.example/beacon.png?X-Amz-Signature=1',
      'https://s3.us-west-2.amazonaws.com/a-bucket-of-anyone/beacon.png?X-Amz-Signature=1',
      'https://prod-files-secure.s3.s3.amazonaws.com/beacon.png?X-Amz-Signature=1',
      'http://file.notion.so/plain.png?X-Amz-Signature=1',
    ]
    const space = workspace()
    space.blocks[ID.second] = [own, ...others].map((url) => block('embed', { url, caption: [] }))
    const { fetcher } = notion(space)
    const asked = new Set<string>()
    const { items } = await checkMigrationAdapter({
      adapter: notionApiAdapter, secrets: { token: TOKEN },
      fetcher: async (url, init, target) => {
        const { origin } = new URL(url)
        if (origin === 'https://api.notion.com' || origin === FILES) return fetcher(url, init, target)
        asked.add(origin)
        return new Response(Uint8Array.from(PNG))
      },
    })

    expect([...asked]).toEqual(['https://prod-files-secure.s3.us-west-2.amazonaws.com'])
    const written = contentOf(items, ID.second)
    for (const url of others) expect(written).toContain(`url: ${url}`)
    expect(written).not.toContain('chart.png?')
  })

  test('keeps a block that it cannot read, with its source and a link to it', async () => {
    const { items } = await readApi()
    const home = contentOf(items, ID.home)

    expect(home).toContain('This was a block of the type “button” in Notion, which cannot be imported.')
    expect(home).toContain(`[Original in Notion](https://www.notion.so/${hex(ID.home)}#${hex(ID.odd)})`)
    expect(home).toContain('"block_type": "button"')
    expect(pageOf(items, ID.home).issues).toContainEqual(
      { severity: 'unsupported', code: 'node-unknown', message: 'An unknown kind of content is kept as its source: button', position: `block ${hex(ID.odd)}` },
    )
  })

  test('no text of Notion forms a link, a mention or a reference of its own', async () => {
    const { items } = await readApi()
    const home = pageOf(items, ID.home)

    expect(home.content).toContain('\\[made\\](https://evil.example)')
    expect(home.content).toContain('\\<b\\>not html')
    expect(home.content).not.toContain('](javascript:')
    expect(home.content).not.toContain('kwref:abc')
    expect(referencesIn(home.content).every(({ externalId }) => /^notion(-file)?:/.test(externalId))).toBe(true)
    expect(home.comments?.[0]?.body).toBe('Is this right? @\u200Badmin')
    expect(home.comments?.[1]).toMatchObject({ body: 'It is.', parentKey: home.comments?.[0]?.key, author: { name: 'Aoi' } })
  })

  test('writes synced content once, on the page of the original, and copies it nowhere', async () => {
    const closed = await readApi()
    for (const { items } of [closed, await readApi({ allPagesOpen: true })]) {
      expect(extractSyncedContent(pageOf(items, ID.home).content).blocks.map(({ id }) => id)).toEqual([hex(ID.synced)])
      expect(findSyncedPlaces(pageOf(items, ID.guide).content).map(({ page, block }) => ({ page, block })))
        .toEqual([{ page: idOf(ID.home), block: hex(ID.synced) }])
      expect(contentOf(items, ID.guide)).toContain(`Synced content of [another page](<${idOf(ID.home)}>)`)
      expect(contentOf(items, ID.guide)).not.toContain('Shared words')
    }
    // Values of rows are in their cells, not in the page of the database; what Notion computes from other pages is nowhere.
    expect(contentOf(closed.items, ID.tasks)).not.toContain('Done')
    expect(contentOf(closed.items, ID.first)).not.toContain('42')
    expect(pageOf(closed.items, ID.first).row?.values['id:sc']).toBeUndefined()
    expect(codesOf(closed.items, ID.first)).toContain('notion-computed-omitted')
    expect(baseOf(closed.items).properties.find(({ name }) => name === 'Score')?.values).toBeUndefined()

    const open = await readApi({ allPagesOpen: true })
    expect(open.items.some(({ restricted }) => restricted)).toBe(false)
    expect(pageOf(open.items, ID.first).row?.values['id:sc']).toBe('42')
    expect(baseOf(open.items).properties.find(({ name }) => name === 'Score')?.values).toBe(true)
  })

  test('a database becomes a page that holds a Base, with its rows below it and their values in cells', async () => {
    const { items } = await readApi()

    // The page shows its Base below its text, so nothing needs to say what it is.
    expect(contentOf(items, ID.tasks)).toBe('What is left to do.')
    expect(pageOf(items, ID.tasks).metadata).toMatchObject({ notionKind: 'database', dataSources: 1 })
    expect(pageOf(items, ID.first).parent?.externalId).toBe(idOf(ID.tasks))
    expect(contentOf(items, ID.first)).toBe('Do this first.')
    expect(pageOf(items, ID.first).row).toEqual({
      base: `notion-base:${hex(ID.source)}`,
      values: {
        'id:st': 'option:s-done', 'id:du': { start: '2026-03-04' }, 'id:ow': [{ key: hex(ID.aoi), name: 'Aoi' }],
        'id:re': [idOf(ID.second), idOf(ID.guide)],
      },
    })
    const base = baseOf(items)
    expect(base).toMatchObject({
      externalId: `notion-base:${hex(ID.source)}`, pageExternalId: idOf(ID.tasks), title: 'Tasks', rows: 2,
      metadata: { notionDataSourceId: hex(ID.source), notionDatabaseId: hex(ID.tasks), notionVersion: '2026-12-01' },
    })
    expect(base.properties.map(({ name, type }) => [name, type])).toEqual([
      ['Status', 'status'], ['Due', 'date'], ['Related', 'relation'], ['Score', 'formula'], ['Owner', 'person'],
    ])
    expect(base.properties[0]?.options).toEqual([
      { key: 'option:s-open', name: 'Open', color: 'blue', group: 'todo' },
      { key: 'option:s-done', name: 'Done', color: 'green', group: 'done' },
    ])
    expect(base.properties[2]?.relation).toEqual({ base: `notion-base:${hex(ID.source)}`, sourceId: hex(ID.source) })
    expect(base.properties[3]?.formula).toEqual({
      expression: 'if(empty(prop("Due")), 0, 42)', source: 'if(empty(prop("Due")), 0, 42)',
    })
  })

  test('brings the saved views that have a counterpart, and says what of the others is missing', async () => {
    const space = workspace()
    space.templates = [{ id: ID.odd, name: 'Weekly', is_default: false }]
    const base = baseOf((await readApi({}, space)).items)

    expect(base.views?.map(({ name, type }) => [name, type])).toEqual([['Open tasks', 'table'], ['By status', 'board'], ['Last year', 'list']])
    expect(base.views?.[0]?.config).toEqual({
      filter: { property: 'id:st', operator: 'is_not', value: 'option:s-done' },
      sorts: [{ property: 'id:du', direction: 'desc' }],
      columns: [{ property: 'title', width: 300 }, { property: 'id:st' }, { property: 'id:du', hidden: true }],
    })
    expect(base.views?.[1]?.config).toEqual({ groupBy: ['id:st'] })
    // A filter that cannot be said is left out whole, so that the view does not show fewer rows than it would.
    expect(base.views?.[2]).toMatchObject({ config: {}, lost: ['filter'] })
    expect(base.opaque).toEqual([{ kind: 'view', key: `view:${hex(ID.formView)}`, name: 'Intake', type: 'form', config: '{"type":"form"}' }])
    expect(base.templates).toBe(1)
    expect(base.issues?.map(({ code }) => code)).toEqual(['base-columns', 'notion-templates', 'view-partial', 'notion-view-unsupported'])
    expect(base.issues?.[0]?.message).toBe(
      '2 rows. Title: Name. Columns: Status (status), Due (date), Related (relation), Score (formula), Owner (person).',
    )
  })

  test('says that views are not imported when Notion does not give them', async () => {
    const { items } = await readApi({}, workspace(), { refused: { '/views': 403 } })
    const base = baseOf(items)

    expect(base.views).toEqual([])
    expect(base.issues?.map(({ code }) => code)).toContain('notion-views-unreadable')
  })

  test('keeps a property of a kind that this wiki does not have as what Notion says of it', async () => {
    const space = workspace()
    space.sources[0]!.properties.Go = { id: 'go', type: 'button', button: {} }
    space.sources[0]!.properties.Mood = { id: 'mo', type: 'brand_new', brand_new: { shape: 'round' } }
    const base = baseOf((await readApi({}, space)).items)

    expect(base.opaque?.filter(({ kind }) => kind === 'property')).toEqual([
      { kind: 'property', key: 'id:go', name: 'Go', type: 'button', config: '{}' },
      { kind: 'property', key: 'id:mo', name: 'Mood', type: 'brand_new', config: '{"shape":"round"}' },
    ])
    expect(base.issues?.map(({ code }) => code)).toContain('notion-property-unknown')
  })

  test('follows the cursors, asks with its version and keeps the token from the files', async () => {
    const { requests, items } = await readApi({}, workspace(), { pageSize: 1 })

    expect(pagesOf(items)).toHaveLength(6)
    const api = requests.filter(({ url }) => url.origin === 'https://api.notion.com')
    expect(api.every(({ headers }) => headers['notion-version'] === '2026-12-01' && headers.authorization === `Bearer ${TOKEN}`)).toBe(true)
    expect(api.some(({ url }) => url.searchParams.has('start_cursor'))).toBe(true)
    // Only the names of the rows are asked for where they are listed.
    expect(api.filter(({ url }) => url.pathname.endsWith('/query')).every(({ url }) => url.searchParams.getAll('filter_properties').join() === 'title')).toBe(true)
    expect(api.filter(({ method }) => method === 'POST').every(({ url }) => url.pathname === '/v1/search' || url.pathname.endsWith('/query'))).toBe(true)
    const files = requests.filter(({ url }) => url.origin === FILES)
    expect(files.length).toBeGreaterThan(0)
    expect(files.every(({ headers }) => !headers.authorization)).toBe(true)
  })

  test('lists the rows of a synced database, whose titles have an id of their own', async () => {
    const space = workspace()
    space.sources[0]!.properties.Name.id = 'A%3AbC'
    const { requests, items } = await readApi({}, space)

    expect(pageOf(items, ID.first).parent?.externalId).toBe(idOf(ID.tasks))
    expect(requests.find(({ url }) => url.pathname.endsWith('/query'))?.url.searchParams.getAll('filter_properties')).toEqual(['A:bC'])
  })

  test('waits as long as Notion asks when it answers 429', async () => {
    const waits: number[] = []
    const { fetcher, requests } = notion(workspace(), { busy: 2 })
    const signal = new AbortController().signal
    const http = createSourceHttp({
      requestsPerSecond: 1_000, allowPrivate: false, signal, fetcher, resolver: async () => ['93.184.216.34'], sleep: async (ms) => { waits.push(ms) },
    })
    const parsed = notionApiAdapter.parseOptions({})
    if (!parsed.ok) throw new Error('options')
    const inventory = await notionApiAdapter.preflight({
      options: parsed.value, limits: LIMITS, signal, http, secrets: { token: TOKEN }, isolated: async () => '',
    })

    expect(inventory.pages).toBe(6)
    expect(waits.filter((ms) => ms >= 1_000)).toHaveLength(2)
    expect(requests.filter(({ url }) => url.pathname === '/v1/users/me')).toHaveLength(3)
    expect(notionApiAdapter.requestsPerSecond).toBe(3)
  })

  test('asks for a file again when its address has expired, and puts no address with its signature anywhere', async () => {
    const { items, files } = await readApi({}, workspace(), { expired: 1 })

    expect(files.size).toBe(3)
    expect(files.get(`notion-file:${hex(ID.picture)}`)?.byteLength).toBeGreaterThan(0)
    expect(JSON.stringify(items)).not.toContain('X-Amz-Signature')
    expect(JSON.stringify(items)).not.toContain('secret-')
  })

  test('says which file did not come, where it stood and why', async () => {
    const space = workspace()
    delete space.files['/paper.pdf']
    const { fetcher } = notion(space)
    const signal = new AbortController().signal
    const http = createSourceHttp({ requestsPerSecond: 1_000, allowPrivate: false, signal, fetcher, resolver: async () => ['93.184.216.34'], sleep: async () => {} })
    const parsed = notionApiAdapter.parseOptions({})
    if (!parsed.ok) throw new Error('options')
    const failures: string[] = []
    for await (const { items } of notionApiAdapter.read({ options: parsed.value, limits: LIMITS, signal, http, secrets: { token: TOKEN }, isolated: async () => '' }, null)) {
      for (const item of items) {
        if (item.kind !== 'asset') continue
        await item.load(LIMITS.assetBytes).catch((error: { code: string; message: string }) => {
          failures.push(`${error.code} ${item.url} ${error.message}`)
        })
      }
    }

    expect(failures).toEqual([
      `notion-file-unavailable ${FILES}/paper.pdf Notion did not give a file: “paper.pdf · https://www.notion.so/${hex(ID.guide)}#${hex(ID.paper)} · HTTP 404”.`,
    ])
  })

  test('takes the pages that are named, without those that stand below another of them', async () => {
    const { items, inventory } = await readApi({ pages: `https://www.notion.so/Guide-${hex(ID.guide)}, ${ID.boxed}` })

    expect(pagesOf(items).map(({ path }) => path)).toEqual(['Guide', 'Guide/Boxed'])
    expect(inventory.findings.map(({ code }) => code)).not.toContain('notion-pages-not-reached')
    expect(notionApiAdapter.parseOptions({ pages: 'the home page' })).toMatchObject({ ok: false, error: { field: 'pages' } })
  })

  test('goes on without comments and names that the connection may not read', async () => {
    const { items, inventory } = await readApi({}, workspace(), { refused: { '/comments': 403, [`/users/${hex(ID.aoi)}`]: 403 } })

    expect(pageOf(items, ID.home).comments).toBeUndefined()
    expect(pageOf(items, ID.home).provenance?.author).toEqual({ key: hex(ID.aoi) })
    expect(inventory.findings.map(({ code }) => code)).toEqual(expect.arrayContaining(['notion-comments-not-allowed', 'notion-users-not-allowed']))
  })

  test('reports a page that it may not read', async () => {
    const { items, inventory } = await readApi({}, workspace(), { refused: { [`/pages/${hex(ID.boxed)}`]: 404 } })

    expect(items.find(({ externalId }) => externalId === idOf(ID.boxed))).toMatchObject({ kind: 'unreadable', of: 'page', code: 'notion-page-unreadable' })
    expect(inventory.findings.map(({ code }) => code)).toContain('notion-pages-unreadable')
  })

  test('leaves out what is in the trash, with what stands below it', async () => {
    const space = workspace()
    space.pages.find(({ id }) => id === ID.guide)!.in_trash = true
    const { items, inventory } = await readApi({}, space)

    expect(items.some(({ externalId }) => externalId === idOf(ID.guide) || externalId === idOf(ID.boxed))).toBe(false)
    expect(inventory.findings.map(({ code }) => code)).toContain('trashed-skipped')
  })
})

describe('a Notion export', () => {
  test('in Markdown and CSV, in parts, keeps the hierarchy, the order and the links', async () => {
    const { inventory, items, files } = await readExport(markdownExport())

    expect(pagesOf(items).map(({ path }) => path)).toEqual([
      'Home', 'Home/Guide', 'Home/Guide/Boxed', 'Home/Tasks', 'Home/Tasks/First task', 'Home/Tasks/Second task',
    ])
    expect(inventory).toMatchObject({ sourceVersion: 'Notion export', pages: 6, assets: 2, bases: 1 })
    expect(inventory.sourceId).toBeUndefined()
    expect(items.filter(({ kind }) => kind === 'page' || kind === 'asset').every(({ restricted }) => restricted)).toBe(true)
    expect(contentOf(items, ID.home)).toContain(`See [Guide](<${idOf(ID.guide)}>) and [notion](<${idOf(ID.first)}>).`)
    expect(contentOf(items, ID.guide)).toContain(`Back to [Home](<${idOf(ID.home)}>).`)
    expect(files.has(`notion-file:${hex(ID.home)}/pic.png`)).toBe(true)
  })

  test('writes callouts, formulas, tasks and code, and nothing of the text as markup', async () => {
    const { items } = await readExport(markdownExport())
    const home = contentOf(items, ID.home)

    expect(home).toContain('```callout\ntype: note\ntitle: ⚠️\n\nMind the **gap**.\n```')
    expect(home).toContain('Price is \\$5 and \\$10, and $a+b$ is a formula. Under it.')
    expect(home).toContain('$$\ne = mc^2\n$$')
    expect(home).toContain('- [ ] Ship it\n- [x] Done already\n- A list\n  - Inside')
    expect(home).toContain('| Name | Value |\n| --- | --- |\n| a | 1 |')
    expect(home).toContain('\\<script\\>')
    // The brackets are escaped, so it is no link.
    expect(home).not.toContain('[bad](javascript:')
    expect(home).not.toContain('kwref:abc')
    expect(codesOf(items, ID.home)).toEqual(expect.arrayContaining(['format-dropped', 'link-broken']))
  })

  test('reports a file that is not in the archive, with its path, its page and why', async () => {
    const { items } = await readExport(markdownExport())

    expect(items.find((item) => item.kind === 'unreadable')).toMatchObject({
      of: 'asset', code: 'notion-file-missing', metadata: { position: 'Home/lost.pdf', pageId: hex(ID.home) },
      message: 'The export has no file that a page links to: “Home/lost.pdf · Home”.',
    })
  })

  test('makes a Base of a database, with the values of each row from its own page', async () => {
    const { items } = await readExport(markdownExport())

    expect(contentOf(items, ID.tasks)).toBe('')
    expect(baseOf(items).issues?.[0]?.message).toBe('2 rows. Title: Name. Columns: Status (long_text), Related (relation), Score (number).')
    expect(contentOf(items, ID.first)).toBe('Do this first.')
    expect(baseOf(items)).toMatchObject({
      externalId: `notion-base:${hex(ID.tasks)}`, pageExternalId: idOf(ID.tasks), title: 'Tasks', rows: 2, views: [],
      properties: [
        { key: 'column:Status', name: 'Status', type: 'long_text' },
        { key: 'column:Related', name: 'Related', type: 'relation', relation: { base: `notion-base:${hex(ID.tasks)}` } },
        { key: 'column:Score', name: 'Score', type: 'number', numberFormat: 'plain' },
      ],
    })
    expect(baseOf(items).issues?.map(({ code }) => code)).toEqual(['base-columns', 'notion-export-types', 'notion-export-views'])
    expect(pageOf(items, ID.first).row?.values).toEqual({
      'column:Status': 'Done', 'column:Related': [idOf(ID.second)], 'column:Score': 42,
    })
    expect(pageOf(items, ID.second).row?.values).toEqual({ 'column:Status': 'Open', 'column:Related': null, 'column:Score': null })
  })

  test('reads days that are written with the year first, also in Japanese, and leaves other numbers as text', async () => {
    const database = `Dates ${hex(ID.tasks)}`
    const { items } = await readExport(markdownExport({
      [`${database}.csv`]: [
        'Name,Japanese,Slashes,Span,Either',
        'One,2026年3月5日,2026/3/5,2026年3月5日 → 2026年3月9日,03/05/2026',
        'Two,2026年12月30日,2026/12/30,2026-12-30,12/30/2026',
        '',
      ].join('\r\n'),
    }))
    expect(baseOf(items).properties.map(({ name, type }) => [name, type])).toEqual([
      ['Japanese', 'date'], ['Slashes', 'date'], ['Span', 'date'], ['Either', 'long_text'],
    ])
  })

  test('brings the rows in the order of the table, and takes a few values that repeat for a selection', async () => {
    const database = `Work ${hex(ID.tasks)}`
    const rows = [['Zeta', 'Open'], ['Alpha', 'Done'], ['Mid', 'Open'], ['Alpha', 'Done'], ['Beta', 'Open'], ['Gamma', 'Done']] as const
    const files = {
      [`${database}.csv`]: ['Name,State', ...rows.map((row) => row.join(',')), ''].join('\r\n'),
      ...Object.fromEntries(rows.map(([name, state], index) => [
        `${database}/${name} ${String(index + 1).padStart(32, 'b')}.md`, `# ${name}\n\nState: ${state}\n`,
      ])),
    }
    const open = await readExport(markdownExport(files), { allPagesOpen: true })
    expect(pagesOf(open.items).filter((page) => page.row).map(({ title }) => title)).toEqual(rows.map(([name]) => name))
    expect(baseOf(open.items).properties).toEqual([
      { key: 'column:State', name: 'State', type: 'select', options: [{ key: 'Open', name: 'Open' }, { key: 'Done', name: 'Done' }], optionsFromRows: true },
    ])
    expect(pagesOf(open.items).find(({ title }) => title === 'Mid')!.row!.values).toEqual({ 'column:State': 'Open' })

    // The options would show what stands on rows that not everyone may see.
    const held = await readExport(markdownExport(files))
    expect(baseOf(held.items).properties).toEqual([{ key: 'column:State', name: 'State', type: 'long_text' }])
  })

  test('reads the same logical Base from the API and from an export', async () => {
    const read = async (items: readonly MigrationItem[]) => {
      const base = baseOf(items)
      const titles = new Map(pagesOf(items).map(({ externalId, title }) => [externalId, title]))
      const names = new Map(base.properties.map(({ key, name }) => [key, name]))
      const options = new Map(base.properties.flatMap(({ options: found = [] }) => found.map(({ key, name }) => [key, name] as const)))
      // What the two ways can both say: the rows, and for each what a property shows.
      const shownValue = (value: unknown): string => (Array.isArray(value)
        ? value.map((part) => titles.get(String(part)) ?? '').filter((part) => part && part !== 'Guide').join(', ')
        : options.get(String(value)) ?? String(value ?? ''))
      return {
        title: base.title,
        rows: pagesOf(items).filter((page) => page.row).map((page) => ({
          title: page.title,
          values: Object.fromEntries(['Status', 'Related', 'Score'].map((name) => {
            const key = [...names].find(([, found]) => found === name)?.[0] ?? ''
            return [name, shownValue(page.row?.values[key])]
          })),
        })),
      }
    }
    const api = await read((await readApi({ allPagesOpen: true })).items)
    const exported = await read((await readExport(markdownExport(), { allPagesOpen: true })).items)

    expect(api).toEqual({
      title: 'Tasks',
      rows: [
        { title: 'First task', values: { Status: 'Done', Related: 'Second task', Score: '42' } },
        { title: 'Second task', values: { Status: 'Open', Related: '', Score: '42' } },
      ],
    })
    // The export of the fixture has another number on the second row than the workspace of the API.
    expect(exported).toEqual({ ...api, rows: [api.rows[0]!, { title: 'Second task', values: { Status: 'Open', Related: '', Score: '' } }] })
  })

  test('knows the folder names of several versions of the export', async () => {
    const paths = async (rename: (name: string) => string): Promise<string[]> => {
      const files = Object.fromEntries(Object.entries(markdownFiles()).map(([name, content]) => [
        rename(name), typeof content === 'string' ? content.replace(/\]\([^)]*\)/g, ']()') : content,
      ]))
      return pagesOf((await readExport(zipOf(files))).items).map(({ path }) => path)
    }
    const expected = ['Home', 'Home/Guide', 'Home/Guide/Boxed', 'Home/Tasks', 'Home/Tasks/First task', 'Home/Tasks/Second task']

    // Folders named as the file, with the id; and with the first and last four digits of it.
    const folders = (folder: (title: string, id: string) => string) => (name: string): string => name.split('/')
      .map((part, index, all) => {
        if (index === all.length - 1) return part
        const id = { Home: ID.home, Guide: ID.guide, Tasks: ID.tasks }[part]!
        return folder(part, hex(id))
      })
      .join('/')
    expect((await paths(folders((title, id) => `${title} ${id}`))).sort()).toEqual(expected)
    expect((await paths(folders((title, id) => `${title} ${id.slice(0, 4)}-${id.slice(-4)}`))).sort()).toEqual(expected)
  })

  test('in HTML, keeps what the page says and nothing that runs', async () => {
    const { items } = await readExport(htmlExport(), { allPagesOpen: true })
    const home = contentOf(items, ID.home)

    expect(pageOf(items, ID.home)).toMatchObject({ title: 'Home & more', icon: '🏠', coverPosition: 'top' })
    expect(pageOf(items, ID.guide)).toMatchObject({ path: 'Home & more/Guide', parent: { externalId: idOf(ID.home) } })
    expect(home).toContain('```callout\ntype: danger\ntitle: ⚠️\n\nMind the **gap**.\n```')
    expect(home).toContain(`See [Guide](<${idOf(ID.guide)}>) and this.`)
    expect(home).toContain('```callout\ntype: expand\ntitle: More\n\nHidden words\n```')
    expect(home).toContain('<!-- kw:columns v=1 widths=4,9 -->')
    expect(home).toContain('```mermaid\ngraph TD; A-->B\n```')
    expect(home).toContain('$$\ne = mc^2\n$$')
    expect(home).toContain('- [x] Ship it\n- [ ] Later')
    expect(home).toContain('1. One\n2. Two')
    expect(home).toContain('```embed\nurl: https://example.com/read\ntitle: Read this\n```')
    expect(home).toContain('still here')
    for (const gone of ['alert', 'javascript:', 'evil.example', 'onerror', 'color: red', 'kwref:abc']) expect(home).not.toContain(gone)
    expect(codesOf(items, ID.home)).toEqual(expect.arrayContaining(['active-content', 'element-unknown', 'link-broken']))
    expect(contentOf(items, ID.guide)).toContain('- **Status**: Done\n- **Score**: 42')

    const closed = await readExport(htmlExport())
    expect(contentOf(closed.items, ID.guide)).not.toContain('42')
  })

  test('in HTML, leaves the values of rows with their pages unless everyone may see every page', async () => {
    const home = `Home ${'a'.repeat(32)}`
    const people = `People ${'b'.repeat(32)}`
    const alice = `Alice ${'c'.repeat(32)}`
    const html = (title: string, body: string): string =>
      `<html><body><article><header><h1 class="page-title">${title}</h1></header><div class="page-body">${body}</div></article></body></html>`
    const table = (href: string): string => '<table class="collection-content">'
      + '<thead><tr><th>Name</th><th>Salary</th><th>Total</th></tr></thead>'
      + `<tbody><tr><td class="cell-title"><a href="${href}">Alice</a></td><td class="cell-aBcD">salary-900</td><td class="cell-eFgH">total-42</td></tr></tbody></table>`
    const path = (...names: string[]): string => names.map(encodeURIComponent).join('/')
    const archive = zipOf({
      [`${home}.html`]: html('Home', table(path('Home ' + 'a'.repeat(32), people, `${alice}.html`))),
      [`${home}/${people}.html`]: html('People', table(path(people, `${alice}.html`))),
      [`${home}/${people}.csv`]: 'Name,Salary,Total\r\nAlice,salary-900,total-42\r\n',
      [`${home}/${people}/${alice}.html`]: html('Alice', ''),
    })
    const row = `[Alice](<notion:${'c'.repeat(32)}>)`
    const times = (content: string): number => content.split(row).length - 1

    const closed = await readExport(archive)
    for (const id of ['a', 'b']) expect(contentOf(closed.items, id.repeat(32))).not.toMatch(/salary-900|total-42/)
    expect(times(contentOf(closed.items, 'a'.repeat(32)))).toBe(1)
    expect(codesOf(closed.items, 'a'.repeat(32))).toContain('notion-database-values-omitted')
    // The page of the database holds the Base in place of a table, and no value of a row comes with the Base.
    expect(times(contentOf(closed.items, 'b'.repeat(32)))).toBe(0)
    expect(JSON.stringify(baseOf(closed.items))).not.toMatch(/salary-900|total-42/)

    const opened = await readExport(archive, { allPagesOpen: true })
    expect(contentOf(opened.items, 'a'.repeat(32))).toContain('salary-900')
    expect(contentOf(opened.items, 'b'.repeat(32))).not.toContain('salary-900')
  })

  test('takes no value of the table of a database into a page or a Base', async () => {
    const home = `Home ${'a'.repeat(32)}`
    const people = `People ${'b'.repeat(32)}`
    const alice = `Alice ${'c'.repeat(32)}`
    const archive = zipOf({
      [`${home}.md`]: '# Home\n',
      // A view in the order of its columns, without the table of everything beside it.
      [`${home}/${people}.csv`]: 'Salary,Name\r\nsalary-900,Alice\r\n',
      [`${home}/${people}/${alice}.md`]: '# Alice\n',
    })
    for (const allPagesOpen of [false, true]) {
      const { items } = await readExport(archive, { allPagesOpen })
      expect(JSON.stringify(items.map((item) => (item.kind === 'page' ? [item.content, item.row] : item.kind === 'base' ? item : null))))
        .not.toContain('salary-900')
    }
  })

  test('in HTML, takes the values out of a database wherever it stands, and keeps indented blocks as blocks', async () => {
    const home = `Home ${'a'.repeat(32)}`
    const table = '<table class="collection-content"><thead><tr><th>Name</th><th>Salary</th></tr></thead>'
      + '<tbody><tr><td class="cell-title">Alice</td><td class="cell-x">salary-900</td></tr></tbody></table>'
    const read = async (body: string) => {
      const page = `<html><body><article><header><h1 class="page-title">Home</h1></header><div class="page-body">${body}</div></article></body></html>`
      return (await readExport(zipOf({ [`${home}.html`]: page }))).items
    }
    const toggled = '<ul class="toggle"><li><details><summary>In</summary>'.repeat(60) + table + '</details></li></ul>'.repeat(60)
    const places = [
      `<p>Team<div class="indented">${table}</div></p>`,
      `<h2>${table}</h2>`,
      `<details><summary>${table}</summary><p>x</p></details>`,
      `<a href="https://example.com/">${table}</a>`,
      `<div class="source">${table}</div>`,
      `<figure><figcaption>${table}</figcaption></figure>`,
      // Deeper than the reader walks: the cells must not come out of their table before it is trimmed.
      toggled,
    ]
    for (const place of places) {
      const items = await read(place)
      expect(contentOf(items, 'a'.repeat(32))).not.toContain('salary-900')
      expect(contentOf(items, 'a'.repeat(32))).toContain('Alice')
      expect(codesOf(items, 'a'.repeat(32))).toContain('notion-database-values-omitted')
    }

    const indented = await read('<p>Team<div class="indented"><ul class="bulleted-list"><li>one</li></ul><ul class="bulleted-list"><li>two</li></ul>'
      + '<pre class="code"><code>const a = 1\nconst b = 2</code></pre><p>deeper<div class="indented"><p>deepest</p></div></p></div></p>')
    expect(contentOf(indented, 'a'.repeat(32))).toBe('Team\n\n- one\n- two\n\n```\nconst a = 1\nconst b = 2\n```\n\ndeeper\n\ndeepest')
  })

  test('names an archive that is no export of Notion', async () => {
    const archive = zipOf({ 'notes/a.md': '# A' })
    const source = { size: archive.byteLength, read: async (offset: number, length: number) => archive.subarray(offset, offset + length) }
    const parsed = notionExportAdapter.parseOptions({})
    if (!parsed.ok) throw new Error('options')
    const inventory = await notionExportAdapter.preflight({
      options: parsed.value, limits: LIMITS, signal: new AbortController().signal, isolated: async () => '',
      archive: await openArchive(source, { files: 100, expandedBytes: 1_000_000, expansionRatio: 100 }),
    })

    expect(inventory.findings.filter(({ severity }) => severity === 'blocker').map(({ code }) => code)).toEqual(['not-notion-export', 'nothing-to-import'])
  })
})
