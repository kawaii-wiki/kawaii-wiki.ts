<script setup lang="ts">
/** The rows on the days of a month. Where seven days do not fit side by side, the days that have some are listed. */
import { computed } from 'vue'
import { addDays, addMonths } from '@kawaii-wiki/core'
import type { BaseRowView } from '@/lib/api'
import type { BaseState } from '@/composables/useBase'
import { browserTimeZone, layoutDate, monthWeeks, rowDays, today } from '@/lib/baseLayouts'
import { activeLocale, useI18n } from '@/lib/i18n'
import BaseNewDated from './BaseNewDated.vue'

const props = defineProps<{ state: BaseState }>()
const emit = defineEmits<{ open: [row: BaseRowView] }>()
const { t } = useI18n()

const zone = browserTimeZone()
const now = today(zone)
const properties = computed(() => props.state.base.value?.properties ?? [])
const date = computed(() => layoutDate(props.state.config.value, properties.value))
const focus = computed(() => props.state.focus.value)
const month = computed(() => focus.value.slice(0, 7))
const weeks = computed(() => monthWeeks(focus.value))

const format = (day: string, options: Intl.DateTimeFormatOptions): string =>
  new Intl.DateTimeFormat(activeLocale(), { ...options, timeZone: 'UTC' }).format(new Date(`${day}T00:00:00Z`))
const monthName = computed(() => format(focus.value, { year: 'numeric', month: 'long' }))
const weekdays = computed(() => weeks.value[0]!.map((day) => format(day, { weekday: 'short' })))

/** The rows of every day of the grid. A row that lasts several days is on each of them. */
const byDay = computed(() => {
  const found = new Map<string, BaseRowView[]>()
  const property = date.value
  if (!property) return found
  const first = weeks.value[0]![0]!
  const last = weeks.value.at(-1)![6]!
  for (const row of props.state.rows.value) {
    const days = rowDays(row, property, undefined, zone)
    if (!days) continue
    for (let day = days.from < first ? first : days.from; day <= days.to && day <= last; day = addDays(day, 1)) {
      const rows = found.get(day)
      if (rows) rows.push(row)
      else found.set(day, [row])
    }
  }
  return found
})
const busyDays = computed(() => weeks.value.flat().filter((day) => day.startsWith(month.value) && byDay.value.has(day)))
const move = (months: number): void => props.state.showDates(addMonths(`${month.value}-01`, months))
const newDay = computed(() => now.startsWith(month.value) ? now : `${month.value}-01`)
</script>

<template>
  <p v-if="!date" class="rounded-md border border-[var(--c-border)] p-4 text-[var(--c-text-muted)]">{{ t('baseNeedsDate') }}</p>
  <div v-else class="@container grid grid-cols-1 gap-2" :aria-busy="state.loading.value">
    <div class="flex flex-wrap items-center gap-1">
      <h3 class="mr-auto text-base font-semibold" aria-live="polite">{{ monthName }}</h3>
      <button class="btn-ghost" type="button" @click="move(-1)">{{ t('baseCalendarPrevious') }}</button>
      <button class="btn-ghost" type="button" @click="state.showDates(now)">{{ t('baseToday') }}</button>
      <button class="btn-ghost" type="button" @click="move(1)">{{ t('baseCalendarNext') }}</button>
    </div>
    <table class="hidden w-full table-fixed border-collapse @xl:table" :aria-label="monthName">
      <thead>
        <tr><th v-for="name in weekdays" :key="name" scope="col" class="border border-[var(--c-border)] px-1 py-1 text-left font-medium">{{ name }}</th></tr>
      </thead>
      <tbody>
        <tr v-for="week in weeks" :key="week[0]">
          <td
            v-for="day in week" :key="day" class="h-24 border border-[var(--c-border)] p-1 align-top"
            :class="day.startsWith(month) ? '' : 'bg-[var(--c-surface-muted)] text-[var(--c-text-muted)]'" :aria-current="day === now ? 'date' : undefined"
          >
            <span :class="day === now ? 'font-bold underline' : ''">{{ Number(day.slice(8)) }}</span>
            <ul class="grid gap-1">
              <li v-for="row in byDay.get(day)" :key="row.id" class="min-w-0">
                <a class="block truncate rounded-sm bg-[var(--c-surface-muted)] px-1 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--c-accent-text)]" :href="`/${row.path}`" :title="row.title" @click.exact.prevent="emit('open', row)">{{ row.title }}</a>
              </li>
            </ul>
          </td>
        </tr>
      </tbody>
    </table>
    <ul class="grid gap-2 @xl:hidden">
      <li v-for="day in busyDays" :key="day">
        <h4 class="font-medium">{{ format(day, { month: 'short', day: 'numeric', weekday: 'short' }) }}</h4>
        <ul class="grid gap-1 pl-3">
          <li v-for="row in byDay.get(day)" :key="row.id"><a class="quiet-link break-words" :href="`/${row.path}`" @click.exact.prevent="emit('open', row)">{{ row.title }}</a></li>
        </ul>
      </li>
      <li v-if="!busyDays.length" class="text-[var(--c-text-muted)]">{{ t('baseNoRowsInPeriod') }}</li>
    </ul>
    <button v-if="state.answer.value?.cursor" class="btn-ghost justify-self-start" type="button" @click="state.loadMore()">{{ t('baseLoadMore') }}</button>
    <BaseNewDated v-if="state.canEditView.value && date.type === 'date'" :state="state" :date="date" :day="newDay" />
  </div>
</template>
