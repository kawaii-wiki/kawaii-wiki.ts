<script setup lang="ts">
import { computed, ref } from 'vue'
import { Api, type AiAdminView } from '@/lib/api'
import { friendlyError } from '@/lib/friendlyErrors'
import { useI18n, type MessageKey } from '@/lib/i18n'
import { useAsyncData } from '@/composables/useAsyncData'
import AdminAsyncState from './AdminAsyncState.vue'

type Usage = AiAdminView['usage'][number]

const { t } = useI18n()
const view = ref<AiAdminView | null>(null)
const busy = ref(false)

const kinds = {
  assist: 'aiKindAssist', ask: 'aiKindAsk', search: 'aiKindSearch', index: 'aiKindIndex',
} as const satisfies Record<Usage['kind'], MessageKey>
const statuses = {
  ok: 'aiStatusOk', error: 'aiStatusError', cancelled: 'aiStatusCancelled', refused: 'aiStatusRefused', pending: 'aiStatusPending',
} as const satisfies Record<Usage['status'], MessageKey>

const endpoints = computed(() => [
  ...(view.value?.provider ? [{ use: 'aiUseText' as const, ...view.value.provider }] : []),
  ...(view.value?.embedding ? [{ use: 'aiUseMeaning' as const, ...view.value.embedding }] : []),
])
const limits = computed(() => {
  const value = view.value?.limits
  if (!value) return []
  return [
    ['aiLimitUserDay', value.userDailyRequests],
    ['aiLimitDay', value.dailyRequests],
    ['aiLimitIndexDay', value.dailyIndexRequests],
    ['aiLimitMinute', value.requestsPerMinute],
    ['aiLimitConcurrency', value.concurrency],
    ['aiLimitInput', value.maxInputChars],
    ['aiLimitOutput', value.maxOutputTokens],
    ['aiLimitTimeout', value.timeoutSeconds],
  ] as const
})

const { loading, error, reload } = useAsyncData(async () => {
  view.value = await Api.adminAi()
})

async function change(work: () => Promise<AiAdminView>): Promise<void> {
  busy.value = true
  error.value = null
  try {
    view.value = await work()
  } catch (cause) {
    error.value = friendlyError(cause)
  } finally {
    busy.value = false
  }
}

const where = (endpoint: { locality: string; host: string | null; reachable: boolean }): string => {
  if (!endpoint.reachable) return t('aiUnreachable')
  if (endpoint.locality === 'local') return t('aiWhereLocal')
  return endpoint.host ? t('aiWhereHost', { host: endpoint.host }) : t('aiWhereOutside')
}

const averageSeconds = (usage: Usage): string =>
  t('aiSeconds', { seconds: (usage.durationMs / Math.max(1, usage.requests) / 1000).toFixed(1) })
</script>

<template>
  <section class="min-w-0">
    <h2 class="text-lg font-semibold">{{ t('adminAi') }}</h2>
    <p class="mb-3 mt-1 max-w-3xl text-sm text-[var(--c-text-muted)]">{{ t('aiAdminIntro') }}</p>
    <AdminAsyncState :error="error" :loading="loading" @retry="reload" />
    <template v-if="view">
      <p v-if="!view.configured" class="max-w-3xl break-words rounded-md border border-[var(--c-border)] p-3 text-sm" role="status">
        {{ t('aiAdminNotConfigured') }}
      </p>
      <template v-else>
        <div class="flex flex-wrap items-center gap-3">
          <p class="font-medium" role="status">{{ t(view.enabled ? 'aiOn' : 'aiOff') }}</p>
          <button
            :class="view.enabled ? 'btn-ghost' : 'btn-primary'"
            type="button"
            :disabled="busy"
            @click="change(() => Api.adminSetAiEnabled(!view!.enabled))"
          >
            {{ t(view.enabled ? 'aiTurnOff' : 'aiTurnOn') }}
          </button>
        </div>
        <p v-if="view.enabled" class="mt-1 text-sm text-[var(--c-text-muted)]">{{ t('aiTurnOffHint') }}</p>
        <RouterLink class="quiet-link mt-2 inline-block text-sm" to="/_spaces">{{ t('aiSpacesLink') }}</RouterLink>

        <h3 class="mt-6 font-semibold">{{ t('aiWhatIsSent') }}</h3>
        <div class="mt-2 max-w-3xl space-y-1 text-sm">
          <p>{{ t('aiSentText') }}</p>
          <p>{{ t('aiNotSent') }}</p>
          <p v-if="view.localOnly">{{ t('aiLocalOnlyOn') }}</p>
          <p>{{ t('aiProviderTerms') }}</p>
        </div>
        <div class="mt-3 overflow-x-auto">
          <table class="w-full min-w-[36rem] text-sm">
            <thead class="border-b border-[var(--c-border)] text-left text-[var(--c-text-muted)]">
              <tr>
                <th class="py-2 pr-3 font-medium">{{ t('aiUse') }}</th>
                <th class="py-2 pr-3 font-medium">{{ t('aiModel') }}</th>
                <th class="py-2 pr-3 font-medium">{{ t('aiAddress') }}</th>
                <th class="py-2 font-medium">{{ t('aiWhere') }}</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="endpoint in endpoints" :key="endpoint.use" class="border-b border-[var(--c-border)] align-top">
                <td class="py-2 pr-3">{{ t(endpoint.use) }}</td>
                <td class="break-all py-2 pr-3">{{ endpoint.kind }} / {{ endpoint.model }}</td>
                <td class="break-all py-2 pr-3 font-mono">{{ endpoint.baseUrl }}</td>
                <td class="py-2">{{ where(endpoint) }}</td>
              </tr>
            </tbody>
          </table>
        </div>

        <h3 class="mt-6 font-semibold">{{ t('aiRetention') }}</h3>
        <p class="mt-1 text-sm">{{ view.retentionDays ? t('aiRetentionDays', { count: view.retentionDays }) : t('aiRetentionNone') }}</p>

        <h3 class="mt-6 font-semibold">{{ t('aiLimits') }}</h3>
        <table class="compact-table mt-2 max-w-xl text-sm">
          <tbody>
            <tr v-for="[label, value] in limits" :key="label" class="border-b border-[var(--c-border)]">
              <th class="py-1.5 pr-3 text-left font-normal">{{ t(label) }}</th>
              <td class="py-1.5 text-right tabular-nums">{{ value }}</td>
            </tr>
          </tbody>
        </table>

        <template v-if="view.index">
          <h3 class="mt-6 font-semibold">{{ t('aiIndex') }}</h3>
          <p class="mt-1 text-sm">{{ t('aiIndexStatus', { indexed: view.index.indexed, pages: view.index.pages, failed: view.index.failed }) }}</p>
          <div class="mt-2 flex flex-wrap gap-2">
            <button class="btn-ghost" type="button" :disabled="busy || !view.enabled" @click="change(Api.adminRebuildAiIndex)">{{ t('aiRebuild') }}</button>
            <button class="btn-ghost" type="button" :disabled="loading" @click="reload">{{ t('refresh') }}</button>
          </div>
        </template>
      </template>

      <h3 class="mt-6 font-semibold">{{ t('aiUsage') }}</h3>
      <p v-if="!view.usage.length" class="mt-1 text-sm text-[var(--c-text-muted)]">{{ t('aiUsageNone') }}</p>
      <div v-else class="mt-2 overflow-x-auto">
        <table class="w-full min-w-[44rem] text-sm">
          <thead class="border-b border-[var(--c-border)] text-left text-[var(--c-text-muted)]">
            <tr>
              <th class="py-2 pr-3 font-medium">{{ t('aiUsageKind') }}</th>
              <th class="py-2 pr-3 font-medium">{{ t('aiModel') }}</th>
              <th class="py-2 pr-3 font-medium">{{ t('aiUsageStatus') }}</th>
              <th class="py-2 pr-3 text-right font-medium">{{ t('aiUsageRequests') }}</th>
              <th class="py-2 pr-3 text-right font-medium">{{ t('aiUsageInput') }}</th>
              <th class="py-2 pr-3 text-right font-medium">{{ t('aiUsageOutput') }}</th>
              <th class="py-2 text-right font-medium">{{ t('aiUsageTime') }}</th>
            </tr>
          </thead>
          <tbody class="tabular-nums">
            <tr v-for="usage in view.usage" :key="`${usage.kind}:${usage.provider}:${usage.model}:${usage.status}`" class="border-b border-[var(--c-border)]">
              <td class="py-2 pr-3">{{ t(kinds[usage.kind]) }}</td>
              <td class="break-all py-2 pr-3">{{ usage.provider }} / {{ usage.model }}</td>
              <td class="py-2 pr-3">{{ t(statuses[usage.status]) }}</td>
              <td class="py-2 pr-3 text-right">{{ usage.requests }}</td>
              <td class="py-2 pr-3 text-right">{{ usage.inputTokens }}</td>
              <td class="py-2 pr-3 text-right">{{ usage.outputTokens }}</td>
              <td class="py-2 text-right">{{ averageSeconds(usage) }}</td>
            </tr>
          </tbody>
        </table>
      </div>
    </template>
  </section>
</template>
