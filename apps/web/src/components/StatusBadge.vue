<script setup lang="ts">
import type { PageStatus } from '@kawaii-wiki/core'
import { statusLabel } from '@/lib/labels'

defineProps<{ status: PageStatus }>()

const tone: Record<PageStatus, string> = {
  draft: 'bg-[var(--c-surface-muted)] text-[var(--c-text)]',
  'in-review': 'bg-amber-100 text-amber-800 dark:bg-amber-950 dark:text-amber-200',
  verified: 'bg-emerald-100 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-200',
  outdated: 'bg-red-100 text-red-800 dark:bg-red-950 dark:text-red-200',
}
</script>

<template>
  <span class="whitespace-nowrap rounded-full px-2 py-0.5 text-xs font-semibold" :class="tone[status]">{{ statusLabel(status) }}</span>
</template>
