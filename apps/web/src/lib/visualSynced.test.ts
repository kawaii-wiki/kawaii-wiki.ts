import { syncedReferenceMarkdown, syncedSourceMarkdown } from '@kawaii-wiki/core'
import { describe, expect, test } from 'vitest'
import { htmlToMarkdown } from './htmlPaste'
import { insertBlocks } from './visualEditing'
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

  test('keeps an offered block and a reference when they are cut and pasted', () => {
    // What a browser puts on the clipboard for the blocks of the editor.
    const pasted = htmlToMarkdown([...edit(page).children].map((child) => child.outerHTML).join(''))
    expect(pasted).toEqual({ markdown: page.trimEnd(), lost: [] })
  })

  test('puts a reference that is pasted in a callout after the callout', () => {
    const callout = '```callout\ntype: info\ntitle: Note\n\nInside the note.\n```'
    const reference = syncedReferenceMarkdown({ page: PAGE_ID, block: 'efgh5678' })
    const root = edit(`${callout}\n\nAfter the note.\n`)
    document.body.append(root)
    const range = document.createRange()
    range.selectNodeContents(root.querySelector('[data-callout-body] p')!)
    range.collapse(false)
    insertBlocks(root, range, markdownToEditableHtml(reference))
    expect(editableDomToMarkdown(root)).toBe(`${callout}\n\n${reference}\n\nAfter the note.\n`)

    // Plain text still goes where the cursor is.
    insertBlocks(root, range, markdownToEditableHtml('More.'))
    expect(editableDomToMarkdown(root)).toContain('Inside the note.\n\nMore.\n```')
    root.remove()
  })
})
