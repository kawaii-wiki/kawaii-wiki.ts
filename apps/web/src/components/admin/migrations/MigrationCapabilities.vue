<script setup lang="ts">
import { computed } from 'vue'
import type { MigrationCapability } from '@/lib/api'
import { useI18n } from '@/lib/i18n'
import { migrationFeatureLabel, migrationSupportLabel } from '@/lib/migrations'

const props = defineProps<{ capabilities: readonly MigrationCapability[] }>()
const { t } = useI18n()

/** What comes, what comes in part and what does not, each in one line. */
const groups = computed(() => (['full', 'partial', 'none'] as const)
  .map((support) => ({
    support,
    names: props.capabilities.filter((capability) => capability.support === support).map(({ feature }) => migrationFeatureLabel(feature)),
  }))
  .filter(({ names }) => names.length))
</script>

<template>
  <div class="grid max-w-3xl gap-1.5 text-sm">
    <p class="font-medium">{{ t('migrationCapabilities') }}</p>
    <dl class="grid gap-1.5">
      <div v-for="{ support, names } in groups" :key="support" class="grid gap-x-3 sm:grid-cols-[9rem_minmax(0,1fr)]">
        <dt class="text-[var(--c-text-muted)]">{{ migrationSupportLabel(support) }}</dt>
        <dd>{{ names.join(t('listSeparator')) }}</dd>
      </div>
    </dl>
  </div>
</template>
