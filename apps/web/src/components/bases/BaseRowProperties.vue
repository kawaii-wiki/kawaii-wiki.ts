<script setup lang="ts">
/**
 * The properties of one row, one below the other: beside a table, and on the page of the row. Both show
 * them as the Base arranges them, which whoever may change the Base does right here.
 */
import { computed, nextTick, ref, shallowRef } from 'vue'
import { type BaseProperty, type Json, type RowLayoutEntry, orderRowProperties } from '@kawaii-wiki/core'
import type { BaseReferences, BaseRowView } from '@/lib/api'
import { type SaveValue, valueIn } from '@/lib/bases'
import AppIcon from '@/components/AppIcon.vue'
import { useI18n } from '@/lib/i18n'
import BaseCell from './BaseCell.vue'

const props = defineProps<{
  baseId: string
  properties: readonly BaseProperty[]
  row: BaseRowView
  references: BaseReferences
  save: (property: BaseProperty, value: Json, expected: Json, references?: BaseReferences) => Promise<string | null>
  press: (property: BaseProperty) => Promise<void>
  layout?: readonly RowLayoutEntry[]
  /** Saves another arrangement over the one it was made from, and answers why it could not. Only for who may. */
  arrange?: (layout: RowLayoutEntry[], expected: readonly RowLayoutEntry[]) => Promise<string | null>
}>()
const { t } = useI18n()
/** Keeps the saver of the row that is edited, also for a change that waits while another row is shown. */
const saverFor = (property: BaseProperty): SaveValue => {
  const save = props.save
  return (value, expected, references) => save(property, value, expected, references)
}

const ordered = computed(() => orderRowProperties(props.properties, props.layout ?? []))
const tucked = computed(() => ordered.value.filter(({ hidden }) => hidden))
const all = ref(false)
const listed = computed(() => [...ordered.value.filter(({ hidden }) => !hidden), ...all.value ? tucked.value : []])

// ── Arranging ────────────────────────────────────────────────────────────────
const root = ref<HTMLElement | null>(null)
/** The arrangement being made, and the one that it is made from. */
const draft = ref<{ property: string; hidden: boolean }[] | null>(null)
const from = shallowRef<readonly RowLayoutEntry[]>([])
const refusal = ref<string | null>(null)
const saving = ref(false)
const names = computed(() => new Map(props.properties.map(({ id, name }) => [id, name])))
/** Without those that were deleted while they were being arranged. */
const entries = computed(() => (draft.value ?? []).filter(({ property }) => names.value.has(property)))

const focus = async (selector: string): Promise<void> => {
  await nextTick()
  root.value?.querySelector<HTMLElement>(selector)?.focus()
}
const current = (): { property: string; hidden: boolean }[] => ordered.value.map(({ property, hidden }) => ({ property: property.id, hidden }))
const reset = (): void => {
  from.value = current()
  draft.value = from.value.map((entry) => ({ ...entry }))
}
const begin = (): void => {
  refusal.value = null
  reset()
  void focus('[data-arrange] input')
}
const leave = (): void => {
  draft.value = null
  void focus('[data-arrange-open]')
}
const move = async (property: string, by: -1 | 1): Promise<void> => {
  const list = [...entries.value]
  const at = list.findIndex((entry) => entry.property === property)
  const [taken] = list.splice(at, 1)
  list.splice(at + by, 0, taken!)
  draft.value = list
  // At either end that button is off: the other one takes over.
  const stuck = at + by === 0 ? -1 : at + by === list.length - 1 ? 1 : 0
  await focus(`[data-move="${CSS.escape(property)}"][data-by="${stuck === by ? -by : by}"]`)
}
const keep = async (): Promise<void> => {
  if (!props.arrange || saving.value) return
  saving.value = true
  refusal.value = await props.arrange(entries.value, from.value)
  saving.value = false
  if (refusal.value === null) return leave()
  // Where somebody else arranged them meanwhile, that is arranged anew: saving again must not write over
  // it unseen. A save that failed for another reason keeps what was chosen, to be sent once more.
  await nextTick()
  if (draft.value && JSON.stringify(current()) !== JSON.stringify(from.value)) reset()
}
</script>

<template>
  <div ref="root" class="grid gap-1 text-sm">
    <form v-if="draft" class="grid gap-2" data-arrange :aria-label="t('baseArrangeProperties')" @submit.prevent="keep" @keydown.esc.stop.prevent="leave">
      <p class="px-2 text-[var(--c-text-muted)]">{{ t('baseArrangeHint') }}</p>
      <ol class="grid gap-1">
        <li v-for="(entry, index) in entries" :key="entry.property" class="flex items-center gap-1">
          <label class="flex min-w-0 flex-1 items-center gap-2 px-2 py-1">
            <input type="checkbox" :checked="!entry.hidden" @change="entry.hidden = !($event.target as HTMLInputElement).checked" />
            <span class="min-w-0 break-words">{{ names.get(entry.property) }}</span>
          </label>
          <button class="btn-ghost" type="button" :disabled="index === 0" :data-move="entry.property" data-by="-1" :aria-label="t('baseMoveUp', { name: names.get(entry.property) ?? '' })" @click="move(entry.property, -1)">↑</button>
          <button class="btn-ghost" type="button" :disabled="index === entries.length - 1" :data-move="entry.property" data-by="1" :aria-label="t('baseMoveDown', { name: names.get(entry.property) ?? '' })" @click="move(entry.property, 1)">↓</button>
        </li>
      </ol>
      <p v-if="refusal" class="px-2 text-red-700 dark:text-red-400" role="alert">{{ refusal }}</p>
      <div class="flex flex-wrap justify-end gap-2">
        <button class="btn-ghost" type="button" @click="leave">{{ t('cancel') }}</button>
        <button class="btn-primary" type="submit" :disabled="saving">{{ saving ? t('saving') : t('save') }}</button>
      </div>
    </form>
    <template v-else>
      <dl class="grid">
        <div v-for="{ property } in listed" :key="property.id" class="grid items-start gap-x-2 sm:grid-cols-[minmax(0,10rem)_minmax(0,1fr)]">
          <dt class="min-w-0 break-words px-2 py-1.5 text-[var(--c-text-muted)]">
            {{ property.name }}
            <!-- Said where one writes: whether others will read it is what they want to know then. -->
            <span v-if="property.limited" class="inline-block align-[-2px]" :title="t('baseColumnLimited')">
              <AppIcon name="lock" :size="13" />
              <span class="sr-only">{{ t('baseColumnLimited') }}</span>
            </span>
          </dt>
          <dd class="min-w-0">
            <BaseCell
              :base-id="baseId" :property="property" :value="valueIn(row, property)" :references="references" :row-title="row.title" :row-path="row.path" :editable="row.canEdit" wrap
              :save="saverFor(property)" :error="row.errors?.[property.id]" :press="() => press(property)"
            />
          </dd>
        </div>
      </dl>
      <div v-if="tucked.length || arrange" class="flex flex-wrap items-center justify-between gap-2">
        <button v-if="tucked.length" class="btn-ghost" type="button" :aria-expanded="all" @click="all = !all">{{ all ? t('baseShowFewer') : t('baseShowMore', { count: tucked.length }) }}</button>
        <button v-if="arrange" class="btn-ghost ml-auto text-[var(--c-text-muted)]" type="button" data-arrange-open @click="begin">{{ t('baseArrangeProperties') }}</button>
      </div>
    </template>
  </div>
</template>
