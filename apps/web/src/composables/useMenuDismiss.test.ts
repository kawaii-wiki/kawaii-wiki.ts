import { mount } from '@vue/test-utils'
import { defineComponent, ref } from 'vue'
import { describe, expect, test } from 'vitest'
import { useMenuDismiss } from './useMenuDismiss'

const Menus = defineComponent({
  setup() {
    const root = ref<HTMLElement | null>(null)
    useMenuDismiss(root, 'details[data-menu]')
    return { root }
  },
  template: `
    <div ref="root">
      <details data-menu open><summary>Menu</summary><button>Item</button></details>
      <details open><summary>Folder</summary></details>
    </div>
  `,
})

const isOpen = (element: Element): boolean => element.hasAttribute('open')

describe('useMenuDismiss', () => {
  test('closes a menu on a press outside it, and leaves other details alone', () => {
    const wrapper = mount(Menus, { attachTo: document.body })
    const [menu, folder] = wrapper.findAll('details').map((item) => item.element)

    wrapper.get('button').element.dispatchEvent(new Event('pointerdown', { bubbles: true }))
    expect(isOpen(menu!)).toBe(true)

    document.body.dispatchEvent(new Event('pointerdown', { bubbles: true }))
    expect(isOpen(menu!)).toBe(false)
    expect(isOpen(folder!)).toBe(true)
    wrapper.unmount()
  })

  test('returns focus to the menu button on Escape', () => {
    const wrapper = mount(Menus, { attachTo: document.body })
    wrapper.get('button').element.focus()

    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
    expect(isOpen(wrapper.get('details').element)).toBe(false)
    expect(document.activeElement).toBe(wrapper.get('summary').element)
    wrapper.unmount()
  })
})
