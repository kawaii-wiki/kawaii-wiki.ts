<script setup lang="ts">
import { computed } from 'vue'
import type { MigrationJobDetails } from '@/lib/api'
import { useI18n } from '@/lib/i18n'
import { migrationResultLabel } from '@/lib/migrations'

const props = defineProps<{ summary: NonNullable<MigrationJobDetails['summary']>; label: string }>()
const { t } = useI18n()

const results = ['created', 'updated', 'unchanged', 'conflicts', 'leftOut', 'failed', 'open', 'withdrawn', 'kept'] as const

/** Only a source with databases has a column for them. */
const columns = computed(() => [
  { key: 'pages', label: t('pages'), totals: props.summary.pages },
  { key: 'files', label: t('migrationFiles'), totals: props.summary.assets },
  ...(props.summary.bases?.total ? [{ key: 'databases', label: t('migrationDatabases'), totals: props.summary.bases }] : []),
])

const rows = computed(() => {
  const counts = (key: typeof results[number] | 'total' | 'lossy') => columns.value.map(({ totals }) => totals[key])
  const isSeen = (key: typeof results[number] | 'lossy') => counts(key).some((count) => count > 0)
  return [
    { key: 'total', label: t('migrationCountTotal'), counts: counts('total') },
    ...results.filter(isSeen).map((key) => ({ key, label: migrationResultLabel(key), counts: counts(key) })),
    ...(isSeen('lossy') ? [{ key: 'lossy', label: t('migrationLossy'), counts: counts('lossy') }] : []),
  ]
})
</script>

<template>
  <!-- The names of the columns stay whole; very large text scrolls the table instead. -->
  <div class="max-w-lg overflow-x-auto">
    <table class="compact-table text-sm" :aria-label="label">
      <thead class="border-b border-[var(--c-border)] text-[var(--c-text-muted)]">
        <tr>
          <td></td>
          <th v-for="column in columns" :key="column.key" class="py-1.5 pl-3 text-right font-medium [overflow-wrap:normal]" scope="col">{{ column.label }}</th>
        </tr>
      </thead>
      <tbody>
        <tr v-for="row in rows" :key="row.key" class="border-b border-[var(--c-border)] last:border-0">
          <th class="py-1.5 text-left font-normal" scope="row">{{ row.label }}</th>
          <td v-for="(count, index) in row.counts" :key="index" class="py-1.5 pl-3 text-right tabular-nums">{{ count }}</td>
        </tr>
      </tbody>
    </table>
  </div>
  <p v-if="summary.unsupported" class="mt-2 text-sm">{{ t('migrationUnsupportedCount', { count: summary.unsupported }) }}</p>
</template>
