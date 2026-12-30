<script setup lang="ts">
import type { MigrationCapability } from '@/lib/api'
import { useI18n } from '@/lib/i18n'
import { migrationFeatureLabel, migrationSupportLabel } from '@/lib/migrations'

defineProps<{ capabilities: readonly MigrationCapability[] }>()
const { t } = useI18n()
</script>

<template>
  <table class="compact-table text-sm">
    <caption class="pb-2 text-left font-medium">{{ t('migrationCapabilities') }}</caption>
    <thead class="border-b border-[var(--c-border)] text-left text-[var(--c-text-muted)]">
      <tr>
        <th class="py-1.5 pr-3 font-medium" scope="col">{{ t('migrationFeature') }}</th>
        <th class="whitespace-nowrap py-1.5 font-medium" scope="col">{{ t('migrationSupport') }}</th>
      </tr>
    </thead>
    <tbody>
      <tr v-for="{ feature, support } in capabilities" :key="feature" class="border-b border-[var(--c-border)] last:border-0">
        <td class="py-1.5 pr-3">{{ migrationFeatureLabel(feature) }}</td>
        <td class="whitespace-nowrap py-1.5">{{ migrationSupportLabel(support) }}</td>
      </tr>
    </tbody>
  </table>
</template>
