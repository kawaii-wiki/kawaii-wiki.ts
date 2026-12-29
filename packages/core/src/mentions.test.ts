import { describe, expect, test } from 'bun:test'
import { extractMentionedUserIds, renderMarkdown } from './markdown.ts'
import { commentParts, mentionedHandles, mentionedUserIds, pageMention, userMention } from './mentions.ts'

const ana = { id: '7d3f', name: 'Ana [Ops] Silva' }

describe('mentions', () => {
  test('name one account or page, whatever characters a name has', () => {
    expect(userMention(ana)).toBe('[@Ana Ops Silva](/_u/7d3f)')
    expect(pageMention({ path: 'ガイド/start', title: 'Start\nhere]' })).toBe('[Start here](/ガイド/start)')
    expect(mentionedUserIds(`${userMention(ana)} and ${userMention({ id: 'a/b)', name: 'Odd' })}`)).toEqual(['7d3f', 'a/b)'])
  })

  test('comments are split into text and links within the wiki', () => {
    const body = `Ask ${userMention(ana)}, see ${pageMention({ path: 'docs/a', title: 'Page A' })} or [site](https://example.com) @bob`
    expect(commentParts(body)).toEqual([
      { type: 'text', text: 'Ask ' },
      { type: 'user', text: '@Ana Ops Silva', id: '7d3f' },
      { type: 'text', text: ', see ' },
      { type: 'page', text: 'Page A', path: 'docs/a' },
      { type: 'text', text: ' or [site](https://example.com) @bob' },
    ])
    expect(commentParts('[x](//example.com) [y](/_admin)')).toEqual([{ type: 'text', text: '[x](//example.com) [y](/_admin)' }])
    expect(commentParts('')).toEqual([])
  })

  test('typed names are told apart from chosen ones', () => {
    expect(mentionedHandles(`Hi @Alice, @alice, and @bob.b ${userMention(ana)}. Ask @carol.`)).toEqual(['alice', 'bob.b', 'carol'])
  })

  test('a page mentions people in its text, but not in its code', () => {
    const page = `# Team\n\n- ${userMention(ana)}\n\n\`[@No](/_u/no)\`\n\n\`\`\`\n[@No](/_u/no)\n\`\`\`\n\n[No at sign](/_u/no)`
    expect(extractMentionedUserIds(page)).toEqual(['7d3f'])
    expect(renderMarkdown(userMention(ana)).html).toContain('<a href="/_u/7d3f">@Ana Ops Silva</a>')
  })
})
