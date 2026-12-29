import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, test } from 'vitest'
import AnchoredPanel from './AnchoredPanel.vue'

enableAutoUnmount(afterEach)

describe('AnchoredPanel', () => {
  let anchor: HTMLButtonElement
  beforeEach(() => {
    document.body.innerHTML = '<button id="anchor">Open</button><button id="other">Other</button>'
    anchor = document.querySelector('#anchor')!
  })
  const open = async () => {
    const wrapper = mount(AnchoredPanel, { attachTo: document.body, props: { anchor, label: 'Status' }, slots: { default: '<input id="first" /><button id="last">Save</button>' } })
    await flushPromises()
    return { wrapper, panel: document.querySelector<HTMLElement>('[role=dialog]')! }
  }
  const press = (target: Element, key: string, init: KeyboardEventInit = {}): KeyboardEvent => {
    const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init })
    target.dispatchEvent(event)
    return event
  }

  test('is placed before it takes the focus', async () => {
    const { panel } = await open()
    expect(panel.style.visibility).toBe('')
    expect(panel.getAttribute('aria-label')).toBe('Status')
    expect(document.activeElement?.id).toBe('first')
  })

  test('Escape closes only the panel, and the focus goes back', async () => {
    const { wrapper } = await open()
    let reached = false
    const listen = (): void => { reached = true }
    document.addEventListener('keydown', listen)
    press(document.activeElement!, 'Escape')
    document.removeEventListener('keydown', listen)
    expect(reached).toBe(false)
    expect(wrapper.emitted('close')).toEqual([['escape']])
    expect(document.activeElement).toBe(anchor)
  })

  test('Tab stays within the panel', async () => {
    await open()
    const [first, last] = ['#first', '#last'].map((id) => document.querySelector<HTMLElement>(id)!) as [HTMLElement, HTMLElement]
    expect(press(first, 'Tab', { shiftKey: true }).defaultPrevented).toBe(true)
    expect(document.activeElement).toBe(last)
    press(last, 'Tab')
    expect(document.activeElement).toBe(first)
  })

  test('a press elsewhere closes it, one on its own control does not', async () => {
    const { wrapper, panel } = await open()
    const down = (target: Element): boolean => target.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true }))
    down(panel)
    down(anchor)
    expect(wrapper.emitted('close')).toBeUndefined()
    down(document.querySelector('#other')!)
    expect(wrapper.emitted('close')).toEqual([['outside']])
  })
})
