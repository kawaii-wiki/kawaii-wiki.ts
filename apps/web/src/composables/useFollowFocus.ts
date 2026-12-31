/**
 * Keeps the focus on something that is moved with the keyboard, though the move puts it elsewhere on
 * the page. It lets go after a moment, or as soon as the person goes somewhere else themselves.
 */
import { type Ref, nextTick, onUnmounted, watch } from 'vue'

export const useFollowFocus = (root: Ref<HTMLElement | null>, changes: () => unknown) => {
  let wanted: string | null = null
  let timer: ReturnType<typeof setTimeout> | null = null

  const restore = async (): Promise<void> => {
    await nextTick()
    const active = document.activeElement
    if (!wanted || !root.value || (active && active !== document.body && !root.value.contains(active))) return
    // A view can hold the same row twice, of which one is hidden at this width.
    const found = [...root.value.querySelectorAll<HTMLElement>(wanted)]
    const target = found.find((element) => element.offsetParent !== null) ?? found[0]
    if (target && target !== active) target.focus()
  }
  const stop = (): void => {
    wanted = null
    if (timer) clearTimeout(timer)
    timer = null
  }
  watch(changes, () => void restore(), { flush: 'post' })
  onUnmounted(stop)

  return {
    stop,
    to(selector: string): void {
      stop()
      wanted = selector
      timer = setTimeout(stop, 3_000)
      void restore()
    },
  }
}
