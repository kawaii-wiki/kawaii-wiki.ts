import { createRenderer } from '@kawaii-wiki/core'
import { afterEach, describe, expect, test, vi } from 'vitest'
import { htmlToMarkdown } from './htmlPaste'
import { markdownToEditableHtml } from './visualMarkdown'

describe('pasted HTML', () => {
  afterEach(() => { vi.restoreAllMocks() })

  test('keeps headings, lists, links and marks', () => {
    const { markdown, lost } = htmlToMarkdown('<meta charset="utf-8"><h2>Plan</h2><p>Read the <a href="https://example.com/a(b)">guide </a><strong>now </strong>please.<br>Next line</p><ul><li>one<ul><li>deeper</li></ul></li><li><em>two</em></li></ul><pre>x = 1\n</pre>')
    expect(markdown).toBe('## Plan\n\nRead the [guide](https://example.com/a%28b%29)**now** please.\n\nNext line\n\n- one\n  - deeper\n- *two*\n\n```\nx = 1\n```')
    expect(lost).toEqual([])
  })

  test('keeps merged cells and backgrounds of a spreadsheet or a document', () => {
    const { markdown, lost } = htmlToMarkdown('<table><tr><td colspan="2">Sales</td></tr><tr><td style="background:#FFF2CC">Q1</td><td style="color:#ff0000">10</td></tr></table>')
    expect(markdown).toBe('<!-- kw:table v=1 header=none bg=A2:yellow -->\n| Sales | < |\n| --- | --- |\n| Q1 | 10 |')
    expect(lost).toEqual(['styles'])
  })

  test('says what it could not keep, and runs nothing', () => {
    const { markdown, lost } = htmlToMarkdown('<p onclick="x()">a</p><script>alert(1)</script><img src="data:image/png;base64,AAAA" alt="dot"><iframe></iframe><a href="javascript:alert(1)">b</a><table><tr><td><table><tr><td>in</td></tr></table></td><td><ul><li>i</li></ul></td></tr></table>')
    expect(markdown).not.toMatch(/script|alert|iframe|evil|javascript|data:/)
    expect(markdown).toContain('dot')
    expect(lost).toEqual(['images', 'other', 'nested-tables', 'cell-blocks'])
  })

  // An element of the app's own document loads its pictures and runs their handlers, attached or not.
  test('is never copied into the document of the app, whatever it says it is', () => {
    const created: Element[] = []
    const create = document.createElement.bind(document)
    vi.spyOn(document, 'createElement').mockImplementation((tag: string) => {
      const element = create(tag)
      created.push(element)
      return element
    })
    const imported = vi.spyOn(document, 'importNode')
    const adopted = vi.spyOn(document, 'adoptNode')
    const picture = '<img src="x" onerror="alert(1)">'
    htmlToMarkdown([
      `<div data-md-block="raw" data-md-source="a">${picture}</div>`,
      `<aside data-md-block="callout" data-callout-type="info"><div data-callout-body="true">${picture}</div></aside>`,
      `<div data-md-columns="1"><div data-md-column="1">${picture}</div></div>`,
    ].join(''))
    expect(imported).not.toHaveBeenCalled()
    expect(adopted).not.toHaveBeenCalled()
    expect(created.filter((element) => element.querySelector('img'))).toEqual([])
  })

  test.each([
    ['<ul><li><p>Restart the server</p><p>Then check logs</p></li></ul>', '- Restart the server\n\n  Then check logs', []],
    ['<ul><li><div>milk</div><div>eggs</div></li></ul>', '- milk\n\n  eggs', []],
    ['<ol><li><p>Run</p><pre>make\nmake install</pre></li></ol>', '1. Run\n\n   ```\n   make\n   make install\n   ```', []],
    ['<table><tr><th>Step</th></tr><tr><td><div>10</div><div>20</div></td></tr></table>', '| Step |\n| --- |\n| 10 20 |', ['cell-blocks']],
    ['<table><tr><th>Step</th></tr><tr><td><ul><li>alpha</li><li>beta</li></ul></td></tr></table>', '| Step |\n| --- |\n| alpha beta |', ['cell-blocks']],
    ['<h2><div>Release</div><div>2.0</div></h2>', '## Release 2.0', []],
  ])('keeps the words of separate blocks apart (%s)', (html, markdown, lost) => {
    expect(htmlToMarkdown(html)).toEqual({ markdown, lost })
  })

  test.each([
    'State :status[Blocked]{color=red} since :date[2026-12-30]\n',
    '<!-- kw:table v=1 widths=70,30 bg=A2:yellow -->\n| A | B |\n| --- | --- |\n| c | d |\n',
    '<!-- kw:columns v=1 widths=2,1 -->\n\nLeft\n\n<!-- kw:column -->\n\nRight\n\n<!-- /kw:columns -->\n',
  ])('keeps colours and widths of what was copied from a page of this wiki (%j)', (source) => {
    const page = createRenderer().renderMarkdown(source).html
    expect(htmlToMarkdown(page)).toEqual({ markdown: source.trimEnd(), lost: [] })
  })

  test('says when a table is wider than a table of this wiki can be', () => {
    const { lost } = htmlToMarkdown(`<table><tr>${'<td>v</td>'.repeat(703)}</tr></table>`)
    expect(lost).toEqual(['columns'])
  })

  test('reads what this editor itself copied', () => {
    const source = '<!-- kw:table v=1 widths=60,40 header=column bg=B1:blue -->\n| Name | :status[ok]{color=green} |\n| --- | --- |\n| Due | :date[2026-12-30] |\n'
    expect(htmlToMarkdown(markdownToEditableHtml(source)).markdown).toBe(source.trimEnd())
  })
})
