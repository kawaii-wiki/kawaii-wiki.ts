<script setup lang="ts">
/** What tells rows apart where only little fits: whether one is overdue, its state, and who has it. */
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
  late?: boolean
}>()
const { t } = useI18n()

const state = computed(() => props.status ? itemsIn(props.status, valueIn(props.row, props.status), props.references)[0] : undefined)
const people = computed(() => (props.person ? itemsIn(props.person, valueIn(props.row, props.person), props.references) : [])
  .map(({ text }) => text).join(t('listSeparator')))
</script>

<template>
  <span v-if="late || state || person" class="flex min-w-0 flex-wrap items-baseline gap-x-1 text-sm">
    <span v-if="late" class="font-semibold text-red-700 dark:text-red-400" data-late>{{ t('baseLate') }}</span>
    <span v-if="state" class="base-option" :data-color="state.color" :title="`${status!.name}: ${state.text}`"><span class="sr-only">{{ status!.name }}: </span>{{ state.text }}</span>
    <span v-if="people" class="min-w-0 max-w-full truncate text-[var(--c-text-muted)]" :title="`${person!.name}: ${people}`"><span class="sr-only">{{ person!.name }}: </span>{{ people }}</span>
    <span v-else-if="person" class="text-[var(--c-text-muted)]">{{ t('baseNoPerson', { name: person.name }) }}</span>
  </span>
</template>
