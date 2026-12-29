import { describe, expect, test } from 'bun:test'
import { checkMigrationAdapter } from '../adapter-contract.ts'
import type { MigrationItem, SourcePage } from '../adapter.ts'
import { replaceReferences } from '../references.ts'
import { PNG, zipOf } from '../test-support.ts'
import { rewriteLinks } from './markdown-links.ts'
import { markdownZipAdapter } from './markdown-zip.ts'

const read = (files: Readonly<Record<string, string | Uint8Array>>, limits = {}) =>
  checkMigrationAdapter({ adapter: markdownZipAdapter, archive: zipOf(files), limits })
const pageOf = (items: readonly MigrationItem[], name: string): SourcePage => {
  const page = items.find(({ externalId }) => externalId === `page:${name}`)
  if (page?.kind !== 'page') throw new Error(`${name} is ${page?.kind}`)
  return page
}
/** Links as `kind:id`, so that a test can read them. */
const linksOf = ({ content }: SourcePage): string => replaceReferences(content, ({ externalId, suffix }) => `{${externalId}${suffix}}`)

const manifestOf = (pages: object[], assets: object[] = [], bases: object[] = []): string =>
  JSON.stringify({ manifestVersion: 1, exportedAt: 'x', pages, assets, bases })

describe('Markdown archives', () => {
  test('give their pages, files, and what cannot be stored', async () => {
    const { inventory, items, files } = await read({
      'notes/a.md': '---\ntitle: First\ntags: x\nstatus: in-review\n---\n\nText\n', 'notes/B.markdown': 'Text', 'img/x.png': PNG, 'app.exe': 'MZ',
    })
    expect(inventory).toMatchObject({ pages: 2, assets: 1, unsupported: 1, findings: [] })
    expect(pageOf(items, 'notes/a.md')).toMatchObject({ title: 'First', path: 'notes/a', status: 'in-review', content: 'Text\n', issues: [{ code: 'frontmatter-dropped', position: 'tags' }] })
    expect(pageOf(items, 'notes/B.markdown')).toMatchObject({ title: 'B', path: 'notes/B', status: undefined, issues: [] })
    expect([...files]).toEqual([['file:img/x.png', PNG]])
    expect(items.find(({ kind }) => kind === 'unsupported')).toMatchObject({ externalId: 'file:app.exe', code: 'file-type' })
  })

  test('keep their links together, whichever way they are written', async () => {
    const { items } = await read({
      'a/index.md': [
        '[Sibling](b.md#part) [Up](../c.md) [Top](/c) [Space](<my note.md>) [Encoded](my%20note.md "Title")',
        '![Picture](../img/x.png) <img src="../img/x.png"> [Ref][1]', '', '[1]: ./b.md', '',
        '[[c]] [[a/b|Label]] [[my note]] [[nowhere]]',
        '[Web](https://example.com/b.md) [Here](#part) [Mail](mailto:a@example.com) [Gone](gone.md) [Wiki page](/somewhere)',
        '`[Code](b.md)` and ``[[c]]``', '', '```md', '[Code](b.md)', '```', '', '[After](b.md)',
      ].join('\n'),
      'a/b.md': 'B', 'c.md': 'C', 'a/my note.md': 'N', 'img/x.png': PNG,
    })
    expect(linksOf(pageOf(items, 'a/index.md')).split('\n')).toEqual([
      '[Sibling]({page:a/b.md#part}) [Up]({page:c.md}) [Top]({page:c.md}) [Space]({page:a/my note.md}) [Encoded]({page:a/my note.md} "Title")',
      '![Picture]({file:img/x.png}) <img src="{file:img/x.png}"> [Ref][1]', '', '[1]: {page:a/b.md}', '',
      '[[{page:c.md}|c]] [[{page:a/b.md}|Label]] [[{page:a/my note.md}|my note]] [[nowhere]]',
      '[Web](https://example.com/b.md) [Here](#part) [Mail](mailto:a@example.com) [Gone]({page:a/gone.md}) [Wiki page](/somewhere)',
      '`[Code](b.md)` and ``[[c]]``', '', '```md', '[Code](b.md)', '```', '', '[After]({page:a/b.md})',
    ])
  })

  test('from an export of this wiki bring the details of the pages', async () => {
    const page = {
      path: 'docs/a', title: 'A', labels: '["one","two"]', status: 'verified', navOrder: 3, pinned: true, locale: 'ja', reviewAt: 5, publishAt: null,
      createdAt: 1, updatedAt: 2, reviews: [{ state: 'approved' }], content: 'No line break', ownerId: 'someone', origins: [{ source: 'x' }],
      comments: [{ id: 'c1', body: 'Really?' }, { id: 'c2', body: 'Yes', threadId: 'c1' }],
    }
    const { inventory, items } = await read({
      'manifest.json': manifestOf([page], [{ filename: 'Plan 1.png', folder: 'plans', mime: 'image/png', archivePath: 'assets/abc.png' }]),
      'content/docs/a.md': '---\ntitle: A\ndescription: ""\ncoverUrl: /assets/abc.png\n---\n\nNo line break\n', 'assets/abc.png': PNG,
    })
    expect(inventory).toMatchObject({ sourceVersion: 'kawaii-wiki 1', pages: 1, assets: 1 })
    const read_ = pageOf(items, 'content/docs/a.md')
    expect(read_).toMatchObject({
      path: 'docs/a', content: 'No line break', labels: ['one', 'two'], status: 'verified', navOrder: 3, pinned: true, locale: 'ja', reviewAt: 5,
      reviews: [{ state: 'approved' }], metadata: { createdAt: 1, updatedAt: 2 },
    })
    expect(read_.issues?.map(({ code }) => code)).toEqual(['owner-dropped', 'origin-dropped', 'comments-dropped'])
    expect(replaceReferences(read_.coverUrl ?? '', ({ externalId }) => externalId)).toBe('file:assets/abc.png')
    expect(items.find(({ kind }) => kind === 'asset')).toMatchObject({ filename: 'Plan 1.png', folder: 'plans' })
  })

  test('name the Bases of an export, which stay behind', async () => {
    const { inventory, items } = await read({ 'manifest.json': manifestOf([], [], [{ id: 'b1', name: 'Tasks' }, { id: 'b1', name: 'Tasks' }]), 'a.md': 'A' })
    expect(inventory).toMatchObject({ pages: 1, unsupported: 1 })
    expect(items.find(({ kind }) => kind === 'unsupported')).toMatchObject({ externalId: 'base:b1', title: 'Tasks', code: 'base' })
  })

  test('say when the details of the pages cannot be used', async () => {
    const { inventory, items } = await read({ 'manifest.json': '{"name":"something else"}', 'a.md': 'A' })
    expect(inventory.findings.map(({ code }) => code)).toEqual(['manifest-unreadable'])
    expect(pageOf(items, 'a.md').issues?.map(({ code }) => code)).toEqual(['details-missing'])
  })

  test('continue after a page that is too large, and need at least one page', async () => {
    const { inventory, items } = await read({ 'a.md': 'x'.repeat(200), 'b.md': 'B' }, { pageBytes: 100 })
    expect(inventory.findings.map(({ code, count }) => [code, count])).toEqual([['files-too-large', 1]])
    expect(items.map(({ kind }) => kind)).toEqual(['unreadable', 'page'])
    expect((await read({ 'x.png': PNG })).inventory.findings).toMatchObject([{ severity: 'blocker', code: 'no-pages' }])
  })

  test('are read a few files at a time', async () => {
    const { items } = await read(Object.fromEntries(Array.from({ length: 60 }, (_, index) => [`p${String(index).padStart(2, '0')}.md`, 'x'])))
    expect(items).toHaveLength(60)
  }, 20_000)
})

test('links in long texts are found without much work', () => {
  for (const part of ['[', '`', '` ``', '](a ', '[[', '[[a|', '](x "', '](<', 'src="', '](a(', '\n[', '```\n']) {
    const started = performance.now()
    rewriteLinks(part.repeat(100_000), () => null)
    expect([part, performance.now() - started < 1_000]).toEqual([part, true])
  }
}, 20_000)
