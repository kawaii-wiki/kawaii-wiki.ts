<script setup lang="ts">
import { friendlyError } from '@/lib/friendlyErrors'
import { ref } from 'vue'
import { startRegistration, type PublicKeyCredentialCreationOptionsJSON } from '@simplewebauthn/browser'
import { Api, type PasskeyView } from '@/lib/api'
import Skeleton from '@/components/Skeleton.vue'
import { useDialogs } from '@/composables/useDialogs'
import { useAsyncData } from '@/composables/useAsyncData'
import { useI18n } from '@/lib/i18n'

const { t } = useI18n()
const { data: passkeys, loading, error, reload: load } = useAsyncData<PasskeyView[]>(Api.passkeys, { initial: [] })
const busy = ref(false)
const dialogs = useDialogs()

async function registerPasskey(): Promise<void> {
  busy.value = true
  error.value = null
  try {
    const name = (await dialogs.prompt({ message: t('passkeyNamePrompt'), inputLabel: t('passkeyName'), defaultValue: t('thisDevice'), confirmLabel: t('continue') }))?.trim() || undefined
    const options = await Api.passkeyRegistrationOptions()
    const response = await startRegistration({ optionsJSON: options as PublicKeyCredentialCreationOptionsJSON })
    passkeys.value = [...passkeys.value, await Api.passkeyVerifyRegistration(response, name)]
  } catch (e) {
    error.value = friendlyError(e)
  } finally {
    busy.value = false
  }
}

async function deletePasskey(passkey: PasskeyView): Promise<void> {
  if (!await dialogs.confirm({ message: t('deletePasskeyConfirm', { name: passkey.name }), danger: true, confirmLabel: t('delete') })) return
  busy.value = true
  error.value = null
  try {
    await Api.passkeyDelete(passkey.id)
    passkeys.value = passkeys.value.filter((item) => item.id !== passkey.id)
  } catch (e) {
    error.value = friendlyError(e)
  } finally {
    busy.value = false
  }
}

</script>

<template>
  <div class="border-t border-gray-100 dark:border-gray-800 pt-3 space-y-3">
    <p v-if="error" class="text-sm text-red-600 dark:text-red-400">{{ error }}</p>
    <div class="flex flex-wrap items-center justify-between gap-3">
      <div>
        <div class="font-medium">{{ t('passkeys') }}</div>
        <div v-if="!loading" class="text-sm text-[var(--c-text-muted)]">{{ t('passkeyCount', { count: passkeys.length }) }}</div>
      </div>
      <button class="btn-ghost" type="button" :disabled="busy" @click="registerPasskey">{{ t('addPasskey') }}</button>
    </div>
    <Skeleton v-if="loading" :label="t('loadingPasskeys')" :lines="2" />
    <div v-for="passkey in passkeys" :key="passkey.id" class="flex flex-wrap items-center justify-between gap-3 rounded-md border border-gray-200 dark:border-gray-800 p-3">
      <div>
        <div class="font-medium">{{ passkey.name }}</div>
        <div class="text-xs text-[var(--c-text-muted)]">{{ passkey.deviceType === 'singleDevice' ? t('passkeySingleDevice') : t('passkeyMultiDevice') }} · {{ passkey.backedUp ? t('passkeySynced') : t('passkeyNotSynced') }}</div>
      </div>
      <button class="btn-danger" type="button" :disabled="busy" @click="deletePasskey(passkey)">{{ t('delete') }}</button>
    </div>
  </div>
</template>
