import { flushPromises, mount } from '@vue/test-utils'
import { describe, expect, test, vi } from 'vitest'
import { Api } from '@/lib/api'
import type { AssistableEditor, CommentableEditor } from '@/lib/editorComments'
import { anchorOn, blocksOf } from '@/test/comments'

describe('VisualEditor', () => {
  test('serializes edited visual blocks back to Markdown', async () => {
    const VisualEditor = (await import('./VisualEditor.vue')).default
    const wrapper = mount(VisualEditor, {
      props: { modelValue: '# Title\n\nParagraph with **bold** text.\n' },
      attachTo: document.body,
    })
    await flushPromises()

    const editable = wrapper.find('[contenteditable="true"]')
    expect(editable.find('h1').text()).toBe('Title')
    expect(editable.find('strong').text()).toBe('bold')

    editable.element.innerHTML = [
      '<h2>Heading</h2>',
      '<p>Hello <strong>bold</strong> <em>there</em> <code>x</code> <a href="https://example.com">site</a></p>',
      '<ul><li>One</li><li>Two</li></ul>',
      '<p><img src="/api/assets/a.png" alt="diagram"></p>',
    ].join('')
    await editable.trigger('input')

    expect(wrapper.emitted('update:modelValue')?.at(-1)?.[0]).toBe(
      '## Heading\n\nHello **bold** *there* `x` [site](https://example.com)\n\n- One\n- Two\n\n![diagram](/api/assets/a.png)\n',
    )
  })

  test('keeps unsupported Markdown visible as raw editable blocks', async () => {
    const VisualEditor = (await import('./VisualEditor.vue')).default
    const wrapper = mount(VisualEditor, {
      props: {
        modelValue: [
          '```event',
          'title: Sync',
          'start: 2026-07-05 10:00',
          '```',
          '',
          '> quoted note',
          '',
        ].join('\n'),
      },
      attachTo: document.body,
    })
    await flushPromises()

    const editable = wrapper.find('[contenteditable="true"]')
    const rawBlocks = editable.findAll('[data-md-block="raw"]')
    expect(rawBlocks).toHaveLength(2)
    expect(rawBlocks[0]!.text()).toContain('```event')
    expect(rawBlocks[1]!.text()).toBe('> quoted note')

    rawBlocks[1]!.element.textContent = '> updated quote'
    await editable.trigger('input')

    expect(wrapper.emitted('update:modelValue')?.at(-1)?.[0]).toContain('> updated quote\n')
  })

  const caretAt = (node: Node, from: number, to = from): void => {
    const range = document.createRange()
    range.setStart(node, from)
    range.setEnd(node, to)
    document.getSelection()!.removeAllRanges()
    document.getSelection()!.addRange(range)
  }

  test('gives writing help the selected words, and takes its change as a step that can be undone', async () => {
    const VisualEditor = (await import('./VisualEditor.vue')).default
    const wrapper = mount(VisualEditor, { props: { modelValue: 'First part.\n\nSecond part.\n' }, attachTo: document.body })
    await flushPromises()
    const editor = wrapper.vm as unknown as AssistableEditor
    const editable = wrapper.get('[contenteditable="true"]')
    document.getSelection()!.removeAllRanges()
    expect(editor.selectedText()).toBeNull()
    caretAt(editable.element.querySelectorAll('p')[1]!.firstChild!, 0, 'Second'.length)
    expect(editor.selectedText()).toEqual({ from: -1, text: 'Second' })

    editor.apply!('First part.\n\nOther part.\n')
    expect(editable.text()).toContain('Other part.')
    expect(wrapper.emitted('update:modelValue')?.at(-1)?.[0]).toBe('First part.\n\nOther part.\n')
    await editable.trigger('keydown', { key: 'z', ctrlKey: true })
    expect(editable.text()).toContain('Second part.')
    expect(wrapper.emitted('update:modelValue')?.at(-1)?.[0]).toBe('First part.\n\nSecond part.\n')
    wrapper.unmount()
  })

  test('puts a mention where the @ was typed', async () => {
    const id = '11111111-1111-4111-8111-111111111111'
    const mentions = vi.spyOn(Api, 'mentions').mockResolvedValue({ users: [{ id, name: 'Rita' }], pages: [] })
    const VisualEditor = (await import('./VisualEditor.vue')).default
    const wrapper = mount(VisualEditor, { props: { modelValue: 'Ask @Ri today\n', mentionPath: 'docs/deploy' }, attachTo: document.body })
    await flushPromises()
    const editable = wrapper.get('[contenteditable="true"]')
    caretAt(editable.element.querySelector('p')!.firstChild!, 'Ask @Ri'.length)
    await editable.trigger('input')
    await vi.waitFor(() => expect(wrapper.findAll('[role="option"]')).toHaveLength(1))
    expect(mentions).toHaveBeenCalledWith('docs/deploy', 'Ri', 'page')
    await editable.trigger('keydown', { key: 'Enter' })
    await flushPromises()
    expect(wrapper.emitted('update:modelValue')?.at(-1)?.[0]).toBe(`Ask [@Rita](/_u/${id}) today\n`)
    mentions.mockRestore()
  })

  test('says which saved text the cursor or the selection is in', async () => {
    const page = '# Title\n\n- Ask the **operator** first\n- Then wait\n'
    const VisualEditor = (await import('./VisualEditor.vue')).default
    const wrapper = mount(VisualEditor, { props: { modelValue: page, comments: { blocks: blocksOf(page), marks: [] } }, attachTo: document.body })
    const editor = wrapper.vm as unknown as CommentableEditor
    const [first, second] = wrapper.element.querySelectorAll('li')
    caretAt(second!.firstChild!, 2)
    expect(editor.currentPlace()).toEqual({ blockId: anchorOn(page, 'Then wait').blockId })
    caretAt(first!.querySelector('strong')!.firstChild!, 0, 'operator'.length)
    expect(editor.currentPlace()).toEqual({ blockId: anchorOn(page, 'Ask').blockId, exact: 'operator', prefix: 'Ask the ', suffix: ' first' })
    document.getSelection()!.removeAllRanges()
    expect(editor.currentPlace()).toBeNull()
  })

  test('tells apart what the page says more than once', async () => {
    const page = [
      '- Restart the service', '- Restart the service', '',
      'Clear the cache, then the cache of the proxy.', '',
      '- Restart the service', '  - Restart the service', '  - Clear the cache, and the cache', '',
      '```callout', 'type: warning', 'title: Restart', '', 'Restart the service', '', 'the cache and the cache', '```', '',
      'Restart the service', '',
    ].join('\n')
    const blocks = blocksOf(page)
    const VisualEditor = (await import('./VisualEditor.vue')).default
    const wrapper = mount(VisualEditor, { props: { modelValue: page, comments: { blocks, marks: [] } }, attachTo: document.body })
    await flushPromises()
    const editor = wrapper.vm as unknown as CommentableEditor
    const pieces: Text[] = []
    const walker = document.createTreeWalker(wrapper.get('[contenteditable="true"]').element, NodeFilter.SHOW_TEXT)
    while (walker.nextNode()) pieces.push(walker.currentNode as Text)
    const placesOf = (words: string) => pieces.flatMap((node) =>
      [...node.data.matchAll(new RegExp(words, 'g'))].map(({ index }) => {
        caretAt(node, index, index + words.length)
        const place = editor.currentPlace()!
        caretAt(node, index)
        expect(editor.currentPlace()).toEqual({ blockId: place.blockId })
        const block = blocks.find(({ id }) => id === place.blockId)!
        // Going to a comment on these words selects the place it was written at.
        editor.showMark({ threadId: 'c', block, exact: place.exact!, prefix: place.prefix!, suffix: place.suffix! })
        const { startContainer, startOffset } = document.getSelection()!.getRangeAt(0)
        expect([startContainer, startOffset]).toEqual([node, index])
        expect(place.exact).toBe(words)
        return [block.position, place.prefix!.length]
      }))
    expect(blocks.map(({ kind }) => kind)).toEqual(['list-item', 'list-item', 'paragraph', 'list-item', 'list-item', 'list-item', 'embed', 'paragraph'])
    expect(placesOf('Restart the service')).toEqual([[0, 0], [1, 0], [3, 0], [4, 0], [6, 'Restart '.length], [7, 0]])
    expect(placesOf('the cache')).toEqual([[2, 6], [2, 22], [5, 6], [5, 21], [6, 28], [6, 42]])
  })
})
