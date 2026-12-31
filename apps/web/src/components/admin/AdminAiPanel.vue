<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import { Api, type AiAdminView, type SpaceView } from '@/lib/api'
import { friendlyError } from '@/lib/friendlyErrors'
import { activeLocale, useI18n, type MessageKey } from '@/lib/i18n'
import { aiSettingsChanged } from '@/composables/useAiStatus'
import { useAsyncData } from '@/composables/useAsyncData'
import { useDialogs } from '@/composables/useDialogs'
import AdminAsyncState from './AdminAsyncState.vue'

type Usage = AiAdminView['usage'][number]

const { t } = useI18n()
const dialogs = useDialogs()
const view = ref<AiAdminView | null>(null)
const spaces = ref<SpaceView[]>([])
/** While the index is being built, the numbers are asked for again. */
const REFRESH_MS = 3_000
const busy = ref(false)

const kinds = {
  assist: 'aiKindAssist', ask: 'aiKindAsk', search: 'aiKindSearch', index: 'aiKindIndex',
} as const satisfies Record<Usage['kind'], MessageKey>
const statuses = {
  ok: 'aiStatusOk', error: 'aiStatusError', cancelled: 'aiStatusCancelled', refused: 'aiStatusRefused', pending: 'aiStatusPending',
} as const satisfies Record<Usage['status'], MessageKey>

const endpoints = computed(() => [
  ...(view.value?.provider ? [{ use: 'aiUseText' as const, sends: 'aiSendsText' as const, ...view.value.provider }] : []),
  ...(view.value?.embedding ? [{ use: 'aiUseMeaning' as const, sends: 'aiSendsMeaning' as const, ...view.value.embedding }] : []),
])
const providerName = (kind: string): string =>
  kind === 'openai' ? t('aiProviderOpenAi') : kind === 'gemini' ? 'Gemini' : kind === 'ollama' ? 'Ollama' : kind
const allowedSpaces = computed(() => spaces.value.filter((space) => space.aiPolicy !== 'off').length)
const outside = computed(() => endpoints.value.some((endpoint) => endpoint.locality === 'cloud'))
const building = computed(() => {
  const index = view.value?.enabled ? view.value.index : null
  return Boolean(index && index.indexed + index.failed < index.pages)
})
/** What people asked for, apart from the requests that build the index by themselves. */
const totals = computed(() => (view.value?.usage ?? []).reduce((sum, usage) => (usage.kind === 'index'
  ? { ...sum, index: sum.index + usage.requests }
  : {
      ...sum,
      requests: sum.requests + usage.requests,
      failed: sum.failed + (usage.status === 'error' ? usage.requests : 0),
    }), { requests: 0, failed: 0, index: 0 }))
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

const loadSpaces = async (): Promise<void> => {
  spaces.value = (await Api.spaces()).filter((space) => space.type !== 'personal')
}

const { loading, error, reload } = useAsyncData(async () => {
  view.value = await Api.adminAi()
  await loadSpaces()
})

let refresh: ReturnType<typeof setTimeout> | null = null
watch(view, () => {
  if (refresh) clearTimeout(refresh)
  refresh = building.value
    ? setTimeout(() => void Api.adminAi().then((next) => { view.value = next }).catch(() => {}), REFRESH_MS)
    : null
})
onBeforeUnmount(() => {
  if (refresh) clearTimeout(refresh)
})

type Policy = SpaceView['aiPolicy']

/** What is at stake in a space's choice. */
const aboutSpace = (space: SpaceView): string => [
  t('pageCount', { count: space.pages }),
  ...(space.access === 'members' ? [t('spaceMembersOnly')] : []),
].join(t('listSeparator'))

/** Where text goes under a space's choice. */
const destinations = (policy: Policy): string[] => [...new Set(endpoints.value
  .filter((endpoint) => policy === 'any' || (policy === 'local' && endpoint.locality === 'local'))
  .map(where))]
const pagesOf = (list: readonly SpaceView[]): number => list.reduce((sum, space) => sum + space.pages, 0)

async function toggle(): Promise<void> {
  const enabled = view.value!.enabled
  const open = spaces.value.filter((space) => destinations(space.aiPolicy).length)
  if (enabled) {
    const off = { title: t('aiConfirmTurnOffTitle'), message: t('aiConfirmTurnOff'), confirmLabel: t('aiTurnOff'), danger: true }
    if (!await dialogs.confirm(off)) return
  } else if (pagesOf(open)) {
    // Turning it on starts sending what spaces allowed before.
    const where = [...new Set(open.flatMap((space) => destinations(space.aiPolicy)))].join(t('listSeparator'))
    const message = t('aiConfirmTurnOn', { count: pagesOf(open), where })
    if (!await dialogs.confirm({ title: t('aiTurnOn'), message, confirmLabel: t('aiTurnOn') })) return
  }
  await change(() => Api.adminSetAiEnabled(!enabled))
}

async function rebuild(): Promise<void> {
  const title = t('aiRebuild')
  if (!await dialogs.confirm({ title, message: t('aiConfirmRebuild'), confirmLabel: title })) return
  await change(Api.adminRebuildAiIndex)
}

async function allow(space: SpaceView, event: Event): Promise<void> {
  const select = event.target as HTMLSelectElement
  const policy = select.value as Policy
  const added = view.value!.enabled ? destinations(policy).filter((to) => !destinations(space.aiPolicy).includes(to)) : []
  // "Also outside services" holds for whatever provider is set later, so it is asked about also while none is outside.
  const later = policy === 'any' && space.aiPolicy !== 'any' && !outside.value
  if (space.pages && (added.length || later)) {
    const message = [
      ...(added.length ? [t('aiConfirmAllow', { name: space.name, count: space.pages, where: added.join(t('listSeparator')) })] : []),
      ...(later ? [t('aiConfirmAllowLater', { name: space.name })] : []),
    ].join(' ')
    const title = t('aiAllowSending')
    if (!await dialogs.confirm({ title, message, confirmLabel: title })) {
      select.value = space.aiPolicy
      return
    }
  }
  await change(async () => {
    try {
      await Api.updateSpace(space.key, { aiPolicy: policy })
    } finally {
      await loadSpaces()
      // Refused or not, the list shows what is stored.
      select.value = spaces.value.find(({ key }) => key === space.key)?.aiPolicy ?? 'off'
    }
    return Api.adminAi()
  })
}

async function change(work: () => Promise<AiAdminView>): Promise<void> {
  busy.value = true
  error.value = null
  try {
    view.value = await work()
    aiSettingsChanged()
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
          <button :class="view.enabled ? 'btn-ghost' : 'btn-primary'" type="button" :disabled="busy" @click="toggle">
            {{ t(view.enabled ? 'aiTurnOff' : 'aiTurnOn') }}
          </button>
        </div>
        <p v-if="view.enabled" class="mt-1 text-sm text-[var(--c-text-muted)]">{{ t('aiTurnOffHint') }}</p>
        <p v-if="view.enabled && spaces.length && !allowedSpaces" class="mt-2 max-w-3xl font-medium text-amber-700 dark:text-amber-400" role="status">
          {{ t('aiNoSpaceYet') }}
        </p>

        <h3 class="mt-6 font-semibold">{{ t('aiWhatIsSent') }}</h3>
        <div class="mt-2 overflow-x-auto">
          <table class="w-full min-w-[44rem] text-sm">
            <thead class="border-b border-[var(--c-border)] text-left text-[var(--c-text-muted)]">
              <tr>
                <th class="py-2 pr-3 font-medium">{{ t('aiUse') }}</th>
                <th class="py-2 pr-3 font-medium">{{ t('aiWhere') }}</th>
                <th class="py-2 pr-3 font-medium">{{ t('aiSends') }}</th>
                <th class="py-2 pr-3 font-medium">{{ t('aiModel') }}</th>
                <th class="py-2 font-medium">{{ t('aiAddress') }}</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="endpoint in endpoints" :key="endpoint.use" class="border-b border-[var(--c-border)] align-top">
                <td class="py-2 pr-3">{{ t(endpoint.use) }}</td>
                <td class="py-2 pr-3">{{ where(endpoint) }}</td>
                <td class="py-2 pr-3">{{ t(endpoint.sends) }}</td>
                <td class="break-all py-2 pr-3">{{ providerName(endpoint.kind) }} / {{ endpoint.model }}</td>
                <td class="break-all py-2 font-mono">{{ endpoint.baseUrl }}</td>
              </tr>
            </tbody>
          </table>
        </div>
        <div class="mt-2 max-w-3xl space-y-1 text-sm">
          <p>{{ t('aiNotSent') }}</p>
          <p v-if="view.localOnly">{{ t('aiLocalOnlyOn') }}</p>
          <p v-if="outside">{{ t('aiProviderTerms') }}</p>
        </div>

        <h3 class="mt-6 font-semibold">{{ t('aiAdminSpaces') }}</h3>
        <p class="mt-1 max-w-3xl text-sm text-[var(--c-text-muted)]">
          {{ t('aiSpacesAllowed', { allowed: allowedSpaces, total: spaces.length }) }} {{ t('aiSpacePolicyHint') }}
        </p>
        <table class="compact-table mt-2 max-w-2xl text-sm">
          <thead class="border-b border-[var(--c-border)] text-left text-[var(--c-text-muted)]">
            <tr>
              <th class="py-2 pr-3 font-medium">{{ t('aiSpaceColumn') }}</th>
              <th class="py-2 font-medium">{{ t('aiSpacePolicy') }}</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="space in spaces" :key="space.key" class="border-b border-[var(--c-border)]">
              <th class="break-words py-2 pr-3 text-left font-normal">
                {{ space.name }}
                <span class="block text-[var(--c-text-muted)]">{{ aboutSpace(space) }}</span>
              </th>
              <td class="py-2">
                <select class="input text-sm" :value="space.aiPolicy" :disabled="busy" :aria-label="t('aiPolicyOf', { name: space.name })" @change="allow(space, $event)">
                  <option value="off">{{ t('aiSpacePolicyOff') }}</option>
                  <option value="local">{{ t('aiSpacePolicyLocal') }}</option>
                  <option value="any">{{ t('aiSpacePolicyAny') }}</option>
                </select>
              </td>
            </tr>
          </tbody>
        </table>

        <template v-if="view.enabled && view.index && allowedSpaces">
          <h3 class="mt-6 font-semibold">{{ t('aiIndex') }}</h3>
          <p class="mt-1 text-sm" role="status">
            {{ building
              ? t('aiIndexBuilding', { indexed: view.index.indexed, pages: view.index.pages })
              : t('aiIndexStatus', { indexed: view.index.indexed, pages: view.index.pages, failed: view.index.failed }) }}
          </p>
          <button class="btn-ghost mt-2" type="button" :disabled="busy || building" @click="rebuild">{{ t('aiRebuild') }}</button>
        </template>

        <h3 class="mt-6 font-semibold">{{ t('aiLimits') }}</h3>
        <p class="mt-1 text-sm">{{ t('aiRequestsToday', { count: view.requestsToday, limit: view.limits?.dailyRequests ?? 0 }) }}</p>
        <p class="mt-1 text-sm">{{ view.retentionDays ? t('aiRetentionDays', { count: view.retentionDays }) : t('aiRetentionNone') }}</p>
        <p class="mt-1 max-w-3xl text-sm text-[var(--c-text-muted)]">{{ t('aiLimitsHint') }}</p>
        <details class="mt-2">
          <summary class="cursor-pointer text-sm">{{ t('aiAllLimits') }}</summary>
          <table class="compact-table mt-2 max-w-xl text-sm">
            <tbody>
              <tr v-for="[label, value] in limits" :key="label" class="border-b border-[var(--c-border)]">
                <th class="py-1.5 pr-3 text-left font-normal">{{ t(label) }}</th>
                <td class="py-1.5 text-right tabular-nums">{{ value.toLocaleString(activeLocale()) }}</td>
              </tr>
            </tbody>
          </table>
        </details>
      </template>

      <h3 class="mt-6 font-semibold">{{ t('aiUsage') }}</h3>
      <p v-if="!view.usage.length" class="mt-1 text-sm text-[var(--c-text-muted)]">{{ t('aiUsageNone') }}</p>
      <div v-else class="mt-2 overflow-x-auto">
        <p class="mb-2 text-sm">{{ t('aiUsageSummary', totals) }}</p>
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
              <td class="break-all py-2 pr-3">{{ providerName(usage.provider) }} / {{ usage.model }}</td>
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
