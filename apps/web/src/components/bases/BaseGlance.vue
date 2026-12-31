<script setup lang="ts">
/** What tells rows apart where only little fits: the state of one, and who has it. */
import { computed } from 'vue'
import type { BaseProperty } from '@kawaii-wiki/core'
import type { BaseReferences, BaseRowView } from '@/lib/api'
import { itemsIn, valueIn } from '@/lib/bases'
import { useI18n } from '@/lib/i18n'

const props = defineProps<{
  row: BaseRowView
  status?: BaseProperty
  person?: BaseProperty
  references: BaseReferences
}>()
const { t } = useI18n()

const state = computed(() => props.status ? itemsIn(props.status, valueIn(props.row, props.status), props.references)[0] : undefined)
const people = computed(() => (props.person ? itemsIn(props.person, valueIn(props.row, props.person), props.references) : [])
  .map(({ text }) => text).join(t('listSeparator')))
</script>

<template>
  <span v-if="state || people" class="flex min-w-0 flex-wrap items-baseline gap-x-1 text-sm">
    <span v-if="state" class="base-option" :data-color="state.color" :title="`${status!.name}: ${state.text}`"><span class="sr-only">{{ status!.name }}: </span>{{ state.text }}</span>
    <span v-if="people" class="min-w-0 max-w-full truncate text-[var(--c-text-muted)]" :title="`${person!.name}: ${people}`"><span class="sr-only">{{ person!.name }}: </span>{{ people }}</span>
  </span>
</template>
