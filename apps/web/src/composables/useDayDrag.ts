/**
 * Dragging something over days with a mouse, a pen or a finger.
 *
 * A mouse drags once it has moved a little, so that a click stays a click. A finger has to stay down
 * for a moment first, so that a swipe still scrolls the page. Escape or the browser taking the pointer
 * away ends the drag without a change.
 */
import { onUnmounted, shallowRef } from 'vue'

const SLOP = 4
const TOUCH_SLOP = 10
const HOLD = 350

export interface DayDrag<T> {
  readonly item: T
  /** How far it would move if it were let go now. `null`: it cannot be dropped here. */
  readonly days: number | null
}

export interface DayDragOptions<T> {
  daysAt(event: PointerEvent, item: T, from: { readonly x: number; readonly y: number }): number | null
  drop(item: T, days: number): void
}

export const useDayDrag = <T>({ daysAt, drop }: DayDragOptions<T>) => {
  const dragging = shallowRef<DayDrag<T> | null>(null)
  let release: (() => void) | null = null

  /** The click that follows a drag opens nothing. */
  const swallowClick = (): void => {
    const stop = (event: Event): void => {
      event.preventDefault()
      event.stopPropagation()
    }
    window.addEventListener('click', stop, { capture: true, once: true })
    setTimeout(() => window.removeEventListener('click', stop, { capture: true }))
  }

  const press = (event: PointerEvent, item: T): void => {
    release?.()
    if (event.button !== 0 || !event.isPrimary) return
    const from = { x: event.clientX, y: event.clientY }
    const touch = event.pointerType === 'touch'
    const start = (): void => { dragging.value = { item, days: 0 } }
    const timer = touch ? setTimeout(start, HOLD) : null

    const moved = (next: PointerEvent): void => {
      if (next.pointerId !== event.pointerId) return
      const distance = Math.hypot(next.clientX - from.x, next.clientY - from.y)
      if (!dragging.value) {
        // A finger that moves before it has rested is scrolling.
        if (touch) return void (distance > TOUCH_SLOP && release?.())
        if (distance <= SLOP) return
        start()
      }
      next.preventDefault()
      dragging.value = { item, days: daysAt(next, item, from) }
    }
    const up = (next: PointerEvent): void => {
      if (next.pointerId !== event.pointerId) return
      const held = dragging.value
      release?.()
      if (!held) return
      swallowClick()
      const days = daysAt(next, item, from)
      if (days) drop(item, days)
    }
    const cancel = (next: Event): void => {
      if (next instanceof PointerEvent && next.pointerId !== event.pointerId) return
      release?.()
    }
    const key = (next: KeyboardEvent): void => {
      if (next.key !== 'Escape' || !dragging.value) return
      next.preventDefault()
      next.stopPropagation()
      release?.()
      // The button is still down: letting it go must not open the row.
      window.addEventListener('pointerup', swallowClick, { once: true })
    }

    window.addEventListener('pointermove', moved)
    window.addEventListener('pointerup', up)
    window.addEventListener('pointercancel', cancel)
    window.addEventListener('keydown', key, true)
    window.addEventListener('blur', cancel)
    release = () => {
      release = null
      if (timer) clearTimeout(timer)
      dragging.value = null
      window.removeEventListener('pointermove', moved)
      window.removeEventListener('pointerup', up)
      window.removeEventListener('pointercancel', cancel)
      window.removeEventListener('keydown', key, true)
      window.removeEventListener('blur', cancel)
    }
  }

  /** On the element that is dragged: a finger that drags does not scroll. */
  const holdStill = (event: Event): void => {
    if (dragging.value && event.cancelable) event.preventDefault()
  }
  /** A long press would open the browser's menu of a link. */
  const noMenu = (event: MouseEvent): void => {
    if (release && (event as PointerEvent).pointerType !== 'mouse') event.preventDefault()
  }

  onUnmounted(() => release?.())

  return { dragging, press, holdStill, noMenu }
}
