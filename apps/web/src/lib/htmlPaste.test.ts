import { describe, expect, test } from 'vitest'
import { htmlToMarkdown } from './htmlPaste'
import { markdownToEditableHtml } from './visualMarkdown'

describe('pasted HTML', () => {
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

  test('reads what this editor itself copied', () => {
    const source = '<!-- kw:table v=1 widths=60,40 header=column bg=B1:blue -->\n| Name | :status[ok]{color=green} |\n| --- | --- |\n| Due | :date[2026-12-30] |\n'
    expect(htmlToMarkdown(markdownToEditableHtml(source)).markdown).toBe(source.trimEnd())
  })
})
