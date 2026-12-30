/** Relations, formulas and rollups on the screen. */
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import type { BaseProperty, FormulaProperty, Json } from '@kawaii-wiki/core'
import type { BaseDetail } from '@/lib/api'
import { type SaveValue, aggregateText, groupText, valueLabel } from '@/lib/bases'
import BaseCell from './BaseCell.vue'
import BaseFormulaEditor from './BaseFormulaEditor.vue'
import BasePropertyDialog from './BasePropertyDialog.vue'

const bases = vi.hoisted(() => ({ addProperty: vi.fn(), updateProperty: vi.fn(), list: vi.fn(), get: vi.fn(), query: vi.fn(), people: vi.fn(), pages: vi.fn() }))
vi.mock('@/lib/api', async (original) => ({ ...await original<typeof import('@/lib/api')>(), Api: { bases } }))
enableAutoUnmount(afterEach)
beforeEach(() => { vi.resetAllMocks() })

const property = (id: string, name: string, type: string, config: BaseProperty['config'] = {}): BaseProperty => ({ id, name, type, config }) as BaseProperty
const readable: FormulaProperty[] = [{ id: 'h', name: 'Hours', type: 'number' }, { id: 'title', name: 'Title', type: 'text' }]

const editor = (start = '') => {
  const wrapper = mount(BaseFormulaEditor, {
    attachTo: document.body,
    props: { modelValue: start, properties: readable, 'onUpdate:modelValue': (value: string) => wrapper.setProps({ modelValue: value }) },
  })
  const field = wrapper.get('textarea').element
  const type = async (text: string): Promise<void> => {
    field.value = text
    field.setSelectionRange(text.length, text.length)
    await wrapper.get('textarea').trigger('input')
  }
  const press = async (key: string, more: KeyboardEventInit = {}): Promise<KeyboardEvent> => {
    const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...more })
    field.dispatchEvent(event)
    await flushPromises()
    return event
  }
  const suggestions = (): string[] => wrapper.findAll('[role=option]').map((option) => option.text())
  return { wrapper, field, type, press, suggestions }
}

describe('the editor of a formula', () => {
  test('offers properties and functions while typing, chosen with the keyboard', async () => {
    const { wrapper, field, type, press, suggestions } = editor()
    expect(suggestions()).toEqual([])
    await type('Ho')
    expect(suggestions()).toEqual(['prop("Hours")', 'hour(date)'])
    await press('ArrowDown')
    expect(wrapper.findAll('[role=option]')[1]!.attributes('aria-selected')).toBe('true')
    await press('ArrowUp')
    await press('Enter')
    expect(field.value).toBe('prop("Hours")')
    expect(suggestions()).toEqual([])

    await type('prop("Hours") + ro')
    await press('Enter')
    expect(field.value).toBe('prop("Hours") + round()')
    // The cursor waits inside the parentheses.
    expect(field.selectionStart).toBe(field.value.length - 1)
  })

  test('closes its list on Escape without closing the dialog around it', async () => {
    const { type, press, suggestions } = editor()
    const outside = vi.fn()
    window.addEventListener('keydown', outside)
    await type('su')
    await press('Escape')
    expect(suggestions()).toEqual([])
    expect(outside).not.toHaveBeenCalled()
    // With no list, Escape and Enter are the dialog's and the text's again.
    await press('Escape')
    expect(outside).toHaveBeenCalledTimes(1)
    expect((await press('Enter')).defaultPrevented).toBe(false)
    // Where no word is being typed, the list comes when it is asked for.
    await type('')
    expect(suggestions()).toEqual([])
    await press(' ', { ctrlKey: true })
    expect(suggestions().length).toBeGreaterThan(5)
    window.removeEventListener('keydown', outside)
  })

  test('says what is wrong with a formula, and what a good one comes to', async () => {
    const { wrapper, type } = editor()
    const status = () => wrapper.get('#base-formula-status').text()
    await type('prop("Hours") * 2')
    expect(status()).toBe('The result is a number.')
    await type('prop("Minutes") * 2')
    expect(status()).toBe('There is no property "Minutes".')
    expect(wrapper.get('textarea').attributes('aria-invalid')).toBe('true')
    await type('prop("Hours") - "a"')
    expect(status()).toBe('""a"" is text, but a number is needed there.')
    await type('(1 +')
    expect(status()).toBe('The formula is not complete.')
  })
})

const none = { users: {}, pages: {}, files: {} }

test('a computed cell shows its value or why it has none, and cannot be edited', async () => {
  const formula = property('f', 'Rest', 'formula', { formula: { version: 1, expression: '1', names: {}, result: 'number' } })
  const save = vi.fn<SaveValue>()
  const wrapper = mount(BaseCell, { props: { baseId: 'b', property: formula, value: 12.5, references: none, rowTitle: 'First', rowPath: 'projects/first', editable: true, save } })
  expect(wrapper.text()).toBe('12.5')
  expect(wrapper.find('button').exists()).toBe(false)
  await wrapper.setProps({ value: null, error: 'divide_by_zero' })
  expect(wrapper.text()).toBe('Division by zero')
})

test('a share of linked rows reads as a percentage', () => {
  const rollup = property('s', 'Done', 'rollup', { rollup: { relation: 'r', target: 'd', function: 'percent_checked', result: 'number' } })
  expect(valueLabel(rollup, 0.5, none)).toBe('50%')
  expect(aggregateText(rollup, 'average', 2 / 3)).toBe('66.7%')
  expect(groupText(rollup, '1', none)).toBe('100%')
})

test('a relation is chosen among the rows of the Base it links to', async () => {
  bases.query.mockResolvedValue({ rows: [{ id: 't1', path: 'tasks/build', title: 'Build', icon: '' }] })
  const relation = property('r', 'Tasks', 'relation', { relation: { base: 'tasks' } })
  const save = vi.fn<SaveValue>().mockResolvedValue(null)
  const wrapper = mount(BaseCell, { attachTo: document.body, props: { baseId: 'b', property: relation, value: null as Json, references: none, rowTitle: 'First', rowPath: 'projects/first', editable: true, save } })
  await wrapper.get('button').trigger('click')
  await flushPromises()
  expect(bases.query).toHaveBeenCalledWith('tasks', { limit: 20 })
  const option = document.querySelector<HTMLElement>('[role=option]')!
  expect(option.textContent).toContain('Build')
  option.click()
  await flushPromises()
  expect(save).toHaveBeenCalledWith(['t1'], null, expect.objectContaining({ pages: { t1: { path: 'tasks/build', title: 'Build', icon: '' } } }))
})

describe('adding a property', () => {
  const base = {
    id: 'projects', name: 'Projects', schemaVersion: 3,
    properties: [property('r', 'Tasks', 'relation', { relation: { base: 'tasks' } }), property('n', 'Budget', 'number')],
  } as unknown as BaseDetail
  const open = async () => {
    const wrapper = mount(BasePropertyDialog, { attachTo: document.body, props: { open: true, base, property: null } })
    await flushPromises()
    const set = async (selector: string, value: string): Promise<void> => {
      const field = document.querySelector<HTMLInputElement | HTMLSelectElement>(selector)!
      field.value = value
      field.dispatchEvent(new Event(field instanceof HTMLSelectElement ? 'change' : 'input'))
      await flushPromises()
    }
    const submit = async (): Promise<void> => {
      document.querySelector('form')!.dispatchEvent(new Event('submit', { cancelable: true }))
      await flushPromises()
    }
    const sent = () => bases.addProperty.mock.calls[0]![1] as { type: string; config: unknown }
    return { wrapper, set, submit, sent }
  }
  beforeEach(() => {
    bases.addProperty.mockResolvedValue({ base, property: base.properties[0] })
    bases.list.mockResolvedValue([{ id: 'tasks', name: 'Tasks', lifecycle: 'active', page: { path: 'tasks' } }])
    bases.get.mockResolvedValue({ id: 'tasks', name: 'Tasks', properties: [property('h', 'Hours', 'number'), property('d', 'Done', 'checkbox')] })
  })

  test('a two-way relation to another Base', async () => {
    const { set, submit, sent } = await open()
    await set('#base-property-name', 'Todo')
    await set('#base-property-type', 'relation')
    await set('#base-property-relation', 'tasks')
    await set('#base-property-inverse', 'Project')
    await submit()
    expect(sent()).toMatchObject({ type: 'relation', config: { relation: { base: 'tasks', twoWay: true, inverseName: 'Project' }, multiple: true } })
  })

  test('a rollup offers only the calculations that fit what it reads', async () => {
    const { set, submit, sent } = await open()
    await set('#base-property-name', 'Total')
    await set('#base-property-type', 'rollup')
    expect(bases.get).toHaveBeenCalledWith('tasks')
    const calculations = () => [...document.querySelectorAll<HTMLOptionElement>('#base-property-calculation option')].map(({ value }) => value)
    expect(calculations()).not.toContain('sum')
    await set('#base-property-target', 'd')
    expect(calculations()).toContain('percent_checked')
    expect(calculations()).not.toContain('sum')
    await set('#base-property-target', 'h')
    await set('#base-property-calculation', 'sum')
    await submit()
    expect(sent()).toMatchObject({ type: 'rollup', config: { rollup: { relation: 'r', target: 'h', function: 'sum' } } })
  })

  test('a formula is sent as it was written', async () => {
    const { set, submit, sent } = await open()
    await set('#base-property-name', 'Twice')
    await set('#base-property-type', 'formula')
    await set('#base-property-formula', 'prop("Budget") * 2')
    await submit()
    expect(sent()).toMatchObject({ type: 'formula', config: { formula: { expression: 'prop("Budget") * 2' } } })
  })
})
