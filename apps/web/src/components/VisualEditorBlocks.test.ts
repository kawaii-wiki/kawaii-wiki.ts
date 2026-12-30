/** The blocks of the visual editor, worked with the keyboard. */
import { flushPromises, mount } from '@vue/test-utils'
import { afterEach, describe, expect, test } from 'vitest'
import AssetPicker from './AssetPicker.vue'
import EditorToolbar from './EditorToolbar.vue'
import RichBlockDialogs from './RichBlockDialogs.vue'
import VisualEditor from './VisualEditor.vue'

const TABLE = 'Before\n\n| a | b |\n| --- | --- |\n| c | d |\n\nAfter\n'

const open = (modelValue: string) => {
  const wrapper = mount(VisualEditor, { props: { modelValue }, attachTo: document.body })
  const editor = wrapper.get<HTMLElement>('.visual-editor')
  const markdown = (): string => String(wrapper.emitted('update:modelValue')?.at(-1)?.[0] ?? modelValue)
  const caretIn = async (selector: string, offset = 0): Promise<void> => {
    const node = editor.element.querySelector(selector)!.firstChild!
    const range = document.createRange()
    range.setStart(node, offset)
    range.collapse(true)
    document.getSelection()!.removeAllRanges()
    document.getSelection()!.addRange(range)
    document.dispatchEvent(new Event('selectionchange'))
    await flushPromises()
  }
  const caretText = (): string | null => document.getSelection()!.anchorNode?.textContent ?? null
  const press = async (key: string, init: Partial<KeyboardEventInit> = {}): Promise<boolean> => {
    const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init })
    editor.element.dispatchEvent(event)
    await flushPromises()
    return event.defaultPrevented
  }
  const tool = async (label: string): Promise<void> => {
    await wrapper.findAll('[role="toolbar"] button').find((button) => button.text() === label)!.trigger('click')
    await flushPromises()
  }
  return { wrapper, editor, markdown, caretIn, caretText, press, tool }
}

/** An editor in which nobody has clicked yet. */
const untouched = async (modelValue: string) => {
  document.getSelection()!.removeAllRanges()
  const opened = open(modelValue)
  await flushPromises()
  return opened
}

/** A paste or a drop of HTML; `defaultPrevented` says that the browser did not put it in itself. */
const transfer = async (target: Element, type: 'paste' | 'drop', html: string, text = ''): Promise<boolean> => {
  const event = new Event(type, { bubbles: true, cancelable: true })
  const data = { getData: (kind: string) => (kind === 'text/html' ? html : kind === 'text/plain' ? text : ''), files: [], items: [], types: ['text/html'] }
  Object.defineProperty(event, type === 'paste' ? 'clipboardData' : 'dataTransfer', { value: data })
  target.dispatchEvent(event)
  await flushPromises()
  return event.defaultPrevented
}

describe('blocks of the visual editor', () => {
  afterEach(() => { document.body.innerHTML = '' })

  test('moves between the cells of a table with Tab, and leaves the editor after Escape', async () => {
    const { caretIn, caretText, press } = open(TABLE)
    await caretIn('th')
    expect(await press('Tab')).toBe(true)
    expect(caretText()).toBe('b')
    expect(await press('Tab')).toBe(true)
    expect(caretText()).toBe('c')
    expect(await press('Tab', { shiftKey: true })).toBe(true)
    expect(caretText()).toBe('b')
    expect(await press('Enter')).toBe(true)
    expect(caretText()).toBe('d')
    expect(await press('Tab')).toBe(true)
    expect(caretText()).toBe('After')

    await caretIn('td')
    await press('Escape')
    expect(await press('Tab')).toBe(false)
  })

  test('changes a table with its tools, reached with Alt+F10, and undoes it', async () => {
    const { wrapper, markdown, caretIn, press, tool } = open(TABLE)
    await flushPromises()
    expect(wrapper.find('[role="toolbar"][aria-label="Table tools"]').exists()).toBe(false)
    await caretIn('td')
    expect(await press('F10', { altKey: true })).toBe(true)
    const bar = wrapper.get('[role="toolbar"][aria-label="Table tools"]')
    expect(document.activeElement?.textContent).toBe('Add row above')
    expect(bar.findAll('button[tabindex="0"]')).toHaveLength(1)
    await bar.trigger('keydown', { key: 'ArrowRight' })

    await tool('Add row below')
    expect(markdown()).toBe('Before\n\n| a | b |\n| --- | --- |\n| c | d |\n|  |  |\n\nAfter\n')
    expect(wrapper.findAll('[role="status"]').map((status) => status.text())).toContain('Add row below. The cursor is in row 2, column 1.')
    await tool('Header column')
    expect(markdown()).toContain('<!-- kw:table v=1 header=row,column -->')
    await press('z', { ctrlKey: true })
    expect(markdown()).not.toContain('kw:table')
    await press('z', { ctrlKey: true })
    expect(markdown()).toBe(TABLE)
    await press('z', { ctrlKey: true, shiftKey: true })
    expect(markdown()).toContain('|  |  |')

    await caretIn('td')
    await tool('Merge right')
    // What the two cells said stays in the one that remains.
    expect(markdown()).toContain('| c d | < |')
    await tool('Split cell')
    expect(markdown()).toContain('| c d |  |')
  })

  test('inserts columns from the "/" menu with the keyboard', async () => {
    const { wrapper, editor, markdown, caretIn, press } = open('Text\n\n/colu\n')
    await caretIn('p:nth-of-type(2)', '/colu'.length)
    await editor.trigger('input')
    const options = wrapper.findAll('[role="option"]')
    expect(options.map((option) => option.attributes('aria-selected'))).toEqual(['true'])
    expect(editor.attributes('aria-activedescendant')).toBe(options[0]!.attributes('id'))
    expect(await press('Enter')).toBe(true)
    expect(markdown()).toBe('Text\n\n<!-- kw:columns v=1 -->\n\nLeft column\n\n<!-- kw:column -->\n\nRight column\n\n<!-- /kw:columns -->\n')
    expect(wrapper.find('[role="listbox"]').exists()).toBe(false)
    expect(wrapper.get('[role="toolbar"]').attributes('aria-label')).toBe('Column tools: Column 1 of 2')
  })

  test('changes a label with Enter and takes it away with Delete', async () => {
    const { wrapper, editor, markdown } = open('State :status[Draft]{color=yellow} today\n')
    await flushPromises()
    const chip = (): HTMLElement => editor.element.querySelector<HTMLElement>('.kw-status')!
    chip().focus()
    chip().dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
    await flushPromises()
    const dialog = document.querySelector<HTMLElement>('[role="dialog"]')!
    const input = dialog.querySelector<HTMLInputElement>('input')!
    expect(input.value).toBe('Draft')
    input.value = 'Done'
    input.dispatchEvent(new Event('input'))
    dialog.querySelector('form')!.dispatchEvent(new Event('submit', { cancelable: true }))
    await flushPromises()
    await flushPromises()
    expect(markdown()).toBe('State :status[Done]{color=yellow} today\n')

    chip().focus()
    chip().dispatchEvent(new KeyboardEvent('keydown', { key: 'Delete', bubbles: true, cancelable: true }))
    await flushPromises()
    expect(markdown()).toBe('State  today\n')
    wrapper.unmount()
  })

  const BLOCK = '<!-- kw:synced v=1 id=abcd1234 -->\n\nShared words\n\n<!-- /kw:synced -->'
  /** The block and a line after it, with a selection from the first words of the block to a place in that line. */
  const selectPastBlock = async (into = 0) => {
    const opened = await untouched(`${BLOCK}\n\nPrivate line\n\nThe end\n`)
    const frame = opened.editor.element.querySelector<HTMLElement>('.kw-synced-source')!
    const words = frame.querySelector('p')!.firstChild!
    document.getSelection()!.setBaseAndExtent(words, 0, frame.nextElementSibling!.firstChild!, into)
    const edit = async (inputType: string, leaves: () => void): Promise<void> => {
      opened.editor.element.dispatchEvent(new InputEvent('beforeinput', { inputType, bubbles: true, cancelable: true }))
      leaves()
      opened.editor.element.dispatchEvent(new InputEvent('input', { inputType, bubbles: true }))
      await flushPromises()
    }
    return { ...opened, frame, words, edit }
  }

  test('never takes the next line into an offered block that is deleted or typed over', async () => {
    for (const inputType of ['deleteByCut', 'deleteContentForward']) {
      const { markdown, frame, words, edit, wrapper } = await selectPastBlock()
      const clipboard = frame.outerHTML
      // The selection ends with the block, so the browser leaves the next line where it is.
      await edit(inputType, () => {
        expect(document.getSelection()!.focusNode).toBe(words)
        frame.innerHTML = '<p><br></p>'
      })
      expect([inputType, markdown()]).toEqual([inputType, 'Private line\n\nThe end\n'])
      // Pasted back, it is the same block again.
      const end = document.createRange()
      end.selectNodeContents(document.querySelector('.visual-editor')!.lastElementChild!)
      end.collapse(false)
      document.getSelection()!.removeAllRanges()
      document.getSelection()!.addRange(end)
      await transfer(wrapper.get('.visual-editor').element, 'paste', clipboard, 'Shared words')
      expect(markdown()).toBe(`Private line\n\nThe end\n\n${BLOCK}\n`)
      wrapper.unmount()
    }

    const { markdown, frame, edit } = await selectPastBlock()
    await edit('insertText', () => { frame.querySelector('p')!.textContent = 'New words' })
    expect(markdown()).toBe(`${BLOCK.replace('Shared words', 'New words')}\n\nPrivate line\n\nThe end\n`)
  })

  test('takes away the frame of an offered block that a deletion took all of, around what is left', async () => {
    const { markdown, frame, edit } = await selectPastBlock('Private '.length)
    await edit('deleteContentBackward', () => { frame.innerHTML = '<p>line</p>'; frame.nextElementSibling!.remove() })
    expect(markdown()).toBe('line\n\nThe end\n')
  })

  test('takes the frame away from text that is typed or composed over a whole block and more', async () => {
    const typed = await selectPastBlock('Private '.length)
    await typed.edit('insertText', () => { typed.frame.innerHTML = '<p>Myline</p>'; typed.frame.nextElementSibling!.remove() })
    expect(typed.markdown()).toBe('Myline\n\nThe end\n')
    typed.wrapper.unmount()

    // What is being composed stays where it is until it is done.
    const { editor, markdown, frame } = await selectPastBlock('Private '.length)
    const compose = async (event: Event): Promise<void> => {
      editor.element.dispatchEvent(event)
      await flushPromises()
    }
    const input = (type: string): InputEvent => new InputEvent(type, { inputType: 'insertCompositionText', isComposing: true, bubbles: true })
    await compose(new CompositionEvent('compositionstart', { bubbles: true }))
    await compose(input('beforeinput'))
    frame.innerHTML = '<p>日本line</p>'
    frame.nextElementSibling!.remove()
    await compose(input('input'))
    expect(frame.isConnected).toBe(true)
    await compose(new CompositionEvent('compositionend', { data: '日本', bubbles: true }))
    expect(frame.isConnected).toBe(false)
    expect(markdown()).toBe('日本line\n\nThe end\n')
  })

  test('keeps the frame of an offered block whose own text is deleted', async () => {
    const { editor, markdown, frame, words, edit } = await selectPastBlock()
    document.getSelection()!.setBaseAndExtent(words, 0, words, 'Shared words'.length)
    await edit('deleteContentForward', () => { frame.innerHTML = '<p><br></p>' })
    expect(editor.element.querySelector('.kw-synced-source')).not.toBeNull()
    expect(markdown()).toContain('<!-- kw:synced v=1 id=abcd1234 -->')
  })

  test('pastes an offered block that the text has already as what it holds', async () => {
    const { editor, markdown } = await untouched(`${BLOCK}\n\nThe end\n`)
    const clipboard = editor.element.querySelector('.kw-synced-source')!.outerHTML
    const end = document.createRange()
    end.selectNodeContents(editor.element.lastElementChild!)
    end.collapse(false)
    document.getSelection()!.removeAllRanges()
    document.getSelection()!.addRange(end)
    await transfer(editor.element, 'paste', clipboard, 'Shared words')

    expect(markdown()).toBe(`${BLOCK}\n\nThe endShared words\n`)
  })

  test('pastes a table from another program and says what was left behind', async () => {
    const { wrapper, editor, markdown, caretIn } = open('Start\n')
    await caretIn('p', 5)
    const html = '<table><tr><td colspan="2" style="color:red">Sales</td></tr><tr><td>Q1</td><td>10</td></tr></table>'
    const event = new Event('paste', { bubbles: true, cancelable: true })
    Object.defineProperty(event, 'clipboardData', { value: { getData: (type: string) => (type === 'text/html' ? html : ''), files: [], items: [] } })
    editor.element.dispatchEvent(event)
    await flushPromises()
    expect(event.defaultPrevented).toBe(true)
    expect(markdown()).toBe('Start\n\n<!-- kw:table v=1 header=none -->\n| Sales | < |\n| --- | --- |\n| Q1 | 10 |\n')
    expect(wrapper.get('[role="alert"]').text()).toBe('Pasted without: text colours and styles.')
  })

  test.each([
    ['', null, '![cat](/assets/cat.png)', '![cat](/assets/cat.png)\n'],
    ['Existing\n', null, '![cat](/assets/cat.png)', 'Existing\n\n![cat](/assets/cat.png)\n'],
    ['Existing\n', null, '[report.pdf](/assets/report.pdf)', 'Existing\n\n[report.pdf](/assets/report.pdf)\n'],
    ['one\n\ntwo\n', 1, '![cat](/assets/cat.png)', 'one\n\n![cat](/assets/cat.png)\n\ntwo\n'],
    ['one\n\ntwo\n', 1, '[report.pdf](/assets/report.pdf)', 'one\n\n[report.pdf](/assets/report.pdf)\n\ntwo\n'],
  ] as const)('saves a file that was inserted outside of any block (%j, %s, %s)', async (source, between, inserted, saved) => {
    const { wrapper, editor, markdown } = await untouched(source)
    if (between !== null) {
      const range = document.createRange()
      range.setStart(editor.element, between)
      document.getSelection()!.addRange(range)
    }
    wrapper.findComponent(AssetPicker).vm.$emit('insert', inserted)
    await flushPromises()
    expect(markdown()).toBe(saved)
  })

  test.each([
    ['status', ':status[Done]{color=green}'],
    ['date', ':date[2026-12-30]'],
  ])('saves a %s that was inserted before the text was clicked', async (id, inserted) => {
    const { wrapper, markdown } = await untouched('Existing\n')
    const actions = wrapper.findComponent(EditorToolbar).props('actions') as readonly { id: string; run: () => void }[]
    actions.find((action) => action.id === id)!.run()
    await flushPromises()
    ;(wrapper.findComponent(RichBlockDialogs).props('request') as { apply: (markdown: string) => void }).apply(inserted)
    await flushPromises()
    expect(markdown()).toBe(`Existing\n\n${inserted}\n`)
  })

  test('takes in pasted HTML itself, even when nothing of it can be kept', async () => {
    const { wrapper, editor, markdown, caretIn } = open('Start\n')
    await caretIn('p', 5)
    expect(await transfer(editor.element, 'paste', '<iframe></iframe>', ' & <more>')).toBe(true)
    expect(editor.element.querySelector('iframe, more')).toBeNull()
    expect(markdown()).toBe('Start & <more>\n')
    expect(wrapper.get('[role="alert"]').text()).toContain('Pasted without')
  })

  test('takes in dropped HTML itself, and leaves moving its own text to the browser', async () => {
    const { editor, markdown, caretIn } = open('Start\n')
    await caretIn('p', 5)
    expect(await transfer(editor.element, 'drop', '<p><strong>bold</strong></p>')).toBe(true)
    expect(markdown()).toContain('**bold**')

    editor.element.querySelector('p')!.dispatchEvent(new Event('dragstart', { bubbles: true }))
    expect(await transfer(editor.element, 'drop', '<p>moved</p>')).toBe(false)
  })

  test.each([
    '<!-- kw:table v=1 sort=A -->\n| a |\n| --- |\n| b |\n',
    '<!-- kw:table v=1 bg=A9:red -->\n| a |\n| --- |\n| b |\n',
    '<!-- kw:table v=1 widths=50,50 -->\n| a | b | c |\n| --- | --- | --- |\n| d | e | f |\n',
    '<!-- kw:columns v=1 widths=2,1,1 -->\n\na\n\n<!-- kw:column -->\n\nb\n\n<!-- /kw:columns -->\n',
  ])('keeps settings that it cannot write back (%j)', async (source) => {
    const { editor, markdown } = await untouched(source)
    await editor.trigger('input')
    expect(markdown()).toBe(source)
  })

  test('says which parts it shows as source so that saving keeps them', async () => {
    // The second row holds a cell that the table does not show: a table of the editor would lose it.
    const { wrapper, editor, markdown } = open('| a |\n| --- |\n| 1 | 2 |\n')
    await flushPromises()
    expect(wrapper.text()).toContain('shown as Markdown source')
    await editor.trigger('input')
    expect(markdown()).toBe('| a |\n| --- |\n| 1 | 2 |\n')
  })
})
