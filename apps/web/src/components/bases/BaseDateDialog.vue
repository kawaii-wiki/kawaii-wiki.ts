<script setup lang="ts">
/** The first and last day of one row, to type or pick: the way to move it without dragging. */
import { computed, ref, watch } from 'vue'
import { type BaseProperty, addDays } from '@kawaii-wiki/core'
import ModalDialog from '@/components/ModalDialog.vue'
import type { BaseRowView } from '@/lib/api'
import { type DateValues, datesOnDays } from '@/lib/baseDates'
import { browserTimeZone, daysBetween, rowDays } from '@/lib/baseLayouts'
import { useI18n } from '@/lib/i18n'

const props = defineProps<{ row: BaseRowView; date: BaseProperty; end?: BaseProperty }>()
const emit = defineEmits<{ close: []; save: [values: DateValues | null] }>()
const { t } = useI18n()
const zone = browserTimeZone()

const covered = rowDays(props.row, props.date, props.end, zone)!
const from = ref(covered.from)
const to = ref(covered.to === covered.from ? '' : covered.to)
/** A second property that is filled in by itself leaves only the first day to choose. */
const hasLast = computed(() => !props.end || props.end.id === props.date.id || props.end.type === 'date')
const backwards = computed(() => Boolean(to.value && to.value < from.value))
// The last day follows the first, so that a row keeps its length.
watch(from, (next, before) => {
  if (next && before && to.value) to.value = addDays(to.value, daysBetween(before, next))
})

const save = (): void => {
  if (!from.value || backwards.value) return
  emit('save', datesOnDays(props.row, props.date, props.end, from.value, to.value || from.value, zone))
  emit('close')
}
</script>

<template>
  <ModalDialog :open="true" :title="t('baseChangeDatesOf', { title: row.title })" @close="emit('close')">
    <form class="grid gap-4 text-sm" @submit.prevent="save">
      <h2 class="break-words text-lg font-semibold">{{ t('baseChangeDatesOf', { title: row.title }) }}</h2>
      <label class="grid gap-1">
        <span>{{ t('baseFirstDay') }}</span>
        <input v-model="from" class="input" type="date" required data-autofocus />
      </label>
      <label v-if="hasLast" class="grid gap-1">
        <span>{{ t('baseLastDay') }}</span>
        <input v-model="to" class="input" type="date" :min="from" :aria-invalid="backwards" />
      </label>
      <p v-if="backwards" class="text-red-700 dark:text-red-400" role="alert">{{ t('baseLastDayBeforeFirst') }}</p>
      <div class="flex flex-wrap justify-end gap-2">
        <button class="btn-ghost" type="button" @click="emit('close')">{{ t('cancel') }}</button>
        <button class="btn-primary" type="submit" :disabled="!from || backwards">{{ t('save') }}</button>
      </div>
    </form>
  </ModalDialog>
</template>
