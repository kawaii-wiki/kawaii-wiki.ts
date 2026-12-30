import { describe, expect, test } from 'bun:test'
import { createRenderer, renderMarkdown } from '../markdown.ts'
import { annotateBlocks, listBlocks, type ContentBlock } from './blocks.ts'
import { followAnchors } from './follow.ts'
import { anchorAt, anchorStateAt, findAnchor, findWords, type AnchorState, type CommentAnchor } from './resolve.ts'

const blocksOf = (markdown: string): ContentBlock[] => listBlocks(renderMarkdown(markdown).html)
const ids = (markdown: string): string[] => blocksOf(markdown).map(({ id }) => id)

/** A comment on `words`, or on the block that contains `inBlock`. */
const commentOn = (markdown: string, words: string, inBlock = words): CommentAnchor => {
  const block = blocksOf(markdown).find(({ text }) => text.includes(inBlock))!
  const start = block.text.indexOf(words)
  return anchorAt({ block, range: { start, end: start + words.length } })
}
const commentOnBlock = (markdown: string, inBlock: string): CommentAnchor =>
  anchorAt({ block: blocksOf(markdown).find(({ text }) => text.includes(inBlock))!, range: null })

interface Seen {
  readonly state: AnchorState
  readonly block?: string
  readonly words?: string
}
const see = (anchor: CommentAnchor, markdown: string): Seen => {
  const place = findAnchor(anchor, blocksOf(markdown))
  return {
    state: anchorStateAt(anchor, place),
    ...(place && { block: place.block.text }),
    ...(place?.range && { words: place.block.text.slice(place.range.start, place.range.end) }),
  }
}
const edit = (anchor: CommentAnchor, ...versions: string[]): CommentAnchor =>
  versions.slice(1).reduce((moved, next, index) => followAnchors([moved], blocksOf(versions[index]!), blocksOf(next))[0]!, anchor)

describe('block ids', () => {
  test('are those of the RFC: heading slugs, hashes with a prefix, and a suffix for repeated content', () => {
    const page = '# Release plan\n\nShip on Friday.\n\n- Write notes\n- Tell people\n\nShip on Friday.\n\n#### Later steps\n\n```js\nship()\n```'
    expect(ids(page)).toEqual([
      'release-plan', 'p-62e5c9', 'li-c83538', 'li-8eaa28', 'p-62e5c9-2', 'later-steps', 'code-8224a4',
    ])
    expect(ids(page)).toEqual(ids(page.replace('Ship on Friday.', 'Ship   on\nFriday.')))
  })

  test('are those of what stands in columns, frames and tables, so comments stay when text moves into them', () => {
    const plain = 'Ship on Friday.\n\n- Write notes'
    const laidOut = [
      '<!-- kw:columns v=1 -->', 'Ship on Friday.', '<!-- kw:column -->', '- Write notes', '<!-- /kw:columns -->', '',
      '<!-- kw:table v=1 bg=A2:blue -->', '| Step |', '| --- |', '| Tell :status[People]{color=blue} |', '',
      '```embed', 'url: https://vimeo.com/76979871', 'title: The talk', 'display: frame', '```',
    ].join('\n')
    expect(blocksOf(laidOut).map(({ kind }) => kind)).toEqual(['paragraph', 'list-item', 'table', 'embed'])
    expect(ids(laidOut).slice(0, 2)).toEqual(ids(plain))
    expect(see(commentOn(plain, 'Friday'), laidOut)).toEqual({ state: 'attached', block: 'Ship on Friday.', words: 'Friday' })
    expect(see(commentOn(laidOut, 'People'), laidOut)).toMatchObject({ state: 'attached', words: 'People' })
  })

  test('take the `id:` of a fence, and otherwise its type and content', () => {
    expect(ids('```callout\nid: Rate_limit\ntype: warning\n\nNot too often\n```')).toEqual(['rate-limit'])
    expect(renderMarkdown('```callout\nid: rate-limit\n\nNot too often\n```').html).not.toContain('id: rate-limit')
    const [callout, other, same] = ids('```callout\nOne\n```\n\n```callout\nTwo\n```\n\n```callout\nOne\n```')
    expect(callout).toMatch(/^callout-[\da-f]{6}$/)
    expect(other).not.toBe(callout)
    expect(same).toBe(`${callout}-2`)
    expect(new Set(ids('```pages\ndocs/a\n```\n\n```pages\ndocs/b\n```')).size).toBe(2)
  })

  test('are found by all of the words around them where those repeat', () => {
    const line = 'Then restart the service and wait until it says that it is ready. '
    const text = `First. ${line.repeat(3)}Last.`
    const second = text.indexOf('restart', text.indexOf('restart') + 1)
    const words = { exact: 'restart', prefix: text.slice(0, second), suffix: text.slice(second + 7) }
    expect(findWords(text, words)?.range).toEqual({ start: second, end: second + 7 })
  })

  test('take only one word from `id:`, so that a sentence stays in the text', () => {
    const sentence = 'id: the employee number is required'
    const { html } = renderMarkdown(`\`\`\`callout\ntype: warning\n${sentence}\nBring a badge.\n\`\`\``)
    expect(html).toContain(sentence)
    expect(html).toContain('wiki-callout-warning')
    expect(html).not.toContain('data-block-id')
    expect(ids(`\`\`\`infobox\ntitle: Pass\n${sentence}\n\`\`\``)[0]).toMatch(/^infobox-[\da-f]{6}$/)
  })

  test('tell the views of Bases apart, whose rows are no text of the page', () => {
    const [first, second, chosen] = blocksOf('```base\nview: v1\n```\n\n```base\nview: v2\n```\n\n```base\nid: plans\nview: v1\n```')
    expect([first, second, chosen]).toMatchObject([{ kind: 'embed', text: '' }, { kind: 'embed', text: '' }, { id: 'plans', kind: 'embed' }])
    expect(first!.id).toMatch(/^base-/)
    expect(second!.id).not.toBe(first!.id)
  })

  test('of headings win over ids that somebody chose, because links use them', () => {
    expect(ids('```callout\nid: setup\n\nHint\n```\n\n## Setup')).toEqual(['setup-2', 'setup'])
  })

  test('nested content is told apart, and a widget or table is one block', () => {
    const page = '- Outer\n  - Inner\n\n1. First\n\n   Second\n\n> Said\n\n| a | b |\n| - | - |\n| 1 | 2 |\n\n```tabs\n# One\nText\n\n- point\n# Two\nMore\n```'
    expect(blocksOf(page).map(({ kind, text }) => [kind, text])).toEqual([
      ['list-item', 'Outer'], ['list-item', 'Inner'], ['list-item', 'First Second'], ['paragraph', 'Said'],
      ['table', 'a b 1 2'], ['embed', expect.stringContaining('point')],
    ])
  })

  test('are written into the HTML once, whatever the text looks like', () => {
    const { html } = renderMarkdown('A `<p class="x">` & "more"\n\n![A cat](/assets/cat.png)\n\n***\n')
    const { html: marked, blocks } = annotateBlocks(html)
    expect(blocks.map(({ text }) => text)).toEqual(['A <p class="x"> & “more”', 'A cat'])
    expect(marked.replace(/ data-block-id="[^"]*"/g, '')).toBe(html)
    expect(annotateBlocks(marked)).toEqual({ html: marked, blocks })
  })

  test('know their line in the source when the renderer is asked for it', () => {
    const { html } = createRenderer({ sourceLines: true }).renderMarkdown('---\ntoc: false\n---\n# A\n\ntext\n\n- one\n- two\n\n```js\n1\n```\n\n```callout\nx\n```')
    expect(listBlocks(html).map(({ line }) => line)).toEqual([3, 5, 7, 8, 10, 14])
    expect(renderMarkdown('# A').html).not.toContain('data-line')
  })
})

const page = `# Operations

The server reads its configuration from the environment before it opens the database.

## Backups

A backup runs every night at two, and copies are kept for thirty days.

- Copies go to the second site
- Somebody checks a copy each month

## Restoring

Stop the server first, then unpack the copy and start the server again.`

describe('finding an anchor on a page that changed unseen', () => {
  const words = commentOn(page, 'every night at two')

  test('the same page has it at the same place', () => {
    expect(see(words, page)).toEqual({ state: 'attached', block: expect.stringContaining('A backup runs'), words: 'every night at two' })
  })

  test('new text before it and around it does not matter', () => {
    const changed = page.replace('# Operations', '# Operations\n\nNew first paragraph.').replace('A backup runs', 'By default, a full backup runs')
    expect(see(words, changed)).toMatchObject({ state: 'attached', words: 'every night at two' })
  })

  test('it moves with its words into another block, but not to the same words in another context', () => {
    expect(see(words, page.replace('A backup runs every night at two, and', 'A backup runs every night at two.\n\nAll'))).toMatchObject({ state: 'attached', block: 'A backup runs every night at two.' })
    const short = commentOn(page, 'copy', 'Somebody checks')
    expect(see(short, page.replace('- Somebody checks a copy each month\n', ''))).toEqual({ state: 'detached' })
  })

  test('words that are gone leave the comment on the block, and a block that is gone detaches it', () => {
    expect(see(words, page.replace('every night at two', 'on Sundays'))).toEqual({ state: 'changed', block: expect.stringContaining('on Sundays') })
    expect(see(words, page.replace(/A backup runs.*\n/, ''))).toEqual({ state: 'detached' })
  })

  test('a comment on a whole block says when the block was edited', () => {
    const block = commentOnBlock(page, 'A backup runs')
    expect(see(block, page)).toMatchObject({ state: 'attached' })
    expect(see(block, page.replace('thirty', 'sixty'))).toMatchObject({ state: 'changed', block: expect.stringContaining('sixty') })
  })

  test('of several similar blocks it takes none rather than the wrong one', () => {
    const hosts = '- Host one: running\n- Host two: running\n- Host ten: running'
    expect(see(commentOnBlock(hosts, 'two'), hosts.replace('- Host two: running\n', ''))).toEqual({ state: 'detached' })
  })

  test('repeated content is told apart by its place', () => {
    const list = 'To do\n\nFirst\n\nTo do\n\nSecond'
    const second = anchorAt({ block: blocksOf(list)[2]!, range: null })
    expect(second.blockId).toMatch(/-2$/)
    expect(findAnchor(second, blocksOf(`New\n\n${list}`))!.block.position).toBe(3)
  })

  test('typographic quotes and dashes do not hide words', () => {
    expect(findWords('He said “yes” – twice…', { exact: '"yes" - twice...', prefix: '', suffix: '' })!.range).toEqual({ start: 8, end: 22 })
  })
})

describe('following an edit', () => {
  const words = commentOn(page, 'every night at two')
  const after = (anchor: CommentAnchor, ...versions: string[]): Seen => see(edit(anchor, page, ...versions), versions.at(-1)!)

  test('the words are followed while they are edited, and keep what they were as the quote', () => {
    const changed = page.replace('every night at two', 'every single night at three')
    const moved = edit(words, page, changed)
    expect(moved).toMatchObject({ quote: 'every night at two', exact: 'every single night at three' })
    expect(see(moved, changed)).toMatchObject({ state: 'changed', words: 'every single night at three' })
  })

  test('a new name for a heading keeps its comments', () => {
    const heading = commentOnBlock(page, 'Restoring')
    const changed = page.replace('Restoring', 'Getting data back')
    expect(see(heading, changed)).toEqual({ state: 'detached' })
    expect(after(heading, changed)).toMatchObject({ state: 'changed', block: 'Getting data back' })
  })

  test('many small edits lead further than one look at the result could', () => {
    const steps = [
      page.replace('A backup runs every night at two, and copies are kept for thirty days.', 'A backup runs every night at two. The copies are kept for a month.'),
      page.replace('A backup runs every night at two, and copies are kept for thirty days.', 'Backups run every night at two. The copies stay for a month.'),
      page.replace('A backup runs every night at two, and copies are kept for thirty days.', 'Backups run on weekdays. We keep the copies for a month.'),
      page.replace('A backup runs every night at two, and copies are kept for thirty days.', 'On weekdays the system is saved. We keep the copies for a month.'),
    ]
    const block = commentOnBlock(page, 'A backup runs')
    expect(see(block, steps.at(-1)!)).toEqual({ state: 'detached' })
    expect(after(block, ...steps)).toMatchObject({ state: 'changed', block: expect.stringContaining('On weekdays') })
  })

  test('a deleted block is not confused with one like it, and an undone deletion brings the comment back', () => {
    const hosts = 'Hosts:\n\n- Host one: running since May\n- Host two: running since May'
    const without = hosts.replace('- Host two: running since May', '')
    const lost = edit(commentOnBlock(hosts, 'two'), hosts, without)
    expect(lost.lost).toBe(true)
    expect(see(lost, without)).toEqual({ state: 'detached' })
    expect(see(edit(lost, without, hosts), hosts)).toMatchObject({ state: 'attached', block: 'Host two: running since May' })
  })

  test('blocks are followed when they are moved, split, joined, or made a list', () => {
    const moved = page.replace(/\n\nA backup runs.*\n/, '\n').concat('\n\nA backup runs every night at two, and the copies are kept for thirty days.')
    expect(after(words, moved)).toMatchObject({ state: 'attached', words: 'every night at two' })
    const list = page.replace('A backup runs', '- A backup runs')
    expect(after(words, list)).toMatchObject({ state: 'attached', words: 'every night at two' })
    const short = 'Alpha beta gamma delta.\n\nEpsilon zeta eta theta iota kappa lambda.'
    const joined = 'Alpha beta gamma delta. Epsilon zeta eta theta iota kappa lambda.'
    for (const word of ['gamma', 'zeta']) {
      const both = edit(commentOn(short, word), short, joined)
      expect(see(both, joined)).toMatchObject({ state: 'attached', words: word })
      expect(see(edit(both, joined, short), short)).toMatchObject({ state: 'attached', words: word })
    }
  })

  test('of repeated blocks it stays with its own', () => {
    const list = 'To do\n\nFirst\n\nTo do\n\nSecond'
    const second = anchorAt({ block: blocksOf(list)[2]!, range: null })
    const next = `To do\n\nTo do\n\nZero\n\n${list}`
    expect(findAnchor(edit(second, list, next), blocksOf(next))!.block.position).toBe(5)
  })

  test('words that were replaced come back with an undo', () => {
    const changed = page.replace('every night at two', 'on Sundays')
    expect(after(words, changed, page)).toMatchObject({ state: 'attached', words: 'every night at two' })
  })

  test('works for text without spaces, and does not cut a character in two', () => {
    const before = '# 運用\n\nバックアップは毎晩二時に実行し、三十日間保存します。\n\n復元するときは、先にサーバーを止めます。'
    const next = before.replace('毎晩二時に', '平日の毎晩三時に😀').replace('# 運用', '# 運用\n\n担当者を決めます。')
    const anchor = edit(commentOn(before, '毎晩二時に実行し'), before, next)
    expect(see(anchor, next)).toMatchObject({ state: 'changed', words: expect.stringContaining('時に😀実行し') })
    const emoji = '状態 😀 良好です'
    const other = edit(commentOn(emoji, '😀 良好'), emoji, emoji.replace('😀', '😁'))
    expect(other.exact).toBe('😁 良好')
  })

  test('an anchor that did not change is the same object, so nothing is written', () => {
    const [same] = followAnchors([words], blocksOf(page), blocksOf(page.replace('second site', 'third site')))
    expect(same).toBe(words)
  })

  test('a page of thousands of blocks is no problem', () => {
    const large = Array.from({ length: 3000 }, (_, index) => `Paragraph ${index} about ${(index * 7919) % 1000}.`)
    const start = performance.now()
    const anchor = edit(commentOnBlock(large.join('\n\n'), 'Paragraph 1500'), large.join('\n\n'), large.map((text) => `${text} More.`).join('\n\n'))
    expect(anchor).toBeDefined()
    expect(performance.now() - start).toBeLessThan(5000)
  })
})
