<script setup lang="ts">
import { friendlyError } from '@/lib/friendlyErrors'
import { ref } from 'vue'
import { Api, type WebhookDeliveryView } from '@/lib/api'
import Skeleton from '@/components/Skeleton.vue'
import { useAsyncData } from '@/composables/useAsyncData'
import { useI18n, type MessageKey } from '@/lib/i18n'

const { t } = useI18n()
const statuses = {
  pending: 'deliveryPending',
  succeeded: 'deliverySucceeded',
  failed: 'deliveryFailed',
} as const satisfies Record<WebhookDeliveryView['status'], MessageKey>
const deliveries = ref<WebhookDeliveryView[]>([])
const status = ref<'all' | WebhookDeliveryView['status']>('all')

const { loading, error, reload: load } = useAsyncData(async () => {
  deliveries.value = await Api.adminWebhookDeliveries(status.value === 'all' ? undefined : status.value)
})

async function retryDelivery(delivery: WebhookDeliveryView): Promise<void> {
  error.value = null
  try {
    const updated = await Api.adminRetryWebhookDelivery(delivery.id)
    deliveries.value = deliveries.value.map((item) => (item.id === updated.id ? updated : item))
  } catch (e) {
    error.value = friendlyError(e)
  }
}

</script>

<template>
  <section>
    <h2 class="text-lg font-semibold mb-3">{{ t('webhookDeliveries') }}</h2>
    <p v-if="error" class="text-sm text-red-600 dark:text-red-400 mb-3">{{ error }}</p>
    <div class="card overflow-hidden">
      <div class="flex flex-wrap gap-2 p-3 border-b border-gray-100 dark:border-gray-800">
        <select v-model="status" class="input max-w-44" :aria-label="t('deliveryStatus')" @change="load">
          <option value="all">{{ t('all') }}</option>
          <option v-for="(key, value) in statuses" :key="value" :value="value">{{ t(key) }}</option>
        </select>
        <button class="btn-ghost" type="button" :disabled="loading" @click="load">{{ t('refresh') }}</button>
      </div>
      <table class="w-full text-sm">
        <thead class="text-left text-[var(--c-text-muted)] border-b border-gray-200 dark:border-gray-800">
          <tr><th class="p-3 font-medium">{{ t('event') }}</th><th class="p-3 font-medium">{{ t('status') }}</th><th class="p-3 font-medium">{{ t('response') }}</th><th class="p-3 font-medium w-28">{{ t('actions') }}</th></tr>
        </thead>
        <tbody>
          <tr v-if="loading && !deliveries.length">
            <td class="p-3" colspan="4"><Skeleton :label="t('loadingDeliveries')" :lines="3" /></td>
          </tr>
          <tr v-else-if="!deliveries.length"><td class="p-3 text-[var(--c-text-muted)]" colspan="4">{{ t('noDeliveriesYet') }}</td></tr>
          <tr v-for="delivery in deliveries" :key="delivery.id" class="border-b border-gray-100 dark:border-gray-800/60 last:border-0">
            <td class="p-3"><div class="font-medium">{{ delivery.eventType }}</div><div class="text-xs text-[var(--c-text-muted)]">{{ delivery.subscriptionName || delivery.subscriptionId }}</div></td>
            <td class="p-3 text-[var(--c-text-muted)]">{{ t(statuses[delivery.status]) }} · {{ t('attemptCount', { count: delivery.attempts }) }}</td>
            <td class="p-3 text-[var(--c-text-muted)]">{{ delivery.responseStatus || delivery.error || '-' }}</td>
            <td class="p-3"><button class="btn-ghost" type="button" :disabled="delivery.status === 'succeeded'" @click="retryDelivery(delivery)">{{ t('retryDelivery') }}</button></td>
          </tr>
        </tbody>
      </table>
    </div>
  </section>
</template>
