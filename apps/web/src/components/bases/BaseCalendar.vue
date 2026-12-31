<script setup lang="ts">
/**
 * The rows on the days of a month, one bar over all the days that a row lasts, as far as its week goes.
 * Where seven days do not fit side by side, the days that have some are listed, with each row once.
 *
 * A row moves to another day by dragging it there, with Shift and the arrow keys, or through the
 * dialog that the list offers.
 */
import { computed, nextTick, onUnmounted, ref, watch } from 'vue'
import { addDays, addMonths, weekdayOf } from '@kawaii-wiki/core'
import type { BaseRowView } from '@/lib/api'
import type { BaseState } from '@/composables/useBase'
import { useDayDrag } from '@/composables/useDayDrag'
import { useMovableDates } from '@/composables/useMovableDates'
import { movedDates } from '@/lib/baseDates'
import { type DayRange, type WeekBar, browserTimeZone, daysBetween, daysText, forwardProperties, glanceProperties, isFinished, isLate, keyDays, layoutDate, monthWeeks, rowDays, shortDays, today, weekBars } from '@/lib/baseLayouts'
import { activeLocale, useI18n } from '@/lib/i18n'
import BaseDateDialog from './BaseDateDialog.vue'
import BaseGlance from './BaseGlance.vue'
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

const glance = computed(() => glanceProperties(forwardProperties(properties.value, props.state.config.value, props.state.base.value?.rowLayout)))

/** The rows that have a date, with their days. */
const placed = computed(() => {
  const property = date.value
  if (!property) return []
  return props.state.rows.value.flatMap((row) => {
    const days = rowDays(row, property, undefined, zone)
    return days ? [{ item: row, days }] : []
  })
})
const grid = computed(() => weeks.value.map((days) => {
  const bars = weekBars(placed.value, days)
  return {
    days,
    lines: bars.reduce((most, { lane }) => Math.max(most, lane + 1), 0),
    /** The bars that begin on each day of the week, which is the order they are read and reached in. */
    starting: days.map((_, column) => bars.filter((bar) => bar.column === column)),
  }
}))

const inMonth = computed(() => weeks.value.flat().filter((day) => day.startsWith(month.value)))
/**
 * The day that the list names a row under, so that it is there once: the first of its days in this
 * month, or today while it is under way.
 */
const listedOn = (days: DayRange): string | null => {
  const first = inMonth.value[0]!
  if (days.to < first || days.from > inMonth.value.at(-1)!) return null
  if (now.startsWith(month.value) && days.from <= now && days.to >= now) return now
  return days.from < first ? first : days.from
}
const byDay = computed(() => {
  const found = new Map<string, { row: BaseRowView; days: DayRange }[]>()
  for (const { item: row, days } of placed.value) {
    const day = listedOn(days)
    if (!day) continue
    const rows = found.get(day)
    if (rows) rows.push({ row, days })
    else found.set(day, [{ row, days }])
  }
  return found
})
/** The days of the month that the list names: those with rows, and today. */
const listedDays = computed(() => inMonth.value.filter((day) => day === now || byDay.value.has(day)))
const anyInMonth = computed(() => byDay.value.size > 0)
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

/** Moves a row by the day `day` of it, and leaves the focus on the bar that then covers that day, or on the entry in the list. */
const move = (row: BaseRowView, days: number, day: string): void => {
  const covered = date.value && rowDays(row, date.value, undefined, zone)
  if (!date.value || !covered) return
  const first = addDays(covered.from, days)
  const to = addDays(day, days)
  const monday = addDays(to, -weekdayOf(to))
  const marked = `[data-row="${CSS.escape(row.id)}"]`
  save(row, movedDates(row, date.value, undefined, days), `[data-week] ${marked}[data-day="${first > monday ? first : monday}"], [data-list-day] ${marked}`)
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
/** The day below the pointer. A bar lies over the days, so there it is told by the place across the week. */
const dayAt = (under: Element, x: number): string | null => {
  const cell = under.closest<HTMLElement>('[data-cell]')
  if (cell) return cell.dataset.cell!
  const week = under.closest<HTMLElement>('[data-week]')
  const box = week?.getBoundingClientRect()
  if (!week || !box?.width) return null
  return addDays(week.dataset.week!, Math.min(6, Math.max(0, Math.floor((x - box.left) / box.width * 7))))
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
    const over = dayAt(under, event.clientX)
    return over ? daysBetween(day, over) : null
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

/** The day of a bar that the pointer took it by: of a bar over several days, where along it was pressed. */
const press = (event: PointerEvent, bar: WeekBar<BaseRowView>, first: string): void => {
  if (!movable(bar.item)) return
  const under = event.currentTarget as HTMLElement
  const box = under.closest<HTMLElement>('[data-week]')?.getBoundingClientRect()
  const column = box?.width ? Math.floor((event.clientX - box.left) / box.width * 7) : bar.column
  drag.press(event, { row: bar.item, day: addDays(first, Math.min(bar.length - 1, Math.max(0, column - bar.column))) })
}

const daysOf = (row: BaseRowView): DayRange | null => date.value ? rowDays(row, date.value, undefined, zone) : null
/** The days of a row that lasts several, to be told beside its title. */
const daysOfBar = (row: BaseRowView): string => {
  const days = daysOf(row)
  return days && days.from !== days.to ? daysText(days) : ''
}
const finished = (row: BaseRowView): boolean => isFinished(row, glance.value.status)
const late = (row: BaseRowView): boolean => {
  const days = daysOf(row)
  return Boolean(days && isLate(row, days, glance.value.status, now))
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
  // Of the grid the whole week, so that the number of the day and the rows of the week are in view.
  const week = day.closest('[data-week]') ?? day
  week.scrollIntoView({ block: 'start' })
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
    <div class="hidden border-l border-t border-[var(--c-border)] @xl:block" role="group" :aria-label="monthName">
      <!-- Stays below the header of the site while the weeks are scrolled through. -->
      <div class="sticky top-14 z-20 grid grid-cols-7 bg-[var(--c-bg)]" aria-hidden="true">
        <span v-for="name in weekdays" :key="name" class="border-b border-r border-[var(--c-border)] p-1 font-medium">{{ name }}</span>
      </div>
      <!-- The days lie below, over the whole height of the week, and the bars over them. -->
      <div
        v-for="week in grid" :key="week.days[0]" class="grid min-h-24 scroll-mt-24 grid-cols-7 gap-y-1" :data-week="week.days[0]"
        :style="{ gridTemplateRows: `auto ${week.lines ? `repeat(${week.lines}, auto) ` : ''}minmax(0, 1fr)` }"
      >
        <div
          v-for="(day, column) in week.days" :key="`cell-${day}`" class="border-b border-r border-[var(--c-border)]" :data-cell="day"
          :class="[day.startsWith(month) ? '' : 'bg-[var(--c-surface-muted)]', lands(day) ? 'outline outline-2 -outline-offset-2 outline-[var(--c-accent-text)]' : '']"
          :style="{ gridColumn: column + 1, gridRow: '1 / -1' }" :aria-current="day === now ? 'date' : undefined"
        ></div>
        <template v-for="(day, column) in week.days" :key="day">
          <span
            class="pointer-events-none relative m-0.5 min-w-6 justify-self-start rounded-full px-1 text-center" :data-number="day"
            :class="day === now ? 'bg-[var(--c-accent-text)] font-bold text-[var(--c-surface)]' : day.startsWith(month) ? '' : 'text-[var(--c-text-muted)]'"
            :style="{ gridColumn: column + 1, gridRow: 1 }"
          ><span aria-hidden="true">{{ Number(day.slice(8)) }}</span><span class="sr-only">{{ format(day, { month: 'long', day: 'numeric', weekday: 'long' }) }}<template v-if="day === now">, {{ t('baseToday') }}</template></span></span>
          <a
            v-for="bar in week.starting[column]" :key="bar.item.id"
            class="relative min-w-0 self-start border border-[var(--c-border)] bg-[var(--c-surface-muted)] px-1 hover:underline focus-visible:z-10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--c-accent-text)]"
            :class="[
              bar.before ? 'border-l-0' : 'ml-1 rounded-l-sm', bar.after ? 'border-r-0' : 'mr-1 rounded-r-sm',
              movable(bar.item) ? 'cursor-grab select-none [-webkit-touch-callout:none]' : '', drag.dragging.value?.item.row.id === bar.item.id ? 'opacity-50' : '',
            ]"
            :style="{ gridColumn: `${bar.column + 1} / span ${bar.length}`, gridRow: bar.lane + 2 }"
            :href="`/${bar.item.path}`" :title="daysOfBar(bar.item) ? `${bar.item.title} (${daysOfBar(bar.item)})` : bar.item.title" draggable="false"
            :data-row="bar.item.id" :data-day="day"
            @click.exact.prevent="emit('open', bar.item)" @keydown="onRowKey($event, bar.item, day)"
            @pointerdown="press($event, bar, day)" @touchmove="drag.holdStill" @contextmenu="drag.noMenu"
          >
            <!-- What is finished takes less room and steps back: the rest is what may have to move. -->
            <span class="break-words" :class="finished(bar.item) ? 'line-clamp-1 text-[var(--c-text-muted)]' : 'line-clamp-2'">{{ bar.item.title }}</span>
            <BaseGlance :row="bar.item" :status="glance.status" :person="glance.person" :references="state.references.value" :late="late(bar.item)" />
            <span v-if="daysOfBar(bar.item)" class="sr-only">{{ daysOfBar(bar.item) }}</span>
          </a>
        </template>
      </div>
    </div>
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
          <li v-for="{ row, days } in byDay.get(day)" :key="row.id" class="min-w-0 break-words [@media(pointer:coarse)]:py-2">
            <a class="quiet-link" :class="finished(row) ? '!text-[var(--c-text-muted)]' : ''" :href="`/${row.path}`" :data-row="row.id" :data-day="days.from" @click.exact.prevent="emit('open', row)" @keydown="onRowKey($event, row, days.from)">{{ row.title }}</a>
            <span class="flex flex-wrap items-center gap-x-2">
              <BaseGlance :row="row" :status="glance.status" :person="glance.person" :references="state.references.value" :late="late(row)" />
              <!-- The days are what changes them; a row of one day, which the heading names, says what the button does. -->
              <button v-if="movable(row)" class="base-date-button" type="button" :data-dates="row.id" :title="daysText(days)" @click="dated = row">{{ days.from !== days.to ? shortDays(days, now) : t('baseChangeDate') }}<span class="sr-only">: {{ row.title }}</span></button>
              <span v-else-if="days.from !== days.to" class="text-sm text-[var(--c-text-muted)]">{{ shortDays(days, now) }}</span>
            </span>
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
