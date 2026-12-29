<script setup lang="ts">
import { computed, nextTick, ref } from 'vue'
import { API_KEY_SCOPES, type ApiKeyScope } from '@kawaii-wiki/core'
import { Api, type PersonalApiKeyView } from '@/lib/api'
import { friendlyError } from '@/lib/friendlyErrors'
import { useI18n } from '@/lib/i18n'
import { apiKeyScopeLabel } from '@/lib/labels'
import { API_BASE_URL } from '@/lib/url'
import { useAsyncData } from '@/composables/useAsyncData'
import { useCopyUrl } from '@/composables/useCopyUrl'
import { useDialogs } from '@/composables/useDialogs'
import ApiKeySecret from '@/components/ApiKeySecret.vue'
import FormField from '@/components/FormField.vue'
import ModalDialog from '@/components/ModalDialog.vue'
import PersonalApiKeyList from '@/components/PersonalApiKeyList.vue'
import Skeleton from '@/components/Skeleton.vue'

const DAY_MS = 24 * 60 * 60 * 1000
const lifetimes = [30, 90, 365]
const endpoint = `${API_BASE_URL}/api/mcp`

const { t } = useI18n()
const dialogs = useDialogs()
const copyUrl = useCopyUrl()
const { data: apiKeys, loading, error } = useAsyncData<PersonalApiKeyView[]>(Api.personalApiKeys, { initial: [], toastErrors: false })
const busy = ref(false)
const issued = ref<{ name: string; secret: string } | null>(null)

const creating = ref(false)
const createError = ref<string | null>(null)
const name = ref('')
const scopes = ref<ApiKeyScope[]>([])
const lifetime = ref<number | null>(null)
const complete = computed(() => name.value.trim() !== '')

function openForm(): void {
  name.value = ''
  scopes.value = ['page:read', 'search:read']
  lifetime.value = 90
  createError.value = null
  creating.value = true
}

function closeForm(): void {
  if (!busy.value) creating.value = false
}

async function create(): Promise<void> {
  busy.value = true
  createError.value = null
  try {
    const { apiKey, secret } = await Api.createPersonalApiKey({
      name: name.value,
      scopes: scopes.value,
      expiresAt: lifetime.value === null ? null : Date.now() + lifetime.value * DAY_MS,
    })
    apiKeys.value = [...apiKeys.value, apiKey]
    creating.value = false
    // The dialog gives the focus back first; the secret takes it from there.
    await nextTick()
    issued.value = { name: apiKey.name, secret }
  } catch (e) {
    createError.value = friendlyError(e)
  } finally {
    busy.value = false
  }
}

async function change(run: () => Promise<PersonalApiKeyView>): Promise<void> {
  busy.value = true
  error.value = null
  try {
    const changed = await run()
    apiKeys.value = apiKeys.value.map((item) => (item.id === changed.id ? changed : item))
  } catch (e) {
    error.value = friendlyError(e)
  } finally {
    busy.value = false
  }
}

async function replaceSecret({ id, name: keyName }: PersonalApiKeyView): Promise<void> {
  if (!await dialogs.confirm({ message: t('replaceSecretConfirm', { name: keyName }), confirmLabel: t('replaceSecret') })) return
  await change(async () => {
    const { apiKey, secret } = await Api.rotatePersonalApiKey(id)
    issued.value = { name: apiKey.name, secret }
    return apiKey
  })
}

async function revoke({ id, name: keyName }: PersonalApiKeyView): Promise<void> {
  if (!await dialogs.confirm({ message: t('revokeApiKeyConfirm', { name: keyName }), danger: true, confirmLabel: t('revoke') })) return
  await change(() => Api.revokePersonalApiKey(id))
}
</script>

<template>
  <section class="profile-section">
    <h2>{{ t('apiKeys') }}</h2>
    <div class="grid gap-4">
      <p class="text-sm">{{ t('personalApiKeysDescription') }}</p>

      <FormField :label="t('mcpAddress')" for-id="mcp-address" :hint="t('mcpAddressHint')">
        <div class="flex flex-col gap-2 sm:flex-row">
          <input id="mcp-address" class="input font-mono text-sm" :value="endpoint" readonly />
          <button class="btn-ghost shrink-0 justify-center" type="button" @click="copyUrl(endpoint, t('linkCopied'))">{{ t('copy') }}</button>
        </div>
      </FormField>

      <button class="btn-primary justify-self-start" type="button" @click="openForm">{{ t('createKey') }}</button>
      <ApiKeySecret v-if="issued" :key="issued.secret" :name="issued.name" :secret="issued.secret" />
      <p v-if="error" class="text-sm text-red-700 dark:text-red-400" role="alert">{{ error }}</p>
      <Skeleton v-if="loading" :label="t('loadingApiKeys')" :lines="2" />
      <PersonalApiKeyList v-else-if="apiKeys.length" :api-keys="apiKeys">
        <template #actions="{ apiKey }">
          <button v-if="apiKey.status === 'active'" class="btn-ghost" type="button" :disabled="busy" @click="replaceSecret(apiKey)">{{ t('replaceSecret') }}</button>
          <button class="btn-danger" type="button" :disabled="busy" @click="revoke(apiKey)">{{ t('revoke') }}</button>
        </template>
      </PersonalApiKeyList>
      <p v-else-if="!error" class="text-sm text-[var(--c-text-muted)]">{{ t('noApiKeysYet') }}</p>
    </div>

    <ModalDialog :open="creating" :title="t('createKey')" panel-class="card max-h-full w-full max-w-lg overflow-y-auto p-4" @close="closeForm">
      <form class="grid gap-4" @submit.prevent="create">
        <h2 class="text-lg font-semibold">{{ t('createKey') }}</h2>
        <FormField :label="t('keyName')" for-id="api-key-name" :hint="t('keyNameHint')">
          <input id="api-key-name" v-model="name" class="input" maxlength="100" required />
        </FormField>
        <fieldset class="grid gap-2">
          <legend class="mb-2 text-sm font-medium">{{ t('apiKeyScopes') }}</legend>
          <label v-for="scope in API_KEY_SCOPES" :key="scope" class="flex items-start gap-2 text-sm">
            <input v-model="scopes" class="mt-1" type="checkbox" :value="scope" :disabled="scope === 'page:read'" />
            <span>{{ scope === 'page:read' ? t('scopeAlwaysAllowed', { scope: apiKeyScopeLabel(scope) }) : apiKeyScopeLabel(scope) }}</span>
          </label>
          <p class="text-xs text-[var(--c-text-muted)]">{{ t('apiKeyScopesHint') }}</p>
        </fieldset>
        <FormField :label="t('apiKeyLifetime')" for-id="api-key-lifetime">
          <select id="api-key-lifetime" v-model="lifetime" class="input">
            <option v-for="days in lifetimes" :key="days" :value="days">{{ t('lifetimeDays', { count: days }) }}</option>
            <option :value="null">{{ t('lifetimeUnlimited') }}</option>
          </select>
        </FormField>
        <p v-if="createError" class="text-sm text-red-700 dark:text-red-400" role="alert">{{ createError }}</p>
        <div class="flex justify-end gap-2">
          <button class="btn-ghost" type="button" :disabled="busy" @click="closeForm">{{ t('cancel') }}</button>
          <button class="btn-primary" type="submit" :disabled="busy || !complete">{{ t('createKey') }}</button>
        </div>
      </form>
    </ModalDialog>
  </section>
</template>
