<script setup lang="ts">
/**
 * The rows on the days of a month. Where seven days do not fit side by side, the days that have some are listed.
 *
 * A row moves to another day by dragging it there, with Shift and the arrow keys, or through the
 * dialog that the list offers.
 */
import { computed, nextTick, onUnmounted, ref, watch } from 'vue'
import { addDays, addMonths } from '@kawaii-wiki/core'
import type { BaseRowView } from '@/lib/api'
import type { BaseState } from '@/composables/useBase'
import { useDayDrag } from '@/composables/useDayDrag'
import { useMovableDates } from '@/composables/useMovableDates'
import { movedDates } from '@/lib/baseDates'
import { browserTimeZone, daysBetween, daysText, keyDays, layoutDate, monthWeeks, rowDays, today } from '@/lib/baseLayouts'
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
const inMonth = computed(() => weeks.value.flat().filter((day) => day.startsWith(month.value)))
/** The days of the month that the list names: those with rows, and today. */
const listedDays = computed(() => inMonth.value.filter((day) => day === now || byDay.value.has(day)))
const anyInMonth = computed(() => inMonth.value.some((day) => byDay.value.has(day)))
const step = (months: number): void => props.state.showDates(addMonths(`${month.value}-01`, months))
const newDay = computed(() => now.startsWith(month.value) ? now : `${month.value}-01`)

// ── Moving rows to other days ────────────────────────────────────────────────
const root = ref<HTMLElement | null>(null)
const range = computed(() => ({ from: weeks.value[0]![0]!, to: weeks.value.at(-1)![6]! }))
const { moves, follow, movable, save, takeBack, onKey, dated, closeDates, saveDates } = useMovableDates({
  state: props.state, root, date, range, timeZone: zone,
  changes: () => props.state.rows.value,
  element: (rowId) => `[data-row="${CSS.escape(rowId)}"]`,
})
const anyMovable = computed(() => props.state.rows.value.some(movable))
const show = (day: string): void => props.state.showDates(day)

const move = (row: BaseRowView, days: number, day: string): void => {
  if (date.value) save(row, movedDates(row, date.value, undefined, days), `[data-row="${CSS.escape(row.id)}"][data-day="${addDays(day, days)}"]`)
}
/** While a row is held over "previous month" or "next month", the months turn: at first after this long. */
const TURN_AFTER = 700
const TURN_AGAIN = 1_100
let turning: { readonly months: number; readonly timer: ReturnType<typeof setTimeout> } | null = null
const stopTurning = (): void => {
  if (turning) clearTimeout(turning.timer)
  turning = null
}
const turnOver = (under: Element | null | undefined): void => {
  const months = Number(under?.closest<HTMLElement>('[data-turn]')?.dataset.turn ?? 0)
  if (turning?.months === months) return
  stopTurning()
  const after = (wait: number): void => {
    turning = { months, timer: setTimeout(() => { step(months); after(TURN_AGAIN) }, wait) }
  }
  if (months) after(TURN_AFTER)
}
/** A row is taken by the day it was grabbed on, which for a row of several days need not be its first. */
const drag = useDayDrag<{ readonly row: BaseRowView; readonly day: string }>({
  daysAt: (event, { day }) => {
    const under = document.elementFromPoint(event.clientX, event.clientY)
    if (!under || !root.value?.contains(under)) {
      stopTurning()
      return null
    }
    // Not when the row is let go: nothing is held any more then.
    if (drag.dragging.value) turnOver(under)
    const cell = under.closest<HTMLElement>('[data-cell]')
    return cell ? daysBetween(day, cell.dataset.cell!) : null
  },
  drop: ({ row, day }, days) => {
    began = null
    move(row, days, day)
  },
})
/** The day shown when the drag began: given up, the drag goes back from the months it was turned to. */
let began: string | null = null
watch(drag.dragging, (held, before) => {
  if (held) {
    if (!before) began = focus.value
    return
  }
  stopTurning()
  // A drop, which keeps the month, follows in the same turn.
  void nextTick(() => {
    if (began && root.value && !began.startsWith(month.value)) show(began)
    began = null
  })
}, { flush: 'sync' })
onUnmounted(stopTurning)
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
  move(row, days, day)
  const next = addDays(day, days)
  if (next < range.value.from || next > range.value.to) show(next)
}

/** The days of a row that lasts several, which tell that the same row is on each of them. */
const lasting = (row: BaseRowView): string => {
  const days = date.value && rowDays(row, date.value, undefined, zone)
  return days && days.from !== days.to ? daysText(days) : ''
}

/** The first day that the list names a row on, where the way to change its dates is. */
const listsFirst = (row: BaseRowView, day: string): boolean => {
  const days = date.value && rowDays(row, date.value, undefined, zone)
  return Boolean(days) && day === (days!.from < `${month.value}-01` ? `${month.value}-01` : days!.from)
}

/** "Today" also scrolls to the day, which can be far down the month. */
let seeking = false
const scrollToToday = (): void => {
  if (!seeking || month.value !== now.slice(0, 7)) return
  // The list and the grid are both there, and one of them is hidden.
  const day = [...root.value?.querySelectorAll<HTMLElement>(`[data-list-day="${now}"], [data-cell="${now}"]`) ?? []]
    .find((element) => element.offsetParent)
  if (!day) return
  seeking = false
  day.scrollIntoView({ block: day.dataset.cell ? 'center' : 'start' })
}
const goToday = async (): Promise<void> => {
  // Coming from another month, the rows of this one are waited for, which change where the day is.
  const here = month.value === now.slice(0, 7)
  seeking = true
  show(now)
  await nextTick()
  if (here) scrollToToday()
}
watch(() => props.state.answer.value, scrollToToday, { flush: 'post' })
</script>

<template>
  <p v-if="!date" class="rounded-md border border-[var(--c-border)] p-4 text-[var(--c-text-muted)]">{{ t('baseNeedsDate') }}</p>
  <div v-else ref="root" class="@container grid grid-cols-1 gap-2" :aria-busy="state.loading.value" @keydown="onKey" @pointerdown="follow.stop()">
    <div class="flex flex-wrap items-center gap-1">
      <h3 class="mr-auto text-base font-semibold" aria-live="polite">{{ monthName }}</h3>
      <button class="btn-ghost" type="button" data-turn="-1" @click="step(-1)">{{ t('baseCalendarPrevious') }}</button>
      <button class="btn-ghost" type="button" @click="goToday">{{ t('baseToday') }}</button>
      <button class="btn-ghost" type="button" data-turn="1" @click="step(1)">{{ t('baseCalendarNext') }}</button>
    </div>
    <p v-if="anyMovable" class="hidden text-sm text-[var(--c-text-muted)] @xl:block">
      {{ t('baseCalendarDragHint') }}
      <span class="[@media(pointer:coarse)]:hidden">{{ t('baseKeyboardDragHint') }}</span>
      <span class="hidden [@media(pointer:coarse)]:inline">{{ t('baseTouchDragHint') }}</span>
    </p>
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
                  class="line-clamp-2 break-words rounded-sm border border-[var(--c-border)] bg-[var(--c-surface-muted)] px-1 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--c-accent-text)]"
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
    <!-- In view wherever the row was taken from, unlike the buttons above the month. -->
    <div v-if="drag.dragging.value" class="sticky bottom-2 z-20 hidden justify-between gap-2 @xl:flex" aria-hidden="true">
      <span class="rounded-md border border-dashed border-[var(--c-accent-text)] bg-[var(--c-surface)] px-3 py-2" data-turn="-1">{{ t('baseTurnPrevious') }}</span>
      <span class="rounded-md border border-dashed border-[var(--c-accent-text)] bg-[var(--c-surface)] px-3 py-2" data-turn="1">{{ t('baseTurnNext') }}</span>
    </div>
    <ul class="grid gap-2 @xl:hidden">
      <li v-for="day in listedDays" :key="day" class="scroll-mt-20" :data-list-day="day">
        <h4 class="font-medium">
          {{ format(day, { month: 'short', day: 'numeric', weekday: 'short' }) }}
          <span v-if="day === now" class="text-sm underline">{{ t('baseToday') }}</span>
        </h4>
        <p v-if="!byDay.has(day)" class="pl-3 text-[var(--c-text-muted)]">{{ t('baseNothingOnDay') }}</p>
        <ul v-else class="grid gap-1 pl-3">
          <li v-for="row in byDay.get(day)" :key="row.id" class="flex flex-wrap items-baseline justify-between gap-x-3 [@media(pointer:coarse)]:py-2">
            <span class="min-w-0 break-words">
              <a class="quiet-link" :href="`/${row.path}`" :data-row="row.id" :data-day="day" @click.exact.prevent="emit('open', row)" @keydown="onRowKey($event, row, day)">{{ row.title }}</a>
              <span v-if="lasting(row)" class="ml-2 text-sm text-[var(--c-text-muted)]">{{ lasting(row) }}</span>
            </span>
            <button v-if="movable(row) && listsFirst(row, day)" class="base-date-button" type="button" :data-dates="row.id" @click="dated = row">{{ t('baseChangeDate') }}<span class="sr-only">: {{ row.title }}</span></button>
          </li>
        </ul>
      </li>
      <li v-if="!anyInMonth" class="text-[var(--c-text-muted)]">{{ t('baseNoRowsInPeriod') }}</li>
    </ul>
    <button v-if="state.answer.value?.cursor" class="btn-ghost justify-self-start" type="button" @click="state.loadMore()">{{ t('baseLoadMore') }}</button>
    <BaseNewDated v-if="state.canEditView.value && date.type === 'date'" :state="state" :date="date" :day="newDay" />
    <BaseMoveNotice :moves="moves" :date="date" @undo="takeBack" />
    <BaseDateDialog v-if="dated" :row="dated" :date="date" @close="closeDates" @save="saveDates" />
  </div>
</template>
