<script setup lang="ts">
import { computed, reactive } from 'vue'
import { Api, type IdentityLinkRequestView, type IdentityOverview, type IdentityProviderView, type IdentityWarning } from '@/lib/api'
import { friendlyError } from '@/lib/friendlyErrors'
import { useI18n } from '@/lib/i18n'
import Skeleton from '@/components/Skeleton.vue'
import { useAsyncData } from '@/composables/useAsyncData'
import { useDialogs } from '@/composables/useDialogs'
import AdminAsyncState from './AdminAsyncState.vue'

const { t } = useI18n()
const dialogs = useDialogs()

const WARNINGS = {
  'ldap-plaintext': 'ssoWarningLdapPlaintext',
  'ldap-unverified-tls': 'ssoWarningLdapUnverified',
  'saml-unsigned-response': 'ssoWarningSamlUnsigned',
  'saml-certificate-expired': 'ssoWarningSamlExpired',
  'link-by-email': 'ssoWarningLinkByEmail',
  'admin-role-map': 'ssoWarningAdminRole',
} as const satisfies Record<IdentityWarning, string>

const REASONS = {
  'linking-off': 'ssoReasonLinkingOff',
  administrator: 'ssoReasonAdministrator',
  'other-subject': 'ssoReasonOtherSubject',
  unverified: 'ssoReasonUnverified',
} as const

const { data: overview, loading, error, reload } = useAsyncData<IdentityOverview | null>(() => Api.adminIdentity(), { initial: null })

/** What the last action on a provider or a request answered, by its id. */
const outcomes = reactive<Record<string, { text: string; failed: boolean }>>({})
const busy = reactive<Record<string, boolean>>({})

const needsLocalAdmin = computed(() => {
  const found = overview.value
  return !!found && !found.hasLocalAdmin && (!!found.scim || found.providers.some(({ kind }) => kind !== 'oidc'))
})

/** The name of the provider of a request, which the server calls `saml:id` or `ldap:id`. */
const providerName = (source: string): string => {
  const id = source.slice(source.indexOf(':') + 1)
  return overview.value?.providers.find((provider) => provider.id === id)?.label ?? source
}
const signedInAs = ({ name, email, provider }: IdentityLinkRequestView): string =>
  [...new Set([name, email]), providerName(provider)].join(' · ')
const reasonText = (reason: string): string => {
  const key = REASONS[reason as keyof typeof REASONS]
  return key ? t(key) : reason
}

async function act(id: string, work: () => Promise<string | null>): Promise<void> {
  busy[id] = true
  delete outcomes[id]
  try {
    const text = await work()
    if (text) outcomes[id] = { text, failed: false }
  } catch (e) {
    outcomes[id] = { text: friendlyError(e), failed: true }
  } finally {
    busy[id] = false
  }
}

const testDirectory = ({ id }: IdentityProviderView) => act(id, async () => {
  await Api.adminTestDirectory(id)
  return t('ssoTestOk')
})

const syncDirectory = ({ id }: IdentityProviderView) => act(id, async () => {
  const report = await Api.adminSyncDirectory(id)
  return t('ssoSyncDone', { ...report })
})

async function endSessions({ id, label }: IdentityProviderView): Promise<void> {
  if (!await dialogs.confirm({ message: t('ssoEndSessionsConfirm', { provider: label }), danger: true, confirmLabel: t('ssoEndSessions') })) return
  await act(id, async () => t('ssoEndSessionsDone', { count: (await Api.adminEndProviderSessions(id)).users }))
}

async function approve(request: IdentityLinkRequestView): Promise<void> {
  const message = t('ssoApproveConfirm', { provider: providerName(request.provider), account: request.userEmail ?? request.userId })
  if (!await dialogs.confirm({ message, confirmLabel: t('ssoApproveLink') })) return
  await act(request.id, async () => {
    await Api.adminApproveLinkRequest(request.id)
    await reload()
    return null
  })
}

const dismiss = (request: IdentityLinkRequestView) => act(request.id, async () => {
  await Api.adminDismissLinkRequest(request.id)
  await reload()
  return null
})
</script>

<template>
  <section>
    <h2 class="mb-3 text-lg font-semibold">{{ t('adminSso') }}</h2>
    <p class="mb-3 text-sm text-[var(--c-text-muted)]">{{ t('ssoHint') }}</p>
    <AdminAsyncState :error="error" :loading="loading" @retry="reload" />
    <Skeleton v-if="loading && !overview" class="mb-3" :label="t('loading')" :lines="3" />
    <div v-if="overview" class="space-y-6">
      <p v-if="needsLocalAdmin" class="rounded-md border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-900 dark:border-amber-900 dark:bg-amber-950 dark:text-amber-100">
        {{ t('ssoNoLocalAdmin') }}
      </p>

      <section>
        <h3 class="mb-2 font-semibold">{{ t('ssoProviders') }}</h3>
        <p v-if="!overview.providers.length" class="text-sm text-[var(--c-text-muted)]">{{ t('ssoNoProviders') }}</p>
        <ul v-else class="card divide-y divide-[var(--c-border)]">
          <li v-for="provider in overview.providers" :key="provider.id" class="space-y-2 p-4">
            <div class="break-words">
              <span class="font-medium">{{ provider.label }}</span>
              <span class="ml-2 text-sm text-[var(--c-text-muted)]">{{ provider.kind.toUpperCase() }} · {{ provider.id }}</span>
            </div>
            <p v-for="warning in provider.warnings" :key="warning" class="text-sm text-amber-700 dark:text-amber-400">
              {{ t(WARNINGS[warning]) }}
            </p>
            <dl v-if="provider.acsUrl" class="text-sm">
              <dt class="text-[var(--c-text-muted)]">{{ t('ssoAcsUrl') }}</dt>
              <dd class="break-all font-mono">{{ provider.acsUrl }}</dd>
              <dt class="mt-1 text-[var(--c-text-muted)]">{{ t('ssoMetadataUrl') }}</dt>
              <dd class="break-all font-mono">
                <a class="quiet-link" :href="provider.metadataUrl ?? ''" target="_blank" rel="noopener">{{ provider.metadataUrl }}</a>
              </dd>
            </dl>
            <div class="flex flex-wrap gap-2">
              <template v-if="provider.kind === 'ldap'">
                <button class="btn-ghost" type="button" :disabled="busy[provider.id]" @click="testDirectory(provider)">{{ t('ssoTest') }}</button>
                <button class="btn-ghost" type="button" :disabled="busy[provider.id]" @click="syncDirectory(provider)">{{ t('ssoSync') }}</button>
              </template>
              <button class="btn-danger" type="button" :disabled="busy[provider.id]" @click="endSessions(provider)">{{ t('ssoEndSessions') }}</button>
            </div>
            <p role="status" class="text-sm empty:!m-0" :class="outcomes[provider.id]?.failed ? 'text-red-700 dark:text-red-400' : ''">
              {{ outcomes[provider.id]?.text }}
            </p>
          </li>
        </ul>
      </section>

      <section>
        <h3 class="mb-2 font-semibold">{{ t('ssoScim') }}</h3>
        <div v-if="overview.scim" class="card space-y-2 p-4 text-sm">
          <dl>
            <dt class="text-[var(--c-text-muted)]">{{ t('ssoScimBaseUrl') }}</dt>
            <dd class="break-all font-mono">{{ overview.scim.baseUrl }}</dd>
          </dl>
          <p v-for="warning in overview.scim.warnings" :key="warning" class="text-amber-700 dark:text-amber-400">{{ t(WARNINGS[warning]) }}</p>
        </div>
        <p v-else class="text-sm text-[var(--c-text-muted)]">{{ t('ssoScimOff') }}</p>
      </section>

      <section>
        <h3 class="mb-2 font-semibold">{{ t('ssoLinkRequests') }}</h3>
        <p class="mb-2 text-sm text-[var(--c-text-muted)]">{{ t('ssoLinkRequestsHint') }}</p>
        <p v-if="!overview.linkRequests.length" class="text-sm text-[var(--c-text-muted)]">{{ t('ssoNoLinkRequests') }}</p>
        <ul v-else class="card divide-y divide-[var(--c-border)]">
          <li v-for="request in overview.linkRequests" :key="request.id" class="space-y-2 p-4">
            <!-- The value goes below its name when there is no room beside it, also with larger text. -->
            <dl class="space-y-1 text-sm">
              <div class="flex flex-wrap gap-x-4">
                <dt class="w-40 text-[var(--c-text-muted)]">{{ t('ssoAccount') }}</dt>
                <dd class="min-w-[min(100%,16rem)] flex-1 break-words font-medium">{{ request.userName }} · {{ request.userEmail }}</dd>
              </div>
              <div class="flex flex-wrap gap-x-4">
                <dt class="w-40 text-[var(--c-text-muted)]">{{ t('ssoSignedInAs') }}</dt>
                <dd class="min-w-[min(100%,16rem)] flex-1 break-words">{{ signedInAs(request) }}</dd>
              </div>
              <div class="flex flex-wrap gap-x-4">
                <dt class="w-40 text-[var(--c-text-muted)]">{{ t('ssoReason') }}</dt>
                <dd class="min-w-[min(100%,16rem)] flex-1 break-words">{{ reasonText(request.reason) }}</dd>
              </div>
            </dl>
            <div class="flex flex-wrap gap-2">
              <button class="btn-primary" type="button" :disabled="busy[request.id]" @click="approve(request)">{{ t('ssoApproveLink') }}</button>
              <button class="btn-ghost" type="button" :disabled="busy[request.id]" @click="dismiss(request)">{{ t('ssoDismissRequest') }}</button>
            </div>
            <p v-if="outcomes[request.id]" role="alert" class="text-sm text-red-700 dark:text-red-400">{{ outcomes[request.id]!.text }}</p>
          </li>
        </ul>
      </section>
    </div>
  </section>
</template>
