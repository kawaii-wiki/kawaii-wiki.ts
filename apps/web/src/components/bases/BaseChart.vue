<script setup lang="ts">
/** One number for each group of rows, drawn and written out. */
import { computed } from 'vue'
import type { BaseState } from '@/composables/useBase'
import { aggregateLabels, aggregateText, groupText, numberText } from '@/lib/bases'
import { useI18n } from '@/lib/i18n'

const props = defineProps<{ state: BaseState }>()
const { t } = useI18n()

const properties = computed(() => props.state.base.value?.properties ?? [])
const config = computed(() => props.state.config.value)
const group = computed(() => properties.value.find(({ id }) => id === config.value.groupBy?.[0]))
const total = computed(() => config.value.aggregates?.[0])
const measured = computed(() => properties.value.find(({ id }) => id === total.value?.property))
const measure = computed(() => total.value
  ? t('baseChartMeasureOf', { property: measured.value?.name ?? t('baseTitle'), calculation: t(aggregateLabels[total.value.function]) })
  : t('baseNumberOfRows'))
const title = computed(() => group.value ? t('baseChartTitle', { measure: measure.value, group: group.value.name }) : '')

const points = computed(() => {
  const property = group.value
  if (!property) return []
  return (props.state.answer.value?.groups ?? []).map((item) => {
    const found = total.value ? item.aggregates.find((result) => result.property === total.value!.property)?.value ?? null : item.total
    const value = typeof found === 'number' ? found : null
    const text = total.value
      ? aggregateText(measured.value ?? property, total.value.function, value)
      : numberText(item.total, { numberFormat: 'comma' })
    return { key: String(item.key), label: groupText(property, item.key, props.state.references.value, config.value.groupDates), value, text }
  })
})
/** The lengths are measured from zero, also where some numbers are below it. */
const low = computed(() => Math.min(0, ...points.value.map(({ value }) => value ?? 0)))
const high = computed(() => Math.max(0, ...points.value.map(({ value }) => value ?? 0)))
const scale = computed(() => (high.value - low.value) || 1)
const share = (value: number): number => (value - low.value) / scale.value * 100
const bar = (value: number | null): { start: number; length: number } => {
  const zero = share(0)
  const end = share(value ?? 0)
  return { start: Math.min(zero, end), length: Math.abs(end - zero) }
}
const shape = computed(() => config.value.chart ?? 'bar')
const line = computed(() => points.value.map(({ value }, index) => `${index * 100 + 50},${98 - share(value ?? 0) * 0.96}`).join(' '))
</script>

<template>
  <p v-if="!group" class="rounded-md border border-[var(--c-border)] p-4 text-[var(--c-text-muted)]">{{ t('baseChartNeedsGroup') }}</p>
  <figure v-else class="grid grid-cols-1 gap-2" :aria-busy="state.loading.value">
    <figcaption class="font-medium">{{ title }}</figcaption>
    <p v-if="!points.length && !state.loading.value" class="text-[var(--c-text-muted)]">{{ t('baseNoRows') }}</p>
    <div v-else-if="shape !== 'bar'" class="overflow-x-auto" role="img" :aria-label="title" tabindex="0">
      <div :style="{ minWidth: `${points.length * 4}rem` }">
        <div v-if="shape === 'line'" class="relative h-48" aria-hidden="true">
          <svg class="block h-full w-full" :viewBox="`0 0 ${points.length * 100} 100`" preserveAspectRatio="none">
            <polyline :points="line" fill="none" stroke="var(--c-accent-text)" stroke-width="2" vector-effect="non-scaling-stroke" />
          </svg>
          <!-- A mark for each point, so that one alone can be seen too. -->
          <span
            v-for="(point, index) in points" :key="point.key" class="absolute h-2 w-2 -translate-x-1 translate-y-1 rounded-full bg-[var(--c-accent-text)]"
            :style="{ left: `${(index + 0.5) / points.length * 100}%`, bottom: `${2 + share(point.value ?? 0) * 0.96}%` }"
          ></span>
        </div>
        <div v-else class="flex h-48" aria-hidden="true">
          <div v-for="point in points" :key="point.key" class="relative min-w-0 flex-1">
            <span class="absolute inset-x-2 bg-[var(--c-accent-text)]" :style="{ bottom: `${bar(point.value).start}%`, height: `${bar(point.value).length}%` }"></span>
          </div>
        </div>
        <div class="flex border-t border-[var(--c-border)]" aria-hidden="true">
          <span v-for="point in points" :key="point.key" class="min-w-0 flex-1 truncate px-1 text-center" :title="`${point.label}: ${point.text}`">{{ point.label }}</span>
        </div>
      </div>
    </div>
    <table v-if="points.length" class="w-full table-fixed border-collapse">
      <thead>
        <tr class="border-b border-[var(--c-border)]">
          <th scope="col" class="w-2/5 py-1 pr-2 text-left font-medium">{{ group.name }}</th>
          <th scope="col" class="w-1/4 py-1 pr-2 text-right font-medium">{{ measure }}</th>
          <td v-if="shape === 'bar'"></td>
        </tr>
      </thead>
      <tbody>
        <tr v-for="point in points" :key="point.key" class="border-b border-[var(--c-border)]">
          <th scope="row" class="break-words py-1 pr-2 text-left font-normal">{{ point.label }}</th>
          <td class="break-words py-1 pr-2 text-right tabular-nums">{{ point.text }}</td>
          <td v-if="shape === 'bar'" class="py-1" aria-hidden="true">
            <div class="relative h-4">
              <span class="absolute inset-y-0 bg-[var(--c-accent-text)]" :style="{ left: `${bar(point.value).start}%`, width: `${bar(point.value).length}%` }"></span>
            </div>
          </td>
        </tr>
      </tbody>
    </table>
    <p v-if="state.answer.value?.moreGroups" class="text-[var(--c-text-muted)]">{{ t('baseMoreGroups', { count: state.answer.value.moreGroups }) }}</p>
  </figure>
</template>
