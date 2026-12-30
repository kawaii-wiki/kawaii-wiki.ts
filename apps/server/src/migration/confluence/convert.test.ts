/**
 * The converter: a golden corpus of Cloud and Data Center pages, and what
 * hostile input must never turn into.
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, test } from 'bun:test'
import { renderMarkdown } from '@kawaii-wiki/core'
import type { MigrationIssue, MigrationItem } from '../adapter.ts'
import { replaceReferences } from '../references.ts'
import { CONVERTER_VERSION } from './convert.ts'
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

const itemsFor = (body: PageData['body'], settings = SETTINGS): MigrationItem[] =>
  contentItems(TREE.byId('101')!, { body, attachments: [ATTACHMENT] }, settings)

interface Converted {
  readonly content: string
  readonly issues: readonly MigrationIssue[]
  readonly metadata: Readonly<Record<string, unknown>>
}

/** References in a readable form, so that the expected files can be read. */
const readable = (content: string): string => replaceReferences(content, ({ kind, externalId }) => `ref:${kind}:${externalId}`)

const convert = (format: 'storage' | 'adf', value: string, settings = SETTINGS): Converted => {
  const item = itemsFor({ format, value }, settings)[0]!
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
})
