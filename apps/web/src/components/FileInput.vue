<script setup lang="ts">
import { ref } from 'vue'
import AppIcon from '@/components/AppIcon.vue'
import { useI18n } from '@/lib/i18n'

const props = withDefaults(defineProps<{
  accept?: string
  multiple?: boolean
  disabled?: boolean
  ariaLabel?: string
  /** Files can also be dropped on it. */
  droppable?: boolean
  /** Said instead of the names, by one who lists what was chosen. */
  summary?: string
}>(), {
  accept: undefined,
  multiple: false,
  disabled: false,
  ariaLabel: undefined,
  droppable: false,
  summary: undefined,
})

const emit = defineEmits<{ change: [files: FileList | null] }>()
const input = ref<HTMLInputElement | null>(null)
const selectedNames = ref<string[]>([])
const { t } = useI18n()

const choose = (): void => {
  if (!input.value) return
  input.value.value = ''
  input.value.click()
}

const take = (files: FileList | null): void => {
  selectedNames.value = Array.from(files ?? []).map((file) => file.name)
  emit('change', files)
}

const changed = (event: Event): void => take((event.target as HTMLInputElement).files)

/** A drag of files is over it. */
const isOver = ref(false)
const dragged = (event: DragEvent): void => {
  if (!props.droppable || !event.dataTransfer?.types.includes('Files')) return
  // Without this the browser opens the file instead.
  event.preventDefault()
  isOver.value = !props.disabled
}
const dropped = (event: DragEvent): void => {
  if (!props.droppable || !event.dataTransfer?.files.length) return
  event.preventDefault()
  isOver.value = false
  if (!props.disabled) take(event.dataTransfer.files)
}
</script>

<template>
  <div
    class="flex min-w-0 flex-wrap items-center gap-2"
    :class="droppable ? ['rounded-md border border-dashed p-3', isOver ? 'border-[var(--c-accent)]' : 'border-[var(--c-border)]'] : []"
    @dragover="dragged"
    @dragleave="isOver = false"
    @drop="dropped"
  >
    <input
      ref="input"
      class="sr-only"
      type="file"
      :accept="accept"
      :multiple="multiple"
      :disabled="disabled"
      :aria-label="ariaLabel || t('chooseFile')"
      @change="changed"
    />
    <button class="btn-ghost border border-[var(--c-border)]" type="button" :disabled="disabled" @click="choose">
      <AppIcon name="upload" :size="16" />{{ t(multiple ? 'chooseFiles' : 'chooseFile') }}
    </button>
    <span class="min-w-0 max-w-full truncate text-sm text-[var(--c-text-muted)]">
      {{ summary ?? (selectedNames.length ? selectedNames.join(', ') : t('noFileSelected')) }}
    </span>
  </div>
</template>
