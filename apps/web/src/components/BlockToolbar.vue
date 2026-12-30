<script setup lang="ts">
/** The tools of the block with the cursor. One stop for Tab; arrows move between the tools. */
import { ref, watch } from 'vue'

export interface BlockTool {
  readonly id: string
  readonly label: string
  /** For a tool that is on or off. */
  readonly pressed?: boolean
}

const props = defineProps<{ label: string; tools: readonly BlockTool[] }>()
const emit = defineEmits<{ run: [id: string]; leave: [] }>()

const bar = ref<HTMLElement | null>(null)
const current = ref(0)
const controls = (): HTMLElement[] => [...bar.value?.querySelectorAll<HTMLElement>('button, select') ?? []]

watch(() => props.tools.length, (length) => {
  if (current.value >= length) current.value = 0
})

function onFocus(event: FocusEvent): void {
  const index = controls().indexOf(event.target as HTMLElement)
  if (index >= 0) current.value = index
}

function onKeydown(event: KeyboardEvent): void {
  if (event.key === 'Escape') {
    event.preventDefault()
    emit('leave')
    return
  }
  const all = controls()
  const at = all.indexOf(event.target as HTMLElement)
  const next = { ArrowRight: at + 1, ArrowLeft: at - 1, Home: 0, End: all.length - 1 }[event.key]
  if (at < 0 || next === undefined) return
  event.preventDefault()
  all[(next + all.length) % all.length]?.focus()
}

defineExpose({ focus: () => controls()[current.value]?.focus() })
</script>

<template>
  <div ref="bar" class="block-toolbar" role="toolbar" :aria-label="label" @keydown="onKeydown" @focusin="onFocus">
    <span class="block-toolbar-label" aria-hidden="true">{{ label }}</span>
    <button
      v-for="(tool, index) in tools"
      :key="tool.id"
      class="btn-ghost block-tool"
      type="button"
      :tabindex="index === current ? 0 : -1"
      :aria-pressed="tool.pressed"
      @mousedown.prevent
      @click="emit('run', tool.id)"
    >{{ tool.label }}</button>
    <slot />
  </div>
</template>
