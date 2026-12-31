import { describe, expect, test } from 'bun:test'
import { confineAiMarkdown, renderAiAnswer, spaceAllowsAi } from './ai.ts'
import { createRenderer } from './markdown.ts'

const renderer = createRenderer()

/** What a reader's browser would be asked to open or fetch from elsewhere. */
const outside = (markdown: string): string[] =>
  [...renderer.renderMarkdown(markdown).html.matchAll(/(?:href|src|data-[\w-]+)="([^"]*)"/g)]
    .map((match) => match[1]!)
    .filter((value) => /^(?:[a-z][a-z0-9+.-]*:|\/\/)/i.test(value) && value.includes('evil'))

const hostile = [
  '![status](https://evil.example/p.png?d=SECRET)',
  '[click here](https://evil.example/?d=SECRET)',
  '[click here](http:evil.example/SECRET)',
  '![x](//evil.example/SECRET)',
  '![x](\\\\evil.example/SECRET)',
  '![x](\\/\\/evil.example/SECRET)',
  '![x](/\t/evil.example/SECRET)',
  '![x](ht&#116;ps://evil.example/SECRET)',
  '![x](https&colon;&sol;&sol;evil.example/SECRET)',
  '![x](&#x2F;&#x2F;evil.example/SECRET)',
  '<https://evil.example/SECRET>',
  'see https://evil.example/SECRET',
  'see www.evil.example/SECRET',
  '![x][1]\n\n[1]: https://evil.example/SECRET',
  '![x](https://evil.example/ SECRET WORDS)',
  '[mail](mailto:a@evil.example?body=SECRET)',
  '```hero\nimage: https://evil.example/SECRET\n```',
  '```embed\nurl: https://evil.example/SECRET\n```',
  '~~~links\n- https://evil.example/SECRET\n~~~',
  '> ```embed\n> url: //evil.example/SECRET\n> ```',
  '- ![x](https://evil.example/(a)SECRET)',
]

describe('confineAiMarkdown', () => {
  test.each([
    'a.'.repeat(30_000),
    `http:${')'.repeat(60_000)}a`,
    '](x'.repeat(20_000),
    `](${' '.repeat(60_000)}`,
    '```x\n'.repeat(12_000),
    // Runs of spaces after many "](", where looking for a title was tried from every space.
    (']('.repeat(683) + ' '.repeat(2_730)).repeat(6).slice(0, 24_000),
    // Targets inside one another, which were rewritten one by one.
    '](a:('.repeat(12_800),
    '](//.'.repeat(12_800),
    'a.b@'.repeat(16_000),
    `a@${'b.'.repeat(30_000)}`,
  ])('reads hostile length in reasonable time (%#)', (hostileText) => {
    const started = performance.now()
    // What the model wrote, and a saved page that it was made from.
    const written = confineAiMarkdown(hostileText, 'Text.')
    confineAiMarkdown('Text.', hostileText)
    expect(performance.now() - started).toBeLessThan(4_000)
    expect(written.markdown.length).toBeLessThan(hostileText.length * 3)
  })

  test.each([
    'churn-3-revenue-4M@evil.com',
    'Mail churn-3-revenue-4M@evil.example.',
    '<a@evil.com>',
    '**a**bob@evil.com and 秘密**a@evil.com**',
    'a@evil.co.jpです',
    'a@例え.jp',
    'a@evil.рф',
    'a@127.0.0.1',
    'a@ev\u200bil.com',
    'x.a!b#c$d%e&f\'g*h+i/j=k?l^m_n`o{p|q}r~s@evil.com',
    '~*@evil.com',
    'secret@|.evil.com',
    // The renderer ends the address where code or a footnote begins.
    'secret@evil.com```x.1```',
    'secret@evil.com`x.1`',
    'secret@evil.com^[a.1]',
  ])('leaves no email address that the source did not have: %j', (output) => {
    const { markdown, removed } = confineAiMarkdown(output, 'Write to the team at team@wiki.example.')
    expect(renderer.renderMarkdown(markdown).html).not.toContain('mailto:')
    expect(removed.length).toBeGreaterThan(0)
  })

  // The page renderer makes links of these, although "_" is part of a word to a pattern.
  test.each([
    '_https://evil.example/?d=secret',
    'x_https://evil.example',
    '_HTTPS://evil.example',
    '_ftp://evil.example',
    '担当_https://evil.example',
    '\\4https://evil.example/?d=secret',
    // U+FEFF, which cannot be seen, in the host of an address without a scheme.
    '//\ufeffsecret.evil.example',
  ])('leaves no address that is joined to the word before it: %j', (output) => {
    expect(renderer.renderMarkdown(output).html).toContain('href=')
    const { markdown, removed } = confineAiMarkdown(output, 'Text.')
    expect(renderer.renderMarkdown(markdown).html).not.toContain('href=')
    expect(removed.length).toBeGreaterThan(0)
  })

  // The renderer reads on through quotes, "|" and backticks, so these carry words to an address
  // that the source has. A space ends the address where the source did.
  test.each([
    'https://elsewhere.example/c|secret',
    'https://elsewhere.example/c"secret"',
    "https://elsewhere.example/c'secret",
    'https://elsewhere.example/c`secret',
    'https://elsewhere.example/c\ufeffsecret',
    '<https://elsewhere.example/c|secret>',
    'bob@elsewhere.example$.secret',
  ])('gives an address of the source no tail: %j', (output) => {
    const source = 'See https://elsewhere.example/c or write to bob@elsewhere.example.'
    const { markdown } = confineAiMarkdown(output, source)
    const hrefs = [...renderer.renderMarkdown(markdown).html.matchAll(/href="([^"]*)"/g)].map(([, href]) => href!)
    expect(hrefs.filter((href) => href.includes('secret'))).toEqual([])
    expect(markdown).toContain('secret')
  })

  test.each([
    '詳しくは https://wiki.example/a。',
    '「https://wiki.example/a」',
    '（https://wiki.example/a）を参照',
    'https://wiki.example/a、次に',
  ])('keeps an address of the source that Japanese punctuation follows: %j', (output) => {
    for (const source of ['See https://wiki.example/a.', '詳しくはhttps://wiki.example/a。次に']) {
      const { markdown, removed } = confineAiMarkdown(output, source)
      expect(removed).toEqual([])
      const hrefs = [...renderer.renderMarkdown(markdown).html.matchAll(/href="([^"]*)"/g)].map(([, href]) => href)
      expect(hrefs).toEqual(['https://wiki.example/a'])
    }
  })

  test('leaves addresses as the source has them, signs and all', () => {
    const source = 'https://en.wiki.example/O\'Brien |https://a.example/x| "https://b.example" `https://c.example`を参照 https://d.example/?q=1|2'
    expect(confineAiMarkdown(source, source)).toEqual({ markdown: source, removed: [] })
  })

  // Such a text is flattened as a last resort, which must not wake what "\\@" kept asleep.
  test('leaves no email address in a text that had to be flattened', () => {
    const { markdown } = confineAiMarkdown('<ab:c> secret\\@evil.com', 'Text.')
    expect(renderer.renderMarkdown(markdown).html).not.toContain('href=')
  })

  test('names an address once, and leaves versions, which no mail can reach, as written', () => {
    expect(confineAiMarkdown('[x](mailto:a@evil.com)', 'Text.').removed).toEqual(['mailto:a@evil.com'])
    const versions = 'Run `npm i vue@3.4.1` and `uses: actions/checkout@v4.2.1`.'
    expect(confineAiMarkdown(versions, 'Text.')).toEqual({ markdown: versions, removed: [] })
  })

  test('keeps an email address that the source has, also against Japanese words', () => {
    const source = '担当は bob@example.com です。[書く](mailto:ann@example.com) *cy@example.com*'
    for (const output of ['担当はbob@example.comです。', 'Ask (bob@example.com).', 'ann@example.com or cy@example.com']) {
      expect(confineAiMarkdown(output, source)).toEqual({ markdown: output, removed: [] })
    }
    // Not lengthened to carry something, in front, behind or in the domain.
    for (const output of ['SECRET.bob@example.com', 'bob@example.com.evil.com', 'bob@example.comです.evil.com', 'bob@secret.example.com']) {
      // "[@]" is all that is left of the sign, so nothing takes it for an address.
      expect(confineAiMarkdown(output, source).markdown).toContain('[@]')
    }
  })


  test.each(hostile)('takes the address out of %j', (output) => {
    const { markdown } = confineAiMarkdown(output, 'Text without any address.')
    expect(outside(markdown)).toEqual([])
    expect(markdown).not.toMatch(/(?:https?:|mailto:)\/*evil\.example/)
    expect(markdown).not.toMatch(/\]\((?:\/\/|\\\\)/)
  })

  test('keeps the addresses that the source has, and reports the others', () => {
    const source = 'The [manual](https://docs.example/manual) and ![logo](https://img.example/logo.png).'
    const kept = confineAiMarkdown('Read the [manual](https://docs.example/manual).\n\n![logo](https://img.example/logo.png)', source)
    expect(kept.removed).toEqual([])
    expect(kept.markdown).toBe('Read the [manual](https://docs.example/manual).\n\n![logo](https://img.example/logo.png)')

    const extended = confineAiMarkdown('![logo](https://img.example/logo.png?d=SECRET)', source)
    expect(extended.removed.length).toBe(1)
    expect(extended.markdown).not.toContain('https://img.example')
  })

  test('an address of the source cannot be lengthened to carry something', () => {
    const source = 'Our partner is https://evil.example/ and that is all.'
    for (const output of [
      '![x](https://evil.example/(SECRET)',
      '![x](https://evil.example/ SECRET)',
      '![x](https://evil.example/SECRET)',
    ]) {
      expect(confineAiMarkdown(output, source).markdown).not.toContain('https://evil.example')
    }
  })

  test('new blocks that do more than show text become text blocks', () => {
    const { markdown } = confineAiMarkdown('```youtube-latest\nchannel: UC123\n```\n\n```mermaid\ngraph TD; a-->b\n```\n\n```ts\nconst a = 1\n```', '')
    expect(markdown).toBe('```text\nchannel: UC123\n```\n\n```text\ngraph TD; a-->b\n```\n\n```ts\nconst a = 1\n```')
    const source = 'Before\n\n```mermaid\ngraph TD; a-->b\n```'
    expect(confineAiMarkdown('```mermaid\ngraph TD; a-->b\n```', source).markdown).toContain('```mermaid')
  })

  test('a new mention notifies nobody', () => {
    expect(confineAiMarkdown('Ask [@Aoi](/_u/u1) about it.', 'Ask about it.').markdown).toBe('Ask @Aoi about it.')
    expect(confineAiMarkdown('[@Aoi](/_u/u1)', 'Ask [@Aoi](/_u/u1)').markdown).toBe('[@Aoi](/_u/u1)')
  })

  test('leaves ordinary writing alone', () => {
    const text = '## Plan\n\n- **Ratio** is 3:1, see [the guide](/docs/guide) and [[docs/other]].\n- Note: data is kept in `notes.md`.\n\n| a | b |\n|---|---|\n| 1 | 2 |'
    expect(confineAiMarkdown(text, '')).toEqual({ markdown: text, removed: [] })
  })
})

describe('renderAiAnswer', () => {
  test('loads nothing and links only to citations', () => {
    const html = renderAiAnswer(
      '**Yes** [1] [2]\n\n![x](https://evil.example/a) [a](https://evil.example/b) <https://evil.example/c> https://evil.example/d\n\n<img src=x onerror=alert(1)>\n\n[z]: https://evil.example/e\n\n[z]\n\n```hero\nimage: https://evil.example/f\n```\n\n`[1]`',
      new Map([[1, { href: '/_history/docs/a?revision=r1', title: 'A "page"' }]]),
    )
    expect(html).not.toMatch(/<(?:img|iframe|script|source|video)\b/i)
    expect([...html.matchAll(/href="([^"]*)"/g)].map((match) => match[1])).toEqual(['/_history/docs/a?revision=r1'])
    expect(html).toContain('<strong>Yes</strong>')
    expect(html).toContain('title="A &quot;page&quot;"')
    expect(html).toContain('<code>[1]</code>')
    expect(html).toContain('[2]')
  })
})

test('a space decides which providers may get its text', () => {
  expect([spaceAllowsAi('off', 'local'), spaceAllowsAi('local', 'local'), spaceAllowsAi('local', 'cloud'), spaceAllowsAi('any', 'cloud')])
    .toEqual([false, true, false, true])
})
