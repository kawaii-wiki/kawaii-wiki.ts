/**
 * The converter: a golden corpus of Cloud and Data Center pages, and what
 * hostile input must never turn into.
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, test } from 'bun:test'
import { commentParts, mentionedHandles, renderMarkdown } from '@kawaii-wiki/core'
import type { MigrationIssue, MigrationItem } from '../adapter.ts'
import { migrationReference, referencesIn, replaceReferences } from '../references.ts'
import { convertComment, CONVERTER_VERSION } from './convert.ts'
import { RESERVED_FENCES } from './markdown.ts'
import { contentItems, type EmitSettings } from './emit.ts'
import { MACROS } from './macros.ts'
import type { Attachment, ContentNode, PageData } from './model.ts'
import { createContentTree } from './tree.ts'

const BASE = 'https://example.atlassian.net/wiki'

const node = (id: string, title: string, parentId?: string): ContentNode => ({ id, title, parentId, type: 'page', spaceKey: 'DOCS' })

const TREE = createContentTree(
  [{ key: 'DOCS', name: 'Documentation', homeId: '100' }],
  [node('100', 'Home'), node('101', 'Guide', '100'), node('102', 'Steps', '101')],
)

const ATTACHMENT: Attachment = {
  pageId: '101', title: 'diagram.png', mediaType: 'image/png', fileId: 'file-uuid-1', load: async () => new Uint8Array(),
}

const SETTINGS: EmitSettings = {
  tree: TREE,
  limits: { items: 100, pageBytes: 1024 * 1024, assetBytes: 1024 },
  base: BASE,
  jiraUrl: 'https://example.atlassian.net',
  userName: (id) => (({ '712020:aoi': 'Aoi', '8a7f80897523097801753189db971e45': 'Ren' }) as Record<string, string>)[id],
}

/** The page has a file only where its text names it, so that no other test gets a list of files below its text. */
const filesFor = (body: PageData['body']): Attachment[] =>
  body && body.format !== 'html' && body.value.includes(ATTACHMENT.title) ? [ATTACHMENT] : []

const itemsFor = (body: PageData['body'], settings = SETTINGS, attachments = filesFor(body)): MigrationItem[] =>
  contentItems(TREE.byId('101')!, { body, createdAt: '2026-12-01T00:00:00Z', attachments }, settings)

interface Converted {
  readonly content: string
  readonly issues: readonly MigrationIssue[]
  readonly metadata: Readonly<Record<string, unknown>>
}

/** References in a readable form, so that the expected files can be read. */
const readable = (content: string): string => replaceReferences(content, ({ kind, externalId }) => `ref:${kind}:${externalId}`)

const convert = (format: 'storage' | 'adf', value: string, settings = SETTINGS, attachments?: Attachment[]): Converted => {
  const item = itemsFor({ format, value }, settings, attachments)[0]!
  if (item.kind !== 'page') throw new Error(`not a page: ${JSON.stringify(item)}`)
  return { content: readable(item.content), issues: item.issues ?? [], metadata: item.metadata ?? {} }
}

const fixture = (name: string): string => readFileSync(join(import.meta.dir, 'fixtures', name), 'utf8')

const codes = ({ issues }: Converted): string[] => [...new Set(issues.map(({ code }) => code))].sort()

/** What a reader gets: the rendered page, without the text of code, which may show anything. */
const rendered = (content: string): string => renderMarkdown(content).html.replace(/<(pre|code)\b[\s\S]*?<\/\1>/g, '')

const ACTIVE = /<(script|iframe|object|embed|style|form|svg)\b|<[^>]+\son[a-z]+\s*=|(href|src)\s*=\s*["']?\s*(javascript|data|vbscript|file):/i

describe('golden corpus', () => {
  for (const [name, format, source, golden] of [
    ['a Cloud page in the storage format', 'storage', 'cloud-storage.xhtml', 'cloud-storage.md'],
    ['a Cloud page in ADF', 'adf', 'cloud-page.adf.json', 'cloud-adf.md'],
    ['a Data Center page', 'storage', 'datacenter-storage.xhtml', 'datacenter-storage.md'],
  ] as const) {
    test(name, () => {
      const converted = convert(format, fixture(source))
      expect(`${converted.content}\n`).toBe(fixture(golden))
      // The same input always gives the same result, and it renders without anything that runs.
      expect(convert(format, fixture(source))).toEqual(converted)
      expect(rendered(converted.content)).not.toMatch(ACTIVE)
    })
  }

  test('merged and coloured cells, labels and dates keep their meaning, and text cannot pose as them', () => {
    const { content, issues } = convert('storage', [
      '<table><tbody><tr><th colspan="2">Plan</th></tr>',
      '<tr><td data-highlight-colour="#deebff">^</td><th class="highlight-red">:date[2026-01-01]</th></tr></tbody></table>',
      '<p><ac:structured-macro ac:name="status"><ac:parameter ac:name="title">On [hold]</ac:parameter><ac:parameter ac:name="colour">Red</ac:parameter></ac:structured-macro>',
      ' since <time datetime="2026-12-30" /> or <time datetime="soon" />, not :status[typed]</p>',
    ].join(''))
    const { html } = renderMarkdown(content)
    expect(html).toContain('colspan="2"')
    expect(html).toContain('<td class="kw-cell-blue">^</td>')
    expect(html).toContain('<td class="kw-cell-red">:date[2026-01-01]</td>')
    expect(html).toContain('<span class="kw-status kw-status-red">On [hold]</span>')
    expect(html).toContain('datetime="2026-12-30"')
    expect(html).toContain('or soon, not :status[typed]')
    expect(issues.map(({ code }) => code)).toEqual(['table-header-cells'])
  })

  test('the storage format and ADF of the same content give the same Markdown', () => {
    const storage = convert('storage', '<h2>Plan</h2><p><strong>Ship</strong> it</p><ac:task-list><ac:task><ac:task-status>complete</ac:task-status><ac:task-body>Done</ac:task-body></ac:task></ac:task-list><ac:structured-macro ac:name="info"><ac:rich-text-body><p>Note</p></ac:rich-text-body></ac:structured-macro>')
    const adf = convert('adf', JSON.stringify({ version: 1, type: 'doc', content: [
      { type: 'heading', attrs: { level: 2 }, content: [{ type: 'text', text: 'Plan' }] },
      { type: 'paragraph', content: [{ type: 'text', text: 'Ship', marks: [{ type: 'strong' }] }, { type: 'text', text: ' it' }] },
      { type: 'taskList', content: [{ type: 'taskItem', attrs: { state: 'DONE' }, content: [{ type: 'text', text: 'Done' }] }] },
      { type: 'panel', attrs: { panelType: 'info' }, content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Note' }] }] },
    ] }))
    expect(adf.content).toBe(storage.content)
  })

  test('elements are known by their namespace, whatever prefix a document gives it', () => {
    const renamed = convert('storage', '<div xmlns:c="http://atlassian.com/content" xmlns:r="http://atlassian.com/resource/identifier"><c:structured-macro c:name="info"><c:rich-text-body><p><c:link><r:page r:content-title="Home" /></c:link></p></c:rich-text-body></c:structured-macro></div>')
    const usual = convert('storage', '<ac:structured-macro ac:name="info"><ac:rich-text-body><p><ac:link><ri:page ri:content-title="Home" /></ac:link></p></ac:rich-text-body></ac:structured-macro>')
    expect(renamed.content).toBe(usual.content)
    // A look-alike in the text of a page or in code is text, not a macro.
    const written = convert('storage', '<p>&lt;ac:structured-macro ac:name="info"&gt;</p><p><code>ac:name="info"</code></p>')
    expect(written.content).not.toContain('```callout')
  })

  test('warnings name the page and the place in the source', () => {
    const storage = convert('storage', fixture('cloud-storage.xhtml'))
    expect(storage.issues.find(({ code }) => code === 'macro-unknown')?.position).toMatch(/^page 101, line \d+, column \d+$/)
    const adf = convert('adf', fixture('cloud-page.adf.json'))
    expect(adf.issues.find(({ code }) => code === 'node-unknown')?.position).toBe('page 101, content[16]')
  })

  test('details of the source are passed on for the report', () => {
    expect(convert('storage', fixture('cloud-storage.xhtml')).metadata).toMatchObject({
      confluenceId: '101', parentId: '100', mentions: '712020:aoi', inlineCommentMarkers: 'marker-1', converter: CONVERTER_VERSION, bodyFormat: 'storage',
    })
  })
})

describe('what cannot be converted stays visible', () => {
  test('an unknown macro keeps its settings, its text and its source', () => {
    const source = '<ac:structured-macro ac:name="vendor-chart" ac:macro-id="abc"><ac:parameter ac:name="series">a,b</ac:parameter><ac:rich-text-body><p>Totals per week</p></ac:rich-text-body></ac:structured-macro>'
    const { content, issues } = convert('storage', source)
    expect(content).toContain('title: Confluence macro: vendor-chart')
    expect(content).toContain('Totals per week')
    expect(content).toContain(source)
    expect(issues).toContainEqual(expect.objectContaining({ severity: 'unsupported', code: 'macro-unknown' }))
  })

  test('a macro within a line keeps its settings', () => {
    expect(convert('storage', '<p>a <ac:structured-macro ac:name="x"><ac:parameter ac:name="k">v</ac:parameter></ac:structured-macro> b</p>').content)
      .toBe('a `confluence:x k=v` b')
  })

  test('unknown elements keep their content', () => {
    const converted = convert('storage', '<ac:new-thing><p>inside</p></ac:new-thing>')
    expect(converted.content).toBe('inside')
    expect(codes(converted)).toEqual(['element-unknown'])
  })

  test('a macro named like a property of an object is unknown, not run', () => {
    for (const name of ['constructor', '__proto__', 'toString', 'hasOwnProperty']) {
      const converted = convert('storage', `<ac:structured-macro ac:name="${name}" />`)
      expect(converted.content).toContain(`Confluence macro: ${name}`)
    }
  })

  test('every macro of the table is in the documentation', () => {
    for (const file of ['CONFLUENCE.md', 'CONFLUENCE.ja.md']) {
      const documented = readFileSync(join(import.meta.dir, '../../../../../docs', file), 'utf8')
      for (const name of Object.keys(MACROS)) expect(documented).toContain(`\`${name}\``)
      expect(documented).toContain(`\`${CONVERTER_VERSION}\``)
    }
  })
})

describe('hostile input', () => {
  const HOSTILE = [
    '<p><script>alert(1)</script>after</p>',
    '<p><a href="javascript:alert(1)">x</a> <a href="JaVa\tScRiPt:alert(1)">y</a> <a href="data:text/html,<script>">z</a></p>',
    '<p><ac:link><ri:url ri:value="vbscript:x" /></ac:link></p>',
    '<p><img src="x" onerror="alert(1)" /><ac:image><ri:url ri:value="javascript:alert(1)" /></ac:image></p>',
    '<iframe src="javascript:alert(1)"></iframe><object data="x"></object><svg onload="alert(1)"></svg>',
    '<p>&lt;img src=x onerror=alert(1)&gt; [a](javascript:alert(1)) &lt;javascript:alert(1)&gt; [^1]: x</p>',
    '<ac:structured-macro ac:name="widget"><ac:parameter ac:name="url">javascript:alert(1)</ac:parameter></ac:structured-macro>',
    '<ac:structured-macro ac:name="info"><ac:parameter ac:name="title">&lt;script&gt;alert(1)&lt;/script&gt;\n```\n&lt;b&gt;</ac:parameter><ac:rich-text-body><p>x</p></ac:rich-text-body></ac:structured-macro>',
    '<ac:structured-macro ac:name="code"><ac:parameter ac:name="language">js"&gt;&lt;script&gt;</ac:parameter><ac:plain-text-body><![CDATA[````\n</code><script>alert(1)</script>]]></ac:plain-text-body></ac:structured-macro>',
    '<p><a href="https://user:secret@example.com/x) [y](javascript:alert(1)">link</a></p>',
  ]

  test('nothing that runs comes through', () => {
    for (const source of HOSTILE) {
      const { content } = convert('storage', source)
      expect(rendered(content)).not.toMatch(ACTIVE)
      expect(content).not.toContain('user:secret')
    }
  })

  test('text of a page cannot pose as a link between pages', () => {
    const fake = `kwref:${Buffer.from(JSON.stringify(['asset', 'attachment:1/secret.pdf', 'x', ''])).toString('base64url')}~`
    for (const source of [`<p>${fake}</p>`, `<p><a href="${fake}">a</a></p>`, `<p><code>${fake}</code></p>`, `<pre>${fake}</pre>`]) {
      const item = itemsFor({ format: 'storage', value: source })[0]!
      expect(item.kind).toBe('page')
      let found = 0
      if (item.kind === 'page') replaceReferences(item.content, () => { found += 1; return '' })
      expect(found).toBe(0)
    }
  })

  test('declared entities are never expanded', () => {
    const bomb = '<!DOCTYPE p [<!ENTITY a "aaaaaaaaaa"><!ENTITY b "&a;&a;&a;&a;&a;&a;&a;&a;&a;&a;"><!ENTITY x SYSTEM "file:///etc/passwd">]><p>&b;&x;</p>'
    expect(convert('storage', bomb).content).toBe('\\&b;\\&x;')
  })

  test('deep nesting is flattened and said, not followed', () => {
    const storage = convert('storage', `${'<ac:structured-macro ac:name="info"><ac:rich-text-body>'.repeat(5_000)}<p>deep</p>${'</ac:rich-text-body></ac:structured-macro>'.repeat(5_000)}`)
    expect(storage.content).toContain('deep')
    expect(codes(storage)).toContain('too-deep')
    let inner: unknown = { type: 'paragraph', content: [{ type: 'text', text: 'deep' }] }
    for (let level = 0; level < 500; level += 1) inner = { type: 'blockquote', content: [inner] }
    const adf = convert('adf', JSON.stringify({ version: 1, type: 'doc', content: [inner] }))
    expect(adf.content).toContain('deep')
    expect(codes(adf)).toContain('too-deep')
  })

  test('broken markup is read in one pass', () => {
    const started = performance.now()
    for (const piece of ['<a ', '<p x="', '<!--', '<![CDATA[', '</', '<', '[', '`', '<script>', '<!DOCTYPE [']) {
      convert('storage', piece.repeat(20_000))
    }
    expect(performance.now() - started).toBeLessThan(5_000)
  })

  test('a text that is too large and ADF of another version are refused, not guessed at', () => {
    const tooLarge = itemsFor({ format: 'storage', value: 'x'.repeat(2_000) }, { ...SETTINGS, limits: { ...SETTINGS.limits, pageBytes: 1_000 } })[0]
    expect(tooLarge).toMatchObject({ kind: 'unreadable', code: 'too-large' })
    for (const value of ['{"version":2,"type":"doc","content":[]}', '{"type":"doc"}', 'not json']) {
      expect(itemsFor({ format: 'adf', value })[0]).toMatchObject({ kind: 'unreadable', of: 'page' })
    }
  })

  test('a name that every object has is only a name, wherever a source gives it', () => {
    for (const name of ['constructor', '__proto__', 'toString']) {
      const source = [
        `<ac:structured-macro ac:name="code"><ac:parameter ac:name="language">${name}</ac:parameter><ac:plain-text-body><![CDATA[x]]></ac:plain-text-body></ac:structured-macro>`,
        `<p><ac:emoticon ac:name="${name}" /></p>`,
        `<ac:adf-extension><ac:adf-node type="panel"><ac:adf-attribute key="panel-type">${name}</ac:adf-attribute><ac:adf-content><p>y</p></ac:adf-content></ac:adf-node></ac:adf-extension>`,
        `<div xmlns:other="${name}"><other:thing>z</other:thing></div>`,
      ].join('')
      const { content } = convert('storage', source)
      expect(content).toContain(`:${name}:`.replaceAll('_', '\\_'))
      expect(content).toContain('type: info')
      expect(content).toContain('z')
    }
  })

  test('a zero byte cannot put a placeholder together after the text was checked', () => {
    const fake = `kwre\u0000f:${Buffer.from(JSON.stringify(['asset', 'attachment:1/secret.pdf', 'x', ''])).toString('base64url')}~`
    for (const node of [
      { type: 'codeBlock', content: [{ type: 'text', text: fake }] },
      { type: 'paragraph', content: [{ type: 'text', text: fake }] },
      { type: 'paragraph', content: [{ type: 'text', text: fake, marks: [{ type: 'code' }] }] },
    ]) {
      const item = itemsFor({ format: 'adf', value: JSON.stringify({ version: 1, type: 'doc', content: [node] }) })[0]!
      if (item.kind !== 'page') throw new Error('not a page')
      expect(item.content).not.toContain('\u0000')
      let found = 0
      replaceReferences(item.content, () => { found += 1; return '' })
      expect(found).toBe(0)
    }
  })

  test('long runs of space, of breaks and of marks are each read once', () => {
    const large = { ...SETTINGS, limits: { ...SETTINGS.limits, pageBytes: 20 * 1024 * 1024 } }
    const started = performance.now()
    const { content } = convert('storage', [
      `<p>a${' '.repeat(200_000)}b <code>c${' '.repeat(200_000)}d</code></p>`,
      `<h1>e${' '.repeat(200_000)}f</h1>`,
      `<p>g${'<br/>'.repeat(100_000)}h</p>`,
      `<p>${'<strong>i</strong>'.repeat(50_000)}</p>`,
      `<ac:task-list><ac:task><ac:task-body>j</ac:task-body></ac:task>${'<ac:task-list><ac:task><ac:task-body>k</ac:task-body></ac:task></ac:task-list>'.repeat(20_000)}</ac:task-list>`,
    ].join(''), large)
    expect(performance.now() - started).toBeLessThan(10_000)
    expect(content).toContain(`**${'i'.repeat(50_000)}**`)
  })

  test('merged cells, nesting and lists cannot make a short page huge', () => {
    const wide = `<table><tbody><tr>${'<td colspan="100">a</td>'.repeat(40)}</tr>${'<tr><td>b</td></tr>'.repeat(2_000)}</tbody></table>`
    const table = convert('storage', wide)
    expect(table.content.length).toBeLessThan(200_000)
    expect(codes(table)).toContain('table-cells-merged')

    const quoted = `${'<blockquote>'.repeat(90)}<pre>${'x\n'.repeat(5_000)}</pre>${'</blockquote>'.repeat(90)}`
    const quote = convert('storage', quoted)
    expect(quote.content.length).toBeLessThan(200_000)
    expect(codes(quote)).toContain('too-deep')

    // What still grows past the limit leaves the page out, with that reason.
    const lists = `${'<ul><li>'.repeat(16)}<pre>${'x\n'.repeat(5_000)}</pre>${'</li></ul>'.repeat(16)}`
    const small = { ...SETTINGS, limits: { ...SETTINGS.limits, pageBytes: 100_000 } }
    expect(itemsFor({ format: 'storage', value: lists }, small)[0]).toMatchObject({ kind: 'unreadable', code: 'too-large' })
  })

  test('an ADF card without an address does not start counting the depth again', () => {
    const nested = (levels: number): string => {
      let inner: unknown = { type: 'paragraph', content: [{ type: 'text', text: 'deep' }] }
      for (let level = 0; level < levels; level += 1) inner = { type: 'blockCard', attrs: {}, content: [inner] }
      return JSON.stringify({ version: 1, type: 'doc', content: [inner] })
    }
    const started = performance.now()
    const converted = convert('adf', nested(500))
    expect(performance.now() - started).toBeLessThan(5_000)
    expect(converted.content).toContain('deep')
    expect(codes(converted)).toContain('too-deep')
    expect(converted.content.length).toBeLessThan(1_000_000)
    // Nodes inside one another are kept by the source of the outer one, not each again.
    expect(convert('adf', nested(10)).content.match(/```json/g)).toHaveLength(1)
  })

  test('code of a page does not turn into a widget of the wiki', () => {
    for (const language of ['recent', 'Pages', 'embed', 'mermaid']) {
      const { content } = convert('storage', `<ac:structured-macro ac:name="code"><ac:parameter ac:name="language">${language}</ac:parameter><ac:plain-text-body><![CDATA[limit: 3]]></ac:plain-text-body></ac:structured-macro>`)
      expect(content).toBe('```\nlimit: 3\n```')
    }
    // Every fence that the wiki renders as something of its own is one that code may not take.
    const blocks = readFileSync(join(import.meta.dir, '../../../../../packages/core/src/blocks.ts'), 'utf8')
    const renderer = blocks.slice(blocks.indexOf('export const renderBuiltInBlock'))
    const names = [...renderer.matchAll(/case '([\w-]+)':/g)].map((match) => match[1]!)
    expect(names.length).toBeGreaterThan(10)
    for (const name of [...names, 'event']) expect(RESERVED_FENCES).toContain(name)
  })

  test('a section keeps what stands between and after its columns, in order', () => {
    const column = (words: string) => `<ac:structured-macro ac:name="column"><ac:rich-text-body><p>${words}</p></ac:rich-text-body></ac:structured-macro>`
    const { content } = convert('storage', `<ac:structured-macro ac:name="section"><ac:rich-text-body><p>one</p>${column('two')}<p>three</p>${column('four')}${column('five')}<p>six</p></ac:rich-text-body></ac:structured-macro>`)
    expect(content).toBe('one\n\ntwo\n\nthree\n\n<!-- kw:columns v=1 -->\n\nfour\n\n<!-- kw:column -->\n\nfive\n\n<!-- /kw:columns -->\n\nsix')
  })
})

describe('what only some may see', () => {
  const page = (id: string, title: string, parentId?: string, restricted?: boolean): ContentNode => ({ ...node(id, title, parentId), restricted })
  const space = [{ key: 'DOCS', name: 'Documentation', homeId: '100' }]

  test('a restriction reaches down however far, and a parent that is not there counts as one', () => {
    const chain = Array.from({ length: 400 }, (_, level) => page(`c${level}`, `Level ${level}`, level ? `c${level - 1}` : undefined, level === 0))
    const tree = createContentTree(space, [
      ...chain, page('open', 'Open'), page('orphan', 'Orphan', 'gone'), page('below', 'Below', 'orphan'),
      page('one', 'One', 'two'), page('two', 'Two', 'one'),
    ])
    const held = (id: string) => tree.isRestricted(tree.byId(id)!)
    expect([held('c399'), held('open'), held('orphan'), held('below'), held('one'), held('two')]).toEqual([true, false, true, true, true, true])
  })

  test('a list and a link without words do not name pages that fewer people may see', () => {
    const tree = createContentTree(space, [
      page('100', 'Home'), page('101', 'Guide', '100'), page('102', 'Salaries', '100', true), page('103', 'Bonus', '102'),
      page('104', 'Steps', '101'),
    ])
    const settings = { ...SETTINGS, tree }
    const list = '<ac:structured-macro ac:name="pagetree"><ac:parameter ac:name="root"><ac:link><ri:page ri:content-title="Home" /></ac:link></ac:parameter></ac:structured-macro>'
    const byId = '<p><ac:link><ri:content-entity ri:content-id="102" /></ac:link></p>'
    const open = contentItems(tree.byId('101')!, { body: { format: 'storage', value: list + byId }, attachments: [] }, settings)[0]!
    if (open.kind !== 'page') throw new Error('not a page')
    expect(readable(open.content)).toContain('[Guide](ref:page:page:101)')
    expect(readable(open.content)).not.toMatch(/Salaries|Bonus/)
    // Its path in this wiki would tell the title, so the link stays an address of the source.
    expect(readable(open.content)).toContain('[page](https://example.atlassian.net/wiki/pages/viewpage.action?pageId=102)')
    expect(open.issues).toContainEqual(expect.objectContaining({ code: 'link-restricted-source' }))
    // Nor in the address that stands where a page did not come along.
    replaceReferences(open.content, ({ fallback }) => {
      expect(fallback).not.toMatch(/Salaries|Bonus/)
      return ''
    })
    expect(open.issues).toContainEqual(expect.objectContaining({ code: 'list-restricted' }))

    // Who may see the restricted page sees what is below it.
    const hidden = contentItems(tree.byId('102')!, { body: { format: 'storage', value: '<ac:structured-macro ac:name="children" />' }, attachments: [] }, settings)[0]!
    if (hidden.kind !== 'page') throw new Error('not a page')
    expect(readable(hidden.content)).toContain('[Bonus](ref:page:page:103)')
  })

  test('the lists that macros make have one limit for the whole page', () => {
    const tree = createContentTree(space, [page('100', 'Home'), ...Array.from({ length: 600 }, (_, at) => page(`p${at}`, `Page ${at}`, '100'))])
    const body = '<ac:structured-macro ac:name="children" />'.repeat(50)
    const item = contentItems(tree.byId('100')!, { body: { format: 'storage', value: body }, attachments: [] }, { ...SETTINGS, tree })[0]!
    if (item.kind !== 'page') throw new Error('not a page')
    expect(item.content.split('\n').filter((line) => /^[-*] /.test(line))).toHaveLength(2_000)
    expect(item.issues).toContainEqual(expect.objectContaining({ code: 'list-cut' }))
  })
})

describe('words that only look like what the converter writes', () => {
  /** A placeholder for a page, as somebody who knows the format could type it, cut after its first letters. */
  const forged = migrationReference({ kind: 'page', externalId: 'page:102', fallback: '/_u/admin' })
  const head = forged.slice(0, 2)
  const tail = forged.slice(2)
  const split = [
    `<p><span>${head}</span><span>${tail}</span></p>`,
    `<p>${head}<strong></strong>${tail}</p>`,
    `<p>${head}<!-- -->${tail}</p>`,
    `<p><span>${head}</span>${tail}<ac:link><ri:page ri:content-title="Home" /><ac:link-body>${head}<em></em>${tail}</ac:link-body></ac:link></p>`,
  ].join('')

  test('never become a placeholder in a page, also when elements part them', () => {
    // A page escapes the sign that ends a placeholder, so here the sign is one that marks struck words.
    const struck = [
      `<p><span>${head}</span><span>${tail.slice(0, -1)}</span><s>x</s></p>`,
      `<p>${head}<strong></strong>${tail.slice(0, -1)}<s>x</s></p>`,
    ].join('')
    const { content } = convert('storage', split + struck)
    expect(content).not.toContain('ref:page:page:102')
    // The link that the converter wrote itself is still one.
    expect(content).toContain('](ref:page:page:100)')
    expect(content).not.toContain('\u0000')
  })

  test('nor in a comment, and nothing there mentions or links anything here', () => {
    const body = [
      split,
      `<p>${forged}</p>`,
      `<p><code>${head}</code><code>${tail}</code></p>`,
      `<ac:structured-macro ac:name="code"><ac:plain-text-body><![CDATA[${forged} @admin [x](/_u/admin)]]></ac:plain-text-body></ac:structured-macro>`,
      '<p>@<em>admin</em>, [x]<strong>(/_u/admin)</strong>, [y][1] and <span>[1]</span>: /login, [<span>[docs/secret]]</span></p>',
      '<p><ac:image ac:alt="[z]"><ri:url ri:value="https://example.org/a.png" /></ac:image>(/_u/admin)</p>',
      '<p><a href="https://example.org/@admin">there</a></p>',
    ].join('')
    const environment = {
      pageId: '101', resolve: { page: () => ({}), attachment: () => ({}), url: (url: string) => url },
    } as unknown as Parameters<typeof convertComment>[1]
    const text = convertComment({ format: 'storage', value: body }, environment)!
    expect(referencesIn(text)).toEqual([])
    expect(commentParts(text).map(({ type }) => type)).toEqual(['text'])
    expect(mentionedHandles(text)).toEqual([])
    const { html } = renderMarkdown(text)
    expect(html).not.toMatch(/href="\/|class="wiki-link|<img/)
  })
})
