<script setup lang="ts">
import { useI18n } from '@/lib/i18n'

withDefaults(defineProps<{
  label?: string
  lines?: number
  title?: boolean
}>(), {
  label: undefined,
  lines: 3,
  title: false,
})

const { t } = useI18n()

const widthFor = (index: number): string => {
  const widths = ['92%', '78%', '64%', '86%', '70%']
  return widths[index % widths.length]!
}
</script>

<template>
  <div class="skeleton-stack" role="status" aria-live="polite" :aria-label="label ?? t('loading')">
    <span class="sr-only">{{ label ?? t('loading') }}</span>
    <div v-if="title" class="skeleton-line skeleton-title"></div>
    <div
      v-for="index in lines"
      :key="index"
      class="skeleton-line"
      :style="{ width: widthFor(index - 1) }"
    ></div>
  </div>
</template>
