<script setup lang="ts">
/** What was just moved in a calendar or a timeline, said aloud, with the way back. */
import { computed } from 'vue'
import type { BaseProperty } from '@kawaii-wiki/core'
import type { DateMoves } from '@/composables/useDateMoves'
import { browserTimeZone, daysText, rowDays } from '@/lib/baseLayouts'
import { useI18n } from '@/lib/i18n'

const props = defineProps<{ moves: DateMoves; date: BaseProperty; end?: BaseProperty }>()
const emit = defineEmits<{ undo: [] }>()
const { t } = useI18n()
const zone = browserTimeZone()

const text = computed(() => {
  const last = props.moves.last.value
  const days = last && rowDays(last.row, props.date, props.end, zone)
  return days ? t(last.undone ? 'baseDatesPutBack' : 'baseDatesMoved', { title: last.row.title, days: daysText(days) }) : ''
})
</script>

<template>
  <!-- It stays at the bottom of the window while the view is on screen, and is there before it has something to say. -->
  <div class="sticky bottom-2 z-10" role="status">
    <p v-if="text" class="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-md border border-[var(--c-border)] bg-[var(--c-surface)] px-3 py-1.5 text-sm">
      <span class="min-w-0 flex-1 break-words">{{ text }}</span>
      <button v-if="moves.canUndo.value" class="btn-ghost" type="button" @click="emit('undo')">{{ t('baseUndoMove') }}</button>
    </p>
  </div>
</template>
