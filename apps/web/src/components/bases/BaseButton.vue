<script setup lang="ts">
/** A button of a row. The server checks what it does against the rights of whoever presses it. */
import { computed, ref } from 'vue'
import type { BaseProperty } from '@kawaii-wiki/core'
import { useI18n } from '@/lib/i18n'

const props = defineProps<{
  property: BaseProperty
  rowTitle: string
  /** Whether the reader may edit the row. A button that only adds rows elsewhere does not need that. */
  editable: boolean
  press: () => Promise<void>
  tabindex?: number
}>()
const { t } = useI18n()
const pressing = ref(false)
const allowed = computed(() => props.editable || (props.property.config.button?.actions.every(({ type }) => type === 'add_row') ?? false))
const run = async (): Promise<void> => {
  pressing.value = true
  try {
    await props.press()
  } finally {
    pressing.value = false
  }
}
</script>

<template>
  <button
    type="button" data-cell class="btn-ghost max-w-full border border-[var(--c-border)] py-1" :tabindex="tabindex" :disabled="!allowed || pressing"
    :aria-label="t('baseButtonFor', { name: property.name, row: rowTitle })" :aria-busy="pressing" @click="run"
  ><span class="min-w-0 truncate">{{ property.name }}</span></button>
</template>
