import { syncedReferenceMarkdown, syncedSourceMarkdown } from '@kawaii-wiki/core'
import { describe, expect, test } from 'vitest'
import { editableDomToMarkdown, markdownToEditableHtml, sourceFallbacks } from './visualMarkdown'

const PAGE_ID = '0b1f3c1a-2f3e-4f7b-9d1a-5a3f9c2b7e11'
const edit = (markdown: string): HTMLElement => {
  const root = document.createElement('div')
  root.innerHTML = markdownToEditableHtml(markdown)
  return root
}

const page = [
  'Intro',
  syncedSourceMarkdown('abcd1234', '## Heading\n\nShared **text**\n\n- one\n- two'),
  syncedReferenceMarkdown({ page: PAGE_ID, block: 'efgh5678' }),
  'Outro',
  '',
].join('\n\n').replace(/\n+$/, '\n')

describe('synced blocks in the visual editor', () => {
  test('are written back exactly as they were stored', () => {
    const root = edit(page)
    expect(sourceFallbacks(root)).toBe(0)
    expect(editableDomToMarkdown(root)).toBe(page)
  })

  test('lets the text of an offered block be changed, and keeps it offered', () => {
    const root = edit(page)
    root.querySelector('.kw-synced-source p')!.textContent = 'Changed'
    expect(editableDomToMarkdown(root)).toContain(syncedSourceMarkdown('abcd1234', '## Heading\n\nChanged\n\n- one\n- two'))
  })

  test('shows a reference as one thing that is not written in here', () => {
    const root = edit(page)
    const reference = root.querySelector('[data-md-block="synced"]')!
    expect(reference.getAttribute('contenteditable')).toBe('false')
    expect(reference.getAttribute('data-kw-synced-page')).toBe(PAGE_ID)
    // Whatever is shown inside it is not what is saved.
    reference.innerHTML = '<p>The text of another page</p>'
    expect(editableDomToMarkdown(root)).toBe(page)
  })

  test('keeps what it cannot show as such as its source', () => {
    const broken = '```synced\npage: not-an-id\n```\n'
    expect(editableDomToMarkdown(edit(broken))).toBe(broken)
    const unclosed = '<!-- kw:synced v=1 id=abcd1234 -->\n\ntext\n'
    expect(editableDomToMarkdown(edit(unclosed))).toBe(unclosed)
  })
})
