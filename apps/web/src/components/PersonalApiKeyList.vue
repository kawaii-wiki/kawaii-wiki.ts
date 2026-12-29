<script setup lang="ts" generic="Key extends PersonalApiKeyView & { userName?: string | null }">
import type { PersonalApiKeyView } from '@/lib/api'
import { useI18n } from '@/lib/i18n'
import { apiKeyScopeLabel, apiKeyStatusLabel } from '@/lib/labels'

defineProps<{ apiKeys: readonly Key[] }>()
defineSlots<{ actions(props: { apiKey: Key }): unknown }>()

const { formatDateTime, t } = useI18n()

const usageOf = (apiKey: Key): string => t('apiKeyUsage', {
  expires: apiKey.expiresAt === null ? t('expiresNever') : formatDateTime(apiKey.expiresAt),
  lastUsed: apiKey.lastUsedAt === null ? t('lastUsedNever') : formatDateTime(apiKey.lastUsedAt),
})
</script>

<template>
  <ul class="divide-y divide-[var(--c-border)] border-y border-[var(--c-border)]">
    <li v-for="apiKey in apiKeys" :key="apiKey.id" class="grid items-center gap-3 py-3 sm:grid-cols-[minmax(0,1fr)_auto]">
      <div class="min-w-0">
        <p class="break-words">
          <span class="font-medium">{{ apiKey.name }}</span>
          <span class="text-sm text-[var(--c-text-muted)]">
            <template v-if="apiKey.userName !== undefined"> · {{ apiKey.userName ?? t('unknown') }}</template> · {{ apiKeyStatusLabel(apiKey.status) }}
          </span>
        </p>
        <p class="text-sm">{{ apiKey.scopes.map(apiKeyScopeLabel).join(' · ') }}</p>
        <p class="text-xs text-[var(--c-text-muted)]">{{ usageOf(apiKey) }}</p>
      </div>
      <div v-if="apiKey.status !== 'revoked'" class="flex flex-wrap gap-2">
        <slot name="actions" :api-key="apiKey" />
      </div>
    </li>
  </ul>
</template>
