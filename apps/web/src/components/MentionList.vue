<script setup lang="ts">
import type { MentionOption } from '@/composables/useMentionSuggestions'
import { useI18n } from '@/lib/i18n'

defineProps<{ id: string; options: readonly MentionOption[]; active: number }>()
const emit = defineEmits<{ choose: [option: MentionOption] }>()
const { t } = useI18n()
</script>

<template>
  <!-- The text field keeps the focus, so a press must not take it. -->
  <ul :id="id" role="listbox" :aria-label="t('mentionSuggestions')" class="max-h-64 overflow-y-auto rounded-md border border-[var(--c-border)] bg-[var(--c-surface)] p-1 text-sm">
    <li
      v-for="(option, index) in options"
      :id="`${id}-${index}`"
      :key="option.kind === 'user' ? option.user.id : option.detail"
      role="option"
      :aria-selected="index === active"
      class="cursor-pointer rounded px-2 py-1.5 [overflow-wrap:anywhere]"
      :class="index === active ? 'bg-[var(--c-surface-muted)] font-medium' : 'hover:bg-[var(--c-surface-muted)]'"
      @pointerdown.prevent
      @click="emit('choose', option)"
    >
      <template v-if="option.kind === 'user'">@{{ option.label }}</template>
      <template v-else>{{ option.label }} <span class="font-normal text-[var(--c-text-muted)]">{{ option.detail }}</span></template>
    </li>
  </ul>
</template>
