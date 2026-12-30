import { enableAutoUnmount, flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import type { BaseProperty, Json } from '@kawaii-wiki/core'
import type { SaveValue } from '@/lib/bases'
import BaseCell from './BaseCell.vue'

const bases = vi.hoisted(() => ({ people: vi.fn(), pages: vi.fn() }))
vi.mock('@/lib/api', () => ({ Api: { bases } }))
enableAutoUnmount(afterEach)

const none = { users: {}, pages: {}, files: {} }
const property = (type: string, config: BaseProperty['config'] = {}): BaseProperty => ({ id: 'p', name: 'Pages', type, config, position: 'a', version: 1 } as unknown as BaseProperty)
const save = vi.fn<SaveValue>()
const cell = (type: string, value: Json, config: BaseProperty['config'] = {}, editable = true): VueWrapper =>
  mount(BaseCell, { attachTo: document.body, props: { baseId: 'b', property: property(type, config), value, references: none, rowTitle: 'First', rowPath: 'plan/first', editable, save } })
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
const submit = async (panel: HTMLElement): Promise<void> => {
  panel.querySelector('form')!.dispatchEvent(new Event('submit', { cancelable: true }))
  await flushPromises()
}
const alertIn = (panel: HTMLElement): string => panel.querySelector('[role=alert]')?.textContent ?? ''
const press = async (panel: HTMLElement, label: string): Promise<void> => {
  [...panel.querySelectorAll('button')].find((button) => button.textContent?.trim() === label)!.click()
  await flushPromises()
}

describe('BaseCell', () => {
  beforeEach(() => {
    vi.resetAllMocks()
    save.mockResolvedValue(null)
  })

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
    await submit(panel)
    expect(save.mock.calls).toEqual([[1200, 12, undefined]])
    expect(open()).toBe(false)
    expect(document.activeElement).toBe(wrapper.get('button').element)

    panel = await edit(wrapper)
    await enter(panel.querySelector('input')!, '')
    await outside()
    expect(save).toHaveBeenCalledTimes(2)
    expect(save.mock.lastCall![0]).toBeNull()

    panel = await edit(wrapper)
    await enter(panel.querySelector('input')!, '5')
    await key(panel.querySelector('input')!, 'Escape')
    expect(save).toHaveBeenCalledTimes(2)
    expect(open()).toBe(false)
  })

  test('keeps what cannot be saved, and says why', async () => {
    const wrapper = cell('number', 12)
    const panel = await edit(wrapper)
    await enter(panel.querySelector('input')!, 'many')
    await outside()
    expect(open()).toBe(true)
    expect(alertIn(panel)).toMatch(/number/i)
    expect(panel.querySelector('input')!.getAttribute('aria-invalid')).toBe('true')
    expect(save).not.toHaveBeenCalled()
  })

  test('saves nothing when nothing was entered, also when the value changed underneath', async () => {
    const wrapper = cell('text', 'mine')
    await edit(wrapper)
    await wrapper.setProps({ value: 'theirs' })
    await outside()
    expect(open()).toBe(false)
    expect(save).not.toHaveBeenCalled()
  })

  test('sends what the editor was opened on, not what replaced it meanwhile', async () => {
    const wrapper = cell('text', 'before')
    const panel = await edit(wrapper)
    await wrapper.setProps({ value: 'theirs' })
    await enter(panel.querySelector('input')!, 'mine')
    await outside()
    expect(save.mock.calls).toEqual([['mine', 'before', undefined]])
  })

  test('checks an address and the length of a text before anything is sent', async () => {
    let panel = await edit(cell('url', null))
    await enter(panel.querySelector('input')!, 'example.com')
    await outside()
    expect(open()).toBe(true)
    expect(alertIn(panel)).toContain('https://')
    await key(panel.querySelector('input')!, 'Escape')

    panel = await edit(cell('long_text', null))
    await enter(panel.querySelector('textarea') as unknown as HTMLInputElement, 'a'.repeat(50_001))
    await outside()
    expect(open()).toBe(true)
    expect(alertIn(panel)).toContain('50,000')
    expect(save).not.toHaveBeenCalled()
  })

  test('stays until the server has answered', async () => {
    let answer!: (reason: string | null) => void
    save.mockReturnValue(new Promise((resolve) => { answer = resolve }))
    const panel = await edit(cell('text', 'before'))
    await enter(panel.querySelector('input')!, 'mine')
    await outside()
    await outside()
    expect(open()).toBe(true)
    expect(panel.querySelector('input')!.readOnly).toBe(true)
    expect(save).toHaveBeenCalledOnce()
    answer(null)
    await flushPromises()
    expect(open()).toBe(false)
  })

  test('gives a refused text back with the reason, and sends it again only when asked', async () => {
    save.mockResolvedValue('Somebody was faster.')
    const wrapper = cell('long_text', 'before')
    const panel = await edit(wrapper)
    const field = panel.querySelector('textarea')!
    await enter(field as unknown as HTMLInputElement, 'a long story')
    await outside()
    expect(open()).toBe(true)
    expect(field.value).toBe('a long story')
    expect(alertIn(panel)).toBe('Somebody was faster.')

    await outside()
    await wrapper.get('button').trigger('click')
    await flushPromises()
    expect(open()).toBe(true)
    expect(save).toHaveBeenCalledOnce()

    await press(panel, 'Save')
    expect(save.mock.calls).toEqual([['a long story', 'before', undefined], ['a long story', 'before', undefined]])
    await press(panel, 'Discard changes')
    expect(open()).toBe(false)
  })

  test('a refused choice is not left ticked', async () => {
    save.mockResolvedValue('No.')
    const panel = await edit(cell('select', null, { options: [{ id: 'a', name: 'Open', color: 'blue' }] }))
    const option = panel.querySelector<HTMLElement>('[role=option]')!
    option.click()
    await flushPromises()
    expect(open()).toBe(true)
    expect(alertIn(panel)).toBe('No.')
    expect(option.getAttribute('aria-selected')).toBe('false')
    option.click()
    await flushPromises()
    expect(save.mock.calls.map(([value]) => value)).toEqual(['a', 'a'])
  })

  test('each choice builds on the one before it, and a second click does not take a single one back', async () => {
    const answers: ((reason: null) => void)[] = []
    save.mockImplementation(() => new Promise((resolve) => { answers.push(resolve) }))
    const options = [{ id: 'a', name: 'A', color: 'blue' as const }, { id: 'b', name: 'B', color: 'red' as const }]
    let panel = await edit(cell('multi_select', null, { options }))
    const [first, second] = panel.querySelectorAll<HTMLElement>('[role=option]')
    first!.click()
    await flushPromises()
    second!.click()
    await flushPromises()
    expect(save).toHaveBeenCalledOnce()
    answers[0]!(null)
    await flushPromises()
    expect(save.mock.lastCall!.slice(0, 2)).toEqual([['a', 'b'], ['a']])
    answers[1]!(null)
    await outside()

    save.mockClear()
    panel = await edit(cell('select', null, { options }))
    const choice = panel.querySelector<HTMLElement>('[role=option]')!
    choice.click()
    choice.click()
    await flushPromises()
    expect(save.mock.calls.map(([value]) => value)).toEqual(['a'])
  })

  test('chooses an option with the arrow keys', async () => {
    const wrapper = cell('select', null, { options: [{ id: 'a', name: 'Open', color: 'blue' }, { id: 'b', name: 'Done', color: 'green' }] })
    const panel = await edit(wrapper)
    expect(document.activeElement).toBe(panel.querySelector('input[type=search]'))
    await key(document.activeElement!, 'ArrowDown')
    await key(document.activeElement!, 'ArrowDown')
    expect(document.activeElement?.textContent).toContain('Done')
    await key(document.activeElement!, 'Enter')
    expect(save.mock.calls[0]![0]).toBe('b')
    expect(open()).toBe(false)
  })

  test('sends the names of the chosen people along, so that they show at once', async () => {
    bases.people.mockResolvedValue([{ id: 'ann', name: 'Ann' }])
    const wrapper = cell('person', ['bob'])
    const panel = await edit(wrapper)
    panel.querySelector<HTMLElement>('[role=option]')!.click()
    await flushPromises()
    expect(save.mock.calls[0]).toEqual([['bob', 'ann'], ['bob'], { users: { ann: { name: 'Ann' } }, pages: {}, files: {} }])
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
    expect(save.mock.calls[0]![0]).toEqual({ start: '2027-02-03', end: '2027-02-05' })
  })

  test('a checkbox is changed directly', async () => {
    const wrapper = cell('checkbox', null)
    await wrapper.get('input').setValue(true)
    await wrapper.get('input').setValue(false)
    expect(save.mock.calls).toEqual([[true, null], [null, null]])
  })
})
