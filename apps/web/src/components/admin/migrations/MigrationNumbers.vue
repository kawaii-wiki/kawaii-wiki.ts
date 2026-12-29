<script setup lang="ts">
import { computed } from 'vue'
import type { MigrationJobDetails } from '@/lib/api'
import { useI18n } from '@/lib/i18n'
import { migrationResultLabel } from '@/lib/migrations'

const props = defineProps<{ summary: NonNullable<MigrationJobDetails['summary']>; label: string }>()
const { t } = useI18n()

const results = ['created', 'updated', 'unchanged', 'conflicts', 'leftOut', 'failed', 'open', 'withdrawn', 'kept'] as const

const rows = computed(() => {
  const { pages, assets } = props.summary
  return [
    { key: 'total', label: t('migrationCountTotal'), pages: pages.total, files: assets.total },
    ...results.filter((key) => pages[key] + assets[key] > 0)
      .map((key) => ({ key, label: migrationResultLabel(key), pages: pages[key], files: assets[key] })),
    ...(pages.lossy + assets.lossy > 0 ? [{ key: 'lossy', label: t('migrationLossy'), pages: pages.lossy, files: assets.lossy }] : []),
  ]
})
</script>

<template>
  <table class="compact-table max-w-lg text-sm" :aria-label="label">
    <thead class="border-b border-[var(--c-border)] text-[var(--c-text-muted)]">
      <tr>
        <td></td>
        <th class="py-1.5 pl-3 text-right font-medium" scope="col">{{ t('pages') }}</th>
        <th class="py-1.5 pl-3 text-right font-medium" scope="col">{{ t('migrationFiles') }}</th>
      </tr>
    </thead>
    <tbody>
      <tr v-for="row in rows" :key="row.key" class="border-b border-[var(--c-border)] last:border-0">
        <th class="py-1.5 text-left font-normal" scope="row">{{ row.label }}</th>
        <td class="py-1.5 pl-3 text-right tabular-nums">{{ row.pages }}</td>
        <td class="py-1.5 pl-3 text-right tabular-nums">{{ row.files }}</td>
      </tr>
    </tbody>
  </table>
  <p v-if="summary.unsupported" class="mt-2 text-sm">{{ t('migrationUnsupportedCount', { count: summary.unsupported }) }}</p>
</template>
