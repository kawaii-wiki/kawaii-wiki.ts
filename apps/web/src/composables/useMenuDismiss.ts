import { onBeforeUnmount, onMounted, type Ref } from 'vue'

/**
 * Makes `<details>` menus inside `root` behave like menus: a press outside or Escape
 * closes them. Returns a function that closes every open one.
 */
export const useMenuDismiss = (root: Readonly<Ref<HTMLElement | null>>, selector = 'details'): (() => void) => {
  const openMenus = (): Element[] => [...root.value?.querySelectorAll(`${selector}[open]`) ?? []]
  const closeMenus = (): void => openMenus().forEach((menu) => menu.removeAttribute('open'))

  const onPointerDown = (event: PointerEvent): void => {
    const target = event.target as Node | null
    for (const menu of openMenus()) if (!target || !menu.contains(target)) menu.removeAttribute('open')
  }

  const onKeydown = (event: KeyboardEvent): void => {
    if (event.key !== 'Escape') return
    for (const menu of openMenus()) {
      // Focus would be lost with the closed content, so hand it back to the button.
      if (menu.contains(document.activeElement)) menu.querySelector('summary')?.focus()
      menu.removeAttribute('open')
    }
  }

  onMounted(() => {
    document.addEventListener('pointerdown', onPointerDown)
    document.addEventListener('keydown', onKeydown)
  })
  onBeforeUnmount(() => {
    document.removeEventListener('pointerdown', onPointerDown)
    document.removeEventListener('keydown', onKeydown)
  })

  return closeMenus
}
