import { columnsMarkdown, dateMarkdown, diagramMarkdown, embedMarkdown, statusMarkdown, tableMarkdown } from '@kawaii-wiki/core'
import { describe, expect, test } from 'vitest'
import { editableDomToMarkdown, markdownToEditableHtml, sourceFallbacks } from './visualMarkdown'

const edit = (markdown: string): HTMLElement => {
  const root = document.createElement('div')
  root.innerHTML = markdownToEditableHtml(markdown)
  return root
}
const roundTrip = (markdown: string): string => editableDomToMarkdown(edit(markdown))

const table = tableMarkdown({
  widths: [2, 1, 1],
  rows: [
    [{ markdown: 'Name', header: true }, { markdown: 'Q1', header: true, align: 'right' }, { markdown: 'Q2', header: true }],
    [{ markdown: 'Alice', header: true, rowspan: 2 }, { markdown: ':status[late]{color=red}', colspan: 2, color: 'yellow' }],
    [{ markdown: 'a \\| b', header: false, align: 'right' }, { markdown: '' }],
  ],
}).markdown

const everyBlock = [
  '## Plan',
  `It is ${statusMarkdown({ text: 'In [review]', color: 'blue' })} until ${dateMarkdown('2026-12-30')}.`,
  table,
  columnsMarkdown([{ markdown: `### Left\n\n- one\n\n${table}`, width: 2 }, { markdown: '```callout\ntype: info\ntitle: Right\n\nText\n```', width: 1 }]),
  diagramMarkdown({ kind: 'drawio', url: '/assets/1-net.drawio.png', title: 'Net [core]' }),
  diagramMarkdown({ kind: 'excalidraw', url: '/assets/2-idea.excalidraw.png', title: 'Idea' }),
  embedMarkdown({ url: 'https://vimeo.com/76979871', title: 'Talk', frame: true }),
  '![photo](/assets/3-a.png "A title")',
  '',
].join('\n\n').replace(/\n+$/, '\n')

describe('visual editor blocks', () => {
  test('writes every block back exactly as it was stored', () => {
    const root = edit(everyBlock)
    expect(sourceFallbacks(root)).toBe(0)
    expect(editableDomToMarkdown(root)).toBe(everyBlock)
    expect(roundTrip(roundTrip(everyBlock))).toBe(everyBlock)
  })

  test('shows tables, columns, chips, diagrams and cards as such', () => {
    const root = edit(everyBlock)
    expect(root.querySelectorAll('table.kw-table')).toHaveLength(2)
    expect(root.querySelector('th[rowspan="2"]')?.textContent).toBe('Alice')
    expect(root.querySelector('td[colspan="2"]')?.getAttribute('data-color')).toBe('yellow')
    expect(root.querySelectorAll('.kw-columns > .kw-column')).toHaveLength(2)
    expect(root.querySelector('[data-md-inline="status"]')?.getAttribute('contenteditable')).toBe('false')
    expect(root.querySelector('time.kw-date')?.textContent).toBe('Dec 30, 2026')
    expect(root.querySelector('img[data-kw-diagram="drawio"]')?.getAttribute('alt')).toBe('Net [core]')
    expect(root.querySelector('[data-md-block="embed"] a.wiki-embed')).not.toBeNull()
    expect(root.querySelector('iframe, script')).toBeNull()
  })

  test('writes what was typed into cells and columns', () => {
    const root = edit(columnsMarkdown([{ markdown: '| a |\n| --- |\n| b |' }, { markdown: 'c' }]))
    root.querySelector('td')!.textContent = 'x | y'
    const columns = root.querySelector('.kw-columns')!
    columns.querySelector('.kw-column:last-child p')!.textContent = 'd'
    // A browser may put text between the columns.
    columns.insertBefore(document.createTextNode('stray'), columns.lastElementChild)
    expect(editableDomToMarkdown(root)).toBe('<!-- kw:columns v=1 -->\n\n| a |\n| --- |\n| x \\| y |\n\nstray\n\n<!-- kw:column -->\n\nd\n\n<!-- /kw:columns -->\n')
  })

  test.each([
    ['a line break', 'first  \nsecond'],
    ['a heading underlined with =', 'Title\n==='],
    ['a heading underlined with -', 'Title\n---'],
    ['a list that begins at three', '3. c\n4. d'],
    ['a list whose marks change', '- a\n* b'],
    ['a second paragraph in a list item', '- a\n\n  more'],
    ['text that goes on after a list item', '- a\nmore'],
    ['a row with more cells than the table', '| a |\n| --- |\n| b | hidden |'],
    ['a table without outer lines', 'a | b\n--- | ---\nc | d'],
  ])('keeps %s as it was written', (_, markdown) => {
    const source = `before\n\n${markdown}\n\nafter\n`
    expect(roundTrip(source)).toBe(source)
  })

  test('says how many parts it shows as source', () => {
    const root = edit('first  \nsecond\n\nplain\n\n3. c')
    expect(sourceFallbacks(root)).toBe(2)
    expect(root.querySelectorAll('pre[data-md-block="raw"]')).toHaveLength(2)
    expect(sourceFallbacks(edit(everyBlock))).toBe(0)
  })

  test('runs and loads nothing while it looks at the page', () => {
    const root = edit('<img src=x onerror=alert(1)>\n\n:status[<script>alert(1)</script>]\n\n![a](javascript:alert(1) "kw:drawio v=1")')
    expect(root.querySelector('script, [onerror]')).toBeNull()
  })
})
