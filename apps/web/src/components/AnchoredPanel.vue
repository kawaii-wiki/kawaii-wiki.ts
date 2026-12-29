<script setup lang="ts">
/**
 * A small panel next to the control that opened it. It is placed in the window and not in the
 * control's own box, so that a scrolling table cannot cut it off.
 */
import { nextTick, onBeforeUnmount, onMounted, ref } from 'vue'

const props = withDefaults(defineProps<{
  anchor: HTMLElement | null
  label: string
  panelClass?: string
}>(), { panelClass: 'w-72' })
/** After Escape, what was entered is not wanted. */
const emit = defineEmits<{ close: [reason: 'escape' | 'outside' | 'done'] }>()

const panel = ref<HTMLElement | null>(null)
const place = ref<Record<string, string>>({ visibility: 'hidden' })
const MARGIN = 8

const position = (): void => {
  if (!panel.value || !props.anchor) return
  const anchor = props.anchor.getBoundingClientRect()
  const { offsetWidth: width, scrollHeight: height } = panel.value
  const below = window.innerHeight - anchor.bottom - MARGIN * 2
  const above = anchor.top - MARGIN * 2
  const upwards = height > below && above > below
  const left = Math.max(MARGIN, Math.min(anchor.left, window.innerWidth - width - MARGIN))
  place.value = {
    left: `${left}px`,
    maxHeight: `${Math.max(160, upwards ? above : below)}px`,
    ...(upwards ? { bottom: `${window.innerHeight - anchor.top + 4}px` } : { top: `${anchor.bottom + 4}px` }),
  }
}

const close = (reason: 'escape' | 'done' = 'done'): void => {
  props.anchor?.focus()
  emit('close', reason)
}

const onPointerDown = (event: PointerEvent): void => {
  const target = event.target as Node | null
  if (target && (panel.value?.contains(target) || props.anchor?.contains(target))) return
  emit('close', 'outside')
}

const onKeydown = (event: KeyboardEvent): void => {
  // The dialog behind the panel stays open.
  if (event.key === 'Escape') {
    event.stopPropagation()
    event.preventDefault()
    close('escape')
  } else if (event.key === 'Tab') {
    event.stopPropagation()
    const stops = [...panel.value?.querySelectorAll<HTMLElement>('a[href], button:not([disabled]), input:not([disabled]), select, textarea, [tabindex="0"]') ?? []]
    const edge = event.shiftKey ? stops[0] : stops.at(-1)
    if (stops.length && document.activeElement !== edge) return
    event.preventDefault()
    ;(event.shiftKey ? stops.at(-1) : stops[0])?.focus()
  }
}

let observer: ResizeObserver | null = null
onMounted(async () => {
  document.addEventListener('pointerdown', onPointerDown, true)
  window.addEventListener('resize', position)
  window.addEventListener('scroll', position, true)
  await nextTick()
  position()
  if (typeof ResizeObserver !== 'undefined' && panel.value) {
    observer = new ResizeObserver(position)
    observer.observe(panel.value)
  }
  // The panel is hidden until it has its place, and what is hidden cannot take the focus.
  await nextTick()
  if (panel.value?.contains(document.activeElement)) return
  (panel.value?.querySelector<HTMLElement>('[data-autofocus], input, textarea, select, button, [tabindex="0"]') ?? panel.value)?.focus()
})
onBeforeUnmount(() => {
  observer?.disconnect()
  document.removeEventListener('pointerdown', onPointerDown, true)
  window.removeEventListener('resize', position)
  window.removeEventListener('scroll', position, true)
})
defineExpose({ close })
</script>

<template>
  <Teleport to="body">
    <section
      ref="panel"
      class="fixed z-60 max-w-[calc(100vw-1rem)] overflow-y-auto rounded-md border border-[var(--c-border)] bg-[var(--c-surface)] p-2 text-sm text-[var(--c-text)] shadow-lg"
      :class="panelClass"
      :style="place"
      role="dialog"
      :aria-label="label"
      tabindex="-1"
      @keydown="onKeydown"
    >
      <slot :close="() => close()" />
    </section>
  </Teleport>
</template>
