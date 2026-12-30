<script setup lang="ts">
/** Adds a row with a day, below a calendar or a timeline. */
import { ref, watch } from 'vue'
import type { BaseProperty } from '@kawaii-wiki/core'
import type { BaseState } from '@/composables/useBase'
import { useI18n } from '@/lib/i18n'

const props = defineProps<{ state: BaseState; date: BaseProperty; day: string }>()
const { t } = useI18n()
const title = ref('')
const chosen = ref(props.day)
watch(() => props.day, (day) => { chosen.value = day })
const adding = ref(false)
const add = async (): Promise<void> => {
  const text = title.value.trim()
  if (!text || adding.value) return
  adding.value = true
  if (await props.state.addRow(text, chosen.value ? { [props.date.id]: { start: chosen.value } } : {})) title.value = ''
  adding.value = false
}
</script>

<template>
  <form class="flex flex-wrap items-center gap-2" @submit.prevent="add">
    <input v-model="title" class="input w-56 max-w-full py-1.5 text-sm" :placeholder="t('baseNewRow')" :aria-label="t('baseNewRow')" maxlength="200" />
    <input v-model="chosen" class="input w-auto max-w-full py-1.5 text-sm" type="date" :aria-label="date.name" />
    <button class="btn-ghost" type="submit" :disabled="adding || !title.trim()">{{ t('baseAddRow') }}</button>
  </form>
</template>
