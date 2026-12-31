<script setup lang="ts">
/** The properties of one row, one below the other: beside a table, and on the page of the row. */
import type { BaseProperty, Json } from '@kawaii-wiki/core'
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
}>()
const { t } = useI18n()
/** Keeps the saver of the row that is edited, also for a change that waits while another row is shown. */
const saverFor = (property: BaseProperty): SaveValue => {
  const save = props.save
  return (value, expected, references) => save(property, value, expected, references)
}
</script>

<template>
  <dl class="grid text-sm">
    <div v-for="property in properties" :key="property.id" class="grid items-start gap-x-2 sm:grid-cols-[minmax(0,10rem)_minmax(0,1fr)]">
      <dt class="min-w-0 break-words px-2 py-1.5 text-[var(--c-text-muted)]">
        {{ property.name }}
        <!-- Said where one writes: whether others will read it is what they want to know then. -->
        <span v-if="property.config.access" class="inline-block align-[-2px]" :title="t('baseColumnLimited')">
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
</template>
