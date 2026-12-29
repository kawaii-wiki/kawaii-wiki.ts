<script setup lang="ts">
import { ref } from 'vue'
import { Api, type OwnedPersonalApiKeyView } from '@/lib/api'
import { friendlyError } from '@/lib/friendlyErrors'
import { useI18n } from '@/lib/i18n'
import { useAsyncData } from '@/composables/useAsyncData'
import { useDialogs } from '@/composables/useDialogs'
import PersonalApiKeyList from '@/components/PersonalApiKeyList.vue'
import Skeleton from '@/components/Skeleton.vue'

const { t } = useI18n()
const dialogs = useDialogs()
const { data: apiKeys, loading, error } = useAsyncData<OwnedPersonalApiKeyView[]>(Api.adminPersonalApiKeys, { initial: [], toastErrors: false })
const busy = ref(false)

async function revoke({ id, name }: OwnedPersonalApiKeyView): Promise<void> {
  if (!await dialogs.confirm({ message: t('revokeApiKeyConfirm', { name }), danger: true, confirmLabel: t('revoke') })) return
  busy.value = true
  error.value = null
  try {
    const revoked = await Api.adminRevokePersonalApiKey(id)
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
    <div>
      <div class="font-medium">{{ t('personalApiKeys') }}</div>
      <p class="text-sm text-[var(--c-text-muted)]">{{ t('adminPersonalApiKeysDescription') }}</p>
    </div>
    <p v-if="error" class="text-sm text-red-600 dark:text-red-400" role="alert">{{ error }}</p>
    <Skeleton v-if="loading" :label="t('loadingApiKeys')" :lines="2" />
    <PersonalApiKeyList v-else-if="apiKeys.length" :api-keys="apiKeys">
      <template #actions="{ apiKey }">
        <button class="btn-danger" type="button" :disabled="busy" @click="revoke(apiKey)">{{ t('revoke') }}</button>
      </template>
    </PersonalApiKeyList>
    <p v-else-if="!error" class="text-sm text-[var(--c-text-muted)]">{{ t('noApiKeysYet') }}</p>
  </div>
</template>
