<script setup lang="ts">
import { friendlyError } from '@/lib/friendlyErrors'
import { ref } from 'vue'
import type { Role } from '@kawaii-wiki/core'
import { Api, type ApiKeyView } from '@/lib/api'
import Skeleton from '@/components/Skeleton.vue'
import { useDialogs } from '@/composables/useDialogs'
import { useAsyncData } from '@/composables/useAsyncData'
import { useI18n } from '@/lib/i18n'
import { roleLabel } from '@/lib/labels'

const { formatDateTime, t } = useI18n()
const roles: Role[] = ['viewer', 'editor', 'admin']
const { data: apiKeys, loading, error, reload: load } = useAsyncData<ApiKeyView[]>(Api.adminApiKeys, { initial: [] })
const busy = ref(false)
const message = ref<string | null>(null)
const name = ref('')
const role = ref<Role>('viewer')
const expiresAt = ref('')
const issuedSecret = ref('')
const issuedName = ref('')
const dialogs = useDialogs()

const usageOf = (apiKey: ApiKeyView): string => t('apiKeyUsage', {
  expires: apiKey.expiresAt === null ? t('expiresNever') : formatDateTime(apiKey.expiresAt),
  lastUsed: apiKey.lastUsedAt === null ? t('lastUsedNever') : formatDateTime(apiKey.lastUsedAt),
})

function statusOf(apiKey: ApiKeyView): string {
  if (apiKey.revokedAt !== null) return t('apiKeyRevoked')
  if (apiKey.expiresAt !== null && apiKey.expiresAt <= Date.now()) return t('apiKeyExpired')
  return t('apiKeyActive')
}

function parsedExpiry(): number | null {
  if (!expiresAt.value) return null
  const timestamp = new Date(expiresAt.value).getTime()
  return Number.isFinite(timestamp) ? timestamp : null
}

async function createApiKey(): Promise<void> {
  busy.value = true
  error.value = null
  message.value = null
  try {
    const created = await Api.adminCreateApiKey({
      name: name.value,
      role: role.value,
      expiresAt: parsedExpiry(),
    })
    apiKeys.value = [...apiKeys.value, created.apiKey]
    issuedSecret.value = created.secret
    issuedName.value = created.apiKey.name
    name.value = ''
    role.value = 'viewer'
    expiresAt.value = ''
  } catch (e) {
    error.value = friendlyError(e)
  } finally {
    busy.value = false
  }
}

async function copySecret(): Promise<void> {
  if (!issuedSecret.value) return
  try {
    await navigator.clipboard?.writeText(issuedSecret.value)
    message.value = t('secretCopied')
  } catch {
    message.value = t('secretCopyManually')
  }
}

async function revokeApiKey(apiKey: ApiKeyView): Promise<void> {
  if (!await dialogs.confirm({ message: t('revokeApiKeyConfirm', { name: apiKey.name }), danger: true, confirmLabel: t('revoke') })) return
  busy.value = true
  error.value = null
  message.value = null
  try {
    const revoked = await Api.adminRevokeApiKey(apiKey.id)
    apiKeys.value = apiKeys.value.map((item) => (item.id === revoked.id ? revoked : item))
  } catch (e) {
    error.value = friendlyError(e)
  } finally {
    busy.value = false
  }
}

</script>

<template>
  <div class="border-t border-gray-100 dark:border-gray-800 pt-3 space-y-3">
    <div class="flex flex-wrap items-center justify-between gap-3">
      <div>
        <div class="font-medium">{{ t('apiKeys') }}</div>
        <div v-if="!loading" class="text-sm text-[var(--c-text-muted)]">{{ t('apiKeyCount', { count: apiKeys.length }) }}</div>
      </div>
    </div>

    <p v-if="error" class="text-sm text-red-600 dark:text-red-400">{{ error }}</p>
    <p v-if="message" class="text-sm text-emerald-700 dark:text-emerald-400">{{ message }}</p>
    <Skeleton v-if="loading" :label="t('loadingApiKeys')" :lines="2" />

    <div v-if="issuedSecret" class="rounded-md border border-emerald-200 bg-emerald-50 p-3 space-y-2 dark:border-emerald-900 dark:bg-emerald-950">
      <div class="text-sm font-medium text-emerald-900 dark:text-emerald-100">{{ t('apiKeySecret', { name: issuedName }) }}</div>
      <div class="flex flex-col sm:flex-row gap-2">
        <input class="input font-mono text-xs" :value="issuedSecret" :aria-label="t('issuedApiKeySecret')" readonly />
        <button class="btn-ghost shrink-0" type="button" @click="copySecret">{{ t('copy') }}</button>
      </div>
      <p class="text-xs text-emerald-900 dark:text-emerald-100">{{ t('secretShownOnce') }}</p>
    </div>

    <form class="grid md:grid-cols-[minmax(0,1fr)_9rem_minmax(12rem,14rem)_auto] gap-2" @submit.prevent="createApiKey">
      <input v-model="name" class="input" :placeholder="t('keyName')" :aria-label="t('keyName')" />
      <select v-model="role" class="input" :aria-label="t('apiKeyRole')">
        <option v-for="item in roles" :key="item" :value="item">{{ roleLabel(item) }}</option>
      </select>
      <input v-model="expiresAt" class="input" type="datetime-local" :aria-label="t('apiKeyExpiration')" />
      <button class="btn-primary" type="submit" :disabled="busy || !name.trim()">{{ t('createKey') }}</button>
    </form>

    <div v-if="!apiKeys.length && !loading" class="rounded-md border border-gray-200 p-3 text-sm text-[var(--c-text-muted)] dark:border-gray-800">
      {{ t('noApiKeysYet') }}
    </div>
    <div
      v-for="apiKey in apiKeys"
      :key="apiKey.id"
      class="flex flex-wrap items-center justify-between gap-3 rounded-md border border-gray-200 p-3 dark:border-gray-800"
    >
      <div class="min-w-0">
        <div class="flex flex-wrap items-center gap-2">
          <span class="font-medium break-words">{{ apiKey.name }}</span>
          <span class="rounded border border-gray-200 px-2 py-0.5 text-xs text-[var(--c-text-muted)] dark:border-gray-800 dark:text-gray-300">{{ roleLabel(apiKey.role) }}</span>
          <span class="rounded border border-gray-200 px-2 py-0.5 text-xs text-[var(--c-text-muted)] dark:border-gray-800 dark:text-gray-300">{{ statusOf(apiKey) }}</span>
        </div>
        <div class="text-xs text-[var(--c-text-muted)]">
          {{ usageOf(apiKey) }}
        </div>
      </div>
      <button
        class="btn-danger"
        type="button"
        :disabled="busy || apiKey.revokedAt !== null"
        @click="revokeApiKey(apiKey)"
      >
        {{ t('revoke') }}
      </button>
    </div>
  </div>
</template>
