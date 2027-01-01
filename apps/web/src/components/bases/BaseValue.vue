<script setup lang="ts">
/** A value, only to look at. */
import { computed } from 'vue'
import type { BaseProperty, FormulaErrorCode, Json } from '@kawaii-wiki/core'
import type { BaseReferences } from '@/lib/api'
import { formulaErrorLabels, itemsIn, valueLabel } from '@/lib/bases'
import { useI18n } from '@/lib/i18n'

const props = defineProps<{
  property: BaseProperty
  value: Json
  references: BaseReferences
  /** Addresses, pages and files can be opened. Off inside of a button. */
  links?: boolean
  wrap?: boolean
  /** Why a formula or a rollup has no value here. */
  error?: FormulaErrorCode
}>()
const { t } = useI18n()

const items = computed(() => itemsIn(props.property, props.value, props.references))
const text = computed(() => items.value.length ? '' : valueLabel(props.property, props.value, props.references))
const href = computed(() => {
  if (!props.links || typeof props.value !== 'string') return null
  return props.property.type === 'url' ? props.value : props.property.type === 'email' ? `mailto:${props.value}` : props.property.type === 'phone' ? `tel:${props.value}` : null
})
</script>

<template>
  <span v-if="error" class="block min-w-0 text-red-700 dark:text-red-400" :class="wrap ? 'break-words' : 'truncate'" :title="t(formulaErrorLabels[error])">{{ t(formulaErrorLabels[error]) }}</span>
  <span v-else-if="items.length" class="flex min-w-0 gap-1" :class="wrap ? 'flex-wrap' : 'overflow-hidden'">
    <template v-for="item in items" :key="item.id">
      <span v-if="item.color" class="base-option" :data-color="item.color">{{ item.text }}</span>
      <a v-else-if="links && item.href" class="quiet-link truncate" :href="item.href">{{ item.text }}</a>
      <span v-else class="truncate rounded bg-[var(--c-surface-muted)] px-1.5" :class="item.missing ? 'italic text-[var(--c-text-muted)]' : ''">{{ item.text }}</span>
      <!-- A space that the flex row does not show: read without it, two values run into one word. -->
      {{ ' ' }}
    </template>
  </span>
  <a v-else-if="href" class="quiet-link block truncate" :href="href" rel="noopener noreferrer" :target="property.type === 'url' ? '_blank' : undefined">{{ text }}</a>
  <span v-else class="block min-w-0" :class="[wrap ? 'whitespace-pre-line break-words' : 'truncate', typeof value === 'number' ? 'tabular-nums' : '']">{{ text }}</span>
</template>
