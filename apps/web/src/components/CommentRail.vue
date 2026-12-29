<script setup lang="ts">
/**
 * One button beside each block of a text: how many threads it has, or a way to begin one.
 * The whole rail is one stop for the Tab key; the arrow keys go from block to block.
 */
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import AppIcon from '@/components/AppIcon.vue'
import { blockElements, blockIdOf, readBlockText } from '@/lib/blockDom'
import { useI18n } from '@/lib/i18n'

const props = withDefaults(defineProps<{
  /** The element with the blocks. */
  content: HTMLElement | null
  /** Changes when the content does. */
  revision: string
  /** Open threads by block id. */
  counts: ReadonlyMap<string, number>
  /** The block whose threads are on the screen. */
  open?: string | null
  /** Whether threads can be begun, so that blocks without one get a button. */
  writable: boolean
  /** Show the buttons of all blocks, not only of the one under the pointer. */
  all?: boolean
  /** What pressing a button does, for its name. */
  purpose?: 'comment' | 'attach'
}>(), { open: null, all: false, purpose: 'comment' })
const emit = defineEmits<{ choose: [blockId: string, button: HTMLElement] }>()

const { t } = useI18n()
const rail = ref<HTMLElement | null>(null)

interface Marker {
  readonly id: string
  readonly text: string
  readonly top: number
}
const markers = ref<Marker[]>([])
const pointed = ref<string | null>(null)
const current = ref<string | null>(null)

const BUTTON_HEIGHT = 26
const NAME_LENGTH = 60

const measure = (): void => {
  const { content } = props
  if (!content || !rail.value) return
  const origin = rail.value.getBoundingClientRect().top
  let free = 0
  markers.value = blockElements(content).flatMap((element) => {
    const { top, height } = element.getBoundingClientRect()
    const id = blockIdOf(element)
    // Blocks in a closed tab have no place on the screen.
    if (!height || !(props.writable || props.counts.has(id))) return []
    const place = Math.max(top - origin, free)
    free = place + BUTTON_HEIGHT
    const { text } = readBlockText(element)
    return [{ id, top: place, text: text.length > NAME_LENGTH ? `${text.slice(0, NAME_LENGTH)}…` : text }]
  })
}

/** The one button that Tab stops at. */
const stop = computed(() => markers.value.find(({ id }) => id === current.value)?.id
  ?? markers.value.find(({ id }) => props.counts.has(id))?.id
  ?? markers.value[0]?.id)

const isShown = (id: string): boolean => props.all || props.counts.has(id) || id === pointed.value || id === props.open
const nameOf = ({ id, text }: Marker): string => {
  const about = text || t('blockWithoutText')
  if (props.purpose === 'attach') return t('attachHere', { text: about })
  const count = props.counts.get(id)
  return count ? t('threadsOnBlock', { count, text: about }) : t('commentOnBlock', { text: about })
}

const buttonOf = (id: string): HTMLElement | null =>
  [...rail.value?.querySelectorAll<HTMLElement>('button') ?? []].find((button) => button.dataset.block === id) ?? null
const focusMarker = (id: string | undefined): void => {
  if (!id) return
  current.value = id
  buttonOf(id)?.focus()
}

const onKeydown = (event: KeyboardEvent): void => {
  const index = markers.value.findIndex(({ id }) => id === stop.value)
  const target = ({
    ArrowDown: Math.min(index + 1, markers.value.length - 1),
    ArrowUp: Math.max(index - 1, 0),
    Home: 0,
    End: markers.value.length - 1,
  } as Record<string, number>)[event.key]
  if (target === undefined) return
  event.preventDefault()
  focusMarker(markers.value[target]?.id)
}

const onPointer = (event: Event): void => {
  const element = event.target instanceof Element ? event.target.closest<HTMLElement>('[data-block-id]') : null
  if (element) pointed.value = blockIdOf(element)
}

let resized: ResizeObserver | null = null
let watched: HTMLElement | null = null
const release = (): void => {
  resized?.disconnect()
  watched?.removeEventListener('pointerover', onPointer)
  watched?.removeEventListener('click', measure)
}
const observe = (): void => {
  release()
  watched = props.content
  if (!watched) return
  resized = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(measure)
  resized?.observe(watched)
  watched.addEventListener('pointerover', onPointer)
  // A tab shows other blocks without a change of size.
  watched.addEventListener('click', measure)
  measure()
}
onMounted(observe)
onBeforeUnmount(release)
watch(() => props.content, observe, { flush: 'post' })
watch(() => [props.revision, props.counts, props.writable], measure, { flush: 'post' })

defineExpose({ buttonOf, focusFirst: () => focusMarker(stop.value) })
</script>

<template>
  <div
    ref="rail"
    class="comment-rail absolute inset-y-0 right-0 w-8 print:hidden"
    role="toolbar"
    aria-orientation="vertical"
    :aria-label="purpose === 'attach' ? t('attachRail') : t('commentRail')"
    @keydown="onKeydown"
  >
    <button
      v-for="marker in markers"
      :key="marker.id"
      type="button"
      class="absolute right-0 inline-flex h-6 min-w-6 items-center justify-center gap-0.5 rounded border px-1 text-xs font-medium focus-visible:opacity-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--c-accent-text)]"
      :class="[
        counts.has(marker.id) && purpose === 'comment'
          ? 'border-[var(--c-accent-text)] bg-[var(--c-surface)] text-[var(--c-accent-text)]'
          : 'border-[var(--c-border)] bg-[var(--c-surface)] text-[var(--c-text-muted)] hover:text-[var(--c-text)]',
        isShown(marker.id) ? '' : 'pointer-events-none opacity-0',
        open === marker.id ? 'ring-2 ring-[var(--c-accent-text)]' : '',
      ]"
      :style="{ top: `${marker.top}px` }"
      :data-block="marker.id"
      :tabindex="marker.id === stop ? 0 : -1"
      :aria-label="nameOf(marker)"
      :title="nameOf(marker)"
      :aria-expanded="purpose === 'comment' ? open === marker.id : undefined"
      @focus="current = marker.id"
      @pointerover="pointed = marker.id"
      @click="emit('choose', marker.id, $event.currentTarget as HTMLElement)"
    >
      <template v-if="counts.has(marker.id) && purpose === 'comment'">
        <AppIcon name="comment" :size="12" />{{ counts.get(marker.id) }}
      </template>
      <AppIcon v-else name="plus" :size="14" />
    </button>
  </div>
</template>
