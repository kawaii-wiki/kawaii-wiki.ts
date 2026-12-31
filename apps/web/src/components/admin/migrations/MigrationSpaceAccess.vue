<script setup lang="ts">
/** Who can open each space of the source here, side by side, before and after it is written. */
import { useI18n } from '@/lib/i18n'
import { spaceOpeningLines, spacePagesLines, type SpaceOpening } from '@/lib/migrationOutcome'

defineProps<{ spaces: readonly SpaceOpening[]; written: boolean }>()
const { t } = useI18n()

const TONES = { main: '', alert: 'text-red-700 dark:text-red-400', note: 'text-[var(--c-text-muted)]' } as const
</script>

<template>
  <table class="compact-table max-w-3xl text-sm max-sm:block">
    <caption class="pb-1 text-left font-semibold max-sm:block">{{ t('migrationSpaceAccess') }}</caption>
    <thead class="max-sm:sr-only">
      <tr class="text-left text-[var(--c-text-muted)]">
        <th scope="col" class="w-1/4 py-1 pr-3 font-normal">{{ t('migrationSpaceAccessSpace') }}</th>
        <th scope="col" class="py-1 pr-3 font-normal">{{ t('migrationSpaceAccessReaders') }}</th>
        <th scope="col" class="w-1/6 py-1 font-normal">{{ t('migrationSpaceAccessPages') }}</th>
      </tr>
    </thead>
    <tbody class="max-sm:block">
      <tr v-for="space in spaces" :key="space.key" class="border-t border-[var(--c-border)] align-top max-sm:grid max-sm:grid-cols-1 max-sm:py-2">
        <th scope="row" class="py-2 pr-3 text-left font-semibold [overflow-wrap:anywhere] max-sm:py-0">
          <RouterLink v-if="space.exists" class="quiet-link" :to="`/_spaces/${space.key}`" target="_blank">{{ space.name }}</RouterLink>
          <template v-else>{{ space.name }}</template> <span v-if="space.name !== space.key" class="font-normal text-[var(--c-text-muted)]">{{ space.key }}</span>
        </th>
        <td class="py-2 pr-3 [overflow-wrap:anywhere] max-sm:py-1 max-sm:pr-0">
          <p v-for="(line, index) in spaceOpeningLines(space, written)" :key="index" :class="TONES[line.tone]">{{ line.text }}</p>
        </td>
        <td class="py-2 max-sm:py-0 max-sm:text-[var(--c-text-muted)]">
          <span class="sm:hidden">{{ t('migrationSpaceAccessPages') }}{{ t('labelSeparator') }}</span>
          <span v-for="(line, index) in spacePagesLines(space)" :key="index" class="max-sm:pr-2 sm:block">{{ line }}</span>
        </td>
      </tr>
    </tbody>
  </table>
</template>
