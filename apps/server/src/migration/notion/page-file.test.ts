import { describe, expect, test } from 'bun:test'
import { parseHtmlPage } from './html.ts'
import { parseMarkdownPage, relationsOf } from './markdown.ts'
import type { PageFileContext } from './page-file.ts'

const context: PageFileContext = { note: () => {}, link: (href) => href, image: (src) => src, columns: [], computed: false }

describe('a page file of a Notion export', () => {
  test('takes a value as a relation only when nothing else stands in it', () => {
    const related = relationsOf('Plan (draft) (Plan%20(draft).md), Notes, old (old.csv)', context)
    expect(related?.map((part) => (part.t === 'text' ? part.v : part.t))).toEqual(['link', ', ', 'link'])
    expect(relationsOf('See Plan (plan.md) for the dates', context)).toBeNull()
    expect(relationsOf('(plan.md)', context)).toBeNull()
  })

  // Each would take minutes if its work grew with the square of its length.
  test('reads very many formulas, lists and unfinished brackets in the time that their length takes', () => {
    const formulas = parseMarkdownPage('# T\n\n' + '$$\nx\n$$\n\n'.repeat(5_000), context)
    expect(formulas.blocks).toHaveLength(5_000)

    const lists = parseHtmlPage(`<article><h1 class="page-title">T</h1><div class="page-body">${'<ul><li>a</li></ul>'.repeat(20_000)}</div></article>`, context)
    expect(lists.blocks).toHaveLength(1)
    expect(lists.blocks[0]).toMatchObject({ t: 'list', ordered: false })

    expect(relationsOf(`${'word '.repeat(200_000)}(`, context)).toBeNull()
  }, 20_000)
})
