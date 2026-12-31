<script setup lang="ts">
/**
 * The rows as a table. The arrow keys move between the cells; Enter opens the editor of a cell.
 * Only one cell is a tab stop, so the keyboard gets past a long table in one step.
 */
import { computed, nextTick, onBeforeUnmount, onMounted, onUpdated, ref } from 'vue'
import { type Aggregate, type AggregateFunction, type BaseProperty, type Json, aggregatesFor, isEditableType, queryable, canLimit } from '@kawaii-wiki/core'
import type { BaseReferences, BaseRowGroup, BaseRowView } from '@/lib/api'
import type { BaseState } from '@/composables/useBase'
import { aggregateLabels, aggregateText, groupText, orderedColumns, titleProperty, typeLabel, valueForGroup, valueIn } from '@/lib/bases'
import { nestRows, storingRole } from '@/lib/baseLayouts'
import { useI18n } from '@/lib/i18n'
import AppIcon from '@/components/AppIcon.vue'
import AnchoredPanel from '@/components/AnchoredPanel.vue'
import BaseCell from './BaseCell.vue'

const props = defineProps<{ state: BaseState; selected: ReadonlySet<string> }>()
const emit = defineEmits<{
  open: [row: BaseRowView]
  rowMenu: [row: BaseRowView, anchor: HTMLElement]
  select: [ids: readonly string[], on: boolean]
  addProperty: []
  editProperty: [property: BaseProperty]
  access: [property: BaseProperty]
  removeProperty: [property: BaseProperty]
}>()
const { t } = useI18n()

const canEdit = computed(() => props.state.canEditView.value)
/** A locked Base keeps its properties; its rows stay open. */
const canEditSchema = computed(() => canEdit.value && !props.state.base.value?.locked)
const config = computed(() => props.state.config.value)
const properties = computed(() => props.state.base.value?.properties ?? [])
const columns = computed(() => orderedColumns(properties.value, config.value).filter(({ hidden }) => !hidden))
const title = titleProperty()
const allColumns = computed(() => [{ property: title, width: config.value.columns?.find(({ property }) => property === title.id)?.width }, ...columns.value])
/** On a narrow screen the titles leave room for the first property. */
const widthOf = (width: number | undefined, first: boolean): number => width ?? (first ? Math.min(280, Math.round(window.innerWidth * 0.55)) : 180)

interface Section { readonly key: string; readonly path: readonly (string | null)[]; readonly group: BaseRowGroup | null; readonly depth: number; readonly rows: readonly BaseRowView[] }
const sections = computed<Section[]>(() => {
  const answer = props.state.answer.value
  if (!answer) return []
  if (!answer.groups) return [{ key: '', path: [], group: null, depth: 0, rows: answer.rows }]
  const flatten = (groups: readonly BaseRowGroup[], path: readonly (string | null)[]): Section[] => groups.flatMap((group) => {
    const here = [...path, group.key]
    return [{ key: JSON.stringify(here), path: here, group, depth: path.length, rows: group.groups ? [] : group.rows }, ...(group.groups ? flatten(group.groups, here) : [])]
  })
  return flatten(answer.groups, [])
})
const groupProperty = (depth: number): BaseProperty | undefined => properties.value.find(({ id }) => id === config.value.groupBy?.[depth])
const groupLabel = (section: Section): string => {
  const property = groupProperty(section.depth)
  return property ? groupText(property, section.group!.key, props.state.references.value, props.state.config.value.groupDates) : ''
}
const closed = ref(new Set<string>())
const toggleGroup = (key: string): void => {
  const next = new Set(closed.value)
  if (!next.delete(key)) next.add(key)
  closed.value = next
}
const isShown = (section: Section): boolean => !section.path.slice(0, -1).some((_, index) => closed.value.has(JSON.stringify(section.path.slice(0, index + 1))))

// ── Keyboard ─────────────────────────────────────────────────────────────────
const table = ref<HTMLTableElement | null>(null)
// A table that goes on past the right edge says so: nothing else shows that there are more columns.
const scroller = ref<HTMLElement | null>(null)
const hasMoreRight = ref(false)
const measure = (): void => {
  const box = scroller.value
  hasMoreRight.value = Boolean(box && box.scrollWidth - box.clientWidth - box.scrollLeft > 1)
}
let resizing: ResizeObserver | undefined
onMounted(() => {
  if (typeof ResizeObserver !== 'undefined' && scroller.value) {
    resizing = new ResizeObserver(measure)
    resizing.observe(scroller.value)
  }
  measure()
})
onUpdated(measure)
onBeforeUnmount(() => resizing?.disconnect())
const active = ref<{ row: string; column: number } | null>(null)
/** Sub-items stand below their parents, within each group. */
const parent = computed(() => storingRole(properties.value, 'subitems')?.id)
const nested = computed(() => new Map(sections.value.map((section) => [section.key, nestRows(section.rows, parent.value)])))
const isNested = computed(() => [...nested.value.values()].some((list) => list.some(({ depth }) => depth > 0)))
const firstRow = computed(() => {
  const section = sections.value.find((candidate) => candidate.rows.length && isShown(candidate) && !closed.value.has(candidate.key))
  return section && nested.value.get(section.key)?.[0]?.row.id
})
const isStop = (row: string, column: number): boolean =>
  active.value && props.state.findRow(active.value.row) ? active.value.row === row && active.value.column === column : row === firstRow.value && column === 0

/** A cell that only shows a value has nothing in it to focus, so its box takes the focus itself. */
const hasControl = (row: BaseRowView, property: BaseProperty): boolean => property.type === 'button'
  ? row.canEdit || (property.config.button?.actions.every(({ type }) => type === 'add_row') ?? false)
  : row.canEdit && (isEditableType(property.type) || property.type === 'relation')
const onKeydown = (event: KeyboardEvent): void => {
  const target = event.target as HTMLElement
  const cell = target.closest<HTMLElement>('[data-column]')
  const row = target.closest<HTMLElement>('[data-row]')
  if (!cell || !row || !(target === cell || target.matches('[data-cell]')) || event.ctrlKey || event.metaKey || event.altKey) return
  const rows = [...table.value?.querySelectorAll<HTMLElement>('[data-row]') ?? []]
  const column = Number(cell.dataset.column)
  const last = allColumns.value.length - 1
  const steps: Record<string, [number, number]> = { ArrowDown: [1, column], ArrowUp: [-1, column], ArrowRight: [0, column + 1], ArrowLeft: [0, column - 1], Home: [0, 0], End: [0, last] }
  const step = steps[event.key]
  if (!step) return
  event.preventDefault()
  const next = rows[rows.indexOf(row) + step[0]]
  if (!next || step[1] < 0 || step[1] > last) return
  active.value = { row: next.dataset.row!, column: step[1] }
  const box = next.querySelector<HTMLElement>(`[data-column="${step[1]}"]`)
  ;(box?.querySelector<HTMLElement>('[data-cell]:not([disabled])') ?? box)?.focus()
}
const onFocus = (row: string, column: number): void => { active.value = { row, column } }

// ── Columns ──────────────────────────────────────────────────────────────────
const menu = ref<{ property: BaseProperty; index: number; anchor: HTMLElement } | null>(null)
const setColumns = (next: readonly { property: BaseProperty; hidden?: boolean; width?: number }[]): void =>
  props.state.changeConfig({ columns: next.map(({ property, hidden, width }) => ({ property: property.id, ...(hidden ? { hidden: true } : {}), ...(width === undefined ? {} : { width }) })) })
/** Every column with its place, hidden ones included, so that one change does not disturb the others. */
const everyColumn = (): { property: BaseProperty; hidden?: boolean; width?: number }[] => [
  ...(allColumns.value[0]!.width === undefined ? [] : [{ property: title, width: allColumns.value[0]!.width }]), ...orderedColumns(properties.value, config.value),
]
const setWidth = (id: string, width: number): void => {
  const next = everyColumn()
  const wide = Math.round(Math.min(Math.max(width, 60), 1_000))
  setColumns(next.some(({ property }) => property.id === id) ? next.map((column) => column.property.id === id ? { ...column, width: wide } : column) : [{ property: title, width: wide }, ...next])
}
const hideColumn = (id: string): void => { setColumns(everyColumn().map((column) => column.property.id === id ? { ...column, hidden: true } : column)); menu.value = null }
const moveColumn = (id: string, by: number): void => {
  const order = columns.value.map(({ property }) => property.id)
  const other = order[order.indexOf(id) + by]
  const next = everyColumn()
  const [from, to] = [next.findIndex(({ property }) => property.id === id), next.findIndex(({ property }) => property.id === other)]
  if (from < 0 || to < 0) return
  const [column] = next.splice(from, 1)
  next.splice(to, 0, column!)
  setColumns(next)
  menu.value = null
}
const sortBy = (id: string, direction: 'asc' | 'desc'): void => { props.state.changeConfig({ sorts: [{ property: id, direction }] }); menu.value = null }
const sortOf = (id: string): 'ascending' | 'descending' | undefined => {
  const sort = config.value.sorts?.[0]
  return sort?.property === id ? sort.direction === 'asc' ? 'ascending' : 'descending' : undefined
}

const drag = ref<{ id: string; from: number; width: number; now: number } | null>(null)
const startResize = (event: PointerEvent, id: string, width: number): void => {
  (event.target as HTMLElement).setPointerCapture(event.pointerId)
  drag.value = { id, from: event.clientX, width, now: width }
}
const resize = (event: PointerEvent): void => { if (drag.value) drag.value = { ...drag.value, now: Math.max(60, drag.value.width + event.clientX - drag.value.from) } }
const endResize = (): void => {
  if (drag.value && drag.value.now !== drag.value.width) setWidth(drag.value.id, drag.value.now)
  drag.value = null
}
const EDGES = 48
const shownWidth = (id: string, width: number | undefined, first: boolean): string => `${drag.value?.id === id ? drag.value.now : widthOf(width, first)}px`

// Without a width of its own, a table with fixed columns would stretch them to what is in them.
const tableWidth = computed(() => `${allColumns.value.reduce((sum, { property, width }, index) => sum + parseInt(shownWidth(property.id, width, index === 0)), canEdit.value ? EDGES + 40 : EDGES)}px`)

// ── Rows ─────────────────────────────────────────────────────────────────────
/** Rows have an order of their own only while nothing else orders them. */
const canMove = computed(() => canEdit.value && !config.value.sorts?.length && !config.value.groupBy?.length && !props.state.search.value && !isNested.value)
const dragged = ref<string | null>(null)
const over = ref<string | null>(null)
const drop = (target: string): void => {
  const moved = dragged.value
  dragged.value = null
  over.value = null
  if (!moved || moved === target) return
  const order = props.state.rows.value.map(({ id }) => id)
  // Dropped on a row further down, it goes behind that row; on one further up, in front of it.
  const at = order.indexOf(target)
  void props.state.moveRow(moved, order.indexOf(moved) < at ? target : { before: target })
}

const filtered = computed(() => Boolean(config.value.filter || props.state.search.value.trim()))

const newTitle = ref<Record<string, string>>({})
const adding = ref(false)
const add = async (section: Section): Promise<void> => {
  const text = (newTitle.value[section.key] ?? '').trim()
  if (!text || adding.value) return
  adding.value = true
  const values: Record<string, Json> = {}
  section.path.forEach((key, depth) => {
    const property = groupProperty(depth)
    const value = property ? valueForGroup(property, key) : undefined
    if (property && value !== undefined) values[property.id] = value
  })
  const added = await props.state.addRow(text, values)
  adding.value = false
  if (added) newTitle.value = { ...newTitle.value, [section.key]: '' }
  await nextTick()
  ;[...table.value?.querySelectorAll<HTMLElement>('[data-new]') ?? []].find(({ dataset }) => dataset.new === section.key)?.focus()
}

const save = (row: BaseRowView, property: BaseProperty, value: Json, expected: Json, names?: BaseReferences): Promise<string | null> =>
  props.state.saveValue(row.id, property.id, value, expected, names)
const everySelected = computed(() => props.state.rows.value.length > 0 && props.state.rows.value.every(({ id }) => props.selected.has(id)))

// ── Totals ───────────────────────────────────────────────────────────────────
const totals = computed(() => config.value.aggregates ?? [])
const totalOf = (id: string): Aggregate | undefined => totals.value.find(({ property }) => property === id)
const totalText = (property: BaseProperty, results: readonly { property: string; function: AggregateFunction; value: number | string | null }[]): string => {
  const total = results.find((item) => item.property === property.id)
  return total ? `${t(aggregateLabels[total.function])} ${aggregateText(property, total.function, total.value)}` : ''
}
const setTotal = (id: string, name: string): void => {
  const others = totals.value.filter(({ property }) => property !== id)
  props.state.changeConfig({ aggregates: name ? [...others, { property: id, function: name as AggregateFunction }] : others })
}
</script>

<template>
  <!-- Above the rows, where it is seen before the end of a long table. -->
  <p v-if="hasMoreRight" class="mb-1 text-right text-sm text-[var(--c-text-muted)]" aria-hidden="true">{{ t('baseMoreColumns') }}</p>
  <div ref="scroller" class="relative overflow-x-auto rounded-md border border-[var(--c-border)]" tabindex="-1" @scroll.passive="measure">
    <table ref="table" class="base-table" :style="{ width: tableWidth }" :role="canEdit ? 'grid' : undefined" :aria-label="state.view.value?.name" :aria-busy="state.loading.value" @keydown="onKeydown">
      <colgroup>
        <col v-if="canEdit" style="width: 40px" />
        <col v-for="(column, index) in allColumns" :key="column.property.id" :style="{ width: shownWidth(column.property.id, column.width, index === 0) }" />
        <col :style="{ width: `${EDGES}px` }" />
      </colgroup>
      <thead>
        <tr>
          <th v-if="canEdit" scope="col">
            <input type="checkbox" class="mx-auto my-2.5 block" :checked="everySelected" :aria-label="t('baseSelectAll')" @change="emit('select', state.rows.value.map(({ id }) => id), !everySelected)" />
          </th>
          <th v-for="(column, index) in allColumns" :key="column.property.id" :data-column="index" scope="col" class="relative" :aria-sort="sortOf(column.property.id)">
            <button
              class="flex min-h-9 w-full min-w-0 items-center gap-1 px-2 py-1.5 text-left font-medium hover:bg-[var(--c-surface-muted)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[var(--c-accent-text)]"
              type="button" aria-haspopup="dialog" :aria-expanded="menu?.property.id === column.property.id" :title="column.property.name"
              @click="menu = menu?.property.id === column.property.id ? null : { property: column.property, index, anchor: $event.currentTarget as HTMLElement }"
            >
              <span class="min-w-0 truncate">{{ column.property.name }}</span>
              <span v-if="column.property.limited" class="shrink-0 text-[var(--c-text-muted)]" :title="t('baseColumnLimited')">
                <AppIcon name="lock" :size="13" />
                <span class="sr-only">{{ t('baseColumnLimited') }}</span>
              </span>
              <span v-if="sortOf(column.property.id)" aria-hidden="true">{{ sortOf(column.property.id) === 'ascending' ? '↑' : '↓' }}</span>
            </button>
            <span class="base-resizer" aria-hidden="true" @pointerdown.prevent="startResize($event, column.property.id, widthOf(column.width, index === 0))" @pointermove="resize" @pointerup="endResize" @pointercancel="drag = null"></span>
          </th>
          <th scope="col">
            <button v-if="canEditSchema" class="btn-ghost px-2" type="button" :aria-label="t('baseAddProperty')" :title="t('baseAddProperty')" @click="emit('addProperty')"><AppIcon name="plus" :size="16" /></button>
            <span v-else class="sr-only">{{ t('moreActions') }}</span>
          </th>
        </tr>
      </thead>
      <template v-for="section in sections" :key="section.key">
        <tbody v-if="isShown(section)">
          <tr v-if="section.group">
            <th :colspan="allColumns.length + (canEdit ? 2 : 1)" scope="rowgroup" class="bg-[var(--c-surface-muted)] text-left">
              <button class="base-pinned flex min-h-9 items-center gap-2 px-2 py-1.5 font-medium focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[var(--c-accent-text)]" :style="{ paddingLeft: `${0.5 + section.depth * 1.25}rem` }" type="button" :aria-expanded="!closed.has(section.key)" @click="toggleGroup(section.key)">
                <AppIcon :name="closed.has(section.key) ? 'chevron-right' : 'chevron-down'" :size="16" />
                {{ groupLabel(section) }}
                <span class="font-normal text-[var(--c-text-muted)]">{{ t('baseRowCount', { count: section.group.total }) }}</span>
                <span v-for="property in properties.filter(({ id }) => totalOf(id))" :key="property.id" class="font-normal text-[var(--c-text-muted)]">{{ property.name }}: {{ totalText(property, section.group.aggregates) }}</span>
              </button>
            </th>
          </tr>
          <template v-if="!closed.has(section.key) && !section.group?.groups">
            <tr
              v-for="{ row, depth } in nested.get(section.key)" :key="row.id" :data-row="row.id" :aria-selected="canEdit ? selected.has(row.id) : undefined"
              :class="over === row.id && dragged !== row.id ? 'base-drop' : ''"
              @dragover="dragged && ($event.preventDefault(), over = row.id)" @drop.prevent="drop(row.id)"
            >
              <td v-if="canEdit">
                <span class="flex min-h-8 items-center justify-center" :draggable="canMove" :class="canMove ? 'cursor-grab' : ''" @dragstart="dragged = row.id; $event.dataTransfer?.setData('text/plain', row.title)" @dragend="dragged = null; over = null">
                  <input type="checkbox" :checked="selected.has(row.id)" :aria-label="t('baseSelectRow', { title: row.title })" @change="emit('select', [row.id], !selected.has(row.id))" />
                </span>
              </td>
              <th scope="row" data-column="0" class="text-left font-medium">
                <a
                  :href="`/${row.path}`" data-cell :tabindex="canEdit && !isStop(row.id, 0) ? -1 : 0"
                  class="flex min-h-8 min-w-0 items-center gap-1.5 px-2 py-1.5 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[var(--c-accent-text)]"
                  :style="depth ? { paddingLeft: `${0.5 + Math.min(depth, 8) * 1.25}rem` } : undefined"
                  @focus="onFocus(row.id, 0)" @click.exact.prevent="emit('open', row)"
                ><span v-if="depth" class="sr-only">{{ t('baseSubItemLevel', { level: depth }) }}</span><span v-if="depth" class="text-[var(--c-text-muted)]" aria-hidden="true">└</span><span v-if="row.icon" aria-hidden="true">{{ row.icon }}</span><span class="truncate">{{ row.title }}</span></a>
              </th>
              <td
                v-for="(column, index) in columns" :key="column.property.id" :data-column="index + 1" class="focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[var(--c-accent-text)]"
                :tabindex="!canEdit ? undefined : isStop(row.id, index + 1) && !hasControl(row, column.property) ? 0 : -1" @focusin="onFocus(row.id, index + 1)"
              >
                <BaseCell
                  :base-id="state.base.value!.id" :property="column.property" :value="valueIn(row, column.property)" :references="state.references.value"
                  :row-title="row.title" :row-path="row.path" :editable="row.canEdit" :tabindex="canEdit && !isStop(row.id, index + 1) ? -1 : 0" :save="(value, expected, names) => save(row, column.property, value, expected, names)" :error="row.errors?.[column.property.id]"
                  :press="() => state.pressButton(row.id, column.property)"
                />
              </td>
              <td class="text-center">
                <button class="btn-ghost px-2 py-1" type="button" aria-haspopup="dialog" :aria-label="t('moreActionsFor', { name: row.title })" @click="emit('rowMenu', row, $event.currentTarget as HTMLElement)"><AppIcon name="more" :size="16" /></button>
              </td>
            </tr>
            <tr v-if="!section.rows.length && !state.loading.value && !section.group">
              <td :colspan="allColumns.length + (canEdit ? 2 : 1)" class="px-2 py-3 text-[var(--c-text-muted)]">{{ filtered ? t('baseNoMatches') : t('baseNoRows') }}</td>
            </tr>
            <tr v-if="section.group ? section.group.cursor : state.answer.value?.cursor">
              <td :colspan="allColumns.length + (canEdit ? 2 : 1)"><button class="btn-ghost base-pinned m-1" type="button" @click="state.loadMore(section.group ? section.path : undefined)">{{ t('baseLoadMore') }}</button></td>
            </tr>
            <tr v-if="canEdit">
              <td :colspan="allColumns.length + 2" class="p-0">
                <form class="base-pinned flex w-80 max-w-full" @submit.prevent="add(section)">
                  <input v-model="newTitle[section.key]" :data-new="section.key" class="min-h-9 w-full bg-transparent px-2 placeholder:text-[var(--c-text-muted)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[var(--c-accent-text)]" :placeholder="t('baseNewRow')" :aria-label="section.group ? t('baseNewRowIn', { group: groupLabel(section) }) : t('baseNewRow')" maxlength="200" />
                  <button v-if="newTitle[section.key]?.trim()" class="btn-ghost" type="submit" :disabled="adding">{{ t('baseAddRow') }}</button>
                </form>
              </td>
            </tr>
          </template>
        </tbody>
      </template>
      <tfoot v-if="state.answer.value">
        <tr>
          <td v-if="canEdit"></td>
          <td data-column="0" class="px-2 py-1.5 text-[var(--c-text-muted)]">{{ state.answer.value.total === null ? '' : t('baseRowCount', { count: state.answer.value.total }) }}</td>
          <td v-for="column in columns" :key="column.property.id">
            <label v-if="column.property.type !== 'button'" class="relative block min-h-8 px-2 py-1.5 text-[var(--c-text-muted)] focus-within:ring-2 focus-within:ring-inset focus-within:ring-[var(--c-accent-text)] hover:bg-[var(--c-surface-muted)]">
              <span class="block truncate" :class="totalOf(column.property.id) ? '' : 'base-total-empty'">{{ totalOf(column.property.id) ? totalText(column.property, state.answer.value.aggregates) : t('baseTotal') }}</span>
              <select class="absolute inset-0 h-full w-full cursor-pointer opacity-0" :value="totalOf(column.property.id)?.function ?? ''" :aria-label="t('baseTotalOf', { name: column.property.name })" @change="setTotal(column.property.id, ($event.target as HTMLSelectElement).value)">
                <option value="">{{ t('baseNoTotal') }}</option>
                <option v-for="name in aggregatesFor(queryable(column.property).type)" :key="name" :value="name">{{ t(aggregateLabels[name]) }}</option>
              </select>
            </label>
          </td>
          <td></td>
        </tr>
      </tfoot>
    </table>
  </div>
  <p v-if="state.answer.value?.moreGroups" class="mt-2 text-sm text-[var(--c-text-muted)]">{{ t('baseMoreGroups', { count: state.answer.value.moreGroups }) }}</p>

  <AnchoredPanel v-if="menu" :key="menu.property.id" :anchor="menu.anchor" :label="menu.property.name" panel-class="w-64" @close="menu = null">
    <p class="px-3 py-1 text-[var(--c-text-muted)]">{{ menu.index === 0 ? t('baseTitleExplain') : typeLabel(menu.property.type) }}</p>
    <button v-if="menu.index > 0 && canLimit(menu.property) && (menu.property.limited || (canEditSchema && state.base.value?.canLimit))" class="menu-item" type="button" @click="emit('access', menu.property); menu = null">{{ t('baseWhoSeesMenu') }}</button>
    <button v-if="canEditSchema && menu.index > 0" class="menu-item" type="button" @click="emit('editProperty', menu.property); menu = null">{{ t('baseEditProperty') }}</button>
    <template v-if="menu.property.type !== 'button'">
      <button class="menu-item" type="button" @click="sortBy(menu.property.id, 'asc')">{{ t('baseSortAscending') }}</button>
      <button class="menu-item" type="button" @click="sortBy(menu.property.id, 'desc')">{{ t('baseSortDescending') }}</button>
    </template>
    <template v-if="menu.index > 0">
      <button class="menu-item" type="button" :disabled="menu.index === 1" @click="moveColumn(menu.property.id, -1)">{{ t('baseMoveLeft') }}</button>
      <button class="menu-item" type="button" :disabled="menu.index === columns.length" @click="moveColumn(menu.property.id, 1)">{{ t('baseMoveRight') }}</button>
    </template>
    <label class="flex items-center justify-between gap-2 px-3 py-2">
      <span>{{ t('baseWidth') }}</span>
      <input class="input w-24" type="number" min="60" max="1000" step="20" :value="widthOf(allColumns[menu.index]?.width, menu.index === 0)" @change="setWidth(menu.property.id, Number(($event.target as HTMLInputElement).value))" />
    </label>
    <button v-if="menu.index > 0" class="menu-item" type="button" @click="hideColumn(menu.property.id)">{{ t('baseHideProperty') }}</button>
    <button v-if="canEditSchema && menu.index > 0" class="menu-item text-red-700 dark:text-red-400" type="button" @click="emit('removeProperty', menu.property); menu = null">{{ t('baseDeleteProperty') }}</button>
  </AnchoredPanel>
</template>
