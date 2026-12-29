<script setup lang="ts">
/** A value, only to look at. */
import { computed } from 'vue'
import type { BaseProperty, Json } from '@kawaii-wiki/core'
import type { BaseReferences } from '@/lib/api'
import { itemsIn, valueLabel } from '@/lib/bases'

const props = defineProps<{
  property: BaseProperty
  value: Json
  references: BaseReferences
  /** Addresses, pages and files can be opened. Off inside of a button. */
  links?: boolean
  wrap?: boolean
}>()

const items = computed(() => itemsIn(props.property, props.value, props.references))
const text = computed(() => items.value.length ? '' : valueLabel(props.property, props.value, props.references))
const href = computed(() => {
  if (!props.links || typeof props.value !== 'string') return null
  return props.property.type === 'url' ? props.value : props.property.type === 'email' ? `mailto:${props.value}` : props.property.type === 'phone' ? `tel:${props.value}` : null
})
</script>

<template>
  <span v-if="items.length" class="flex min-w-0 gap-1" :class="wrap ? 'flex-wrap' : 'overflow-hidden'">
    <template v-for="item in items" :key="item.id">
      <span v-if="item.color" class="base-option" :data-color="item.color">{{ item.text }}</span>
      <a v-else-if="links && item.href" class="link-quiet truncate" :href="item.href">{{ item.text }}</a>
      <span v-else class="truncate rounded bg-[var(--c-surface-muted)] px-1.5" :class="item.missing ? 'italic text-[var(--c-text-muted)]' : ''">{{ item.text }}</span>
    </template>
  </span>
  <a v-else-if="href" class="link-quiet block truncate" :href="href" rel="noopener noreferrer" :target="property.type === 'url' ? '_blank' : undefined">{{ text }}</a>
  <span v-else class="block min-w-0" :class="[wrap ? 'whitespace-pre-line break-words' : 'truncate', property.type === 'number' ? 'tabular-nums' : '']">{{ text }}</span>
</template>
