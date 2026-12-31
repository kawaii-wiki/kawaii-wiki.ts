/**
 * Content that a source writes once and shows in several places comes as synced
 * blocks: one edit shows everywhere, and nobody is shown what they could not
 * read on the page it is written on.
 */
import { afterEach, describe, expect, test } from 'bun:test'
import { extractSyncedContent, renderMarkdown } from '@kawaii-wiki/core'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createDb, type DB } from '../db/client.ts'
import { createSqliteDatabaseAdapter } from '../http/database-adapter.ts'
import type { UserRecord } from '../repositories/users.ts'
import { migrationAdapters } from './adapters/index.ts'
import { writeMarkdown } from './confluence/markdown.ts'
import type { MigrationJobInput } from './service.ts'
import { blocksShown, excerptBlockId, findSyncedPlaces, offeredWhole, syncedMarker, writeSyncedPlaces } from './synced.ts'
import {
  createTestProcess, createTestWiki, lastImport, run, valueOf, type ProcessOptions, type TestProcess, zipOf,
} from './test-support.ts'

const TIMEOUT_MS = 60_000
const open: Array<{ db: DB; dir: string }> = []

type Setup = TestProcess & { readonly ren: UserRecord; readonly mia: UserRecord }

const setup = async (options: ProcessOptions = {}): Promise<Setup> => {
  const dir = mkdtempSync(join(tmpdir(), 'migration-synced-'))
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

// --- a space of an XML export ------------------------------------------------

interface Written {
  readonly id: string
  readonly title: string
  readonly body: string
  /** The group that alone may view the page. */
  readonly onlyFor?: string
}

const id = (value: string) => `<id name="id">${value}</id>`
const text = (name: string, value: string) => `<property name="${name}"><![CDATA[${value}]]></property>`
const reference = (name: string, kind: string, value: string) => `<property name="${name}" class="${kind}" package="x">${id(value)}</property>`
const object = (kind: string, value: string, ...inside: string[]) => `<object class="${kind}" package="x">${id(value)}${inside.join('')}</object>`
const list = (name: string, kind: string, values: readonly string[]) =>
  `<collection name="${name}" class="java.util.Collection">${values.map((value) => `<element class="${kind}" package="x">${id(value)}</element>`).join('')}</collection>`

const exportOf = (pages: readonly Written[]): Uint8Array => zipOf({
  'exportDescriptor.properties': 'source=server\ncreatedByVersionNumber=9.2.4\nexportType=space\nspaceKey=DOCS\n',
  'entities.xml': `<?xml version="1.0" encoding="UTF-8"?>
<hibernate-generic datetime="2026-12-30 00:00:00.000">
${object('Space', '1', text('key', 'DOCS'), text('name', 'Documentation'), reference('homePage', 'Page', '100'))}
${[{ id: '100', title: 'Home', body: '<p>Home.</p>' }, ...pages].map((page: Written) => [
    object('BodyContent', `9${page.id}`, text('body', page.body), reference('content', 'Page', page.id), text('bodyType', '2')),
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
</hibernate-generic>
`,
})

const excerpt = (body: string, name?: string): string =>
  `<ac:structured-macro ac:name="excerpt">${name ? `<ac:parameter ac:name="name">${name}</ac:parameter>` : ''}<ac:rich-text-body>${body}</ac:rich-text-body></ac:structured-macro>`
const shows = (title: string, macro: 'excerpt-include' | 'include' = 'excerpt-include', name?: string): string =>
  `<ac:structured-macro ac:name="${macro}">${name ? `<ac:parameter ac:name="name">${name}</ac:parameter>` : ''}<ac:parameter ac:name=""><ac:link><ri:page ri:content-title="${title}" /></ac:link></ac:parameter></ac:structured-macro>`

const SOURCE: Written = { id: '101', title: 'Source', body: `<p>Before.</p>${excerpt('<p>Shared words.</p>')}<p>After.</p>` }
const PAGES: readonly Written[] = [
  SOURCE,
  { id: '102', title: 'Excerpted', body: `<p>One.</p>${shows('Source')}` },
  // Confluence writes a macro that stands alone on its line into a paragraph.
  { id: '103', title: 'Whole', body: `<p>${shows('Source', 'include')}</p>` },
]

// --- what a job does -----------------------------------------------------------

const MAPPING: Partial<MigrationJobInput> = { target: { mapRestrictions: true, defaultStatus: 'verified' } }
const VERIFIED: Partial<MigrationJobInput> = { target: { defaultStatus: 'verified' } }

const plan = async (server: TestProcess, pages: readonly Written[], input: Partial<MigrationJobInput> = VERIFIED) => {
  const { id: jobId } = valueOf(await server.service.create({ adapter: 'confluence-xml', options: {}, ...input }, server.wiki.admin))
  valueOf(await server.service.upload(jobId, 0, exportOf(pages)))
  await run(server, jobId, 'check')
  return await run(server, jobId, 'prepare')
}

const imported = async (server: TestProcess, pages: readonly Written[] = PAGES, input: Partial<MigrationJobInput> = VERIFIED) => {
  const { id: jobId } = await plan(server, pages, input)
  return await run(server, jobId, 'apply')
}

const itemOf = async ({ service }: TestProcess, jobId: string, externalId: string) =>
  valueOf(await service.items(jobId, {}, { limit: 500, offset: 0 })).find((item) => item.externalId === externalId)!
const codes = async (server: TestProcess, jobId: string, externalId: string) =>
  (await itemOf(server, jobId, externalId)).issues.map(({ code }) => code)

const page = async ({ wiki }: TestProcess, path: string) => valueOf(await wiki.services.pages.getByPath(path))
const exists = async ({ wiki }: TestProcess, path: string): Promise<boolean> => (await wiki.services.pages.getByPath(path)).ok
const contentAt = async (server: TestProcess, path: string): Promise<string> => (await page(server, path)).content

/** What a reader is shown in every place of a page, one answer a place. */
const shownOn = async (server: TestProcess, path: string, user: UserRecord | null = null) => {
  const reader = user ? await server.wiki.services.authz.principalForUser(user) : server.wiki.admin
  const { uses } = extractSyncedContent(await contentAt(server, path))
  const answers = await server.wiki.services.syncedBlocks.resolve(reader, uses.map(({ page: at, block }) => ({ page: at, block })))
  const byRef = new Map(answers.map((answer) => [`${answer.page}#${answer.block}`, answer]))
  return uses.map(({ page: at, block }) => {
    const answer = byRef.get(`${at}#${block}`)!
    return answer.state === 'shown' ? answer.html.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim() : answer.state
  })
}

const edit = async (server: TestProcess, path: string, change: (content: string) => string): Promise<void> => {
  const found = await page(server, path)
  valueOf(await server.wiki.services.pages.update(path, { content: change(found.content) }, server.wiki.admin))
}

describe('the places that a converter marks', () => {
  test('are written only by the converter, whatever a source writes', () => {
    const forged = syncedMarker('page:101', 'excerpt')
    const written = writeMarkdown([
      { t: 'paragraph', c: [{ t: 'text', v: forged }] },
      { t: 'code', language: 'synced', text: `page: somewhere\nblock: excerpt\n${forged}` },
    ])
    expect(findSyncedPlaces(written)).toEqual([])
    expect(extractSyncedContent(written).uses).toEqual([])
  })

  test('keep the list, the quote and the box around them', () => {
    const place = { t: 'synced', page: 'page:101', block: 'excerpt', fallback: [{ t: 'text', v: 'the link' }] } as const
    const written = writeMarkdown([
      { t: 'list', ordered: true, start: 1, items: [{ blocks: [place] }] },
      { t: 'quote', c: [place] },
      { t: 'callout', type: 'info', c: [place] },
      { t: 'list', ordered: false, start: 1, items: [{ done: true, blocks: [place] }] },
    ])
    const places = findSyncedPlaces(written)
    expect(places).toHaveLength(3)
    const refs = writeSyncedPlaces(written, places, () => [{ page: 'p1', block: 'excerpt' }])
    expect(extractSyncedContent(refs).uses.map(({ page: at }) => at)).toEqual(['p1', 'p1', 'p1'])
    expect(renderMarkdown(refs).html).toMatch(/<ol>\s*<li>\s*<div[^>]*kw-synced/)
    expect(renderMarkdown(refs).html).toMatch(/<blockquote>\s*<div[^>]*kw-synced/)
    // Behind the box of a task there is no line for a fence: the link stands there.
    expect(written).toContain('[x] the link')
    const links = writeSyncedPlaces(written, places, () => null)
    expect(links).toContain('1. the link')
    expect(links).toContain('> the link')
    expect(links).not.toContain('```synced')
    expect(links).not.toContain('kwref:')
  })

  test('a block is offered once, not inside another, and not in a table', () => {
    const block = (id: string, words: string) => ({ t: 'synced-source', id, c: [{ t: 'paragraph', c: [{ t: 'text', v: words }] }] }) as const
    const written = writeMarkdown([
      block('excerpt', 'first'),
      block('excerpt', 'second'),
      { t: 'synced-source', id: 'excerpt-aaaaaaaaaaaa', c: [block('excerpt-bbbbbbbbbbbb', 'inner')] },
      { t: 'table', rows: [[{ header: false, colspan: 1, rowspan: 1, blocks: [block('excerpt-cccccccccccc', 'cell')] }]] },
      { t: 'synced-source', id: 'excerpt-dddddddddddd', c: [] },
    ])
    expect(extractSyncedContent(written).blocks.map(({ id, markdown }) => [id, markdown]))
      .toEqual([['excerpt', 'first'], ['excerpt-aaaaaaaaaaaa', 'inner']])
    expect(written).toContain('second')
    expect(written).toContain('cell')
  })

  test('all of a page is offered around its excerpts, except where an excerpt is inside a box', () => {
    const content = `---\ntoc: true\n---\n\n# Title\n\n<!-- kw:synced v=1 id=excerpt -->\n\nThe excerpt.\n\n<!-- /kw:synced -->\n\n\`\`\`\n<!-- kw:synced v=1 id=code -->\n\`\`\`\n\nThe end.`
    const whole = offeredWhole(content)!
    expect(whole.startsWith('---\ntoc: true\n---\n')).toBe(true)
    expect(blocksShown(whole, 'page')).toEqual(['page', 'excerpt', 'page-2'])
    expect(blocksShown(whole, 'excerpt')).toEqual(['excerpt'])
    expect(blocksShown(content, 'page')).toBeNull()
    expect(offeredWhole('- <!-- kw:synced v=1 id=excerpt -->\n\n  In a list.\n\n  <!-- /kw:synced -->')).toBeNull()
    expect(excerptBlockId('A name')).toMatch(/^excerpt-[0-9a-f]{12}$/)
  })
})

describe('an import from Confluence', () => {
  test('shows an excerpt and a whole page from their pages, so that one edit shows everywhere', async () => {
    const server = await setup()
    const job = await imported(server)
    expect(job.status).toBe('done')
    for (const externalId of ['page:101', 'page:102', 'page:103']) expect(await codes(server, job.id, externalId)).toEqual([])
    const source = await page(server, 'docs/source')
    expect(extractSyncedContent(source.content).blocks.map(({ id }) => id)).toEqual(['page', 'excerpt', 'page-2'])
    for (const path of ['docs/excerpted', 'docs/whole']) {
      expect(await contentAt(server, path)).not.toContain('Shared words')
      expect(extractSyncedContent(await contentAt(server, path)).uses.every(({ page: at }) => at === source.id)).toBe(true)
    }
    expect(await shownOn(server, 'docs/excerpted')).toEqual(['Shared words.'])
    expect(await shownOn(server, 'docs/whole')).toEqual(['Before.', 'Shared words.', 'After.'])

    await edit(server, 'docs/source', (content) => content.replace('Shared words.', 'Other words.'))
    expect(await shownOn(server, 'docs/excerpted')).toEqual(['Other words.'])
    expect(await shownOn(server, 'docs/whole')).toEqual(['Before.', 'Other words.', 'After.'])
  }, TIMEOUT_MS)

  test('says among the checks which pages will follow an edit of another', async () => {
    const server = await setup()
    const job = await imported(server, [
      ...PAGES,
      { id: '104', title: 'Uses', body: shows('Nowhere') },
    ])
    let text = ''
    for await (const part of valueOf(await server.service.report(job.id, 'json', 'en', { section: 'checks' })).parts) text += part
    const { checks } = JSON.parse(text) as { checks: { findings: Array<{ code: string; examples: Array<{ path: string }> }> } }
    expect(checks.findings.find(({ code }) => code === 'synced-places')!.examples.map(({ path }) => path).sort())
      .toEqual(['docs/excerpted', 'docs/whole'])
  }, TIMEOUT_MS)

  test('takes the excerpt that is named, and the first one without a name', async () => {
    const server = await setup()
    await imported(server, [
      { id: '101', title: 'Source', body: `${excerpt('<p>First.</p>', 'one')}${excerpt('<p>Second.</p>', 'two')}` },
      { id: '102', title: 'Named', body: `${shows('Source', 'excerpt-include', 'two')}${shows('Source')}` },
    ])
    expect(await shownOn(server, 'docs/named')).toEqual(['Second.', 'First.'])
  }, TIMEOUT_MS)

  test('leaves a link where there is nothing to show, and says so', async () => {
    const server = await setup()
    const job = await imported(server, [
      { id: '101', title: 'Plain', body: '<p>No excerpt here.</p>' },
      { id: '102', title: 'Uses', body: `${shows('Plain')}${shows('Nowhere')}<p>Within ${shows('Plain')} a line.</p>` },
    ])
    const content = await contentAt(server, 'docs/uses')
    expect(content).not.toContain('```synced')
    expect(content).toContain('→ [Plain](/docs/plain)')
    expect(content).toContain('→ Nowhere')
    expect((await codes(server, job.id, 'page:102')).sort()).toEqual(['include-linked', 'synced-linked'])
  }, TIMEOUT_MS)

  test('shows nothing of a page that is held back, and only to its readers what is restricted', async () => {
    const pages: readonly Written[] = [
      { ...SOURCE, onlyFor: 'hr' },
      { id: '102', title: 'Excerpted', body: shows('Source') },
      { id: '103', title: 'Whole', body: shows('Source', 'include') },
    ]
    // Without the restriction being carried over, the page does not come, and neither does anything of it.
    const held = await setup()
    const first = await imported(held, pages)
    expect(await exists(held, 'docs/source')).toBe(false)
    for (const path of ['docs/excerpted', 'docs/whole']) {
      expect(await contentAt(held, path)).not.toContain('Shared words')
      expect(await contentAt(held, path)).not.toContain('```synced')
    }
    expect(await codes(held, first.id, 'page:102')).toContain('synced-linked')

    const server = await setup()
    const { id: jobId } = await plan(server, pages, MAPPING)
    const { groups } = await server.service.groups({ limit: 50, offset: 0 })
    valueOf(await server.service.mapGroup(groups.find(({ name }) => name === 'hr')!.id, 'hr-team', server.wiki.admin))
    valueOf(await server.wiki.services.authz.addUserToGroup(server.wiki.admin, server.ren.id, 'hr-team'))
    await run(server, jobId, 'prepare')
    await run(server, jobId, 'apply')
    for (const path of ['docs/excerpted', 'docs/whole']) {
      expect(await contentAt(server, path)).not.toContain('Shared words')
      expect((await shownOn(server, path, server.ren)).join(' ')).toContain('Shared words.')
      expect((await shownOn(server, path, server.mia)).every((shown) => shown === 'unavailable')).toBe(true)
    }
    // A visitor who is not signed in.
    const { uses } = extractSyncedContent(await contentAt(server, 'docs/excerpted'))
    expect((await server.wiki.services.syncedBlocks.resolve(null, uses)).map(({ state }) => state)).toEqual(['unavailable'])
  }, TIMEOUT_MS)

  test('running it again changes nothing, and keeps what was changed or deleted here', async () => {
    const server = await setup()
    await imported(server)
    const before = await Promise.all(['docs/source', 'docs/excerpted', 'docs/whole'].map((path) => page(server, path)))
    const again = await imported(server, PAGES, { ...VERIFIED, continues: await lastImport(server) })
    for (const externalId of ['page:101', 'page:102', 'page:103']) {
      expect((await itemOf(server, again.id, externalId)).reason).toBe('unchanged')
    }
    expect(await Promise.all(before.map(({ path }) => page(server, path)))).toEqual(before)

    await edit(server, 'docs/excerpted', (content) => `${content}\n\nMine.`)
    valueOf(await server.wiki.services.pages.remove('docs/source', server.wiki.admin))
    const third = await imported(server, PAGES, { ...VERIFIED, continues: await lastImport(server) })
    expect((await itemOf(server, third.id, 'page:101')).reason).toBe('target-deleted')
    expect(await exists(server, 'docs/source')).toBe(false)
    expect(await contentAt(server, 'docs/excerpted')).toContain('Mine.')
    // What showed the deleted page is left as it was, and says that the block is not available.
    expect((await itemOf(server, third.id, 'page:103')).reason).toBe('unchanged')
    expect(await shownOn(server, 'docs/whole')).toEqual(['unavailable', 'unavailable', 'unavailable'])
  }, TIMEOUT_MS)

  test('turns a link into the block once its page is imported, and back when that import is rolled back', async () => {
    const server = await setup()
    const [, excerpted] = PAGES
    const first = await imported(server, [excerpted!])
    const linked = await contentAt(server, 'docs/excerpted')
    expect(linked).not.toContain('```synced')
    const second = await imported(server, PAGES, { ...VERIFIED, continues: await lastImport(server) })
    expect(await shownOn(server, 'docs/excerpted')).toEqual(['Shared words.'])
    await run(server, second.id, 'rollBack')
    expect(await contentAt(server, 'docs/excerpted')).toBe(linked)
    expect(await exists(server, 'docs/source')).toBe(false)
    await run(server, first.id, 'rollBack')
    expect(await exists(server, 'docs/excerpted')).toBe(false)
  }, TIMEOUT_MS)

  test('a later import without the places keeps offering what earlier ones show', async () => {
    const server = await setup()
    await imported(server)
    const before = await contentAt(server, 'docs/source')
    await imported(server, [SOURCE], { ...VERIFIED, continues: await lastImport(server) })
    expect(await contentAt(server, 'docs/source')).toBe(before)
    expect(await shownOn(server, 'docs/whole')).toEqual(['Before.', 'Shared words.', 'After.'])
  }, TIMEOUT_MS)

  test('cuts circles and piles that are too deep, and says so', async () => {
    const chain = (at: number): Written => ({
      id: `${200 + at}`, title: `Chain ${at}`, body: excerpt(`<p>Link ${at}.</p>${at < 6 ? shows(`Chain ${at + 1}`) : ''}`),
    })
    const server = await setup()
    const job = await imported(server, [
      // Read from the top, so that no page is there before the one that shows it.
      ...[1, 2, 3, 4, 5, 6].map(chain),
      { id: '301', title: 'Ping', body: excerpt(`<p>Ping.</p>${shows('Pong')}`) },
      { id: '302', title: 'Pong', body: excerpt(`<p>Pong.</p>${shows('Ping')}`) },
      { id: '303', title: 'Self', body: excerpt(`<p>Self.</p>${shows('Self')}`) },
      { id: '304', title: 'Outside', body: `${excerpt('<p>Own.</p>')}${shows('Outside')}${shows('Ping')}` },
    ])
    expect(job.status).toBe('done')
    for (const id of ['301', '302', '303']) expect(await codes(server, job.id, `page:${id}`)).toEqual(['synced-cycle'])
    // Outside a block, a page may show its own excerpt.
    expect(await shownOn(server, 'docs/outside')).toEqual(['Own.', 'Ping. → Pong'])

    const states: string[] = []
    for (let at = 1; at <= 6; at += 1) states.push((await shownOn(server, `docs/chain-${at}`)).join(' | '))
    // Three blocks stand on each other; the place that would be the fourth is a link.
    expect(states).toEqual(['Link 2. Link 3. → Chain 4', 'Link 3. → Chain 4', '', 'Link 5. Link 6.', 'Link 6.', ''])
    for (const state of states) expect(state).not.toMatch(/\b(cycle|deep|limit|unavailable)\b/)
    for (let at = 1; at <= 6; at += 1) {
      const { uses } = extractSyncedContent(await contentAt(server, `docs/chain-${at}`))
      for (const answer of await server.wiki.services.syncedBlocks.resolve(server.wiki.admin, uses)) {
        if (answer.state === 'shown') expect(answer.html).not.toContain('data-kw-synced-state="deep"')
      }
    }
  }, TIMEOUT_MS)
})

// --- whatever is done in whatever order ----------------------------------------

/** The same numbers for the same seed, so that a run that fails can be made again. */
const numbers = (seed: number): ((below: number) => number) => {
  let state = seed * 7919 + 1
  return (below) => {
    state = (state * 48_271) % 2_147_483_647
    return state % below
  }
}

/** Five pages that show each other at random. Page 405 is for the group alone. */
const tangle = (random: (below: number) => number): Written[] =>
  [1, 2, 3, 4, 5].map((at) => {
    const some = (): string => (random(2) ? shows(`Page ${1 + random(5)}`, random(3) ? 'excerpt-include' : 'include') : '')
    return {
      id: `40${at}`, title: `Page ${at}`, body: `<p>text${at}.</p>${excerpt(`<p>word${at}.</p>${some()}`)}${some()}`,
      ...(at === 5 ? { onlyFor: 'hr' } : {}),
    }
  })

const PATHS = [1, 2, 3, 4, 5].map((at) => `docs/page-${at}`)

const checkWiki = async (server: Setup, ids: ReadonlySet<string>, told: string): Promise<void> => {
  const paths = (await server.wiki.services.pages.list()).map(({ path }) => path)
  // Never a second copy of a page.
  expect({ told, extra: paths.filter((path) => path.startsWith('docs/page-') && !PATHS.includes(path)) }).toEqual({ told, extra: [] })
  const stranger = await server.wiki.services.authz.principalForUser(server.mia)
  for (const path of PATHS.filter((path) => paths.includes(path))) {
    const found = await page(server, path)
    // The words of the restricted page stand on it and nowhere else.
    if (path !== 'docs/page-5') expect({ told, path, copied: found.content.includes('word5') }).toEqual({ told, path, copied: false })
    if (await server.wiki.services.authz.hides(stranger, path)) continue
    expect({ told, path, seen: (await shownOn(server, path, server.mia)).join(' ').includes('word5') }).toEqual({ told, path, seen: false })
    // Every place names a page that was there.
    for (const use of extractSyncedContent(found.content).uses) expect({ told, path, known: ids.has(use.page) }).toEqual({ told, path, known: true })
  }
}

describe('whatever is done in whatever order', () => {
  test.each([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12])('seed %i', async (seed) => {
    const random = numbers(seed)
    const server = await setup()
    valueOf(await server.wiki.services.authz.addUserToGroup(server.wiki.admin, server.ren.id, 'hr-team'))
    const all = tangle(random)
    const ids = new Set<string>()
    const edited = new Set<string>()
    const applied: string[] = []
    const done: string[] = []
    const importOf = async (pages: readonly Written[]): Promise<void> => {
      const earlier = (await server.service.imported())[0]?.id
      const { id: jobId } = await plan(server, pages, { ...MAPPING, ...(earlier ? { continues: earlier } : {}) })
      const hr = (await server.service.groups({ limit: 50, offset: 0 })).groups.find(({ name }) => name === 'hr')
      if (hr && !hr.groupKey) {
        valueOf(await server.service.mapGroup(hr.id, 'hr-team', server.wiki.admin))
        await run(server, jobId, 'prepare')
      }
      expect((await run(server, jobId, 'apply')).status).toBe('done')
      applied.push(jobId)
    }
    for (let step = 0; step < 6; step += 1) {
      const there: string[] = []
      for (const path of PATHS) if (await exists(server, path)) there.push(path)
      const what = step === 0 ? 0 : random(5)
      const at = there[random(there.length || 1)]
      if (what <= 1) {
        const some = all.filter(() => random(3) > 0)
        const chosen = some.length ? some : [all[random(5)]!]
        done.push(`import ${chosen.map(({ id }) => id).join(' ')}`)
        await importOf(chosen)
      } else if (what === 2 && at) {
        done.push(`edit ${at}`)
        await edit(server, at, (content) => `${content}\n\nMine.`)
        edited.add(at)
      } else if (what === 3 && at) {
        done.push(`delete ${at}`)
        valueOf(await server.wiki.services.pages.remove(at, server.wiki.admin))
      } else if (what === 4 && applied.length) {
        done.push('roll back')
        await run(server, applied.pop()!, 'rollBack')
      }
      for (const path of PATHS) if (await exists(server, path)) ids.add((await page(server, path)).id)
      await checkWiki(server, ids, `seed ${seed}: ${done.join(', ')}`)
    }

    await importOf(all)
    for (const path of PATHS) if (await exists(server, path)) ids.add((await page(server, path)).id)
    const told = `seed ${seed}: ${done.join(', ')}, import all`
    await checkWiki(server, ids, told)
    // What the last import wrote or agrees with shows no circle and no pile that is too deep.
    for (const path of PATHS.filter((path) => !edited.has(path))) {
      if (!await exists(server, path)) continue
      const { uses } = extractSyncedContent(await contentAt(server, path))
      for (const answer of await server.wiki.services.syncedBlocks.resolve(server.wiki.admin, uses)) {
        const shown = answer.state === 'shown' ? answer.html : answer.state
        expect({ told, path, wrong: /^(cycle|deep|limit)$|data-kw-synced-state="(cycle|deep|limit)"/.test(shown) }).toEqual({ told, path, wrong: false })
      }
    }
  }, TIMEOUT_MS)
})
