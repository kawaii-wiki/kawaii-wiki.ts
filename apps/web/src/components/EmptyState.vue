<script setup lang="ts">
defineProps<{
  title: string
  message?: string
}>()
</script>

<template>
  <section class="border border-dashed border-[var(--c-border)] rounded-lg p-8 text-center bg-[var(--c-surface-muted)]">
    <h2 class="text-base font-semibold text-[var(--c-text)]">{{ title }}</h2>
    <p v-if="message" class="text-sm text-[var(--c-text-muted)] mt-1">{{ message }}</p>
    <slot />
    <div v-if="$slots.actions" class="mt-5 flex justify-center gap-2">
      <slot name="actions" />
    </div>
  </section>
</template>
