/** The blocks of the visual editor, worked with the keyboard. */
import { flushPromises, mount } from '@vue/test-utils'
import { afterEach, describe, expect, test, vi } from 'vitest'
import { ref } from 'vue'
import AssetPicker from './AssetPicker.vue'
import EditorToolbar from './EditorToolbar.vue'
import RichBlockDialogs from './RichBlockDialogs.vue'
import VisualEditor from './VisualEditor.vue'
import { Api } from '@/lib/api'
import { syncedEditingKey } from '@/composables/useSyncedEditing'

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

  // Far down a long page the view stays where it is, and nothing says that anything was put in.
  test('brings what was inserted out of view to the middle of the window, and leaves what is in view', async () => {
    const scrolled = vi.fn()
    const scrolling = Element.prototype.scrollIntoView
    Element.prototype.scrollIntoView = scrolled
    const rect = vi.spyOn(Element.prototype, 'getBoundingClientRect').mockReturnValue({ top: 200, bottom: 260 } as DOMRect)
    const { wrapper, caretIn } = open('Before\n')
    const columns = async (): Promise<void> => {
      await caretIn('p')
      wrapper.getComponent(EditorToolbar).props('actions').find(({ id }) => id === 'columns')!.run()
      await flushPromises()
    }
    await columns()
    expect(scrolled).not.toHaveBeenCalled()

    rect.mockReturnValue({ top: 2000, bottom: 2060 } as DOMRect)
    await columns()
    expect(scrolled).toHaveBeenCalledWith({ block: 'center' })
    rect.mockRestore()
    Element.prototype.scrollIntoView = scrolling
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

  /** A line, an offered block of two lines, and a line. A place is the name of a line and an offset in it. */
  const AROUND = `Above\n\n<!-- kw:synced v=1 id=abcd1234 -->\n\nOne two\n\nThree four\n\n<!-- /kw:synced -->\n\nBelow\n`
  const around = (above: string, block: string | null, below = 'Below'): string =>
    `${[above, block === null ? '' : `<!-- kw:synced v=1 id=abcd1234 -->\n\n${block}\n\n<!-- /kw:synced -->`, below].filter(Boolean).join('\n\n')}\n`
  const UNCHANGED = 'One two\n\nThree four'
  type Spot = readonly [line: 'Above' | 'One two' | 'Three four' | 'Below', offset: number]
  const select = async (from: Spot, to: Spot) => {
    const opened = await untouched(AROUND)
    const text = (line: string): Node => [...opened.editor.element.querySelectorAll('p')].find((paragraph) => paragraph.textContent === line)!.firstChild!
    document.getSelection()!.setBaseAndExtent(text(from[0]), from[1], text(to[0]), to[1])
    /** What a browser does when nobody stops it: it takes the selection out and puts the text there. */
    const edit = async (inputType: string, typed = ''): Promise<boolean> => {
      const before = new InputEvent('beforeinput', { inputType, bubbles: true, cancelable: true })
      opened.editor.element.dispatchEvent(before)
      if (!before.defaultPrevented) {
        const range = document.getSelection()!.getRangeAt(0)
        range.deleteContents()
        if (typed) range.insertNode(document.createTextNode(typed))
        opened.editor.element.dispatchEvent(new InputEvent('input', { inputType, bubbles: true }))
      }
      await flushPromises()
      return before.defaultPrevented
    }
    return { ...opened, edit }
  }

  test('types nothing into an offered block of which nothing is selected', async () => {
    // A triple click on the line above ends at the start of the block.
    const above = await select(['Above', 0], ['One two', 0])
    await above.edit('insertText', 'New')
    expect(above.markdown()).toBe(around('New', UNCHANGED))
    above.wrapper.unmount()

    // Only the edge of the block is selected, from either side of it.
    const before = await select(['Above', 5], ['One two', 0])
    await before.edit('insertText', 'New')
    expect(before.markdown()).toBe(around('AboveNew', UNCHANGED))
    before.wrapper.unmount()

    const after = await select(['Three four', 10], ['Below', 0])
    await after.edit('insertText', 'New')
    expect(after.markdown()).toBe(around('Above', UNCHANGED, 'NewBelow'))
    after.wrapper.unmount()

    const further = await select(['Three four', 10], ['Below', 3])
    await further.edit('insertText', 'New')
    expect(further.markdown()).toBe(around('Above', UNCHANGED, 'Newow'))
  })

  test('moves no text over the edge of an offered block when a selection is deleted', async () => {
    const cases: ReadonlyArray<readonly [Spot, Spot, string]> = [
      // Nothing of the block: it stays as it was, and no line joins it.
      [['Above', 0], ['One two', 0], around('', UNCHANGED)],
      [['Above', 5], ['One two', 0], AROUND],
      [['Three four', 10], ['Below', 0], AROUND],
      [['Three four', 10], ['Below', 3], around('Above', UNCHANGED, 'ow')],
      // A part of it: each side loses what was selected of it.
      [['Above', 2], ['One two', 3], around('Ab', 'two\n\nThree four')],
      [['Three four', 5], ['Below', 3], around('Above', 'One two\n\nThree', 'ow')],
      [['One two', 4], ['Below', 3], around('Above', 'One', 'ow')],
      // All of it and more: it goes, with its marks.
      [['One two', 0], ['Below', 0], around('Above', null)],
      // The stand-in browser does not join the two lines that are left.
      [['Above', 2], ['Below', 3], 'Ab\n\now\n'],
    ]
    for (const [from, to, left] of cases) {
      const { edit, markdown, wrapper } = await select(from, to)
      await edit('deleteContentForward')
      expect([from, to, markdown()]).toEqual([from, to, left])
      wrapper.unmount()
    }
  })

  test('keeps what is typed over the whole of an offered block, up to the next line, in it', async () => {
    const { edit, markdown } = await select(['One two', 0], ['Below', 0])
    await edit('insertText', 'New')
    expect(markdown()).toBe(around('Above', 'New'))
  })

  test('takes a selection out itself where a browser would join its two sides', async () => {
    const { edit, markdown, editor } = await select(['Above', 2], ['One two', 3])
    expect(await edit('deleteContentBackward')).toBe(true)
    expect(editor.element.querySelector('.kw-synced-source')!.textContent).toContain('two')
    expect(document.getSelection()!.anchorNode!.textContent).toBe('Ab')
    expect(markdown()).not.toContain('Abtwo')
  })

  test('readies the selection before anything is composed over it', async () => {
    const { editor, markdown } = await select(['Above', 0], ['One two', 0])
    editor.element.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }))
    const range = document.getSelection()!.getRangeAt(0)
    expect(range.endContainer.textContent).toBe('Above')
    range.deleteContents()
    range.insertNode(document.createTextNode('日本'))
    editor.element.dispatchEvent(new InputEvent('input', { inputType: 'insertCompositionText', isComposing: true, bubbles: true }))
    await flushPromises()
    expect(markdown()).toBe(around('日本', UNCHANGED))
  })

  test('leaves what is typed over a selection to the browser in a text that offers no block', async () => {
    const opened = await untouched('First line\n\nSecond line\n')
    const [first, second] = [...opened.editor.element.querySelectorAll('p')].map((paragraph) => paragraph.firstChild!)
    // Selected from its end to its start.
    document.getSelection()!.setBaseAndExtent(second!, 3, first!, 2)
    const event = new InputEvent('beforeinput', { inputType: 'insertText', bubbles: true, cancelable: true })
    opened.editor.element.dispatchEvent(event)
    await flushPromises()

    const selection = document.getSelection()!
    expect(event.defaultPrevented).toBe(false)
    expect([selection.anchorNode, selection.anchorOffset, selection.focusNode, selection.focusOffset]).toEqual([second, 3, first, 2])
  })

  test('pastes over the line above an offered block without taking it into the block', async () => {
    const { editor, markdown } = await select(['Above', 0], ['One two', 0])
    await transfer(editor.element, 'paste', '<b>New</b>', 'New')
    expect(markdown()).toBe(around('**New**', UNCHANGED))
  })

  test('moves a block that is cut with the line after it, and puts its marks back when it is pasted', async () => {
    const { editor, markdown, edit } = await select(['One two', 0], ['Below', 0])
    const clipboard = editor.element.querySelector('.kw-synced-source')!.outerHTML
    await edit('deleteByCut')
    expect(markdown()).toBe(around('Above', null))
    const end = document.createRange()
    end.selectNodeContents(editor.element.lastElementChild!)
    end.collapse(false)
    document.getSelection()!.removeAllRanges()
    document.getSelection()!.addRange(end)
    await transfer(editor.element, 'paste', clipboard, 'One two')
    expect(markdown()).toBe(`Above\n\nBelow\n\n<!-- kw:synced v=1 id=abcd1234 -->\n\n${UNCHANGED}\n\n<!-- /kw:synced -->\n`)
  })

  test('takes out a card between a line and an offered block without leaving the choice of place to the browser', async () => {
    const reference = '```synced\npage: p1\nblock: bbbb2222\n```'
    const offered = '<!-- kw:synced v=1 id=abcd1234 -->\n\nShared words\n\n<!-- /kw:synced -->'
    const from = async (selection: (above: Node, words: Node) => [Node, number, Node, number], inputType: string) => {
      const opened = await untouched(`Above\n\n${reference}\n\n${offered}\n\nBelow\n`)
      const [first, words] = [...opened.editor.element.querySelectorAll('p')].filter((paragraph) => /^(Above|Shared words)$/.test(paragraph.textContent!)).map((paragraph) => paragraph.firstChild!)
      document.getSelection()!.setBaseAndExtent(...selection(first!, words!))
      const event = new InputEvent('beforeinput', { inputType, bubbles: true, cancelable: true })
      opened.editor.element.dispatchEvent(event)
      await flushPromises()
      return { ...opened, prevented: event.defaultPrevented }
    }

    const deleted = await from((above, words) => [above, 5, words, 0], 'deleteContentForward')
    expect(deleted.prevented).toBe(true)
    expect(deleted.markdown()).toBe(`Above\n\n${offered}\n\nBelow\n`)
    deleted.wrapper.unmount()

    const typed = await from((above, words) => [above, 0, words, 0], 'insertText')
    // The browser types at the cursor that it is left with, which is in the line above.
    const range = document.getSelection()!.getRangeAt(0)
    expect(range.collapsed).toBe(true)
    range.insertNode(document.createTextNode('New'))
    typed.editor.element.dispatchEvent(new InputEvent('input', { inputType: 'insertText', bubbles: true }))
    await flushPromises()
    expect(typed.markdown()).toBe(`New\n\n${offered}\n\nBelow\n`)
  })

  test('leaves an offered block where it is when a dragged part of it lands with a frame of its own', async () => {
    const { editor, markdown } = await untouched(AROUND)
    const element = editor.element
    element.dispatchEvent(new InputEvent('beforeinput', { inputType: 'insertFromDrop', bubbles: true, cancelable: true }))
    // A browser puts the frame around what was dragged, here in front of the block.
    const part = element.querySelector('.kw-synced-source')!.cloneNode(false) as HTMLElement
    part.innerHTML = '<p>Dragged</p>'
    element.prepend(part)
    element.dispatchEvent(new InputEvent('input', { inputType: 'insertFromDrop', bubbles: true }))
    await flushPromises()

    expect(element.querySelectorAll('.kw-synced-source')).toHaveLength(1)
    expect(markdown()).toBe(`Dragged\n\n${AROUND}`)
  })

  /** The editor with a cursor at an end of a line, and a key that deletes from there. */
  const press = async (content: string, line: string | number, at: 'start' | 'end' | number, inputType: string) => {
    const opened = await untouched(content)
    const lines = [...opened.editor.element.querySelectorAll('p, li')]
    const element = typeof line === 'number' ? lines[line]! : lines.find((found) => found.textContent === line)!
    const text = element.firstChild instanceof Text ? element.firstChild : element
    const offset = at === 'start' ? 0 : at === 'end' ? (text instanceof Text ? text.length : 0) : at
    document.getSelection()!.collapse(text, offset)
    const event = new InputEvent('beforeinput', { inputType, bubbles: true, cancelable: true })
    opened.editor.element.dispatchEvent(event)
    await flushPromises()
    return { ...opened, prevented: event.defaultPrevented }
  }

  test('joins no line to one across the edge of an offered block with only a cursor', async () => {
    const cases = [
      ['One two', 'start', 'deleteContentBackward'],
      ['Below', 'start', 'deleteContentBackward'],
      ['Below', 'start', 'deleteWordBackward'],
      ['Above', 'end', 'deleteContentForward'],
      ['Three four', 'end', 'deleteContentForward'],
      ['Three four', 'end', 'deleteWordForward'],
    ] as const
    for (const [line, at, inputType] of cases) {
      const { wrapper, markdown, prevented } = await press(AROUND, line, at, inputType)
      expect({ line, at, inputType, prevented }).toEqual({ line, at, inputType, prevented: true })
      expect(markdown()).toBe(AROUND)
      expect(wrapper.text()).toContain('Lines are not joined across the edge of a synced block.')
      wrapper.unmount()
    }
  })

  test('leaves to the browser what joins no line across an edge', async () => {
    const cases = [
      ['Below', 2, 'deleteContentBackward'],
      ['Three four', 'start', 'deleteContentBackward'],
      ['One two', 'end', 'deleteContentForward'],
      ['One two', 3, 'deleteContentBackward'],
      ['Above', 'start', 'deleteContentBackward'],
      ['Below', 'end', 'deleteContentForward'],
    ] as const
    for (const [line, at, inputType] of cases) {
      const { wrapper, prevented } = await press(AROUND, line, at, inputType)
      expect({ line, at, inputType, prevented }).toEqual({ line, at, inputType, prevented: false })
      wrapper.unmount()
    }
  })

  test('takes away an empty line at the edge of an offered block instead of joining', async () => {
    // Where the empty line is put, where the cursor is, the key, and where the cursor ends up.
    const cases = [
      ['after', '', 'deleteContentBackward', 'Below'],
      ['before', '', 'deleteContentForward', 'Above'],
      ['after', 'Three four', 'deleteContentForward', 'Three four'],
      ['before', 'One two', 'deleteContentBackward', 'One two'],
    ] as const
    for (const [side, line, inputType, ends] of cases) {
      const opened = await untouched(AROUND)
      const root = opened.editor.element
      const empty = document.createElement('p')
      empty.append(document.createElement('br'))
      root.querySelector('.kw-synced-source')![side](empty)
      const element = line === '' ? empty : [...root.querySelectorAll('p')].find((found) => found.textContent === line)!
      const at = line !== '' && inputType === 'deleteContentForward' ? line.length : 0
      document.getSelection()!.collapse(line === '' ? element : element.firstChild!, at)
      const event = new InputEvent('beforeinput', { inputType, bubbles: true, cancelable: true })
      root.dispatchEvent(event)
      await flushPromises()

      expect({ side, line, prevented: event.defaultPrevented, left: empty.isConnected }).toEqual({ side, line, prevented: true, left: false })
      expect(opened.markdown()).toBe(AROUND)
      expect(document.getSelection()!.anchorNode!.textContent).toBe(ends)
      opened.wrapper.unmount()
    }
  })

  test('takes away a card beside an offered block without joining the lines around it', async () => {
    const reference = '```synced\npage: p1\nblock: bbbb2222\n```'
    const offered = '<!-- kw:synced v=1 id=abcd1234 -->\n\nShared words\n\n<!-- /kw:synced -->'
    for (const [line, inputType] of [['Above', 'deleteContentForward'], ['Shared words', 'deleteContentBackward']] as const) {
      const opened = await untouched(`Above\n\n${reference}\n\n${offered}\n\nBelow\n`)
      const text = [...opened.editor.element.querySelectorAll('p')].find((found) => found.textContent === line)!.firstChild!
      document.getSelection()!.collapse(text, inputType === 'deleteContentForward' ? line.length : 0)
      const event = new InputEvent('beforeinput', { inputType, bubbles: true, cancelable: true })
      opened.editor.element.dispatchEvent(event)
      await flushPromises()

      expect(event.defaultPrevented).toBe(true)
      expect(opened.markdown()).toBe(`Above\n\n${offered}\n\nBelow\n`)
      opened.wrapper.unmount()
    }
  })

  test('keeps the frame of an offered block whose own text is deleted', async () => {
    const { editor, markdown, edit } = await select(['One two', 0], ['Three four', 10])
    await edit('deleteContentForward')
    expect(editor.element.querySelector('.kw-synced-source')).not.toBeNull()
    expect(markdown()).toContain('<!-- kw:synced v=1 id=abcd1234 -->')
  })

  test('does not format a selection that crosses the edge of an offered block', async () => {
    const { wrapper, editor, markdown } = await select(['Above', 2], ['One two', 3])
    const before = editor.element.innerHTML
    await wrapper.get('.editor-toolbar button[aria-label="Bold"]').trigger('click')
    expect(editor.element.innerHTML).toBe(before)
    expect(wrapper.text()).toContain('crosses the edge of a synced block')
    wrapper.unmount()

    // A selection that only reaches the edge lets go of it.
    const line = await select(['Above', 0], ['One two', 0])
    await line.wrapper.get('.editor-toolbar button[aria-label="Bold"]').trigger('click')
    await flushPromises()
    expect(line.markdown()).toBe(around('**Above**', UNCHANGED))
    expect(markdown()).toBe(AROUND)
  })

  const BLOCK = '<!-- kw:synced v=1 id=abcd1234 -->\n\nShared words\n\n<!-- /kw:synced -->'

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

describe('synced blocks in the visual editor', () => {
  afterEach(() => {
    vi.restoreAllMocks()
    document.body.innerHTML = ''
  })

  const REFERENCE = '```synced\npage: 0b1f3c1a-2f3e-4f7b-9d1a-5a3f9c2b7e11\nblock: abcd1234\n```'
  const lines = (editor: Element): HTMLElement[] => [...editor.querySelectorAll<HTMLElement>(':scope > p')]
  const selectLines = async (from: Node, to: Node): Promise<void> => {
    const range = document.createRange()
    range.setStart(from, 0)
    range.setEnd(to, to.childNodes.length)
    document.getSelection()!.removeAllRanges()
    document.getSelection()!.addRange(range)
    document.dispatchEvent(new Event('selectionchange'))
    await flushPromises()
  }
  const actionsOf = (wrapper: ReturnType<typeof open>['wrapper']) =>
    wrapper.findComponent(EditorToolbar).props('actions') as readonly { id: string; run: () => void }[]
  const synced = (wrapper: ReturnType<typeof open>['wrapper']): string[] =>
    actionsOf(wrapper).map(({ id }) => id).filter((id) => id.startsWith('synced'))

  test('makes the selected lines a synced block, and ends sharing it under that name', async () => {
    const { wrapper, editor, markdown } = await untouched('One\n\nTwo\n\nThree\n')
    const [one, two] = lines(editor.element)
    await selectLines(one!, two!)
    expect(synced(wrapper)).toEqual(['synced', 'synced-insert'])
    actionsOf(wrapper).find(({ id }) => id === 'synced')!.run()
    await flushPromises()
    expect(markdown()).toMatch(/^<!-- kw:synced v=1 id=[\w-]+ -->\n\nOne\n\nTwo\n\n<!-- \/kw:synced -->\n\nThree\n$/)

    // In the block, only the ending that applies to it is offered, among the other actions: no bar covers the text.
    expect(synced(wrapper)).toEqual(['synced', 'synced-insert', 'synced-stop'])
    expect(wrapper.find('.block-tools').exists()).toBe(false)
    actionsOf(wrapper).find(({ id }) => id === 'synced')!.run()
    await flushPromises()
    expect(wrapper.text()).toContain('This is already a synced block.')
    actionsOf(wrapper).find(({ id }) => id === 'synced-stop')!.run()
    await flushPromises()
    expect(markdown()).toBe('One\n\nTwo\n\nThree\n')
  })

  test('offers to copy the block with the cursor once the page is saved', async () => {
    const written = vi.fn().mockResolvedValue(undefined)
    vi.spyOn(navigator.clipboard, 'writeText').mockImplementation(written)
    const editing = { pageId: () => 'p1', counts: ref(new Map()), accepted: new Set(), accept: () => {}, warning: async () => '' }
    const wrapper = mount(VisualEditor, {
      props: { modelValue: '<!-- kw:synced v=1 id=abcd1234 -->\n\nOffered\n\n<!-- /kw:synced -->\n' },
      attachTo: document.body,
      global: { provide: { [syncedEditingKey as symbol]: editing } },
    })
    await flushPromises()
    const line = wrapper.get('.visual-editor p').element
    await selectLines(line, line)

    actionsOf(wrapper).find(({ id }) => id === 'synced-copy')!.run()
    await flushPromises()
    expect(written).toHaveBeenCalledWith('```synced\npage: p1\nblock: abcd1234\n```')
  })

  test('puts a pasted reference in place of the selected text', async () => {
    vi.spyOn(Api.syncedBlocks, 'resolve').mockResolvedValue([])
    const { editor, markdown } = await untouched('Before\n\nOld contact\n\nAfter\n')
    const old = lines(editor.element)[1]!
    await selectLines(old, old)
    await transfer(editor.element, 'paste', '', REFERENCE)
    expect(markdown()).toBe(`Before\n\n${REFERENCE}\n\nAfter\n`)
  })

  test('puts several pasted blocks in place of the selected text', async () => {
    const { editor, markdown } = await untouched('Before\n\nOld contact\n\nAfter\n')
    const old = lines(editor.element)[1]!
    await selectLines(old, old)
    await transfer(editor.element, 'paste', '<h2>Contacts</h2><ul><li>4120</li></ul>')
    expect(markdown()).toBe('Before\n\n## Contacts\n\n- 4120\n\nAfter\n')
  })

  const select = async (from: Node, fromOffset: number, to: Node, toOffset: number): Promise<void> => {
    document.getSelection()!.setBaseAndExtent(from, fromOffset, to, toOffset)
    document.dispatchEvent(new Event('selectionchange'))
    await flushPromises()
  }
  const WIDE = '| a | b |\n| --- | --- |\n| c | d |\n| e | f |\n'
  const cell = (editor: Element, text: string): Node => [...editor.querySelectorAll('th, td')].find((held) => held.textContent === text)!.firstChild!

  test('empties the cells that pasted words replace, and moves none', async () => {
    const { editor, markdown } = await untouched(`Before\n\n${WIDE}\nAfter\n`)
    await select(lines(editor.element)[0]!.firstChild!, 3, cell(editor.element, 'c'), 1)
    await transfer(editor.element, 'paste', '<p>X</p>')
    expect(markdown()).toBe('BefX\n\n|  |  |\n| --- | --- |\n|  | d |\n| e | f |\n\nAfter\n')
  })

  test('takes a reference as a block when the selection reaches out of the title of a callout', async () => {
    vi.spyOn(Api.syncedBlocks, 'resolve').mockResolvedValue([])
    const { editor, markdown } = await untouched(`\`\`\`callout\ntype: info\ntitle: Notice\n\nBody\n\`\`\`\n\n${WIDE}`)
    const title = editor.element.querySelector('[data-callout-title]')!.firstChild!
    await select(title, 3, cell(editor.element, 'c'), 1)
    await transfer(editor.element, 'paste', '', REFERENCE)

    // A card, not the lines that name it, and the table keeps its cells.
    expect(editor.element.querySelectorAll('.kw-synced')).toHaveLength(1)
    expect(markdown()).toContain(`${REFERENCE}\n`)
    expect(markdown()).toContain('title: Not\n')
    expect(markdown()).toContain('|  |  |\n| --- | --- |\n|  | d |\n| e | f |')
  })

  const CALLOUT = '```callout\ntype: info\ntitle: Notice\n\nFirst\n\nSecond\n```\n'
  const titleAndBody = (editor: Element): [Node, Node] => [
    editor.querySelector('[data-callout-title]')!.firstChild!,
    editor.querySelector('[data-callout-body] p')!.firstChild!,
  ]

  // A triple click on the title ends the selection at the start of the body.
  test('pastes plain text over a whole title without the browser, and keeps the body', async () => {
    const { editor, markdown } = await untouched(CALLOUT)
    const [title, body] = titleAndBody(editor.element)
    await select(title, 0, body, 0)
    expect(await transfer(editor.element, 'paste', '', 'Copied\nline')).toBe(true)
    expect(markdown()).toBe(CALLOUT.replace('title: Notice', 'title: Copied line'))
  })

  test('ends a selection of a whole title with the title before anything is typed over it', async () => {
    const { editor } = await untouched(CALLOUT)
    const [title, body] = titleAndBody(editor.element)
    await select(title, 0, body, 0)
    editor.element.dispatchEvent(new InputEvent('beforeinput', { inputType: 'insertText', data: 'x', bubbles: true, cancelable: true }))
    expect(title.parentElement!.contains(document.getSelection()!.focusNode)).toBe(true)
    expect(document.getSelection()!.toString()).toBe('Notice')
  })

  // Source keeps the line breaks that the browser puts in, but not an element that stands for one.
  test('keeps both lines pasted over a selection from source into the text after it', async () => {
    const { editor, markdown } = await untouched('```js\nconst a = 1\n```\n\nAfter\n')
    // A code block is edited as its Markdown, fences and all.
    const code = editor.element.querySelector('pre')!.firstChild!
    const after = lines(editor.element).at(-1)!.firstChild!
    const from = code.textContent!.indexOf('a = 1')
    await select(code, from, after, 2)
    // Plain text is left to the browser.
    expect(await transfer(editor.element, 'paste', '', 'one\ntwo')).toBe(false)

    // Formatted text that nothing can be made of is put in as its words.
    await select(code, from, after, 2)
    expect(await transfer(editor.element, 'paste', '<video></video>', 'one\r\ntwo')).toBe(true)
    expect(markdown()).toContain('const one\ntwo')
  })

  test('leaves a selection that takes words beyond the title as it is', async () => {
    const { editor, markdown } = await untouched(CALLOUT)
    const [title, body] = titleAndBody(editor.element)
    await select(title, 3, body, 3)
    editor.element.dispatchEvent(new InputEvent('beforeinput', { inputType: 'insertText', data: 'x', bubbles: true, cancelable: true }))
    expect(document.getSelection()!.focusNode).toBe(body)
    // The browser would split the title at the line break, so the words are put in here.
    expect(await transfer(editor.element, 'paste', '', 'One\nTwo')).toBe(true)
    expect(markdown()).toBe(CALLOUT.replace('title: Notice', 'title: NotOne Two').replace('First', 'st'))
  })

  test('keeps the line after source that was selected with the start of it', async () => {
    const { editor, markdown } = await untouched('```\ncode\n```\n\nAfter\n')
    const source = editor.element.querySelector('pre')!.firstChild as Text
    await select(source, 0, lines(editor.element)[0]!.firstChild!, 0)
    expect(await transfer(editor.element, 'paste', '', '```\nother\n```')).toBe(true)
    expect(markdown()).toBe('```\nother\n```\n\nAfter\n')
  })

  test.each([
    ['text that offers no block', ''],
    ['text that offers one', '\n<!-- kw:synced v=1 id=abcd1234 -->\n\nOffered\n\n<!-- /kw:synced -->\n'],
    ['text that offers one', '\n<!-- kw:synced v=1 id=abcd1234 -->\n\nOffered\n\n<!-- /kw:synced -->\n'],
  ])('empties the cells that pasted blocks replace, and moves none, in %s', async (_, offered) => {
    const { editor, markdown } = await untouched(`Before\n\n${WIDE}\nAfter\n${offered}`)
    await select(lines(editor.element)[0]!.firstChild!, 3, cell(editor.element, 'c'), 1)
    await transfer(editor.element, 'paste', '<h2>New</h2>')
    expect(markdown()).toBe(`Bef\n\n## New\n\n|  |  |\n| --- | --- |\n|  | d |\n| e | f |\n\nAfter\n${offered}`)
  })

  test('empties the cells from the one that a selection starts in, and takes the text after the table', async () => {
    vi.spyOn(Api.syncedBlocks, 'resolve').mockResolvedValue([])
    const { editor, markdown } = await untouched(`${WIDE}\nAfter the table\n`)
    await select(cell(editor.element, 'd'), 0, lines(editor.element)[0]!.firstChild!, 6)
    await transfer(editor.element, 'paste', '', REFERENCE)
    expect(markdown()).toBe(`| a | b |\n| --- | --- |\n| c |  |\n|  |  |\n\n${REFERENCE}\n\nthe table\n`)
  })

  test('empties cells when a selection from inside a block reaches into a table', async () => {
    const { editor, markdown } = await untouched(`<!-- kw:synced v=1 id=abcd1234 -->\n\nOffered\n\nMore\n\n<!-- /kw:synced -->\n\n${WIDE}`)
    await select(editor.element.querySelector('.kw-synced-source p:last-child')!.firstChild!, 2, cell(editor.element, 'c'), 1)
    await transfer(editor.element, 'paste', '<h2>New</h2>')
    expect(markdown()).toContain('|  |  |\n| --- | --- |\n|  | d |\n| e | f |\n')
    expect(markdown()).toContain('Offered\n\nMo\n\n## New\n\n<!-- /kw:synced -->')
  })

  test('selects a shown block before Backspace takes it away', async () => {
    vi.spyOn(Api.syncedBlocks, 'resolve').mockResolvedValue([])
    const { editor, markdown, caretIn, press } = await untouched(`${REFERENCE}\n\nAfter\n`)
    await caretIn(':scope > p', 0)
    expect(await press('Backspace')).toBe(true)
    expect(document.activeElement).toBe(editor.element.querySelector('.visual-editor-synced'))
    expect(markdown()).toBe(`${REFERENCE}\n\nAfter\n`)
  })
})
