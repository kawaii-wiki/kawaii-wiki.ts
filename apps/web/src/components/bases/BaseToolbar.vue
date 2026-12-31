<script setup lang="ts">
/** The settings of a view: filter, order, groups and properties. Everybody can try them; editors can save them. */
import { computed, ref, watch } from 'vue'
import {
  type BaseProperty, type DateInterval, type Filter, DATE_INTERVALS, GROUP_LEVELS, QUERY_LIMITS, isDateProperty, isGroupable, kindOf, queryable, readViewConfig,
} from '@kawaii-wiki/core'
import type { BaseState } from '@/composables/useBase'
import { canGroupBoard, conditionsIn, orderedColumns, titleProperty } from '@/lib/bases'
import { intervalLabels } from '@/lib/baseLayouts'
import { useI18n } from '@/lib/i18n'
import AnchoredPanel from '@/components/AnchoredPanel.vue'
import AppIcon from '@/components/AppIcon.vue'
import BaseFilterEditor from './BaseFilterEditor.vue'
import BaseLayoutSettings from './BaseLayoutSettings.vue'

const props = defineProps<{ state: BaseState }>()
const emit = defineEmits<{ addProperty: [] }>()
const { t } = useI18n()

type Panel = 'filter' | 'sort' | 'group' | 'columns' | 'layout'
const opened = ref<{ panel: Panel; anchor: HTMLElement } | null>(null)
const open = (panel: Panel, event: MouseEvent): void => {
  opened.value = opened.value?.panel === panel ? null : { panel, anchor: event.currentTarget as HTMLElement }
}

const properties = computed<readonly BaseProperty[]>(() => props.state.base.value?.properties ?? [])
const config = computed(() => props.state.config.value)
const isBoard = computed(() => props.state.view.value?.type === 'board')
const all = computed(() => [titleProperty(), ...properties.value])
const nameOf = (id: string): string => all.value.find((property) => property.id === id)?.name ?? ''

// A condition without its value is kept here while it is written, and left out of the query.
const filter = ref<Filter | undefined>(undefined)
const complete = (value: Filter | undefined): Filter | undefined => readViewConfig({ filter: value }, properties.value).filter
watch(() => config.value.filter, (next) => {
  if (JSON.stringify(next) !== JSON.stringify(complete(filter.value))) filter.value = next
}, { immediate: true })
const setFilter = (next: Filter | undefined): void => {
  filter.value = next
  props.state.changeConfig({ filter: complete(next) })
}

const sorts = computed(() => config.value.sorts ?? [])
const sortable = computed(() => all.value.filter((property) => kindOf(queryable(property).type)))
const unsorted = computed(() => sortable.value.filter(({ id }) => !sorts.value.some(({ property }) => property === id)))
const changeSort = (index: number, change: { property?: string; direction?: 'asc' | 'desc' }): void =>
  props.state.changeConfig({ sorts: sorts.value.map((sort, at) => at === index ? { ...sort, ...change } : sort) })
const moveSort = (index: number, by: number): void => {
  const next = [...sorts.value]
  const [sort] = next.splice(index, 1)
  next.splice(index + by, 0, sort!)
  props.state.changeConfig({ sorts: next })
}

const groupBy = computed(() => config.value.groupBy ?? [])
const levels = computed(() => isBoard.value ? 1 : Math.min(GROUP_LEVELS, groupBy.value.length + 1))
const groupsDates = computed(() => properties.value.some((property) => groupBy.value.includes(property.id) && isDateProperty(property)))
const groupable = (level: number): BaseProperty[] => properties.value.filter((property) =>
  (isBoard.value ? canGroupBoard(property.type) : isGroupable(queryable(property).type)) && (groupBy.value[level] === property.id || !groupBy.value.includes(property.id)))
const setGroup = (level: number, id: string): void =>
  props.state.changeConfig({ groupBy: id ? [...groupBy.value.slice(0, level), id, ...groupBy.value.slice(level + 1)] : groupBy.value.slice(0, level) })

const columns = computed(() => orderedColumns(properties.value, config.value))
const saveColumns = (next: { property: BaseProperty; hidden: boolean; width?: number }[]): void => {
  const title = config.value.columns?.find(({ property }) => property === 'title')
  props.state.changeConfig({
    columns: [...(title ? [title] : []), ...next.map(({ property, hidden, width }) => ({ property: property.id, ...(hidden ? { hidden: true } : {}), ...(width === undefined ? {} : { width }) }))],
  })
}
const toggleColumn = (id: string): void => saveColumns(columns.value.map((column) => column.property.id === id ? { ...column, hidden: !column.hidden } : column))
const moveColumn = (index: number, by: number): void => {
  const next = [...columns.value]
  const [column] = next.splice(index, 1)
  next.splice(index + by, 0, column!)
  saveColumns(next)
}

/** A calendar, a timeline and a chart place the rows themselves. */
const placed = computed(() => ['calendar', 'timeline', 'chart'].includes(props.state.view.value?.type ?? ''))
/** A calendar and a timeline read their rows by date where nothing else is asked for. */
const dated = computed(() => ['calendar', 'timeline'].includes(props.state.view.value?.type ?? ''))
const hasLayout = computed(() => placed.value || props.state.view.value?.type === 'gallery')
const buttons = computed(() => [
  ...(hasLayout.value ? [{ panel: 'layout' as const, label: t('baseLayoutSettings'), count: 0 }] : []),
  { panel: 'filter' as const, label: t('baseFilter'), count: conditionsIn(config.value.filter) },
  ...(props.state.view.value?.type === 'chart' ? [] : [{ panel: 'sort' as const, label: t('baseSort'), count: sorts.value.length }]),
  ...(placed.value ? [] : [
    { panel: 'group' as const, label: t('baseGroup'), count: isBoard.value ? 0 : groupBy.value.length },
    { panel: 'columns' as const, label: t('baseProperties'), count: 0 },
  ]),
])
const panelLabel = computed(() => buttons.value.find(({ panel }) => panel === opened.value?.panel)?.label ?? '')
</script>

<template>
  <div class="flex flex-wrap items-center gap-1">
    <button
      v-for="button in buttons" :key="button.panel" class="btn-ghost" type="button" aria-haspopup="dialog" :aria-expanded="opened?.panel === button.panel"
      @click="open(button.panel, $event)"
    >{{ button.count ? t('baseCountedLabel', { label: button.label, count: button.count }) : button.label }}</button>
    <input v-model="state.search.value" class="input w-40 max-w-full py-1.5 text-sm" type="search" :placeholder="t('baseSearchRows')" :aria-label="t('baseSearchRows')" />

    <AnchoredPanel
      v-if="opened" :key="opened.panel" :anchor="opened.anchor" :label="panelLabel"
      :panel-class="opened.panel === 'filter' ? 'w-[34rem]' : 'w-80'" @close="opened = null"
    >
      <BaseFilterEditor v-if="opened.panel === 'filter'" :model-value="filter" :properties="properties" :references="state.references.value" @update:model-value="setFilter" />

      <BaseLayoutSettings v-else-if="opened.panel === 'layout'" :state="state" />

      <div v-else-if="opened.panel === 'sort'" class="grid gap-2">
        <p v-if="!sorts.length" class="text-[var(--c-text-muted)]">{{ t(dated ? 'baseNoSortByDate' : 'baseNoSort') }}</p>
        <div v-for="(sort, index) in sorts" :key="sort.property" class="flex flex-wrap items-center gap-1">
          <select class="input min-w-24 flex-1" :value="sort.property" :aria-label="t('baseProperty')" @change="changeSort(index, { property: ($event.target as HTMLSelectElement).value })">
            <option :value="sort.property">{{ nameOf(sort.property) }}</option>
            <option v-for="property in unsorted" :key="property.id" :value="property.id">{{ property.name }}</option>
          </select>
          <select class="input w-auto" :value="sort.direction" :aria-label="t('baseDirection')" @change="changeSort(index, { direction: ($event.target as HTMLSelectElement).value as 'asc' | 'desc' })">
            <option value="asc">{{ t('baseAscending') }}</option>
            <option value="desc">{{ t('baseDescending') }}</option>
          </select>
          <button class="btn-ghost" type="button" :disabled="index === 0" :aria-label="t('baseMoveUp', { name: nameOf(sort.property) })" @click="moveSort(index, -1)">↑</button>
          <button class="btn-ghost" type="button" :aria-label="t('baseRemoveItem', { name: nameOf(sort.property) })" @click="state.changeConfig({ sorts: sorts.filter((_, at) => at !== index) })">×</button>
        </div>
        <button v-if="unsorted.length && sorts.length < QUERY_LIMITS.sorts" class="btn-ghost justify-self-start" type="button" @click="state.changeConfig({ sorts: [...sorts, { property: unsorted[0]!.id, direction: 'asc' }] })">{{ t('baseAddSort') }}</button>
      </div>

      <div v-else-if="opened.panel === 'group'" class="grid gap-2">
        <label v-for="level in levels" :key="level" class="grid gap-1">
          <span>{{ level === 1 ? t('baseGroupBy') : t('baseThenBy') }}</span>
          <select class="input" :value="groupBy[level - 1] ?? ''" @change="setGroup(level - 1, ($event.target as HTMLSelectElement).value)">
            <option value="" :disabled="isBoard">{{ t('baseNoGroup') }}</option>
            <option v-for="property in groupable(level - 1)" :key="property.id" :value="property.id">{{ property.name }}</option>
          </select>
        </label>
        <label v-if="groupsDates" class="grid gap-1">
          <span>{{ t('baseDateGroups') }}</span>
          <select class="input" :value="config.groupDates ?? 'day'" @change="state.changeConfig({ groupDates: ($event.target as HTMLSelectElement).value as DateInterval })">
            <option v-for="interval in DATE_INTERVALS" :key="interval" :value="interval">{{ t(intervalLabels[interval]) }}</option>
          </select>
        </label>
      </div>

      <div v-else class="grid gap-1">
        <div v-for="(column, index) in columns" :key="column.property.id" class="flex items-center gap-1">
          <label class="flex min-w-0 flex-1 items-center gap-2 px-2 py-1"><input type="checkbox" :checked="!column.hidden" @change="toggleColumn(column.property.id)" /><span class="truncate">{{ column.property.name }}</span><span v-if="column.property.limited" class="shrink-0 text-[var(--c-text-muted)]" :title="t('baseColumnLimited')"><AppIcon name="lock" :size="14" /><span class="sr-only">{{ t('baseColumnLimited') }}</span></span></label>
          <button class="btn-ghost" type="button" :disabled="index === 0" :aria-label="t('baseMoveUp', { name: column.property.name })" @click="moveColumn(index, -1)">↑</button>
          <button class="btn-ghost" type="button" :disabled="index === columns.length - 1" :aria-label="t('baseMoveDown', { name: column.property.name })" @click="moveColumn(index, 1)">↓</button>
        </div>
        <p v-if="!columns.length" class="text-[var(--c-text-muted)]">{{ t('baseNoProperties') }}</p>
        <button v-if="state.canEditView.value && !state.base.value?.locked" class="btn-ghost justify-self-start" type="button" @click="opened = null; emit('addProperty')">{{ t('baseAddProperty') }}</button>
      </div>
    </AnchoredPanel>
  </div>
</template>
