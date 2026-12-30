<script setup lang="ts">
import type { SpaceAccess } from '@kawaii-wiki/core'
import { useI18n } from '@/lib/i18n'

const access = defineModel<SpaceAccess>({ required: true })
defineProps<{ disabled?: boolean; hint?: string }>()

const { t } = useI18n()
const options = [
  { value: 'site', label: 'spaceOpenToSite', hint: 'spaceOpenToSiteHint' },
  { value: 'members', label: 'spaceMembersOnly', hint: 'spaceMembersOnlyHint' },
] as const
</script>

<template>
  <fieldset class="grid min-w-0 gap-2" :disabled="disabled">
    <legend class="mb-1.5 text-sm font-medium">{{ t('spaceAccess') }}</legend>
    <label v-for="option in options" :key="option.value" class="flex items-start gap-2 text-sm">
      <input v-model="access" class="mt-1 shrink-0" type="radio" name="space-access" :value="option.value" />
      <span>
        <span class="block">{{ t(option.label) }}</span>
        <span class="block text-[var(--c-text-muted)]">{{ t(option.hint) }}</span>
      </span>
    </label>
    <p v-if="hint" class="text-xs text-[var(--c-text-muted)]">{{ hint }}</p>
  </fieldset>
</template>
