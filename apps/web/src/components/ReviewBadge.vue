<script setup lang="ts">
import type { ReviewState } from '@kawaii-wiki/core'
import type { ReviewSummary } from '@/lib/api'
import { reviewStateLabel } from '@/lib/labels'

defineProps<{ review: ReviewSummary }>()

const tone: Record<ReviewState, string> = {
  draft: 'bg-[var(--c-surface-muted)] text-[var(--c-text)]',
  'in-review': 'bg-amber-100 text-amber-800 dark:bg-amber-950 dark:text-amber-200',
  approved: 'bg-emerald-100 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-200',
  verified: 'bg-emerald-100 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-200',
  'changes-requested': 'bg-amber-100 text-amber-800 dark:bg-amber-950 dark:text-amber-200',
  expired: 'bg-red-100 text-red-800 dark:bg-red-950 dark:text-red-200',
}
</script>

<template>
  <span class="rounded-full px-2 py-0.5 text-xs font-semibold" :class="tone[review.state]">{{ reviewStateLabel(review) }}</span>
</template>
