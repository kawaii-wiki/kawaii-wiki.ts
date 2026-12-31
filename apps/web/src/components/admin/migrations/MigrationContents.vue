<script setup lang="ts">
import { computed } from 'vue'
import type { MigrationChecks, MigrationJobDetails } from '@/lib/api'
import { useI18n } from '@/lib/i18n'
import { contentRows } from '@/lib/migrationOutcome'

const props = defineProps<{
  job: MigrationJobDetails
  /** Null while nobody has looked at what is in the wiki. */
  checks: MigrationChecks | null
  /** The source is read through a connection, so it shows what one account can see. */
  connected: boolean
}>()
const { t } = useI18n()

/** Nothing has been written yet, so the numbers say what will be. */
const isPlan = computed(() => props.job.phase === 'stage' || props.job.phase === 'preflight')
const rows = computed(() => contentRows(props.job.summary, props.checks, props.job.inventory))
const title = computed(() => t(isPlan.value ? 'migrationPlan' : 'migrationResult'))
</script>

<template>
  <section class="grid grid-cols-1 gap-2" aria-labelledby="migration-contents-heading">
    <h3 id="migration-contents-heading" class="font-semibold">{{ title }}</h3>
    <!-- Three short columns and one that wraps, so that nothing scrolls out of sight on a narrow screen. -->
    <table class="compact-table max-w-3xl text-sm" :aria-label="title">
      <thead class="border-b border-[var(--c-border)] text-left text-[var(--c-text-muted)]">
        <tr>
          <td></td>
          <th class="whitespace-nowrap py-1.5 pl-2 text-right align-bottom font-medium" scope="col">{{ t('migrationChecksExpected') }}</th>
          <th class="whitespace-nowrap py-1.5 pl-2 text-right align-bottom font-medium" scope="col">{{ t(isPlan ? 'migrationChecksPlanned' : 'migrationChecksPresent') }}</th>
          <th class="hidden py-1.5 pl-4 align-bottom font-medium sm:table-cell" scope="col">{{ t('migrationContentsDetail') }}</th>
        </tr>
      </thead>
      <tbody>
        <template v-for="row in rows" :key="row.of">
          <tr class="align-top sm:border-b sm:border-[var(--c-border)]" :class="row.detail ? '' : 'border-b border-[var(--c-border)]'">
            <th class="py-1.5 text-left font-normal sm:whitespace-nowrap" scope="row">{{ row.label }}</th>
            <td class="whitespace-nowrap py-1.5 pl-2 text-right tabular-nums">{{ row.source }}</td>
            <td class="whitespace-nowrap py-1.5 pl-2 text-right tabular-nums" :class="row.isShort ? 'font-semibold' : ''">{{ row.here }}</td>
            <td class="hidden py-1.5 pl-4 sm:table-cell" :class="row.isShort ? 'font-semibold' : ''">{{ row.detail }}</td>
          </tr>
          <!-- On a narrow screen the words go below their numbers. -->
          <tr v-if="row.detail" class="border-b border-[var(--c-border)] sm:hidden">
            <td class="pb-1.5 text-[var(--c-text-muted)]" colspan="3">{{ row.detail }}</td>
          </tr>
        </template>
      </tbody>
    </table>
    <p v-if="job.summary?.unsupported" class="text-sm">{{ t('migrationUnsupportedCount', { count: job.summary.unsupported }) }}</p>
    <!-- Files that somebody chose are all there is, so there is nothing to say about where their count comes from. -->
    <p v-if="checks && job.adapter !== 'documents'" class="max-w-3xl text-sm text-[var(--c-text-muted)]">
      {{ t(connected ? 'migrationChecksVisible' : 'migrationChecksFromExport') }}
    </p>
    <slot />
  </section>
</template>
