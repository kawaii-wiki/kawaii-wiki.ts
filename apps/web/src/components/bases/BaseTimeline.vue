<script setup lang="ts">
/** The rows as bars along the days, with what each one waits for. */
import { computed } from 'vue'
import { addDays, addMonths } from '@kawaii-wiki/core'
import type { BaseRowView } from '@/lib/api'
import type { BaseState } from '@/composables/useBase'
import {
  type TimelineSpan, browserTimeZone, daysBetween, layoutDate, layoutEndDate, nestRows, rowDays, storingRole, timelineRange, timelineStep, today,
} from '@/lib/baseLayouts'
import { activeLocale, useI18n } from '@/lib/i18n'
import BaseNewDated from './BaseNewDated.vue'

const props = defineProps<{ state: BaseState }>()
const emit = defineEmits<{ open: [row: BaseRowView] }>()
const { t } = useI18n()

const zone = browserTimeZone()
const now = today(zone)
const properties = computed(() => props.state.base.value?.properties ?? [])
const date = computed(() => layoutDate(props.state.config.value, properties.value))
const end = computed(() => layoutEndDate(props.state.config.value, properties.value))
const span = computed(() => props.state.span.value)
const range = computed(() => timelineRange(props.state.focus.value, span.value))
const total = computed(() => daysBetween(range.value.from, range.value.to) + 1)

const format = (day: string, options: Intl.DateTimeFormatOptions): string =>
  new Intl.DateTimeFormat(activeLocale(), { ...options, timeZone: 'UTC' }).format(new Date(`${day}T00:00:00Z`))
const periodName = computed(() => span.value === 'month' ? format(range.value.from, { year: 'numeric', month: 'long' })
  : `${format(range.value.from, { year: 'numeric', month: 'short' })} – ${format(range.value.to, { year: 'numeric', month: 'short' })}`)

const position = (day: string): number => daysBetween(range.value.from, day) / total.value * 100
/** Marks along the top: the Mondays of a month, or the first days of the months. */
const marks = computed(() => {
  const days: { day: string; label: string }[] = []
  for (let day = range.value.from; day <= range.value.to; day = span.value === 'month' ? addDays(day, 7) : addMonths(day, 1)) {
    days.push({ day, label: span.value === 'month' ? format(day, { day: 'numeric' }) : format(day, { month: span.value === 'year' ? 'narrow' : 'short' }) })
  }
  return days
})

const waits = computed(() => storingRole(properties.value, 'dependencies')?.id)
const parent = computed(() => storingRole(properties.value, 'subitems')?.id)
interface Bar {
  readonly row: BaseRowView
  readonly depth: number
  readonly left: number
  readonly width: number
  readonly days: string
  readonly waitsFor: readonly string[]
  readonly tooEarly: readonly string[]
}
const bars = computed<Bar[]>(() => {
  const property = date.value
  if (!property) return []
  const placed = new Map(props.state.rows.value.flatMap((row) => {
    const days = rowDays(row, property, end.value, zone)
    return days ? [[row.id, days]] : []
  }))
  const named = (ids: readonly string[]): string[] => ids.map((id) => props.state.references.value.pages[id]?.title ?? t('baseUnknownPage'))
  return nestRows(props.state.rows.value, parent.value).flatMap(({ row, depth }) => {
    const days = placed.get(row.id)
    // A row that was just written can have left the period that was asked for.
    if (!days || days.to < range.value.from || days.from > range.value.to) return []
    const from = days.from < range.value.from ? range.value.from : days.from
    const to = days.to > range.value.to ? range.value.to : days.to
    const blockers = (waits.value ? (row.values[waits.value] ?? []) : []) as readonly string[]
    return [{
      row, depth,
      left: position(from),
      width: Math.max(0, daysBetween(from, to) + 1) / total.value * 100,
      days: days.from === days.to ? format(days.from, { dateStyle: 'medium' }) : `${format(days.from, { dateStyle: 'medium' })} – ${format(days.to, { dateStyle: 'medium' })}`,
      waitsFor: named(blockers),
      // Only what is shown here can be compared.
      tooEarly: named(blockers.filter((id) => (placed.get(id)?.to ?? '') > days.from)),
    }]
  })
})
const move = (by: number): void => props.state.showDates(addMonths(range.value.from, by * timelineStep(span.value)))
const newDay = computed(() => now >= range.value.from && now <= range.value.to ? now : range.value.from)
const listed = (names: readonly string[]): string => names.join(t('listSeparator'))
</script>

<template>
  <p v-if="!date" class="rounded-md border border-[var(--c-border)] p-4 text-[var(--c-text-muted)]">{{ t('baseNeedsDate') }}</p>
  <div v-else class="grid grid-cols-1 gap-2" :aria-busy="state.loading.value">
    <div class="flex flex-wrap items-center gap-1">
      <h3 class="mr-auto text-base font-semibold" aria-live="polite">{{ periodName }}</h3>
      <select class="input w-auto py-1.5 text-sm" :value="span" :aria-label="t('baseTimelineSpan')" @change="state.showDates(state.focus.value, ($event.target as HTMLSelectElement).value as TimelineSpan)">
        <option value="month">{{ t('baseByMonth') }}</option>
        <option value="quarter">{{ t('baseByQuarter') }}</option>
        <option value="year">{{ t('baseByYear') }}</option>
      </select>
      <button class="btn-ghost" type="button" @click="move(-1)">{{ t('basePreviousPeriod') }}</button>
      <button class="btn-ghost" type="button" @click="state.showDates(now)">{{ t('baseToday') }}</button>
      <button class="btn-ghost" type="button" @click="move(1)">{{ t('baseNextPeriod') }}</button>
    </div>
    <!-- The names stand beside the bars where there is room for both, and else above them. -->
    <div class="flex flex-wrap gap-x-3" aria-hidden="true">
      <span class="w-56 max-w-full"></span>
      <div class="relative h-5 min-w-[min(100%,20rem)] flex-1 overflow-hidden whitespace-nowrap text-[var(--c-text-muted)]">
        <span v-for="mark in marks" :key="mark.day" class="absolute border-l border-[var(--c-border)] pl-1" :style="{ left: `${position(mark.day)}%` }">{{ mark.label }}</span>
      </div>
    </div>
    <ul class="grid gap-2">
      <li v-for="bar in bars" :key="bar.row.id" class="flex flex-wrap items-center gap-x-3 gap-y-1">
        <div class="w-56 min-w-0 max-w-full" :style="bar.depth ? { paddingLeft: `${Math.min(bar.depth, 8)}rem` } : undefined">
          <a class="quiet-link block truncate font-medium" :href="`/${bar.row.path}`" :title="bar.row.title" @click.exact.prevent="emit('open', bar.row)"><span v-if="bar.depth" class="sr-only">{{ t('baseSubItemLevel', { level: bar.depth }) }}</span>{{ bar.row.title }}</a>
          <p v-if="bar.waitsFor.length" class="break-words text-[var(--c-text-muted)]">{{ t('baseWaitsFor', { names: listed(bar.waitsFor) }) }}</p>
          <p v-if="bar.tooEarly.length" class="break-words text-red-700 dark:text-red-400">{{ t('baseStartsTooEarly', { names: listed(bar.tooEarly) }) }}</p>
        </div>
        <div class="relative h-7 min-w-[min(100%,20rem)] flex-1 rounded bg-[var(--c-surface-muted)]">
          <button
            type="button" class="absolute inset-y-1 min-w-2 rounded-sm bg-[var(--c-accent-text)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-offset-2 focus-visible:ring-[var(--c-accent-text)]"
            :style="{ left: `${bar.left}%`, width: `${bar.width}%` }" :aria-label="`${bar.row.title}: ${bar.days}`" :title="bar.days" @click="emit('open', bar.row)"
          ></button>
        </div>
      </li>
      <li v-if="!bars.length && !state.loading.value" class="text-[var(--c-text-muted)]">{{ t('baseNoRowsInPeriod') }}</li>
    </ul>
    <button v-if="state.answer.value?.cursor" class="btn-ghost justify-self-start" type="button" @click="state.loadMore()">{{ t('baseLoadMore') }}</button>
    <BaseNewDated v-if="state.canEditView.value && date.type === 'date'" :state="state" :date="date" :day="newDay" />
  </div>
</template>
