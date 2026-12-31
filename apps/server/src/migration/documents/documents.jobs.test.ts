/** Import jobs of Word and PDF files, from the upload to the report and back. */
import { afterEach, describe, expect, test } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createRenderer } from '@kawaii-wiki/core'
import { createDb, type DB } from '../../db/client.ts'
import { createSqliteDatabaseAdapter } from '../../http/database-adapter.ts'
import { createTestProcess, createTestWiki, run, stageArchive, valueOf, workOff, zipOf, type ProcessOptions, type TestProcess } from '../test-support.ts'
import { commented, hyperlink, line, paragraph, pdfDocument, run as wordRun, samplePdfFile, sampleWordFile, table, wordFile } from './test-files.ts'

const TIMEOUT_MS = 180_000
const open: Array<{ db: DB; dir: string }> = []

const createWiki = async () => {
  const dir = mkdtempSync(join(tmpdir(), 'migration-documents-'))
  const db = createDb(':memory:')
  open.push({ db, dir })
  return { ...await createTestWiki(createSqliteDatabaseAdapter(db), dir), db }
}
type Wiki = Awaited<ReturnType<typeof createWiki>>

afterEach(() => {
  for (const { db, dir } of open.splice(0)) {
    db.$client.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

const DOCUMENTS = zipOf({ 'team/handbook.docx': sampleWordFile(), 'team/office.pdf': samplePdfFile() })

const importing = async (process: TestProcess, archive: Uint8Array, input = {}) => {
  const staged = await stageArchive(process, archive, { adapter: 'documents', ...input })
  return await run(process, staged.id, 'apply')
}

const rows = ({ db }: Wiki, sql: string): unknown[] => db.$client.prepare(sql).all()
/** The pages with the addresses of their files made alike. */
const pagesOf = (wiki: Wiki): string[] =>
  rows(wiki, 'SELECT path, title, content FROM pages ORDER BY path').map((page) => JSON.stringify(page).replaceAll(/\/assets\/[\w.-]+/g, '/assets/x'))
const countOf = (wiki: Wiki, table: 'pages' | 'assets' | 'page_comments'): number =>
  (rows(wiki, `SELECT count(*) AS n FROM ${table}`)[0] as { n: number }).n

describe('an import of Word and PDF files', () => {
  test('brings the pages, their files and comments, and counts them before and after', async () => {
    const wiki = await createWiki()
    const process = createTestProcess(wiki)
    const staged = await stageArchive(process, DOCUMENTS, { adapter: 'documents' })
    expect(staged).toMatchObject({ status: 'waiting', inventory: { pages: 2, assets: 4 }, summary: { pages: { created: 2 }, assets: { created: 4 } } })
    expect(countOf(wiki, 'pages')).toBe(0)

    const done = await run(process, staged.id, 'apply')
    // A PDF is never said to be complete: its layout is a guess.
    expect(done).toMatchObject({ status: 'done', outcome: 'lossy', summary: { pages: { created: 2, lossy: 2 }, assets: { created: 4 } } })
    expect(rows(wiki, 'SELECT path, title FROM pages ORDER BY path')).toEqual([
      { path: 'team/handbook', title: 'Release handbook' },
      { path: 'team/office', title: 'Office guide' },
    ])
    expect(countOf(wiki, 'assets')).toBe(4)
    expect(countOf(wiki, 'page_comments')).toBe(3)
    // The page names the files that came with it.
    const [handbook] = rows(wiki, "SELECT content FROM pages WHERE path = 'team/handbook'") as Array<{ content: string }>
    for (const asset of rows(wiki, "SELECT storage_name FROM assets WHERE filename IN ('flow.png', 'handbook.docx')") as Array<{ storage_name: string }>) {
      expect(handbook!.content).toContain(asset.storage_name)
    }
    // Which file it was, and what read it, stays with the page.
    const [origin] = rows(wiki, "SELECT metadata, source_hash FROM content_origins WHERE external_id = 'doc:team/handbook.docx'") as Array<{ metadata: string; source_hash: string }>
    expect(JSON.parse(origin!.metadata)).toMatchObject({ importer: 'documents 1', file: 'team/handbook.docx', fileSha256: expect.stringMatching(/^[0-9a-f]{64}$/) as string })
    expect(origin!.source_hash).toMatch(/^[0-9a-f]{64}$/)

    let report = ''
    for await (const part of valueOf(await process.service.report(done.id, 'json', 'en')).parts) report += part
    expect(report).toContain('pdf-layout')
    expect(report).toContain('header-footer')
    expect(report).toContain('Who does what › ')
  }, TIMEOUT_MS)

  test('of the same files again adds no page and no file', async () => {
    const wiki = await createWiki()
    const process = createTestProcess(wiki)
    await importing(process, DOCUMENTS)
    const before = pagesOf(wiki)
    // Packed another way, as another tool would.
    const again = await importing(process, zipOf({ 'team/office.pdf': samplePdfFile(), 'team/handbook.docx': sampleWordFile() }))
    expect(again).toMatchObject({ status: 'done', summary: { pages: { unchanged: 2 }, assets: { unchanged: 4 } } })
    expect(pagesOf(wiki)).toEqual(before)
    expect([countOf(wiki, 'pages'), countOf(wiki, 'assets'), countOf(wiki, 'page_comments')]).toEqual([2, 4, 3])
  }, TIMEOUT_MS)

  test('of two files with one content adds nothing the next time', async () => {
    const wiki = await createWiki()
    const process = createTestProcess(wiki)
    const same = zipOf({ 'a.docx': sampleWordFile(), 'copy/b.docx': sampleWordFile() })
    await importing(process, same)
    const before = pagesOf(wiki)
    const assets = countOf(wiki, 'assets')
    const again = await importing(process, same)
    expect(again).toMatchObject({ status: 'done', summary: { pages: { unchanged: 2, conflicts: 0, failed: 0 }, assets: { failed: 0, created: 0 } } })
    expect(pagesOf(wiki)).toEqual(before)
    expect(countOf(wiki, 'assets')).toBe(assets)
  }, TIMEOUT_MS)

  test('takes a file that it brought before, among other files, as there already', async () => {
    const wiki = await createWiki()
    const process = createTestProcess(wiki)
    await importing(process, DOCUMENTS)
    const before = pagesOf(wiki)
    const other = await importing(process, zipOf({ 'team/handbook.docx': sampleWordFile(), 'team/new.docx': wordFile({ body: line('New') }) }))
    expect(other).toMatchObject({ status: 'done', summary: { pages: { unchanged: 1, created: 1, conflicts: 0 }, assets: { created: 1, unchanged: 2, failed: 0 } } })
    expect(pagesOf(wiki).filter((page) => !page.includes('team/new'))).toEqual(before)
    expect([countOf(wiki, 'pages'), countOf(wiki, 'assets')]).toEqual([3, 5])
  }, TIMEOUT_MS)

  test('leaves the files of a page that it does not write', async () => {
    const wiki = await createWiki()
    const process = createTestProcess(wiki)
    await importing(process, DOCUMENTS)
    // Another version of a file among others: a different set, so the wiki asks before it touches a page.
    const changed = wordFile({ body: line('Changed'), media: {} })
    const other = await importing(process, zipOf({ 'team/handbook.docx': changed, 'team/new.docx': wordFile({ body: line('New') }) }))
    expect(other).toMatchObject({ summary: { pages: { conflicts: 1, created: 1 } } })
    expect(countOf(wiki, 'pages')).toBe(3)
    // Only the new document brought its file.
    expect(rows(wiki, 'SELECT filename FROM assets ORDER BY filename')).toEqual(
      ['flow.png', 'handbook.docx', 'new.docx', 'office.pdf', 'page1-1.png'].map((filename) => ({ filename })),
    )
    const items = valueOf(await process.service.items(other.id, { kind: 'asset' }, { limit: 50, offset: 0 }))
    expect(items.filter(({ reason }) => reason === 'page-left').map(({ title, result }) => [title, result])).toEqual([['handbook.docx', 'leftOut']])
    expect(other.summary).toMatchObject({ assets: { failed: 0, leftOut: 1 } })
  }, TIMEOUT_MS)

  test('plans the files of a page again when its conflict is decided by another path', async () => {
    const wiki = await createWiki()
    const process = createTestProcess(wiki)
    await importing(process, DOCUMENTS)
    const staged = await stageArchive(process, zipOf({ 'team/handbook.docx': wordFile({ body: line('Changed') }) }), { adapter: 'documents' })
    expect(staged.summary).toMatchObject({ pages: { conflicts: 1 }, assets: { created: 0 } })
    const [page] = valueOf(await process.service.items(staged.id, { kind: 'page' }, { limit: 5, offset: 0 }))
    valueOf(await process.service.decide(staged.id, page!.id, { included: true, path: 'team/handbook-2' }, wiki.admin))
    expect(valueOf(await process.service.get(staged.id)).summary).toMatchObject({ pages: { created: 1, conflicts: 0 }, assets: { created: 1, leftOut: 0, failed: 0 } })
  }, TIMEOUT_MS)

  test('keeps the comments of every file, which each file numbers from the start', async () => {
    const wiki = await createWiki()
    const process = createTestProcess(wiki)
    const word = (name: string): Uint8Array => wordFile({
      body: paragraph(commented(0, wordRun(`Words of ${name}`))),
      comments: [{ id: 0, author: name, text: `first of ${name}` }, { id: 0, author: name, text: `second of ${name}` }],
    })
    const pdf = (name: string): Uint8Array => pdfDocument({ pages: [{ texts: [{ at: [72, 700], text: `Words of ${name}` }], comments: [{ rect: [72, 695, 200, 712], text: `comment of ${name}` }] }] })
    const done = await importing(process, zipOf({ 'a.docx': word('a'), 'b.docx': word('b'), 'c.pdf': pdf('c'), 'd.pdf': pdf('d') }))
    expect(rows(wiki, 'SELECT p.path AS path, c.body AS body FROM page_comments c JOIN pages p ON p.id = c.page_id ORDER BY path, body')).toEqual([
      { path: 'a', body: 'first of a' }, { path: 'a', body: 'second of a' },
      { path: 'b', body: 'first of b' }, { path: 'b', body: 'second of b' },
      { path: 'c', body: 'comment of c' }, { path: 'd', body: 'comment of d' },
    ])
    await run(process, done.id, 'rollBack')
    expect(countOf(wiki, 'page_comments')).toBe(0)
  }, TIMEOUT_MS)

  test('lets no words of a file load anything or pass for another link', async () => {
    const wiki = await createWiki()
    const process = createTestProcess(wiki)
    const site = 'https://tracker.example'
    const words = `![i](${site}/i.png) [go](${site}/go) <img src=${site}/raw.png> | ![c](${site}/c.png) | \` ![r][r] [r]: ${site}/r.png`
    const blocks = ['```hero', `image: ${site}/hero.png`, '```', '~~~embed', `url: ${site}/embed`, '~~~']
    const file = wordFile({
      body: [
        line(words, { style: 'Heading1' }), line(words), line(words, { list: [1, 0] }), line(words, { style: 'Quote' }), line(words, { style: 'Code' }),
        table([[words, 'b'], [words, 'c']]),
        paragraph(hyperlink('rA', 'annex') + wordRun(' ') + hyperlink('rB', 'minutes')),
        paragraph(commented(0, wordRun('quoted'))),
        ...blocks.map((value) => line(value)),
      ].join(''),
      links: { rA: `annex.docx#) ![p](${site}/seen.png) (`, rB: `minutes.pdf?) <img src=${site}/q.png> [sign in](${site}/login) (` },
      comments: [{ id: 0, author: 'A', text: words }, { id: 1, author: 'B', text: blocks.join('\n') }],
      header: words,
    })
    const pdf = pdfDocument({ pages: [{ texts: [{ at: [72, 700], text: words }], comments: [{ rect: [72, 695, 200, 712], text: [words, ...blocks].join('\n') }] }] })
    await importing(process, zipOf({ 'plan) ![f](x.png) (.docx': file, 'b.pdf': pdf }))

    const renderer = createRenderer({ features: { math: true, emoji: true } })
    const plain = (html: string): string => html.replaceAll('&lt;', '<').replaceAll('&gt;', '>').replaceAll('&quot;', '"').replaceAll('&amp;', '&')
    const written = [
      ...(rows(wiki, 'SELECT content AS text FROM pages') as Array<{ text: string }>),
      ...(rows(wiki, 'SELECT body AS text FROM page_comments') as Array<{ text: string }>),
    ]
    expect(written.length).toBe(5)
    for (const { text: markdown } of written) {
      const { html } = renderer.renderMarkdown(markdown)
      // Nothing is loaded from elsewhere.
      expect([...html.matchAll(/<(?:img|iframe|video|audio|source)\b[^>]*?\ssrc="(?!\/assets\/)[^"]*"/g)].map(([tag]) => tag)).toEqual([])
      expect(html).not.toMatch(/data-[\w-]*(?:src|url)="[^"]*tracker/)
      // A link to another site shows where it goes.
      const disguised = [...html.matchAll(/<a\b[^>]*?\shref="(https?:[^"]*)"[^>]*>(.*?)<\/a>/g)]
        .filter(([, href = '', label = '']) => decodeURI(plain(href)) !== plain(label))
      expect(disguised.map(([link]) => link)).toEqual([])
    }
  }, TIMEOUT_MS)

  test('says before writing which files are not attached to their page', async () => {
    const wiki = await createWiki()
    const process = createTestProcess(wiki)
    const hidden = wordFile({ body: paragraph(wordRun('kept ') + wordRun('secret', '<w:vanish/>')) })
    const staged = await stageArchive(process, zipOf({ 'a.docx': hidden, 'b.docx': wordFile({ body: line('Other') }) }), { adapter: 'documents' })
    let report = ''
    for await (const part of valueOf(await process.service.report(staged.id, 'json', 'en', { section: 'checks' })).parts) report += part
    const { checks } = JSON.parse(report) as { checks: { findings: Array<{ code: string; count: number; examples: Array<{ path: string }> }> } }
    const withheld = checks.findings.find(({ code }) => code === 'original-not-attached')
    expect(withheld).toMatchObject({ count: 1, examples: [{ path: 'a' }] })
  }, TIMEOUT_MS)

  test('says before writing which pages have one title', async () => {
    const wiki = await createWiki()
    const process = createTestProcess(wiki)
    const titled = (words: string): Uint8Array => wordFile({ body: line('Minutes', { style: 'Title' }) + line(words) })
    const staged = await stageArchive(process, zipOf({ 'a.docx': titled('January'), 'b.docx': titled('February'), 'c.docx': wordFile({ body: line('Other') }) }), { adapter: 'documents' })
    let report = ''
    for await (const part of valueOf(await process.service.report(staged.id, 'json', 'en', { section: 'checks' })).parts) report += part
    const { checks } = JSON.parse(report) as { checks: { findings: Array<{ code: string; count: number; examples: Array<{ path: string }> }> } }
    const same = checks.findings.find(({ code }) => code === 'same-title')
    expect(same).toMatchObject({ count: 2 })
    expect(same!.examples.map(({ path }) => path).sort()).toEqual(['a', 'b'])
  }, TIMEOUT_MS)

  test('leaves out the files of a page that somebody excludes, at once', async () => {
    const wiki = await createWiki()
    const process = createTestProcess(wiki)
    const staged = await stageArchive(process, DOCUMENTS, { adapter: 'documents' })
    const items = valueOf(await process.service.items(staged.id, { kind: 'page' }, { limit: 50, offset: 0 }))
    const handbook = items.find(({ path }) => path === 'team/handbook')!
    valueOf(await process.service.decide(staged.id, handbook.id, { included: false }, wiki.admin))
    expect(valueOf(await process.service.get(staged.id)).summary).toMatchObject({ pages: { created: 1, leftOut: 1 }, assets: { created: 2, leftOut: 2, failed: 0 } })
    // And back again.
    valueOf(await process.service.decide(staged.id, handbook.id, { included: true }, wiki.admin))
    expect(valueOf(await process.service.get(staged.id)).summary).toMatchObject({ pages: { created: 2 }, assets: { created: 4, leftOut: 0 } })
    valueOf(await process.service.decide(staged.id, handbook.id, { included: false }, wiki.admin))
    const done = await run(process, staged.id, 'apply')
    expect(done).toMatchObject({ status: 'done', summary: { pages: { created: 1, leftOut: 1 }, assets: { created: 2, leftOut: 2, failed: 0 } } })
  }, TIMEOUT_MS)

  test('writes no link to a file that somebody excludes', async () => {
    const wiki = await createWiki()
    const process = createTestProcess(wiki)
    const staged = await stageArchive(process, DOCUMENTS, { adapter: 'documents' })
    const files = valueOf(await process.service.items(staged.id, { kind: 'asset' }, { limit: 50, offset: 0 }))
    for (const file of files.filter(({ title }) => title === 'handbook.docx' || title === 'flow.png')) {
      valueOf(await process.service.decide(staged.id, file.id, { included: false }, wiki.admin))
    }
    await run(process, staged.id, 'apply')
    const [page] = rows(wiki, "SELECT content FROM pages WHERE path = 'team/handbook'") as Array<{ content: string }>
    // The words stay: the name of the file, and what the picture showed.
    expect(page!.content).toContain('\nThe release flow\n')
    expect(page!.content.trimEnd()).toContain('***\n\nhandbook.docx')
    expect(page!.content).not.toMatch(/\]\(handbook\.docx\)|\]\(flow\.png\)|kwref:/)
  }, TIMEOUT_MS)

  test('of a newer version updates the pages that changed', async () => {
    const wiki = await createWiki()
    const process = createTestProcess(wiki)
    const first = await importing(process, zipOf({ 'a.docx': wordFile({ body: line('one') }), 'b.docx': wordFile({ body: line('two') }) }))
    const newer = await importing(process, zipOf({ 'a.docx': wordFile({ body: line('one, changed') }), 'b.docx': wordFile({ body: line('two') }) }), {
      continues: first.importedId,
    })
    expect(newer).toMatchObject({ summary: { pages: { updated: 1, unchanged: 1 } } })
    expect(rows(wiki, "SELECT content FROM pages WHERE path = 'a'")).toEqual([{ content: expect.stringContaining('one, changed') as string }])
    expect(countOf(wiki, 'pages')).toBe(2)
  }, TIMEOUT_MS)

  test('can be taken back', async () => {
    const wiki = await createWiki()
    const process = createTestProcess(wiki)
    const done = await importing(process, DOCUMENTS)
    const back = await run(process, done.id, 'rollBack')
    expect(back).toMatchObject({ phase: 'rollback', status: 'done', outcome: 'complete' })
    expect(rows(wiki, "SELECT count(*) AS n FROM pages WHERE lifecycle = 'active'")).toEqual([{ n: 0 }])
    expect(rows(wiki, 'SELECT count(*) AS n FROM assets WHERE deleted_at IS NULL')).toEqual([{ n: 0 }])
  }, TIMEOUT_MS)

  test('can be cancelled while it is read, and goes on afterwards', async () => {
    const wiki = await createWiki()
    let cancel: (() => Promise<unknown>) | null = null
    // Cancelled by somebody else just after the first document was read.
    const process = createTestProcess(wiki, {
      wrap: (part, name) => name !== 'jobs' ? part : new Proxy(part, {
        get(object, key) {
          const value: unknown = Reflect.get(object, key)
          if (key !== 'addItems' || typeof value !== 'function') return typeof value === 'function' ? value.bind(object) as unknown : value
          return async (...args: unknown[]) => {
            const result = await (value.apply(object, args) as Promise<unknown>)
            const now = (args[2] as unknown[]).length ? cancel : null
            if (now) {
              cancel = null
              await now()
            }
            return result
          }
        },
      }),
    })
    const { id } = valueOf(await process.service.create({ adapter: 'documents' }, wiki.admin))
    valueOf(await process.service.upload(id, 0, DOCUMENTS))
    await run(process, id, 'check')
    cancel = async () => valueOf(await process.service.cancel(id, wiki.admin))
    expect(await run(process, id, 'prepare')).toMatchObject({ status: 'cancelled' })
    expect(countOf(wiki, 'pages')).toBe(0)

    expect(await run(process, id, 'resume')).toMatchObject({ status: 'waiting', summary: { pages: { created: 2 } } })
    const done = await run(process, id, 'apply')
    expect(done).toMatchObject({ status: 'done', summary: { pages: { created: 2 }, assets: { created: 4 } } })
    expect([countOf(wiki, 'pages'), countOf(wiki, 'assets'), countOf(wiki, 'page_comments')]).toEqual([2, 4, 3])
  }, TIMEOUT_MS)
})

class Killed extends Error {}

/** Ends the process at one of its calls to the database or the wiki. */
const killAt = (call: number): { wrap: NonNullable<ProcessOptions['wrap']>; isDead: () => boolean } => {
  let calls = 0
  let isDead = false
  const wrap = <T extends object>(part: T): T => new Proxy(part, {
    get(object, name) {
      const value: unknown = Reflect.get(object, name)
      if (typeof value !== 'function') return value
      return (...args: unknown[]) => {
        calls += 1
        if (isDead || calls >= call) {
          isDead = true
          throw new Killed()
        }
        return value.apply(object, args) as unknown
      }
    },
  })
  return { wrap, isDead: () => isDead }
}

/** A generator of numbers that gives the same ones for the same seed. */
const random = (seed: number) => () => {
  seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648
  return seed / 2_147_483_648
}

describe('an import that stops and goes on, in any order of its files', () => {
  const FILES: ReadonlyArray<readonly [string, Uint8Array]> = [
    ['handbook.docx', sampleWordFile()],
    ['office.pdf', samplePdfFile()],
    ['guides/new.docx', wordFile({ body: line('Fresh', { style: 'Title' }) + line('text') })],
    ['guides/scan.pdf', pdfDocument({ pages: [{ pictures: [[0, 0, 612, 792]] }] })],
    ['broken.pdf', new TextEncoder().encode('broken')],
    ['notes.txt', new TextEncoder().encode('not imported')],
  ]

  test('writes each page and file once', async () => {
    let expected: string[] | null = null
    for (const seed of [1, 2, 3, 4, 5]) {
      const next = random(seed)
      const order = FILES.map((file) => [next(), file] as const).sort(([a], [b]) => a - b).map(([, file]) => file)
      const wiki = await createWiki()
      const process = createTestProcess(wiki)
      const { id } = valueOf(await process.service.create({ adapter: 'documents' }, wiki.admin))
      valueOf(await process.service.upload(id, 0, zipOf(Object.fromEntries(order))))
      await run(process, id, 'check')

      for (const action of ['prepare', 'apply'] as const) {
        valueOf(action === 'apply' ? await process.service.apply(id, true, wiki.admin) : await process.service.prepare(id, wiki.admin))
        // Killed again and again, each time a little later, until it gets through.
        for (let call = 3 + Math.floor(next() * 20); ; call += 5 + Math.floor(next() * 40)) {
          const { wrap, isDead } = killAt(call)
          await workOff(createTestProcess(wiki, { wrap })).catch((error: unknown) => { if (!(error instanceof Killed)) throw error })
          if (!isDead()) break
          wiki.db.$client.exec("UPDATE migration_jobs SET next_attempt_at = 0 WHERE status = 'active'")
        }
        const job = valueOf(await process.service.get(id))
        expect({ seed, action, status: job.status }).toEqual({ seed, action, status: action === 'apply' ? 'done' : 'waiting' })
      }

      const pages = pagesOf(wiki)
      expected ??= pages
      expect({ seed, pages }).toEqual({ seed, pages: expected })
      expect({ seed, assets: countOf(wiki, 'assets'), comments: countOf(wiki, 'page_comments') }).toEqual({ seed, assets: 7, comments: 3 })
    }
  }, TIMEOUT_MS * 2)
})
