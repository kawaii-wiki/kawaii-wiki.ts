<script setup lang="ts">
import { friendlyError } from '@/lib/friendlyErrors'
import { ref } from 'vue'
import { Api, type WebhookSubscriptionView } from '@/lib/api'
import Skeleton from '@/components/Skeleton.vue'
import { useDialogs } from '@/composables/useDialogs'
import { useCrudResource } from '@/composables/useCrudResource'
import { useI18n } from '@/lib/i18n'

const { t } = useI18n()
const { items: webhooks, loading, error, reload } = useCrudResource<WebhookSubscriptionView>(Api.adminWebhooks)
const name = ref('')
const url = ref('')
const secret = ref('')
const eventTypes = ref('page.created,page.updated,page.deleted,comment.created,asset.created,user.created')
const dialogs = useDialogs()

const parseEventTypes = (): string[] => eventTypes.value.split(',').map((eventType) => eventType.trim()).filter(Boolean)

async function createWebhook(): Promise<void> {
  error.value = null
  try {
    await Api.adminCreateWebhook({
      name: name.value || undefined,
      targetUrl: url.value,
      secret: secret.value,
      eventTypes: parseEventTypes(),
      enabled: true,
    })
    await reload()
    name.value = ''
    url.value = ''
    secret.value = ''
  } catch (e) {
    error.value = friendlyError(e)
  }
}

async function toggleWebhook(webhook: WebhookSubscriptionView): Promise<void> {
  error.value = null
  try {
    await Api.adminUpdateWebhook(webhook.id, { enabled: !webhook.enabled })
    await reload()
  } catch (e) {
    error.value = friendlyError(e)
  }
}

async function deleteWebhook(webhook: WebhookSubscriptionView): Promise<void> {
  if (!await dialogs.confirm({ message: t('deleteWebhookConfirm', { name: webhook.name }), danger: true, confirmLabel: t('delete') })) return
  error.value = null
  try {
    await Api.adminDeleteWebhook(webhook.id)
    await reload()
  } catch (e) {
    error.value = friendlyError(e)
  }
}

</script>

<template>
  <section>
    <h2 class="text-lg font-semibold mb-3">{{ t('adminWebhooks') }}</h2>
    <p v-if="error" class="text-sm text-red-600 dark:text-red-400 mb-3">{{ error }}</p>
    <Skeleton v-if="loading" class="mb-3" :label="t('loadingWebhooks')" :lines="3" />
    <div class="grid grid-cols-1 lg:grid-cols-[minmax(0,1fr)_24rem] gap-4">
      <div class="card overflow-hidden">
        <table class="w-full text-sm">
          <thead class="text-left text-[var(--c-text-muted)] border-b border-gray-200 dark:border-gray-800">
            <tr><th class="p-3 font-medium">{{ t('webhookTarget') }}</th><th class="p-3 font-medium">{{ t('events') }}</th><th class="p-3 font-medium w-44">{{ t('actions') }}</th></tr>
          </thead>
          <tbody>
            <tr v-if="!webhooks.length"><td class="p-3 text-[var(--c-text-muted)]" colspan="3">{{ t('noWebhooksYet') }}</td></tr>
            <tr v-for="webhook in webhooks" :key="webhook.id" class="border-b border-gray-100 dark:border-gray-800/60 last:border-0">
              <td class="p-3"><div class="font-medium">{{ webhook.name }}</div><div class="text-xs font-mono text-[var(--c-text-muted)] break-all">{{ webhook.targetUrl }}</div><div class="text-xs text-[var(--c-text-muted)]">{{ webhook.enabled ? t('enabled') : t('disabled') }}</div></td>
              <td class="p-3 text-[var(--c-text-muted)]">{{ webhook.eventTypes.join(', ') }}</td>
              <td class="p-3"><div class="flex flex-wrap gap-2"><button class="btn-ghost" type="button" @click="toggleWebhook(webhook)">{{ webhook.enabled ? t('disable') : t('enable') }}</button><button class="btn-danger" type="button" @click="deleteWebhook(webhook)">{{ t('delete') }}</button></div></td>
            </tr>
          </tbody>
        </table>
      </div>
      <form class="card p-4 space-y-2" @submit.prevent="createWebhook">
        <input v-model="name" class="input" :placeholder="t('webhookName')" :aria-label="t('webhookName')" />
        <input v-model="url" class="input" placeholder="https://example.com/webhook" :aria-label="t('webhookUrl')" />
        <input v-model="secret" class="input" :placeholder="t('signingSecret')" :aria-label="t('signingSecret')" />
        <textarea v-model="eventTypes" class="input min-h-20 font-mono text-sm" :aria-label="t('webhookEventTypes')"></textarea>
        <button class="btn-primary" type="submit" :disabled="!url || !secret || !parseEventTypes().length">{{ t('createWebhook') }}</button>
      </form>
    </div>
  </section>
</template>
