<script setup lang="ts">
/** What only one layout has: the picture of a card, the date that places a row, and what a chart counts. */
import { computed } from 'vue'
import {
  type AggregateFunction,
  type BaseProperty,
  type ChartType,
  type DateInterval,
  CHART_TYPES,
  DATE_INTERVALS,
  aggregatesFor,
  isDateProperty,
  isGroupable,
  queryable,
} from '@kawaii-wiki/core'
import type { BaseState } from '@/composables/useBase'
import { aggregateLabels } from '@/lib/bases'
import { dateProperties, intervalLabels, layoutDate, layoutEndDate } from '@/lib/baseLayouts'
import { useI18n, type MessageKey } from '@/lib/i18n'

const props = defineProps<{ state: BaseState }>()
const { t } = useI18n()

const chartLabels: Record<ChartType, MessageKey> = { bar: 'baseChartBar', column: 'baseChartColumn', line: 'baseChartLine' }
const type = computed(() => props.state.view.value?.type)
const properties = computed<readonly BaseProperty[]>(() => props.state.base.value?.properties ?? [])
const config = computed(() => props.state.config.value)
const chosen = (event: Event): string => (event.target as HTMLSelectElement).value

const pictures = computed(() => properties.value.filter((property) => property.type === 'file'))
const dates = computed(() => dateProperties(properties.value))
const date = computed(() => layoutDate(config.value, properties.value))
const end = computed(() => layoutEndDate(config.value, properties.value))

// ── Chart ────────────────────────────────────────────────────────────────────
const groupable = computed(() => properties.value.filter((property) => isGroupable(queryable(property).type)))
const group = computed(() => properties.value.find(({ id }) => id === config.value.groupBy?.[0]))
/** Totals that are a number, so that they can be drawn. */
const functionsFor = (property: BaseProperty): AggregateFunction[] =>
  aggregatesFor(queryable(property).type).filter((name) => name !== 'count' && name !== 'earliest' && name !== 'latest')
const measurable = computed(() => properties.value.filter((property) => functionsFor(property).length))
const total = computed(() => config.value.aggregates?.[0])
const measured = computed(() => measurable.value.find(({ id }) => id === total.value?.property))
const measure = (id: string): void => {
  const property = measurable.value.find((candidate) => candidate.id === id)
  if (!property) return props.state.changeConfig({ aggregates: [] })
  const functions = functionsFor(property)
  props.state.changeConfig({ aggregates: [{ property: id, function: functions.includes('sum') ? 'sum' : functions[0]! }] })
}
</script>

<template>
  <div class="grid gap-3">
    <label v-if="type === 'gallery'" class="grid gap-1">
      <span>{{ t('baseCover') }}</span>
      <select class="input" :value="config.cover ?? ''" @change="state.changeConfig({ cover: chosen($event) || undefined })">
        <option value="">{{ t('baseNoCover') }}</option>
        <option v-for="property in pictures" :key="property.id" :value="property.id">{{ property.name }}</option>
      </select>
    </label>

    <template v-else-if="type === 'calendar' || type === 'timeline'">
      <p v-if="!dates.length">{{ t('baseNeedsDate') }}</p>
      <template v-else>
        <label class="grid gap-1">
          <span>{{ type === 'calendar' ? t('baseDateProperty') : t('baseStartProperty') }}</span>
          <select class="input" :value="date?.id" @change="state.changeConfig({ date: chosen($event) })">
            <option v-for="property in dates" :key="property.id" :value="property.id">{{ property.name }}</option>
          </select>
        </label>
        <label v-if="type === 'timeline'" class="grid gap-1">
          <span>{{ t('baseEndProperty') }}</span>
          <select class="input" :value="end?.id ?? ''" @change="state.changeConfig({ endDate: chosen($event) || undefined })">
            <option value="">{{ t('baseEndSameDate') }}</option>
            <option v-for="property in dates.filter(({ id }) => id !== date?.id)" :key="property.id" :value="property.id">{{ property.name }}</option>
          </select>
        </label>
      </template>
    </template>

    <template v-else-if="type === 'chart'">
      <label class="grid gap-1">
        <span>{{ t('baseChartShape') }}</span>
        <select class="input" :value="config.chart ?? 'bar'" @change="state.changeConfig({ chart: chosen($event) as ChartType })">
          <option v-for="shape in CHART_TYPES" :key="shape" :value="shape">{{ t(chartLabels[shape]) }}</option>
        </select>
      </label>
      <label class="grid gap-1">
        <span>{{ t('baseGroupBy') }}</span>
        <select class="input" :value="config.groupBy?.[0] ?? ''" @change="state.changeConfig({ groupBy: [chosen($event)] })">
          <option value="" disabled>{{ t('baseChooseValue') }}</option>
          <option v-for="property in groupable" :key="property.id" :value="property.id">{{ property.name }}</option>
        </select>
      </label>
      <label v-if="group && isDateProperty(group)" class="grid gap-1">
        <span>{{ t('baseDateGroups') }}</span>
        <select class="input" :value="config.groupDates ?? 'day'" @change="state.changeConfig({ groupDates: chosen($event) as DateInterval })">
          <option v-for="interval in DATE_INTERVALS" :key="interval" :value="interval">{{ t(intervalLabels[interval]) }}</option>
        </select>
      </label>
      <label class="grid gap-1">
        <span>{{ t('baseChartMeasure') }}</span>
        <select class="input" :value="measured?.id ?? ''" @change="measure(chosen($event))">
          <option value="">{{ t('baseNumberOfRows') }}</option>
          <option v-for="property in measurable" :key="property.id" :value="property.id">{{ property.name }}</option>
        </select>
      </label>
      <label v-if="measured && total" class="grid gap-1">
        <span>{{ t('baseChartCalculation') }}</span>
        <select class="input" :value="total.function" @change="state.changeConfig({ aggregates: [{ property: measured.id, function: chosen($event) as AggregateFunction }] })">
          <option v-for="name in functionsFor(measured)" :key="name" :value="name">{{ t(aggregateLabels[name]) }}</option>
        </select>
      </label>
    </template>
  </div>
</template>
