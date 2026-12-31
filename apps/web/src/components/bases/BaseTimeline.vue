<script setup lang="ts">
/**
 * The rows as bars along the days, with what each one waits for.
 *
 * A bar is dragged along to move its row, or by one of its ends to change that day. Shift and the
 * arrow keys move it too, and the dates below the name open a dialog to choose both days.
 */
import { computed, ref, shallowRef } from 'vue'
import { addDays, addMonths } from '@kawaii-wiki/core'
import type { BaseRowView } from '@/lib/api'
import type { BaseState } from '@/composables/useBase'
import { useDateMoves } from '@/composables/useDateMoves'
import { useDayDrag } from '@/composables/useDayDrag'
import { useFollowFocus } from '@/composables/useFollowFocus'
import { type DateEdge, type DateValues, canMoveDates, movedDates, resizedDates } from '@/lib/baseDates'
import {
  type TimelineSpan, browserTimeZone, daysBetween, daysText, keyDays, layoutDate, layoutEndDate, nestRows, rowDays, storingRole, timelineRange, timelineStep, today,
} from '@/lib/baseLayouts'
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
  /** Whether the first and the last day of the row are in the period that is shown. */
  readonly hasStart: boolean
  readonly hasEnd: boolean
  readonly waitsFor: readonly string[]
  readonly tooEarly: readonly string[]
}
// ── Moving rows and their ends ───────────────────────────────────────────────
type Held = { readonly row: BaseRowView; readonly edge: DateEdge | 'move'; /** Of the track, in pixels. */ readonly width: number }
const moves = useDateMoves(props.state)
const movable = (row: BaseRowView): boolean => Boolean(date.value) && canMoveDates(row, date.value!)
const anyMovable = computed(() => props.state.rows.value.some(movable))
/** A last day in a property that is filled in by itself cannot be dragged. */
const endMoves = computed(() => !end.value || end.value.id === date.value?.id || end.value.type === 'date')

const changed = (row: BaseRowView, edge: DateEdge | 'move', days: number): DateValues | null => {
  if (!date.value) return null
  return edge === 'move' ? movedDates(row, date.value, end.value, days) : resizedDates(row, date.value, end.value, edge, days, zone)
}
const drag = useDayDrag<Held>({
  daysAt: (event, { width }, from) => width ? Math.round((event.clientX - from.x) / width * total.value) : null,
  drop: ({ row, edge }, days) => { void moves.move(row, changed(row, edge, days)) },
})

const bars = computed<Bar[]>(() => {
  const property = date.value
  if (!property) return []
  const held = drag.dragging.value
  const placed = new Map(props.state.rows.value.flatMap((row) => {
    // The bar that is dragged is drawn where it would land.
    const values = held?.days && held.item.row.id === row.id ? changed(held.item.row, held.item.edge, held.days) : null
    const days = rowDays(values ? { ...row, values: { ...row.values, ...values } } : row, property, end.value, zone)
    return days ? [[row.id, days]] : []
  }))
  const named = (ids: readonly string[]): string[] => ids.map((id) => props.state.references.value.pages[id]?.title ?? t('baseUnknownPage'))
  return nestRows(props.state.rows.value, parent.value).flatMap(({ row, depth }) => {
    const days = placed.get(row.id)
    // A row that was just written can have left the period that was asked for.
    if (!days || (held?.item.row.id !== row.id && (days.to < range.value.from || days.from > range.value.to))) return []
    const from = days.from < range.value.from ? range.value.from : days.from > range.value.to ? range.value.to : days.from
    const to = days.to > range.value.to ? range.value.to : days.to < range.value.from ? range.value.from : days.to
    const blockers = (waits.value ? (row.values[waits.value] ?? []) : []) as readonly string[]
    return [{
      row, depth,
      left: position(from),
      width: Math.max(0, daysBetween(from, to) + 1) / total.value * 100,
      days: daysText(days),
      hasStart: days.from >= range.value.from,
      hasEnd: days.to <= range.value.to,
      waitsFor: named(blockers),
      // Only what is shown here can be compared.
      tooEarly: named(blockers.filter((id) => (placed.get(id)?.to ?? '') > days.from)),
    }]
  })
})
const step = (by: number): void => props.state.showDates(addMonths(range.value.from, by * timelineStep(span.value)))
const newDay = computed(() => now >= range.value.from && now <= range.value.to ? now : range.value.from)
const listed = (names: readonly string[]): string => names.join(t('listSeparator'))

const root = ref<HTMLElement | null>(null)
const follow = useFollowFocus(root, () => bars.value.map(({ row }) => row.id).join())
const press = (event: PointerEvent, row: BaseRowView, edge: DateEdge | 'move'): void => {
  const track = (event.currentTarget as HTMLElement).parentElement
  if (movable(row) && track) drag.press(event, { row, edge, width: track.getBoundingClientRect().width })
}
const onBarKey = (event: KeyboardEvent, row: BaseRowView): void => {
  const days = keyDays(event)
  if (days === null || !movable(row)) return
  event.preventDefault()
  const values = changed(row, 'move', days)
  if (!values) return
  follow.to(`[data-bar="${CSS.escape(row.id)}"]`)
  void moves.move(row, values)
  // A row that leaves the period is followed there.
  const next = rowDays({ ...row, values: { ...row.values, ...values } }, date.value!, end.value, zone)
  if (next && (next.to < range.value.from || next.from > range.value.to)) props.state.showDates(next.from)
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
  const days = row && date.value && rowDays(row, date.value, end.value, zone)
  if (!row || !days) return
  if (days.to < range.value.from || days.from > range.value.to) props.state.showDates(days.from)
  // With nothing left to take back, the button goes away: the focus goes to the row it was about.
  if (!moves.canUndo.value) follow.to(`[data-bar="${CSS.escape(row.id)}"]`)
}
const dated = shallowRef<BaseRowView | null>(null)
const closeDates = (): void => {
  const id = dated.value?.id
  dated.value = null
  if (id) follow.to(`[data-dates="${CSS.escape(id)}"]`)
}
</script>

<template>
  <p v-if="!date" class="rounded-md border border-[var(--c-border)] p-4 text-[var(--c-text-muted)]">{{ t('baseNeedsDate') }}</p>
  <div v-else ref="root" class="grid grid-cols-1 gap-2" :aria-busy="state.loading.value" @keydown="onKey" @pointerdown="follow.stop()">
    <div class="flex flex-wrap items-center gap-1">
      <h3 class="mr-auto text-base font-semibold" aria-live="polite">{{ periodName }}</h3>
      <select class="input w-auto py-1.5 text-sm" :value="span" :aria-label="t('baseTimelineSpan')" @change="state.showDates(state.focus.value, ($event.target as HTMLSelectElement).value as TimelineSpan)">
        <option value="month">{{ t('baseByMonth') }}</option>
        <option value="quarter">{{ t('baseByQuarter') }}</option>
        <option value="year">{{ t('baseByYear') }}</option>
      </select>
      <button class="btn-ghost" type="button" @click="step(-1)">{{ t('basePreviousPeriod') }}</button>
      <button class="btn-ghost" type="button" @click="state.showDates(now)">{{ t('baseToday') }}</button>
      <button class="btn-ghost" type="button" @click="step(1)">{{ t('baseNextPeriod') }}</button>
    </div>
    <p v-if="anyMovable" class="text-sm text-[var(--c-text-muted)]">{{ t('baseTimelineDragHint') }}</p>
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
          <button v-if="movable(bar.row)" class="quiet-link py-0.5 text-left text-sm underline underline-offset-4" type="button" :data-dates="bar.row.id" @click="dated = bar.row">{{ bar.days }}<span class="sr-only">. {{ t('baseChangeDatesOf', { title: bar.row.title }) }}</span></button>
          <p v-else class="text-sm text-[var(--c-text-muted)]">{{ bar.days }}</p>
          <p v-if="bar.waitsFor.length" class="break-words text-[var(--c-text-muted)]">{{ t('baseWaitsFor', { names: listed(bar.waitsFor) }) }}</p>
          <p v-if="bar.tooEarly.length" class="break-words text-red-700 dark:text-red-400">{{ t('baseStartsTooEarly', { names: listed(bar.tooEarly) }) }}</p>
        </div>
        <div class="relative h-7 min-w-[min(100%,20rem)] flex-1 rounded bg-[var(--c-surface-muted)]">
          <button
            type="button" class="absolute inset-y-1 min-w-2 rounded-sm bg-[var(--c-accent-text)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-offset-2 focus-visible:ring-[var(--c-accent-text)]"
            :class="[movable(bar.row) ? 'cursor-grab select-none' : '', drag.dragging.value?.item.row.id === bar.row.id ? 'opacity-70' : '']"
            :style="{ left: `${bar.left}%`, width: `${bar.width}%` }" :aria-label="`${bar.row.title}: ${bar.days}`" :title="bar.days" :data-bar="bar.row.id"
            @click="emit('open', bar.row)" @keydown="onBarKey($event, bar.row)"
            @pointerdown="press($event, bar.row, 'move')" @touchmove="drag.holdStill" @contextmenu="drag.noMenu"
          ></button>
          <!-- The ends stand just outside the bar, so that a short bar can still be moved. -->
          <template v-if="movable(bar.row)">
            <span
              v-if="bar.hasStart" class="absolute inset-y-0 flex w-3 cursor-ew-resize select-none justify-end pr-0.5" aria-hidden="true" data-edge="start"
              :style="{ right: `${100 - bar.left}%` }" @pointerdown="press($event, bar.row, 'start')" @touchmove="drag.holdStill" @contextmenu="drag.noMenu"
            ><span class="my-1.5 w-1 rounded-full bg-[var(--c-text-muted)]"></span></span>
            <span
              v-if="bar.hasEnd && endMoves" class="absolute inset-y-0 flex w-3 cursor-ew-resize select-none pl-0.5" aria-hidden="true" data-edge="end"
              :style="{ left: `max(${bar.left + bar.width}%, calc(${bar.left}% + 0.5rem))` }" @pointerdown="press($event, bar.row, 'end')" @touchmove="drag.holdStill" @contextmenu="drag.noMenu"
            ><span class="my-1.5 w-1 rounded-full bg-[var(--c-text-muted)]"></span></span>
          </template>
        </div>
      </li>
      <li v-if="!bars.length && !state.loading.value" class="text-[var(--c-text-muted)]">{{ t('baseNoRowsInPeriod') }}</li>
    </ul>
    <button v-if="state.answer.value?.cursor" class="btn-ghost justify-self-start" type="button" @click="state.loadMore()">{{ t('baseLoadMore') }}</button>
    <BaseNewDated v-if="state.canEditView.value && date.type === 'date'" :state="state" :date="date" :day="newDay" />
    <BaseMoveNotice :moves="moves" :date="date" :end="end" @undo="takeBack" />
    <BaseDateDialog v-if="dated" :row="dated" :date="date" :end="end" @close="closeDates" @save="moves.move(dated!, $event)" />
  </div>
</template>
