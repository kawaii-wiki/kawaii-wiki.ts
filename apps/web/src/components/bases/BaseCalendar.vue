<script setup lang="ts">
/**
 * The rows on the days of a month. Where seven days do not fit side by side, the days that have some are listed.
 *
 * A row moves to another day by dragging it there, with Shift and the arrow keys, or through the
 * dialog that the list offers.
 */
import { computed, ref, shallowRef } from 'vue'
import { addDays, addMonths } from '@kawaii-wiki/core'
import type { BaseRowView } from '@/lib/api'
import type { BaseState } from '@/composables/useBase'
import { useDateMoves } from '@/composables/useDateMoves'
import { useDayDrag } from '@/composables/useDayDrag'
import { useFollowFocus } from '@/composables/useFollowFocus'
import { canMoveDates, movedDates } from '@/lib/baseDates'
import { browserTimeZone, daysBetween, keyDays, layoutDate, monthWeeks, rowDays, today } from '@/lib/baseLayouts'
import { activeLocale, useI18n } from '@/lib/i18n'
import BaseDateDialog from './BaseDateDialog.vue'
import BaseMoveNotice from './BaseMoveNotice.vue'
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
const step = (months: number): void => props.state.showDates(addMonths(`${month.value}-01`, months))
const newDay = computed(() => now.startsWith(month.value) ? now : `${month.value}-01`)

// ── Moving rows to other days ────────────────────────────────────────────────
const root = ref<HTMLElement | null>(null)
const moves = useDateMoves(props.state)
const follow = useFollowFocus(root, () => props.state.rows.value)
const movable = (row: BaseRowView): boolean => Boolean(date.value) && canMoveDates(row, date.value!)
const anyMovable = computed(() => props.state.rows.value.some(movable))

const move = (row: BaseRowView, days: number): void => {
  if (date.value) void moves.move(row, movedDates(row, date.value, undefined, days))
}
/** A row is taken by the day it was grabbed on, which for a row of several days need not be its first. */
const drag = useDayDrag<{ readonly row: BaseRowView; readonly day: string }>({
  daysAt: (event, { day }) => {
    const cell = document.elementFromPoint(event.clientX, event.clientY)?.closest<HTMLElement>('[data-cell]')
    return cell && root.value?.contains(cell) ? daysBetween(day, cell.dataset.cell!) : null
  },
  drop: ({ row }, days) => move(row, days),
})
/** The days that the dragged row would cover. */
const landing = computed(() => {
  const held = drag.dragging.value
  if (!held?.days || !date.value) return null
  const days = rowDays(held.item.row, date.value, undefined, zone)
  return days && { from: addDays(days.from, held.days), to: addDays(days.to, held.days) }
})
const lands = (day: string): boolean => Boolean(landing.value && day >= landing.value.from && day <= landing.value.to)

const onRowKey = (event: KeyboardEvent, row: BaseRowView, day: string): void => {
  const days = keyDays(event)
  if (days === null || !movable(row)) return
  event.preventDefault()
  move(row, days)
  const next = addDays(day, days)
  follow.to(`[data-row="${CSS.escape(row.id)}"][data-day="${next}"]`)
  if (next < weeks.value[0]![0]! || next > weeks.value.at(-1)![6]!) show(next)
}
const onKey = (event: KeyboardEvent): void => {
  if (event.key === 'Tab') return follow.stop()
  if (!(event.ctrlKey || event.metaKey) || event.shiftKey || event.key.toLowerCase() !== 'z' || !moves.canUndo.value) return
  if (event.target instanceof Element && event.target.closest('input, select, textarea')) return
  event.preventDefault()
  takeBack()
}
/** A row that goes back to days outside what is shown is followed there. */
const takeBack = (): void => {
  if (!moves.canUndo.value) return
  void moves.undo()
  const row = moves.last.value?.row
  const days = row && date.value && rowDays(row, date.value, undefined, zone)
  if (!row || !days) return
  if (days.to < weeks.value[0]![0]! || days.from > weeks.value.at(-1)![6]!) show(days.from)
  // With nothing left to take back, the button goes away: the focus goes to the row it was about.
  if (!moves.canUndo.value) follow.to(`[data-row="${CSS.escape(row.id)}"]`)
}
const dated = shallowRef<BaseRowView | null>(null)
const closeDates = (): void => {
  const id = dated.value?.id
  dated.value = null
  if (id) follow.to(`[data-dates="${CSS.escape(id)}"]`)
}
const show = (day: string): void => props.state.showDates(day)
</script>

<template>
  <p v-if="!date" class="rounded-md border border-[var(--c-border)] p-4 text-[var(--c-text-muted)]">{{ t('baseNeedsDate') }}</p>
  <div v-else ref="root" class="@container grid grid-cols-1 gap-2" :aria-busy="state.loading.value" @keydown="onKey" @pointerdown="follow.stop()">
    <div class="flex flex-wrap items-center gap-1">
      <h3 class="mr-auto text-base font-semibold" aria-live="polite">{{ monthName }}</h3>
      <button class="btn-ghost" type="button" @click="step(-1)">{{ t('baseCalendarPrevious') }}</button>
      <button class="btn-ghost" type="button" @click="state.showDates(now)">{{ t('baseToday') }}</button>
      <button class="btn-ghost" type="button" @click="step(1)">{{ t('baseCalendarNext') }}</button>
    </div>
    <p v-if="anyMovable" class="hidden text-sm text-[var(--c-text-muted)] @xl:block">{{ t('baseCalendarDragHint') }}</p>
    <table class="hidden w-full table-fixed border-collapse @xl:table" :aria-label="monthName">
      <thead>
        <tr><th v-for="name in weekdays" :key="name" scope="col" class="border border-[var(--c-border)] px-1 py-1 text-left font-medium">{{ name }}</th></tr>
      </thead>
      <tbody>
        <tr v-for="week in weeks" :key="week[0]">
          <td
            v-for="day in week" :key="day" class="h-24 border border-[var(--c-border)] p-1 align-top" :data-cell="day"
            :class="[day.startsWith(month) ? '' : 'bg-[var(--c-surface-muted)] text-[var(--c-text-muted)]', lands(day) ? 'outline outline-2 -outline-offset-2 outline-[var(--c-accent-text)]' : '']"
            :aria-current="day === now ? 'date' : undefined"
          >
            <span :class="day === now ? 'font-bold underline' : ''">{{ Number(day.slice(8)) }}</span>
            <ul class="grid gap-1">
              <li v-for="row in byDay.get(day)" :key="row.id" class="min-w-0">
                <a
                  class="block truncate rounded-sm border border-[var(--c-border)] bg-[var(--c-surface-muted)] px-1 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--c-accent-text)]"
                  :class="[movable(row) ? 'cursor-grab select-none [-webkit-touch-callout:none]' : '', drag.dragging.value?.item.row.id === row.id ? 'opacity-50' : '']"
                  :href="`/${row.path}`" :title="row.title" draggable="false" :data-row="row.id" :data-day="day"
                  @click.exact.prevent="emit('open', row)" @keydown="onRowKey($event, row, day)"
                  @pointerdown="movable(row) && drag.press($event, { row, day })" @touchmove="drag.holdStill" @contextmenu="drag.noMenu"
                >{{ row.title }}</a>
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
          <li v-for="row in byDay.get(day)" :key="row.id" class="flex flex-wrap items-baseline justify-between gap-x-3">
            <a class="quiet-link min-w-0 break-words" :href="`/${row.path}`" :data-row="row.id" :data-day="day" @click.exact.prevent="emit('open', row)" @keydown="onRowKey($event, row, day)">{{ row.title }}</a>
            <button v-if="movable(row)" class="quiet-link py-1 text-sm underline underline-offset-4" type="button" :data-dates="row.id" @click="dated = row">{{ t('baseChangeDate') }}<span class="sr-only">: {{ row.title }}</span></button>
          </li>
        </ul>
      </li>
      <li v-if="!busyDays.length" class="text-[var(--c-text-muted)]">{{ t('baseNoRowsInPeriod') }}</li>
    </ul>
    <button v-if="state.answer.value?.cursor" class="btn-ghost justify-self-start" type="button" @click="state.loadMore()">{{ t('baseLoadMore') }}</button>
    <BaseNewDated v-if="state.canEditView.value && date.type === 'date'" :state="state" :date="date" :day="newDay" />
    <BaseMoveNotice :moves="moves" :date="date" @undo="takeBack" />
    <BaseDateDialog v-if="dated" :row="dated" :date="date" @close="closeDates" @save="moves.move(dated!, $event)" />
  </div>
</template>
