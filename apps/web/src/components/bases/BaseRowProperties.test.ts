/** The properties of a row as the Base arranges them, and arranging them. */
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import { afterEach, describe, expect, test, vi } from 'vitest'
import type { BaseProperty, RowLayoutEntry } from '@kawaii-wiki/core'
import type { BaseRowView } from '@/lib/api'
import BaseRowProperties from './BaseRowProperties.vue'

vi.mock('@/lib/api', () => ({ Api: { bases: {} } }))
enableAutoUnmount(afterEach)

const properties = ['State', 'Who', 'Due', 'Note'].map((name) => ({ id: name.toLowerCase(), name, type: 'text', config: {} }) as unknown as BaseProperty)
const row = { id: 'r', path: 'plan/r', title: 'Row', values: { state: 'open' }, canEdit: true } as unknown as BaseRowView
const entry = (property: string, hidden = false) => ({ property, hidden })

const open = (props: { layout?: RowLayoutEntry[]; arrange?: (layout: RowLayoutEntry[], expected: readonly RowLayoutEntry[]) => Promise<string | null> } = {}) =>
  mount(BaseRowProperties, {
    attachTo: document.body,
    props: { baseId: 'b', properties, row, references: { users: {}, pages: {}, files: {} }, save: vi.fn(async () => null), press: vi.fn(async () => undefined), ...props },
  })
const names = (wrapper: ReturnType<typeof open>): string[] => wrapper.findAll('dt').map((item) => item.text())
const button = (wrapper: ReturnType<typeof open>, label: string) => wrapper.findAll('button').find((item) => item.text() === label || item.attributes('aria-label') === label)!
const arranged = (wrapper: ReturnType<typeof open>): string[] => wrapper.findAll('[data-arrange] li').map((item) =>
  (item.get('input').element as HTMLInputElement).checked ? item.text().replace(/[↑↓]/g, '') : `(${item.text().replace(/[↑↓]/g, '')})`)

describe('the properties of a row', () => {
  test('follow the arrangement, and tuck the others behind one button', async () => {
    const wrapper = open({ layout: [entry('due'), entry('who', true), entry('state')] })
    // What the arrangement does not name comes after what it does.
    expect(names(wrapper)).toEqual(['Due', 'State', 'Note'])
    expect(button(wrapper, 'Arrange properties')).toBeUndefined()
    const more = button(wrapper, 'Show hidden properties (1)')
    expect(more.attributes('aria-expanded')).toBe('false')
    await more.trigger('click')
    expect(names(wrapper)).toEqual(['Due', 'State', 'Note', 'Who'])
    await button(wrapper, 'Hide them again').trigger('click')
    expect(names(wrapper)).toEqual(['Due', 'State', 'Note'])
  })

  test('are arranged in place: moved and unchecked, then saved over what was seen', async () => {
    const arrange = vi.fn(async () => null)
    const wrapper = open({ arrange })
    await button(wrapper, 'Arrange properties').trigger('click')
    expect(arranged(wrapper)).toEqual(['State', 'Who', 'Due', 'Note'])
    await button(wrapper, 'Move Due up').trigger('click')
    await flushPromises()
    // The focus stays with what was moved, to move it on.
    expect(document.activeElement?.getAttribute('aria-label')).toBe('Move Due up')
    await button(wrapper, 'Move Due up').trigger('click')
    await flushPromises()
    // At the top that button is off, so the other one takes over.
    expect(document.activeElement?.getAttribute('aria-label')).toBe('Move Due down')
    await wrapper.findAll('[data-arrange] input')[2]!.setValue(false)
    expect(arranged(wrapper)).toEqual(['Due', 'State', '(Who)', 'Note'])
    await wrapper.get('form').trigger('submit')
    await flushPromises()
    expect(arrange).toHaveBeenCalledWith(
      [entry('due'), entry('state'), entry('who', true), entry('note')],
      [entry('state'), entry('who'), entry('due'), entry('note')],
    )
    expect(wrapper.find('[data-arrange]').exists()).toBe(false)
    expect(document.activeElement?.textContent).toBe('Arrange properties')
  })

  test('give the arrangement up on Escape or Cancel, without the key going further', async () => {
    const arrange = vi.fn(async () => null)
    const wrapper = open({ arrange })
    const further = vi.fn()
    window.addEventListener('keydown', further)
    await button(wrapper, 'Arrange properties').trigger('click')
    await button(wrapper, 'Move Who up').trigger('click')
    await wrapper.get('[data-arrange] input').trigger('keydown', { key: 'Escape' })
    expect(wrapper.find('[data-arrange]').exists()).toBe(false)
    expect(further).not.toHaveBeenCalled()
    await button(wrapper, 'Arrange properties').trigger('click')
    expect(arranged(wrapper)).toEqual(['State', 'Who', 'Due', 'Note'])
    await button(wrapper, 'Cancel').trigger('click')
    expect(arrange).not.toHaveBeenCalled()
    window.removeEventListener('keydown', further)
  })

  test('say why an arrangement was not saved, and start again from what is there now', async () => {
    const arrange = vi.fn(async () => {
      // Somebody else arranged them in the meantime, and the Base was read again.
      await wrapper.setProps({ layout: [entry('note'), entry('state'), entry('who'), entry('due')] })
      return 'Changed meanwhile.'
    })
    const wrapper = open({ arrange })
    await button(wrapper, 'Arrange properties').trigger('click')
    await button(wrapper, 'Move Due up').trigger('click')
    await wrapper.get('form').trigger('submit')
    await flushPromises()
    expect(wrapper.get('[role="alert"]').text()).toBe('Changed meanwhile.')
    expect(arranged(wrapper)).toEqual(['Note', 'State', 'Who', 'Due'])
  })

  test('keep what was chosen where the save failed and nobody else arranged them', async () => {
    const arrange = vi.fn(async () => 'Cannot reach the server.')
    const wrapper = open({ arrange })
    await button(wrapper, 'Arrange properties').trigger('click')
    await button(wrapper, 'Move Due up').trigger('click')
    await wrapper.findAll('[data-arrange] input')[0]!.setValue(false)
    await wrapper.get('form').trigger('submit')
    await flushPromises()
    expect(wrapper.get('[role="alert"]').text()).toBe('Cannot reach the server.')
    expect(arranged(wrapper)).toEqual(['(State)', 'Due', 'Who', 'Note'])
  })
})
