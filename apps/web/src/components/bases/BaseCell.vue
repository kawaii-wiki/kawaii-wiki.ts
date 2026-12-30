<script setup lang="ts">
/** A value that can be edited in place: in a table, on a card, and in the properties of a page. */
import { computed, ref } from 'vue'
import { type BaseProperty, type FormulaErrorCode, type Json, isEditableType } from '@kawaii-wiki/core'
import type { BaseReferences } from '@/lib/api'
import { type SaveValue, valueLabel } from '@/lib/bases'
import AnchoredPanel from '@/components/AnchoredPanel.vue'
import BaseButton from './BaseButton.vue'
import BaseValue from './BaseValue.vue'
import BaseValueInput from './BaseValueInput.vue'
import { useI18n } from '@/lib/i18n'

const props = defineProps<{
  baseId: string
  property: BaseProperty
  value: Json
  references: BaseReferences
  /** The title of the row, so that a screen reader says which cell this is. */
  rowTitle: string
  rowPath: string
  editable: boolean
  wrap?: boolean
  tabindex?: number
  save: SaveValue
  /** Why a formula or a rollup has no value here. */
  error?: FormulaErrorCode
  /** What the button of a button property does. */
  press?: () => Promise<void>
}>()
const { t } = useI18n()

const button = ref<HTMLElement | null>(null)
const input = ref<InstanceType<typeof BaseValueInput> | null>(null)
const editing = ref(false)
// A relation is chosen like a value, though it is not kept in the cell.
const canEdit = computed(() => props.editable && (isEditableType(props.property.type) || props.property.type === 'relation'))
const label = computed(() => {
  const value = valueLabel(props.property, props.value, props.references)
  return t('baseEditCell', { property: props.property.name, row: props.rowTitle, value: value || t('baseEmptyValue') })
})

/** A press outside saves as well; only what cannot be saved keeps the panel open. */
const leave = async (reason: 'escape' | 'outside' | 'done'): Promise<void> => {
  const editor = input.value
  if (reason !== 'escape' && editor && !await editor.commit()) return
  // While the answer was on its way, the panel may have been closed and opened again.
  if (input.value === editor) editing.value = false
}
const finish = (): void => {
  // The focus goes back to the cell, unless the person has moved on while the value was saved.
  const focused = document.activeElement
  const here = !focused || focused === document.body || Boolean((input.value?.$el as Element | undefined)?.contains(focused))
  editing.value = false
  if (here) button.value?.focus()
}
</script>

<template>
  <div v-if="property.type === 'button'" class="flex min-h-8 min-w-0 items-center px-2 py-0.5">
    <BaseButton v-if="press" :property="property" :row-title="rowTitle" :editable="editable" :press="press" :tabindex="tabindex" />
  </div>
  <label v-else-if="property.type === 'checkbox'" class="flex min-h-8 items-center px-2">
    <input
      type="checkbox" data-cell :checked="value === true" :disabled="!canEdit" :tabindex="tabindex"
      :aria-label="`${property.name}: ${rowTitle}`" @change="save(($event.target as HTMLInputElement).checked || null, value)"
    />
  </label>
  <button
    v-else-if="canEdit" ref="button" type="button" data-cell :tabindex="tabindex" :aria-label="label" aria-haspopup="dialog" :aria-expanded="editing"
    class="block min-h-8 w-full min-w-0 rounded-sm px-2 py-1.5 text-left hover:bg-[var(--c-surface-muted)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[var(--c-accent-text)]"
    @click="editing ? leave('done') : editing = true"
  >
    <BaseValue :property="property" :value="value" :references="references" :wrap="wrap" />
  </button>
  <div v-else class="min-h-8 min-w-0 px-2 py-1.5">
    <BaseValue :property="property" :value="value" :references="references" :wrap="wrap" :error="error" links />
  </div>
  <AnchoredPanel v-if="editing" :anchor="button" :label="property.name" @close="leave">
    <BaseValueInput ref="input" :base-id="baseId" :property="property" :value="value" :references="references" :path="rowPath" :save="save" @close="finish" />
  </AnchoredPanel>
</template>
