import { renderMarkdown } from '@kawaii-wiki/core'
import { afterEach, describe, expect, test } from 'vitest'
import { blockActions } from './editorActions'
import { setLocale, type Locale } from './i18n'

const snippets = (): Record<string, string> => {
  const inserted: Record<string, string> = {}
  let current = ''
  const actions = blockActions((markdown) => { inserted[current] = markdown })
  for (const action of actions) {
    current = action.id
    void action.run()
  }
  return inserted
}

describe('text inserted by the editor toolbar', () => {
  afterEach(() => setLocale('en'))

  test.each<Locale>(['en', 'ja'])('renders as the intended block (%s)', (locale) => {
    setLocale(locale)
    const markdown = snippets()
    for (const text of Object.values(markdown)) expect(text).not.toContain('\\n')

    expect(renderMarkdown(markdown.table!).html).toContain('<table>')
    expect(renderMarkdown(markdown.callout!).html).toContain('wiki-callout-body')
    expect(renderMarkdown(markdown.event!).html).toContain('wiki-event-card')
    expect(renderMarkdown(markdown.infobox!).html).toContain('wiki-infobox-row')
    expect(renderMarkdown(markdown.links!).html).toContain('wiki-links')
  })

  test('uses sample text in the interface language', () => {
    setLocale('ja')
    const { table, callout, infobox } = snippets()
    expect(`${table}${callout}${infobox}`).toMatch(/[ぁ-んァ-ヶ一-龠]/)
    expect(table).not.toMatch(/Column|Value/)
  })
})
