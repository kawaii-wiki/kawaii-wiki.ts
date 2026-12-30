import { describe, expect, test } from 'bun:test'
import { annotateBlocks } from '../anchors/blocks.ts'
import { createRenderer, renderMarkdown } from '../markdown.ts'
import { columnsMarkdown, readColumns } from './columns.ts'
import { nearestRichColor } from './colors.ts'
import { diagramKindOfPng, diagramMarkdown, diagramsIn, isDiagramAssetName } from './diagram.ts'
import { cleanFrameHost, embedMarkdown, frameTargetOf, isFrameHostAllowed, readEmbedMarkdown, updateEmbedMarkdown } from './embed.ts'
import { searchEmoji } from './emoji.ts'
import { dateMarkdown, matchStatus, statusMarkdown } from './inline.ts'
import { gridFromRows, MAX_TABLE_COLUMNS, parseTableDirective, serializeTableGrid, splitTableRow, tableMarkdown, tableSettingsFit } from './table.ts'
import { deleteColumn, deleteRow, insertColumn, insertRow, mergeCells, resizeColumn, setHeaders, splitCell } from './tableEdit.ts'

const html = (source: string): string => renderMarkdown(source).html

const merged = `<!-- kw:table v=1 widths=50,25,25 header=row,column bg=C2:yellow -->
| Name | Q1 | Q2 |
| --- | ---: | --- |
| Alice | < | 7 |
| ^ | ^ | 8 |`

/** The grid of a pipe table as the renderer and the editor read it. */
const gridOf = (source: string) => {
  const lines = source.split('\n')
  const settings = parseTableDirective(lines[0]!)
  const [header, delimiter, ...body] = lines.slice(settings ? 1 : 0)
  const align = splitTableRow(delimiter!).map((cell) => (cell.startsWith(':') && cell.endsWith(':') ? 'center' : cell.endsWith(':') ? 'right' : cell.startsWith(':') ? 'left' : ''))
  return gridFromRows([header!, ...body].map(splitTableRow), align, settings)
}

describe('tables', () => {
  test('a comment above a pipe table merges, sizes and colours its cells', () => {
    const rendered = html(merged)
    expect(rendered).toContain('<table class="kw-table">\n<colgroup><col style="width:50%"><col style="width:25%"><col style="width:25%"></colgroup>')
    expect(rendered).toContain('<th scope="col">Name</th>')
    expect(rendered).toContain('<th scope="rowgroup" colspan="2" rowspan="2">Alice</th>')
    expect(rendered).toContain('<td class="kw-cell-yellow">7</td>')
    expect(rendered).not.toContain('kw:table')
    expect(rendered).not.toContain('&lt;')
    expect(rendered).not.toContain('^')
  })

  test('a plain table stays as it was, markers and all', () => {
    const rendered = html('| a | b |\n| --- | --- |\n| ^ | < |')
    expect(rendered).not.toContain('kw-table')
    expect(rendered).toContain('<td>^</td>')
    expect(rendered).toContain('<td>&lt;</td>')
  })

  test('an escaped marker is the character, and a region that is not a rectangle stays text', () => {
    const rendered = html('<!-- kw:table v=1 -->\n| a | b |\n| --- | --- |\n| \\^ | x |\n| < | \\< |')
    expect(rendered).toContain('<td>^</td>')
    expect(rendered).toContain('<td>&lt;</td>')
    // `^` below two merged cells reaches into one of them only: not a rectangle.
    const ragged = html('<!-- kw:table v=1 -->\n| h | h |\n| --- | --- |\n| one | < |\n| ^ | two |')
    expect(ragged).toContain('<td>^</td>')
    expect(ragged).toContain('two')
  })

  test('nothing reaches from the header into the body', () => {
    expect(html('<!-- kw:table v=1 -->\n| h |\n| --- |\n| ^ |')).toContain('<td>^</td>')
    expect(html('<!-- kw:table v=1 header=none -->\n| h |\n| --- |\n| ^ |')).toContain('<td rowspan="2">h</td>')
  })

  test('a table without a header row has no heading cells', () => {
    const rendered = html('<!-- kw:table v=1 header=none -->\n| a | b |\n| --- | --- |\n| c | d |')
    expect(rendered).not.toContain('<th')
    expect(rendered).not.toContain('<thead')
  })

  test('a comment of another version is shown, not guessed', () => {
    const rendered = html('<!-- kw:table v=2 header=none -->\n| a |\n| --- |\n| b |')
    expect(rendered).toContain('kw:table v=2')
    expect(rendered).toContain('<th>a</th>')
  })

  test('the comment never becomes an attribute that it should not', () => {
    const rendered = html('<!-- kw:table v=1 widths=1"><script>,2 bg=A1:url(x) header=column -->\n| a | b |\n| --- | --- |\n| c | d |')
    expect(rendered).not.toContain('<script')
  })

  test('the canonical form is read back as it was written', () => {
    for (const source of [merged, '| a | b |\n| :--- | :---: |\n| x \\| y | z |', '<!-- kw:table v=1 header=none -->\n| \\< | b |\n| --- | --- |']) {
      expect(serializeTableGrid(gridOf(source))).toBe(source)
    }
  })

  test('cells are changed without losing what they hold', () => {
    const grid = gridOf(merged)
    expect(serializeTableGrid(insertRow(grid, 2))).toContain('| Alice | < | 7 |\n| ^ | ^ |  |\n| ^ | ^ | 8 |')
    expect(serializeTableGrid(deleteRow(grid, 1)!)).toContain('| Alice | < | 8 |')
    expect(serializeTableGrid(insertColumn(grid, 1))).toContain('| Alice | < | < | 7 |')
    expect(serializeTableGrid(deleteColumn(grid, 0)!)).toContain('| Alice | 7 |\n| ^ | 8 |')
    const split = splitCell(grid, { row: 2, column: 1 })!
    expect(serializeTableGrid(split)).toContain('| Alice |  | 7 |\n|  |  | 8 |')
    expect(serializeTableGrid(mergeCells(split, { row: 1, column: 0 }, { row: 1, column: 2 })!)).toContain('| Alice 7 | < | < |')
    // A rectangle grows until it holds every cell that it touches.
    expect(mergeCells(grid, { row: 2, column: 1 }, { row: 2, column: 2 })!.cells.find((cell) => cell.row === 1)).toMatchObject({ rowspan: 2, colspan: 3, markdown: 'Alice 7 8' })
    expect(mergeCells(grid, { row: 0, column: 0 }, { row: 1, column: 0 })).toBeNull()
    expect(serializeTableGrid(setHeaders(grid, { column: false }))).toStartWith('<!-- kw:table v=1 widths=50,25,25 bg=C2:yellow -->')
    expect(resizeColumn(grid, 2, 10)!.widths).toEqual([50, 15, 35])
  })

  test('importers build tables from plain cells', () => {
    const built = tableMarkdown({
      widths: [200, 100],
      rows: [
        [{ markdown: 'Item', header: true }, { markdown: 'Price | tax', header: true }],
        [{ markdown: 'Both', colspan: 2, color: 'green' }],
        [{ markdown: 'x' }],
      ],
    })
    expect(built).toEqual({
      markdown: '<!-- kw:table v=1 widths=67,33 bg=A2:green -->\n| Item | Price \\| tax |\n| --- | --- |\n| Both | < |\n| x |  |',
      lost: [],
    })
    expect(tableMarkdown({ rows: [[{ markdown: 'a', header: true, rowspan: 2 }, { markdown: 'b', header: true }], [{ markdown: 'c', header: true }]] }).lost)
      .toEqual(['header-cells', 'header-rowspan'])
    // A heading row that is shorter than the table is still the heading row.
    expect(tableMarkdown({ rows: [[{ markdown: 'a', header: true }], [{ markdown: 'b' }, { markdown: 'c' }]] }))
      .toEqual({ markdown: '| a |  |\n| --- | --- |\n| b | c |', lost: [] })
  })
})

describe('columns', () => {
  const columns = '<!-- kw:columns v=1 widths=2,1 -->\n\n## Left\n\n```text\n<!-- kw:column -->\n```\n\n<!-- kw:column -->\n\nRight\n<!-- /kw:columns -->\n\nAfter'

  test('show their parts side by side, each with its own blocks', () => {
    const rendered = html(columns)
    expect(rendered).toContain('<div class="kw-columns">')
    expect(rendered).toContain('<div class="kw-column" style="--kw-width:2">')
    expect(rendered).toContain('&lt;!-- kw:column --&gt;')
    expect(rendered).toContain('<p>Right</p>')
    const blocks = annotateBlocks(rendered).blocks
    expect(blocks.map(({ kind, text }) => [kind, text])).toEqual([
      ['heading', 'Left'], ['code', '<!-- kw:column -->'], ['paragraph', 'Right'], ['paragraph', 'After'],
    ])
    // The same blocks without columns have the same ids, so comments stay when text moves into columns.
    const flat = annotateBlocks(html('## Left\n\n```text\n<!-- kw:column -->\n```\n\nRight\n\nAfter')).blocks
    expect(blocks.map(({ id }) => id)).toEqual(flat.map(({ id }) => id))
  })

  test('that are not closed, or hold columns, are shown as written', () => {
    expect(html('<!-- kw:columns v=1 -->\n\na\n\n<!-- kw:column -->\n\nb')).not.toContain('kw-columns')
    expect(html('<!-- kw:columns v=1 -->\n\na\n\n<!-- /kw:columns -->')).not.toContain('kw-columns')
    const nested = html('<!-- kw:columns v=1 -->\n\n<!-- kw:columns v=1 -->\n\na\n\n<!-- kw:column -->\n\nb\n\n<!-- /kw:columns -->')
    expect(nested).toContain('kw:columns v=1 --&gt;')
    expect(nested.match(/class="kw-columns"/g)).toHaveLength(1)
  })

  test('end a paragraph and stay inside the list they stand in', () => {
    const rendered = html('- item\n\n  <!-- kw:columns v=1 -->\n  a\n  <!-- kw:column -->\n  b\n  <!-- /kw:columns -->\n\nnext')
    expect(rendered).toContain('<li>')
    expect(rendered.indexOf('kw-columns')).toBeLessThan(rendered.indexOf('</li>'))
  })

  test('are built from any number of parts', () => {
    expect(columnsMarkdown([{ markdown: 'a', width: 66 }, { markdown: 'b', width: 33 }]))
      .toBe('<!-- kw:columns v=1 widths=9,5 -->\n\na\n\n<!-- kw:column -->\n\nb\n\n<!-- /kw:columns -->')
    expect(columnsMarkdown([{ markdown: 'alone' }])).toBe('alone')
    expect(columnsMarkdown(Array.from({ length: 7 }, (_, index) => ({ markdown: String(index) })))).toContain('4\n\n5\n\n6')
  })
})

describe('status and date', () => {
  test('are inline elements with their words', () => {
    const rendered = createRenderer({ dateTime: { locale: 'ja', dateFormat: 'long' } }).renderMarkdown('It is :status[In \\[progress\\]]{color=yellow} until :date[2026-12-30].').html
    expect(rendered).toContain('<span class="kw-status kw-status-yellow">In [progress]</span>')
    expect(rendered).toContain('<time class="kw-date" datetime="2026-12-30">2026年12月30日</time>')
    expect(annotateBlocks(rendered).blocks).toHaveLength(1)
  })

  test('that say something unknown are shown as written', () => {
    for (const source of [':status[x]{color=pink}', ':status[x]{v=2}', ':date[2026-02-30]', ':date[tomorrow]', '`:status[x]`']) {
      expect(html(source)).not.toContain('kw-')
    }
    expect(html(':status[<img src=x onerror=1>]')).toContain('&lt;img')
  })

  test('are written so that they are read back', () => {
    const label = 'a ] \\ [ b'
    expect(matchStatus(statusMarkdown({ text: label, color: 'red' }))!.value).toEqual({ text: label, color: 'red' })
    expect(statusMarkdown({ text: 'Done' })).toBe(':status[Done]')
    expect(dateMarkdown('2026-12-30T10:00:00+09:00')).toBe(':date[2026-12-30]')
    expect(dateMarkdown('soon')).toBe('')
  })
})

describe('diagrams and embeds', () => {
  const chunk = (type: string, data: string): number[] => {
    const bytes = [...new TextEncoder().encode(data)]
    return [0, 0, 0, bytes.length, ...new TextEncoder().encode(type), ...bytes, 0, 0, 0, 0]
  }
  const png = (keyword: string): Uint8Array => new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, ...chunk('IHDR', 'x'.repeat(13)), ...chunk('tEXt', `${keyword}\0value`)])

  test('a PNG says which program drew it', () => {
    expect(diagramKindOfPng(png('mxfile'))).toBe('drawio')
    expect(diagramKindOfPng(png('application/vnd.excalidraw+json'))).toBe('excalidraw')
    expect(diagramKindOfPng(png('Comment'))).toBeNull()
    expect(diagramKindOfPng(new TextEncoder().encode('mxfile'))).toBeNull()
  })

  test('a diagram is a picture with the program in its title', () => {
    const source = diagramMarkdown({ kind: 'drawio', url: '/assets/1-net.drawio.png', title: 'Net [core]' })
    expect(source).toBe('![Net \\[core\\]](/assets/1-net.drawio.png "kw:drawio v=1")')
    const rendered = html(source)
    expect(rendered).toContain('class="kw-diagram" data-kw-diagram="drawio"')
    expect(rendered).toContain('alt="Net [core]"')
    expect(rendered).not.toContain('title=')
    expect(isDiagramAssetName('1-net.drawio.png')).toBe(true)
    expect(isDiagramAssetName('photo.png')).toBe(false)
    expect(html('![x](javascript:alert(1) "kw:drawio v=1")')).not.toContain('<img')
    expect(diagramsIn(`before ${source} after`)).toEqual([{ from: 7, to: 7 + source.length, kind: 'drawio', url: '/assets/1-net.drawio.png', title: 'Net [core]' }])
  })

  test('a card asks for a frame but never holds one', () => {
    const rendered = html(embedMarkdown({ url: 'https://vimeo.com/76979871', title: 'Talk', frame: true }))
    expect(rendered).toContain('data-kw-frame="https://player.vimeo.com/video/76979871"')
    expect(rendered).toContain('data-kw-frame-host="player.vimeo.com"')
    expect(rendered).toContain('href="https://vimeo.com/76979871"')
    expect(rendered).not.toContain('<iframe')
    // Comments stay on a card when it starts or stops asking for a frame.
    const idsOf = (source: string): string[] => annotateBlocks(html(source)).blocks.map(({ id }) => id)
    expect(idsOf(embedMarkdown({ url: 'https://vimeo.com/76979871', title: 'Talk', frame: true })))
      .toEqual(idsOf(embedMarkdown({ url: 'https://vimeo.com/76979871', title: 'Talk' })))
    expect(html('```embed\nurl: http://example.com\ndisplay: frame\n```')).not.toContain('data-kw-frame')
    expect(html('```embed\nurl: javascript:alert(1)\ndisplay: frame\n```')).not.toContain('<a ')
    expect(html('<iframe src="https://evil.example"></iframe>\n\n<script>alert(1)</script>')).not.toMatch(/<(iframe|script)/)
  })

  test('frames are only for the hosts that were allowed', () => {
    expect(frameTargetOf('https://www.youtube.com/watch?v=dQw4w9WgXcQ')!.src).toBe('https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ')
    expect(frameTargetOf('https://docs.google.com/spreadsheets/d/abcdEFGH/edit#gid=0')!.src).toBe('https://docs.google.com/spreadsheets/d/abcdEFGH/preview')
    expect(frameTargetOf('https://user:pw@example.com/')).toBeNull()
    expect(cleanFrameHost(' Player.Vimeo.com ')).toBe('player.vimeo.com')
    expect(cleanFrameHost('*.example.com')).toBe('*.example.com')
    for (const bad of ['https://example.com', 'example.com/path', 'localhost', '10.0.0.1', '*', 'a b.com', "x.com;frame-src *"]) expect(cleanFrameHost(bad)).toBeNull()
    expect(isFrameHostAllowed('player.vimeo.com', ['player.vimeo.com'])).toBe(true)
    expect(isFrameHostAllowed('evilvimeo.com', ['*.vimeo.com', 'vimeo.com'])).toBe(false)
    expect(isFrameHostAllowed('player.vimeo.com', ['*.vimeo.com'])).toBe(true)
  })

  test('colours and emoji are found by what they look like', () => {
    expect([nearestRichColor('#fffae6'), nearestRichColor('#deebff'), nearestRichColor('#f4f5f7'), nearestRichColor('#ffffff'), nearestRichColor('red')])
      .toEqual(['yellow', 'blue', 'gray', null, null])
    expect(searchEmoji(':smile:')[0]).toEqual({ name: 'smile', emoji: '😄' })
  })
})

describe('editing a card', () => {
  test('keeps what the editor does not show', () => {
    const source = '```embed\nid: talk\nurl: https://vimeo.com/76979871\ntitle: Old\nimage: https://example.com/a.png\n```'
    expect(readEmbedMarkdown(source)).toEqual({ url: 'https://vimeo.com/76979871', title: 'Old', description: '', frame: false })
    expect(updateEmbedMarkdown(source, { url: 'https://vimeo.com/76979871', title: 'New', frame: true }))
      .toBe('```embed\nurl: https://vimeo.com/76979871\ntitle: New\nid: talk\nimage: https://example.com/a.png\ndisplay: frame\n```')
    expect(updateEmbedMarkdown(source, { url: 'https://example.com/b' })).toBe('```embed\nurl: https://example.com/b\n```')
  })
})

describe('settings that are not fully understood', () => {
  test('leave the comment of a table as text', () => {
    for (const settings of ['sort=A', 'align=left', 'bg=A2:teal,A1:red', 'bg=2A:red', 'header=rows', 'header=none,row', 'widths=0,100', 'widths=a', 'widths=50,50 widths=40,60']) {
      const comment = `<!-- kw:table v=1 ${settings} -->`
      expect(parseTableDirective(comment)).toBeNull()
      expect(html(`${comment}\n| a | b |\n| --- | --- |\n| c | d |`)).toContain('&lt;!-- kw:table')
    }
  })

  test('are told apart from those that a table cannot keep', () => {
    const fits = (settings: string): boolean => tableSettingsFit(gridOf(`<!-- kw:table v=1 ${settings} -->\n| a | b |\n| --- | --- |\n| c | < |`), parseTableDirective(`<!-- kw:table v=1 ${settings} -->`)!)
    expect(fits('widths=40,60 bg=A2:red header=column,row')).toBe(true)
    expect(fits('widths=50,25,25')).toBe(false)
    // B2 is part of A2, and there is no third row.
    expect(fits('bg=B2:red')).toBe(false)
    expect(fits('bg=A3:red')).toBe(false)
  })

  test('are noticed for the widths of columns', () => {
    const read = (widths: string) => {
      const lines = [`<!-- kw:columns v=1${widths} -->`, 'a', '<!-- kw:column -->', 'b', '<!-- /kw:columns -->']
      return readColumns((line) => lines[line]!, 0, lines.length)!.widthsFit
    }
    expect([read(''), read(' widths=2,1'), read(' widths=02,1'), read(' widths=10,1'), read(' widths=1,1,1')])
      .toEqual([true, true, true, false, false])
  })

  test('cells beyond the last column are reported, not dropped in silence', () => {
    const cells = (count: number) => Array.from({ length: count }, (_, index) => ({ markdown: `v${index}` }))
    expect(tableMarkdown({ rows: [cells(MAX_TABLE_COLUMNS)] }).lost).toEqual([])
    expect(tableMarkdown({ rows: [cells(MAX_TABLE_COLUMNS + 1)] }).lost).toEqual(['columns'])
    expect(tableMarkdown({ rows: [[...cells(MAX_TABLE_COLUMNS - 1), { markdown: 'wide', colspan: 3 }]] }).lost).toEqual(['columns'])
  })
})

describe('widths of a wide table', () => {
  const row = (count: number) => Array.from({ length: count }, (_, index) => ({ markdown: `v${index}`, ...(index === 0 ? { header: true } : {}) }))
  const built = (count: number, widths: number[]) => tableMarkdown({ rows: [row(count), [{ markdown: 'merged', colspan: 2 }, ...row(count - 2)]], widths }).markdown

  test('are left out when a column would be narrower than one percent, and the rest is kept', () => {
    const even = (count: number): number[] => Array.from({ length: count }, () => 50)
    expect(built(100, even(100))).toContain('widths=1,1,')
    for (const markdown of [built(101, even(101)), built(150, even(150)), built(3, [2000, 2000, 10])]) {
      expect(markdown).not.toContain('widths=')
      expect(html(markdown)).toContain('colspan="2"')
      expect(html(markdown)).not.toContain('kw:table')
    }
  })

  test('cannot be changed where the comment could not say them', () => {
    const grid = (count: number) => gridOf(built(count, []))
    expect(resizeColumn(grid(101), 0, 10)).toBeNull()
    // Sixty columns share the width in ones and twos: none is taken away entirely.
    for (let column = 0; column < 60; column += 1) {
      for (const delta of [10, -10]) {
        const widths = resizeColumn(grid(60), column, delta)?.widths
        expect(widths?.every((width) => width >= 1) ?? true).toBe(true)
      }
    }
    expect(insertColumn(gridOf(built(100, Array.from({ length: 100 }, () => 1))), 0).widths).toBeNull()
  })
})

describe('long and unfinished input', () => {
  // Each of these took minutes while the work grew with the square of the length.
  test('is read once, not once for every opening', () => {
    const table = '<!-- kw:table v=1 -->\n|a|\n|-|\n'
    const started = performance.now()
    for (const source of [
      ':status['.repeat(40_000),
      ':status[a]{'.repeat(25_000),
      `${table}|b|\n${'|^|\n'.repeat(60_000)}`,
      `${table}${'|b|\n'.repeat(40_000)}`,
      `${table}\n`.repeat(8_000),
    ]) renderMarkdown(source)
    expect(splitTableRow(`|${'\\|'.repeat(200_000)}|`)).toHaveLength(1)
    expect(diagramsIn('!['.repeat(100_000))).toEqual([])
    expect(performance.now() - started).toBeLessThan(20_000)
  }, 30_000)
})
