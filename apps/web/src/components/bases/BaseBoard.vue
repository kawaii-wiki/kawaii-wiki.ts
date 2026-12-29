<script setup lang="ts">
/** The rows as cards in columns. Cards can be dragged; the menu of a card does the same without a mouse. */
import { computed, ref } from 'vue'
import type { BaseProperty, Json } from '@kawaii-wiki/core'
import type { BaseRowGroup, BaseRowView } from '@/lib/api'
import type { BaseState } from '@/composables/useBase'
import { groupText, orderedColumns, valueAfterMove, valueForGroup, valueIn, valueLabel } from '@/lib/bases'
import { useI18n } from '@/lib/i18n'
import AppIcon from '@/components/AppIcon.vue'
import BaseValue from './BaseValue.vue'

const props = defineProps<{ state: BaseState }>()
const emit = defineEmits<{ open: [row: BaseRowView]; rowMenu: [row: BaseRowView, anchor: HTMLElement] }>()
const { t } = useI18n()

const properties = computed(() => props.state.base.value?.properties ?? [])
const property = computed<BaseProperty | undefined>(() => properties.value.find(({ id }) => id === props.state.config.value.groupBy?.[0]))
const groups = computed<readonly BaseRowGroup[]>(() => props.state.answer.value?.groups ?? [])
const shown = computed(() => orderedColumns(properties.value, props.state.config.value).filter(({ property: item, hidden }) => !hidden && item.id !== property.value?.id).map(({ property: item }) => item))
const canEdit = computed(() => props.state.canEditView.value)
const labelOf = (key: string | null): string => property.value ? groupText(property.value, key, props.state.references.value) : ''
const colorOf = (key: string | null): string | undefined => property.value?.config.options?.find(({ id }) => id === key)?.color
const filled = (row: BaseRowView): BaseProperty[] => shown.value.filter((item) => valueLabel(item, valueIn(row, item), props.state.references.value) !== '')

const dragged = ref<{ row: BaseRowView; from: string | null } | null>(null)
const over = ref<string | null | undefined>(undefined)
const drop = async (to: string | null, before?: BaseRowView): Promise<void> => {
  const moved = dragged.value
  dragged.value = null
  over.value = undefined
  if (!moved || !property.value || (moved.from === to && moved.row.id === before?.id)) return
  // The place is taken from the column as it was when the card was dropped. On a person board the
  // dragged card can be in this column already, so it does not count.
  const column = groups.value.find(({ key }) => key === to)?.rows.filter(({ id }) => id !== moved.row.id) ?? []
  const at = column.findIndex(({ id }) => id === before?.id)
  if (moved.from !== to) {
    const { id } = property.value
    const seen = moved.row.values[id] ?? null
    const value = valueAfterMove(property.value, seen, moved.from, to)
    if (value === undefined || !await props.state.setValues(moved.row.id, { [id]: value }, undefined, { expected: { [id]: seen } })) return
  }
  if (at < 0 || props.state.config.value.sorts?.length) return
  // The server puts the row behind the one named. Behind the card above is in front of the card it
  // was dropped on; above the first card of a column, only the first place of all surely is.
  await props.state.moveRow(moved.row.id, column[at - 1]?.id ?? null)
}

const newTitle = ref<Record<string, string>>({})
const adding = ref(false)
const add = async (key: string | null): Promise<void> => {
  const title = (newTitle.value[String(key)] ?? '').trim()
  if (!title || adding.value || !property.value) return
  adding.value = true
  const value = valueForGroup(property.value, key)
  const values: Record<string, Json> = value === undefined ? {} : { [property.value.id]: value }
  if (await props.state.addRow(title, values)) newTitle.value = { ...newTitle.value, [String(key)]: '' }
  adding.value = false
}
</script>

<template>
  <p v-if="!property" class="rounded-md border border-[var(--c-border)] p-4 text-[var(--c-text-muted)]">{{ t('baseBoardNeedsGroup') }}</p>
  <div v-else class="flex items-start gap-3 overflow-x-auto pb-2" role="group" :aria-label="state.view.value?.name" :aria-busy="state.loading.value" tabindex="0">
    <section
      v-for="group in groups" :key="String(group.key)" :aria-label="labelOf(group.key)"
      class="flex w-72 max-w-[85vw] shrink-0 flex-col gap-2 rounded-md border bg-[var(--c-surface-muted)] p-2"
      :class="dragged && over === group.key ? 'border-[var(--c-accent-text)]' : 'border-transparent'"
      @dragover="dragged && ($event.preventDefault(), over = group.key)" @drop.prevent="drop(group.key)"
    >
      <h3 class="flex items-center gap-2 px-1 text-sm font-medium">
        <span v-if="colorOf(group.key)" class="base-option" :data-color="colorOf(group.key)">{{ labelOf(group.key) }}</span>
        <span v-else class="min-w-0 truncate">{{ labelOf(group.key) }}</span>
        <span class="font-normal text-[var(--c-text-muted)]">{{ t('baseRowCount', { count: group.total }) }}</span>
      </h3>
      <ul class="grid gap-2">
        <li
          v-for="row in group.rows" :key="row.id" :draggable="row.canEdit && canEdit"
          class="rounded-md border border-[var(--c-border)] bg-[var(--c-surface)] p-2" :class="row.canEdit && canEdit ? 'cursor-grab' : ''"
          @dragstart="dragged = { row, from: group.key }; $event.dataTransfer?.setData('text/plain', row.title)" @dragend="dragged = null; over = undefined"
          @drop.stop.prevent="drop(group.key, row)"
        >
          <div class="flex items-start gap-1">
            <a
              class="min-w-0 flex-1 break-words rounded-sm font-medium hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--c-accent-text)]"
              :href="`/${row.path}`" draggable="false" @click.exact.prevent="emit('open', row)"
            ><span v-if="row.icon" aria-hidden="true">{{ row.icon }} </span>{{ row.title }}</a>
            <button class="btn-ghost shrink-0 px-1.5 py-1" type="button" aria-haspopup="dialog" :aria-label="t('moreActionsFor', { name: row.title })" @click="emit('rowMenu', row, $event.currentTarget as HTMLElement)"><AppIcon name="more" :size="16" /></button>
          </div>
          <dl v-if="filled(row).length" class="mt-1 grid gap-1 text-sm">
            <div v-for="item in filled(row)" :key="item.id" class="flex min-w-0 gap-2">
              <dt class="max-w-[40%] shrink-0 truncate text-[var(--c-text-muted)]">{{ item.name }}</dt>
              <dd class="min-w-0"><BaseValue :property="item" :value="valueIn(row, item)" :references="state.references.value" links wrap /></dd>
            </div>
          </dl>
        </li>
      </ul>
      <button v-if="group.cursor" class="btn-ghost justify-self-start" type="button" @click="state.loadMore([group.key])">{{ t('baseLoadMore') }}</button>
      <form v-if="canEdit && valueForGroup(property, group.key) !== undefined" class="flex gap-1" @submit.prevent="add(group.key)">
        <input v-model="newTitle[String(group.key)]" class="input min-w-0 flex-1 py-1.5 text-sm" :placeholder="t('baseNewRow')" :aria-label="t('baseNewRowIn', { group: labelOf(group.key) })" maxlength="200" />
        <button v-if="newTitle[String(group.key)]?.trim()" class="btn-ghost" type="submit" :disabled="adding">{{ t('baseAddRow') }}</button>
      </form>
    </section>
    <p v-if="!groups.length && !state.loading.value" class="p-2 text-[var(--c-text-muted)]">{{ t('baseNoRows') }}</p>
  </div>
  <p v-if="state.answer.value?.moreGroups" class="mt-2 text-sm text-[var(--c-text-muted)]">{{ t('baseMoreGroups', { count: state.answer.value.moreGroups }) }}</p>
</template>
