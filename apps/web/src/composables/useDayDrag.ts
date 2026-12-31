/**
 * Dragging something over days with a mouse, a pen or a finger.
 *
 * A mouse drags once it has moved a little, so that a click stays a click. A finger has to stay down
 * for a moment first, so that a swipe still scrolls the page. Escape or the browser taking the pointer
 * away ends the drag without a change. Near the top or the bottom of the window the page scrolls, so
 * that a row can be taken to days that are not on screen.
 */
import { onUnmounted, shallowRef } from 'vue'

const SLOP = 4
const TOUCH_SLOP = 10
const HOLD = 350
/** This close to the edge of the screen, a drag that goes towards it scrolls. More at the top, under the bar. */
const TOP_EDGE = 96
const BOTTOM_EDGE = 72
const SCROLL_STEP = 12
const SCROLL_EVERY = 16

export interface DayDrag<T> {
  readonly item: T
  /** How far it would move if it were let go now. `null`: it cannot be dropped here. */
  readonly days: number | null
}

export interface DayDragOptions<T> {
  daysAt(event: PointerEvent, item: T, from: { readonly x: number; readonly y: number }): number | null
  drop(item: T, days: number): void
}

/** What scrolls when this element is to be scrolled out of view. */
const scrollerOf = (element: Element | null): Element => {
  for (let node = element?.parentElement; node; node = node.parentElement) {
    if (node.scrollHeight > node.clientHeight && /auto|scroll/.test(getComputedStyle(node).overflowY)) return node
  }
  return document.scrollingElement ?? document.documentElement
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
    const scroller = scrollerOf(event.currentTarget as Element | null)
    let last: PointerEvent | null = null
    let scrolling: ReturnType<typeof setInterval> | null = null
    const scroll = (): void => {
      if (!last || !dragging.value) return
      // Not while something there takes the row, such as "next month".
      if (document.elementFromPoint(last.clientX, last.clientY)?.closest('[data-turn]')) return
      const by = last.clientY > window.innerHeight - BOTTOM_EDGE && last.clientY > from.y + SLOP ? SCROLL_STEP
        : last.clientY < TOP_EDGE && last.clientY < from.y - SLOP ? -SCROLL_STEP : 0
      if (!by) return
      scroller.scrollBy(0, by)
      dragging.value = { item, days: daysAt(last, item, from) }
    }
    const start = (): void => {
      dragging.value = { item, days: 0 }
      scrolling = setInterval(scroll, SCROLL_EVERY)
    }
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
      last = next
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
      if (scrolling) clearInterval(scrolling)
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
