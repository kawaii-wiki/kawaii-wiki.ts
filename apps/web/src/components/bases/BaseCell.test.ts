import { enableAutoUnmount, flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import type { BaseProperty, Json } from '@kawaii-wiki/core'
import BaseCell from './BaseCell.vue'

const bases = vi.hoisted(() => ({ people: vi.fn(), pages: vi.fn() }))
vi.mock('@/lib/api', () => ({ Api: { bases } }))
enableAutoUnmount(afterEach)

const none = { users: {}, pages: {}, files: {} }
const property = (type: string, config: BaseProperty['config'] = {}): BaseProperty => ({ id: 'p', name: 'Pages', type, config, position: 'a', version: 1 } as unknown as BaseProperty)
const cell = (type: string, value: Json, config: BaseProperty['config'] = {}, editable = true): VueWrapper =>
  mount(BaseCell, { attachTo: document.body, props: { baseId: 'b', property: property(type, config), value, references: none, rowTitle: 'First', editable } })
const edit = async (wrapper: VueWrapper): Promise<HTMLElement> => {
  await wrapper.get('button').trigger('click')
  await flushPromises()
  return document.querySelector<HTMLElement>('[role=dialog]')!
}
const enter = async (input: HTMLInputElement, value: string): Promise<void> => {
  input.value = value
  input.dispatchEvent(new Event('input'))
  await flushPromises()
}
const key = async (target: Element, name: string): Promise<void> => {
  target.dispatchEvent(new KeyboardEvent('keydown', { key: name, bubbles: true, cancelable: true }))
  await flushPromises()
}
const outside = async (): Promise<void> => {
  document.body.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true }))
  await flushPromises()
}
const open = (): boolean => document.querySelector('[role=dialog]') !== null

describe('BaseCell', () => {
  beforeEach(() => { vi.resetAllMocks() })

  test('says which cell it is and what is in it', () => {
    const label = cell('number', 12).get('button').attributes('aria-label')!
    for (const part of ['Pages', 'First', '12']) expect(label).toContain(part)
  })

  test('a reader sees the value without a control', () => {
    const wrapper = cell('number', 12, {}, false)
    expect(wrapper.text()).toBe('12')
    expect(wrapper.find('button').exists()).toBe(false)
    expect(cell('created_at', 1).find('button').exists()).toBe(false)
  })

  test('saves a number on Enter and on a press outside, but not on Escape', async () => {
    const wrapper = cell('number', 12)
    let panel = await edit(wrapper)
    await enter(panel.querySelector('input')!, '１,２００')
    panel.querySelector('form')!.dispatchEvent(new Event('submit', { cancelable: true }))
    await flushPromises()
    expect(wrapper.emitted('save')).toEqual([[1200, undefined]])
    expect(open()).toBe(false)
    expect(document.activeElement).toBe(wrapper.get('button').element)

    panel = await edit(wrapper)
    await enter(panel.querySelector('input')!, '')
    await outside()
    expect(wrapper.emitted('save')).toHaveLength(2)
    expect(wrapper.emitted('save')![1]![0]).toBeNull()

    panel = await edit(wrapper)
    await enter(panel.querySelector('input')!, '5')
    await key(panel.querySelector('input')!, 'Escape')
    expect(wrapper.emitted('save')).toHaveLength(2)
    expect(open()).toBe(false)
  })

  test('keeps what cannot be saved, and says why', async () => {
    const wrapper = cell('number', 12)
    const panel = await edit(wrapper)
    await enter(panel.querySelector('input')!, 'many')
    await outside()
    expect(open()).toBe(true)
    expect(panel.querySelector('[role=alert]')?.textContent).toMatch(/number/i)
    expect(wrapper.emitted('save')).toBeUndefined()
  })

  test('chooses an option with the arrow keys', async () => {
    const wrapper = cell('select', null, { options: [{ id: 'a', name: 'Open', color: 'blue' }, { id: 'b', name: 'Done', color: 'green' }] })
    const panel = await edit(wrapper)
    expect(document.activeElement).toBe(panel.querySelector('input[type=search]'))
    await key(document.activeElement!, 'ArrowDown')
    await key(document.activeElement!, 'ArrowDown')
    expect(document.activeElement?.textContent).toContain('Done')
    await key(document.activeElement!, 'Enter')
    expect(wrapper.emitted('save')![0]![0]).toBe('b')
    expect(open()).toBe(false)
  })

  test('sends the names of the chosen people along, so that they show at once', async () => {
    bases.people.mockResolvedValue([{ id: 'ann', name: 'Ann' }])
    const wrapper = cell('person', ['bob'])
    const panel = await edit(wrapper)
    panel.querySelector<HTMLElement>('[role=option]')!.click()
    await flushPromises()
    expect(wrapper.emitted('save')![0]).toEqual([['bob', 'ann'], { users: { ann: { name: 'Ann' } }, pages: {}, files: {} }])
    expect(open()).toBe(true)
  })

  test('a date can have an end and a time', async () => {
    const wrapper = cell('date', { start: '2027-02-03' })
    const panel = await edit(wrapper)
    const [withEnd] = panel.querySelectorAll<HTMLInputElement>('input[type=checkbox]')
    withEnd!.click()
    await flushPromises()
    await enter(panel.querySelectorAll<HTMLInputElement>('input[type=date]')[1]!, '2027-02-05')
    await outside()
    expect(wrapper.emitted('save')![0]![0]).toEqual({ start: '2027-02-03', end: '2027-02-05' })
  })

  test('a checkbox is changed directly', async () => {
    const wrapper = cell('checkbox', null)
    await wrapper.get('input').setValue(true)
    await wrapper.get('input').setValue(false)
    expect(wrapper.emitted('save')).toEqual([[true], [null]])
  })
})
