<script setup lang="ts">
/** What was just moved in a calendar or a timeline, said aloud, with the way back. */
import { computed } from 'vue'
import type { BaseProperty } from '@kawaii-wiki/core'
import type { DateMoves } from '@/composables/useDateMoves'
import type { BaseRowView } from '@/lib/api'
import { browserTimeZone, daysText, rowDays } from '@/lib/baseLayouts'
import { useI18n } from '@/lib/i18n'

const props = defineProps<{ moves: DateMoves; date: BaseProperty; end?: BaseProperty }>()
const emit = defineEmits<{ undo: [] }>()
const { t } = useI18n()
const zone = browserTimeZone()

const days = (row: BaseRowView): string => {
  const covered = rowDays(row, props.date, props.end, zone)
  return covered ? daysText(covered) : ''
}
const text = computed(() => {
  const news = props.moves.news.value
  if (!news) return ''
  const { title } = news.row
  if (news.kind === 'failed') return `${t('baseDatesNotSaved', { title })} ${news.reason || t('baseDatesMoveAgain')}`
  return news.kind === 'moved'
    ? t('baseDatesMoved', { title, from: days(news.before), days: days(news.row) })
    : t('baseDatesPutBack', { title, days: days(news.row) })
})
/** After anything but a move, the button says whose move it would take back. */
const undoLabel = computed(() => {
  const next = props.moves.nextUndo.value
  if (!next) return ''
  return props.moves.news.value?.kind === 'moved' ? t('baseUndoMove') : t('baseUndoMoveOf', { title: next.title })
})
</script>

<template>
  <!-- It stays at the bottom of the window while the view is on screen, and is there before it has something to say. -->
  <div class="pointer-events-none sticky bottom-2 z-10 flex justify-center" role="status">
    <p v-if="text" class="pointer-events-auto flex max-w-full flex-wrap items-center gap-x-2 gap-y-1 rounded-md border border-[var(--c-border)] bg-[var(--c-surface)] py-1 pl-3 pr-1 text-sm">
      <span class="min-w-0 break-words">{{ text }}<span v-if="moves.busy.value"> {{ t('baseStillSaving') }}</span></span>
      <button v-if="undoLabel" class="btn-ghost" type="button" @click="emit('undo')">{{ undoLabel }}</button>
      <button class="btn-ghost" type="button" :aria-label="t('close')" @click="moves.dismiss()"><span aria-hidden="true">✕</span></button>
    </p>
  </div>
</template>
