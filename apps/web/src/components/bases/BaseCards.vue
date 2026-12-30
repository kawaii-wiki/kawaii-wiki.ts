<script setup lang="ts">
/** The rows one below the other, or as cards with a picture. */
import { computed, ref } from 'vue'
import type { BaseProperty, Json } from '@kawaii-wiki/core'
import type { BaseRowGroup, BaseRowView } from '@/lib/api'
import type { BaseState } from '@/composables/useBase'
import { groupText, orderedColumns, valueForGroup, valueIn, valueLabel } from '@/lib/bases'
import { nestRows, storingRole } from '@/lib/baseLayouts'
import { useI18n } from '@/lib/i18n'
import AppIcon from '@/components/AppIcon.vue'
import BaseButton from './BaseButton.vue'
import BaseValue from './BaseValue.vue'

const props = defineProps<{ state: BaseState; layout: 'list' | 'gallery' }>()
const emit = defineEmits<{ open: [row: BaseRowView]; rowMenu: [row: BaseRowView, anchor: HTMLElement] }>()
const { t } = useI18n()

const properties = computed(() => props.state.base.value?.properties ?? [])
const config = computed(() => props.state.config.value)
const canEdit = computed(() => props.state.canEditView.value)
const cover = computed(() => props.layout === 'gallery' ? properties.value.find(({ id, type }) => id === config.value.cover && type === 'file')?.id : undefined)
const shown = computed(() => orderedColumns(properties.value, config.value).filter(({ property, hidden }) => !hidden && property.id !== cover.value).map(({ property }) => property))
const parent = computed(() => props.layout === 'list' ? storingRole(properties.value, 'subitems')?.id : undefined)

interface Section { readonly key: string; readonly path: readonly (string | null)[]; readonly label: string; readonly group: BaseRowGroup | null; readonly rows: readonly BaseRowView[] }
const sections = computed<Section[]>(() => {
  const answer = props.state.answer.value
  if (!answer) return []
  if (!answer.groups) return [{ key: '', path: [], label: '', group: null, rows: answer.rows }]
  const flatten = (groups: readonly BaseRowGroup[], path: readonly (string | null)[], labels: readonly string[]): Section[] => groups.flatMap((group) => {
    const here = [...path, group.key]
    const property = properties.value.find(({ id }) => id === config.value.groupBy?.[path.length])
    const names = [...labels, property ? groupText(property, group.key, props.state.references.value, props.state.config.value.groupDates) : '']
    return group.groups
      ? flatten(group.groups, here, names)
      : [{ key: JSON.stringify(here), path: here, label: names.join(' / '), group, rows: group.rows }]
  })
  return flatten(answer.groups, [], [])
})

/** The first picture of a row's cover property. */
const pictureOf = (row: BaseRowView): string | undefined => {
  if (!cover.value) return undefined
  const ids = (row.values[cover.value] ?? []) as readonly string[]
  return ids.map((id) => props.state.references.value.files[id]).find((file) => file?.mime.startsWith('image/'))?.url
}
const filled = (row: BaseRowView): BaseProperty[] => shown.value.filter((property) =>
  property.type === 'button' || row.errors?.[property.id] || valueLabel(property, valueIn(row, property), props.state.references.value) !== '')
const filtered = computed(() => Boolean(config.value.filter || props.state.search.value.trim()))

const newTitle = ref<Record<string, string>>({})
const adding = ref(false)
const add = async (section: Section): Promise<void> => {
  const title = (newTitle.value[section.key] ?? '').trim()
  if (!title || adding.value) return
  adding.value = true
  const values: Record<string, Json> = {}
  section.path.forEach((key, depth) => {
    const property = properties.value.find(({ id }) => id === config.value.groupBy?.[depth])
    const value = property ? valueForGroup(property, key) : undefined
    if (property && value !== undefined) values[property.id] = value
  })
  if (await props.state.addRow(title, values)) newTitle.value = { ...newTitle.value, [section.key]: '' }
  adding.value = false
}
</script>

<template>
  <div class="grid grid-cols-1 gap-3" :aria-busy="state.loading.value">
    <section v-for="section in sections" :key="section.key" class="grid grid-cols-1 gap-2" :aria-label="section.label || state.view.value?.name">
      <h3 v-if="section.group" class="flex flex-wrap items-baseline gap-2 text-sm font-medium">
        {{ section.label }}<span class="font-normal text-[var(--c-text-muted)]">{{ t('baseRowCount', { count: section.group.total }) }}</span>
      </h3>
      <ul v-if="section.rows.length" :class="layout === 'gallery' ? 'grid grid-cols-[repeat(auto-fill,minmax(min(100%,13rem),1fr))] gap-3' : 'grid grid-cols-1 divide-y divide-[var(--c-border)] rounded-md border border-[var(--c-border)]'">
        <li
          v-for="{ row, depth } in nestRows(section.rows, parent)" :key="row.id" class="min-w-0"
          :class="layout === 'gallery' ? 'grid content-start gap-2 rounded-md border border-[var(--c-border)] p-2' : 'px-3 py-2'"
          :style="depth ? { paddingLeft: `${0.75 + Math.min(depth, 8) * 1.25}rem` } : undefined"
        >
          <img v-if="pictureOf(row)" :src="pictureOf(row)" alt="" loading="lazy" class="aspect-video w-full rounded object-cover" />
          <div class="flex min-w-0 items-start gap-1">
            <a
              class="min-w-0 flex-1 break-words rounded-sm font-medium hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--c-accent-text)]"
              :href="`/${row.path}`" @click.exact.prevent="emit('open', row)"
            ><span v-if="depth" class="sr-only">{{ t('baseSubItemLevel', { level: depth }) }}</span><span v-if="row.icon" aria-hidden="true">{{ row.icon }} </span>{{ row.title }}</a>
            <button class="btn-ghost shrink-0 px-1.5 py-1" type="button" aria-haspopup="dialog" :aria-label="t('moreActionsFor', { name: row.title })" @click="emit('rowMenu', row, $event.currentTarget as HTMLElement)"><AppIcon name="more" :size="16" /></button>
          </div>
          <dl v-if="filled(row).length" :class="layout === 'gallery' ? 'grid gap-1' : 'mt-1 flex flex-wrap gap-x-4 gap-y-1'">
            <div v-for="property in filled(row)" :key="property.id" class="flex min-w-0 max-w-full items-center gap-2">
              <dt :class="property.type === 'button' ? 'sr-only' : layout === 'gallery' ? 'max-w-[40%] shrink-0 truncate text-[var(--c-text-muted)]' : 'shrink-0 text-[var(--c-text-muted)]'">{{ property.name }}</dt>
              <dd class="min-w-0">
                <BaseButton v-if="property.type === 'button'" :property="property" :row-title="row.title" :editable="row.canEdit" :press="() => state.pressButton(row.id, property)" />
                <BaseValue v-else :property="property" :value="valueIn(row, property)" :references="state.references.value" :error="row.errors?.[property.id]" links wrap />
              </dd>
            </div>
          </dl>
        </li>
      </ul>
      <p v-else-if="!state.loading.value" class="text-[var(--c-text-muted)]">{{ filtered ? t('baseNoMatches') : t('baseNoRows') }}</p>
      <button v-if="section.group ? section.group.cursor : state.answer.value?.cursor" class="btn-ghost justify-self-start" type="button" @click="state.loadMore(section.group ? section.path : undefined)">{{ t('baseLoadMore') }}</button>
      <form v-if="canEdit" class="flex max-w-80 gap-1" @submit.prevent="add(section)">
        <input v-model="newTitle[section.key]" class="input min-w-0 flex-1 py-1.5 text-sm" :placeholder="t('baseNewRow')" :aria-label="section.group ? t('baseNewRowIn', { group: section.label }) : t('baseNewRow')" maxlength="200" />
        <button v-if="newTitle[section.key]?.trim()" class="btn-ghost" type="submit" :disabled="adding">{{ t('baseAddRow') }}</button>
      </form>
    </section>
    <p v-if="!sections.length && !state.loading.value" class="text-[var(--c-text-muted)]">{{ t('baseNoRows') }}</p>
    <p v-if="state.answer.value?.moreGroups" class="text-[var(--c-text-muted)]">{{ t('baseMoreGroups', { count: state.answer.value.moreGroups }) }}</p>
  </div>
</template>
