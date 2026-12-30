/** The blocks of the visual editor, worked with the keyboard. */
import { flushPromises, mount } from '@vue/test-utils'
import { afterEach, describe, expect, test } from 'vitest'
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

  test('says which parts it shows as source so that saving keeps them', async () => {
    // The second row holds a cell that the table does not show: a table of the editor would lose it.
    const { wrapper, editor, markdown } = open('| a |\n| --- |\n| 1 | 2 |\n')
    await flushPromises()
    expect(wrapper.text()).toContain('shown as Markdown source')
    await editor.trigger('input')
    expect(markdown()).toBe('| a |\n| --- |\n| 1 | 2 |\n')
  })
})
