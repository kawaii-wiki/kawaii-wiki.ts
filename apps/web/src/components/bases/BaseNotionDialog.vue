<script setup lang="ts">
/**
 * Sends a Base to Notion: what will and will not carry over is shown first, and
 * nothing is written there before it is confirmed. The token stays in this
 * dialog, and goes when it is closed.
 */
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import { Api, ApiClientError, type NotionPreview, type NotionRemark, type NotionSendStatus } from '@/lib/api'
import { friendlyError, isConflict } from '@/lib/friendlyErrors'
import { formatDateTime, useI18n, type MessageKey } from '@/lib/i18n'
import FormField from '@/components/FormField.vue'
import ModalDialog from '@/components/ModalDialog.vue'

const props = defineProps<{
  open: boolean
  base: { readonly id: string; readonly name: string }
}>()
const emit = defineEmits<{ close: [] }>()
const { t } = useI18n()

/** How often a run is asked how far it is. */
const POLL_MS = 1_500

const token = ref('')
const parent = ref('')
const preview = ref<NotionPreview | null>(null)
const status = ref<NotionSendStatus | null>(null)
const busy = ref(false)
const sending = ref(false)
const error = ref<string | null>(null)
let timer: ReturnType<typeof setTimeout> | null = null

const KINDS: Readonly<Record<string, MessageKey>> = {
  title: 'baseTitle', rich_text: 'baseTypeText', number: 'baseTypeNumber', select: 'baseTypeSelect', status: 'baseTypeStatus',
  multi_select: 'baseTypeMultiSelect', date: 'baseTypeDate', people: 'baseTypePerson', checkbox: 'baseTypeCheckbox', url: 'baseTypeUrl',
  email: 'baseTypeEmail', phone_number: 'baseTypePhone', relation: 'baseTypeRelation',
}
const REMARKS: Readonly<Record<string, MessageKey>> = {
  'people-unknown': 'baseNotionPeopleUnknown', 'files-as-names': 'baseNotionFiles', 'links-as-text': 'baseNotionLinks',
  'relation-target-not-sent': 'baseNotionRelationAsText', 'computed-values': 'baseNotionComputed', 'record-values': 'baseNotionRecord',
  'button-omitted': 'baseNotionButton', 'relation-one-way': 'baseNotionOneWay', 'options-renamed': 'baseNotionOptions',
  'unknown-type': 'baseNotionUnknownType', 'values-cut': 'baseNotionCut', 'values-errors': 'baseNotionErrors',
  'column-not-added': 'baseNotionNotAdded', 'limited-columns': 'baseNotionLimited', 'pictures-left-out': 'baseNotionPictures',
}
const FAILURES: Readonly<Record<string, MessageKey>> = {
  unauthorized: 'baseNotionFailedToken', forbidden: 'baseNotionFailedRights', 'not-found': 'baseNotionFailedPage',
  unavailable: 'baseNotionFailedUnavailable', 'too-many-rows': 'baseNotionFailedRows', stopped: 'baseNotionStopped',
}

const list = (names: readonly string[]): string => names.join(t('listSeparator'))
const remarkText = (remark: NotionRemark): string => {
  // Without the name of the other Base there is nothing to send first.
  const key = remark.code === 'relation-target-not-sent' && !remark.names?.length ? 'baseNotionLinks' : REMARKS[remark.code]
  return key ? t(key, { column: remark.column ?? '', count: remark.count ?? 0, names: list(remark.names ?? []) }) : remark.code
}
const failureText = (code: string, message: string): string => {
  const key = FAILURES[code]
  return key ? t(key) : t('baseNotionFailed', { message })
}
const describe = (cause: unknown): string => {
  if (cause instanceof ApiClientError && cause.field?.startsWith('notion-')) {
    return failureText(cause.field.slice('notion-'.length), cause.rawMessage ?? cause.message)
  }
  if (cause instanceof ApiClientError && cause.field === 'token') return t('baseNotionBadToken')
  if (cause instanceof ApiClientError && cause.field === 'parent') return t('baseNotionBadPage')
  return friendlyError(cause)
}

const running = computed(() => status.value?.state === 'running')
const report = computed(() => status.value?.report)
const clean = computed(() => Boolean(report.value && report.value.matching === report.value.rows && !report.value.textNotSentCount))
const progressText = computed(() => {
  const { phase, done = 0, total = 0 } = status.value ?? {}
  if (phase === 'rows') return t('baseNotionSendingRows', { done, total })
  if (phase === 'links') return t('baseNotionLinking', { done, total })
  if (phase === 'checking') return t('baseNotionChecking', { done, total })
  return t('baseNotionReading')
})
const notionAddress = (url: string | undefined): string | undefined => (url?.startsWith('https://') ? url : undefined)
const confirmText = computed(() => {
  const { existing, rows = 0 } = preview.value ?? {}
  if (!existing) return t('baseNotionConfirm', { count: rows })
  return existing.missing ? t('baseNotionConfirmMissing', { count: existing.missing }) : t('baseNotionConfirmCompare')
})

const stop = (): void => {
  if (timer) clearTimeout(timer)
  timer = null
}
const refresh = async (): Promise<void> => {
  stop()
  const id = props.base.id
  try {
    const next = await Api.notionSend.status(id)
    if (!props.open || id !== props.base.id) return
    status.value = next
    error.value = null
    // The page does not have to be looked up again; the token is never given back.
    if (!parent.value) parent.value = next.parent?.address ?? ''
  } catch (cause) {
    if (!props.open) return
    error.value = describe(cause)
  }
  if (running.value) timer = setTimeout(() => void refresh(), POLL_MS)
}

// Each on its own: the Base is a new object whenever anyone changes a row, and that must not empty the form.
watch([() => props.open, () => props.base.id], ([open]) => {
  stop()
  token.value = ''
  parent.value = ''
  preview.value = null
  status.value = null
  error.value = null
  if (open) void refresh()
}, { immediate: true })
onBeforeUnmount(stop)

const check = async (): Promise<void> => {
  busy.value = true
  error.value = null
  try {
    preview.value = await Api.notionSend.preview(props.base.id, { token: token.value, parent: parent.value })
    status.value = null
  } catch (cause) {
    error.value = describe(cause)
  } finally {
    busy.value = false
  }
}

const send = async (): Promise<void> => {
  if (!preview.value) return
  busy.value = true
  sending.value = true
  error.value = null
  try {
    status.value = await Api.notionSend.send(props.base.id, { token: token.value, parent: parent.value, confirm: preview.value.confirm })
    preview.value = null
    timer = setTimeout(() => void refresh(), POLL_MS)
  } catch (cause) {
    preview.value = null
    // Either the preview is old, or somebody else is sending this Base: both are seen by looking again.
    const old = isConflict(cause)
    if (old) await refresh()
    error.value = old && !running.value ? t('baseNotionChanged') : describe(cause)
  } finally {
    busy.value = false
    sending.value = false
  }
}

const halt = async (): Promise<void> => {
  stop()
  busy.value = true
  try {
    status.value = await Api.notionSend.stop(props.base.id)
  } catch (cause) {
    error.value = describe(cause)
    await refresh()
  } finally {
    busy.value = false
  }
}
</script>

<template>
  <ModalDialog :open="open" :title="t('baseNotionSend')" panel-class="card grid max-h-[calc(100dvh-2rem)] w-full max-w-lg grid-cols-1 gap-4 overflow-y-auto p-4 text-sm" @close="emit('close')">
    <h2 class="text-lg font-semibold">{{ t('baseNotionSend') }}</h2>

    <template v-if="running">
      <p role="status">{{ progressText }}</p>
      <progress class="w-full accent-[var(--c-accent)]" :value="status?.done ?? 0" :max="status?.total || 1" :aria-label="t('baseNotionSend')" />
      <p class="text-[var(--c-text-muted)]">{{ t('baseNotionClosable') }}</p>
      <p v-if="error" class="text-red-700 dark:text-red-400" role="alert">{{ error }}</p>
      <div class="flex flex-wrap justify-end gap-2">
        <button class="btn-ghost" type="button" :disabled="busy" @click="halt">{{ t('baseNotionStop') }}</button>
        <button class="btn-ghost" type="button" @click="emit('close')">{{ t('close') }}</button>
      </div>
    </template>

    <template v-else-if="preview">
      <p v-if="preview.existing?.missing">{{ t('baseNotionExisting', { page: preview.parent.title, count: preview.existing.missing }) }}</p>
      <p v-else-if="preview.existing">{{ t('baseNotionExistingAll', { page: preview.parent.title }) }}</p>
      <template v-else>
        <p>{{ t('baseNotionNew', { page: preview.parent.title, count: preview.rows }) }}</p>
        <p>{{ t('baseNotionMarker') }}</p>
      </template>
      <div class="grid gap-1">
        <h3 class="font-semibold">{{ t('baseNotionLoss') }}</h3>
        <ul class="list-disc break-words pl-5">
          <li v-for="(remark, index) in preview.remarks" :key="index" :class="{ 'text-amber-800 dark:text-amber-200': remark.code === 'limited-columns' }">{{ remarkText(remark) }}</li>
          <li>{{ t('baseNotionLossText') }}</li>
          <li>{{ t('baseNotionLossRest') }}</li>
        </ul>
      </div>
      <details>
        <summary class="cursor-pointer">{{ t('baseNotionColumns', { count: preview.columns.length }) }}</summary>
        <table class="mt-1 w-full text-left">
          <thead><tr class="border-b border-[var(--c-border)]"><th class="py-1 pr-3 font-semibold" scope="col">{{ t('baseNotionColumn') }}</th><th class="py-1 font-semibold" scope="col">{{ t('baseNotionKind') }}</th></tr></thead>
          <tbody>
            <tr v-for="column in preview.columns" :key="column.name" class="border-b border-[var(--c-border)]">
              <td class="break-words py-1 pr-3">{{ column.name }}</td>
              <td class="py-1">{{ KINDS[column.kind] ? t(KINDS[column.kind]!) : column.kind }}</td>
            </tr>
          </tbody>
        </table>
      </details>
      <!-- Stays in sight while the list above is read. -->
      <div class="sticky -bottom-4 -mx-4 -mb-4 grid gap-3 border-t border-[var(--c-border)] bg-[var(--c-surface)] p-4">
        <p class="text-amber-800 dark:text-amber-200">{{ t('baseNotionWhoSees') }}</p>
        <div class="flex flex-wrap justify-end gap-2">
          <button class="btn-ghost" type="button" :disabled="busy" @click="preview = null">{{ t('baseNotionBack') }}</button>
          <button class="btn-primary" type="button" :disabled="busy" data-autofocus @click="send">{{ sending ? t('baseNotionStarting') : confirmText }}</button>
        </div>
      </div>
    </template>

    <template v-else-if="report">
      <p class="text-[var(--c-text-muted)]">{{ t('baseNotionWhen', { page: status?.parent?.title ?? '', time: formatDateTime(status?.endedAt ?? 0) }) }}</p>
      <p role="status" :class="{ 'text-amber-800 dark:text-amber-200': !clean }">{{ t('baseNotionMatching', { matching: report.matching, rows: report.rows }) }}</p>
      <p>{{ t('baseNotionAdded', { added: report.added, there: report.alreadyThere }) }}</p>
      <div v-if="report.differingCount" class="grid gap-1">
        <h3 class="font-semibold">{{ t('baseNotionDiffering', { count: report.differingCount }) }}</h3>
        <p>{{ t('baseNotionDifferingHint') }}</p>
        <ul class="list-disc break-words pl-5">
          <li v-for="(row, index) in report.differing" :key="index">
            <a class="quiet-link underline" :href="notionAddress(row.url)" target="_blank" rel="noopener noreferrer">{{ row.title }}</a>: {{ list(row.columns) }}
          </li>
        </ul>
      </div>
      <div v-if="report.missingCount" class="grid gap-1">
        <h3 class="font-semibold">{{ t('baseNotionMissing', { count: report.missingCount }) }}</h3>
        <ul class="list-disc break-words pl-5"><li v-for="(title, index) in report.missing" :key="index">{{ title }}</li></ul>
      </div>
      <div v-if="report.textNotSentCount" class="grid gap-1">
        <h3 class="font-semibold">{{ t('baseNotionTextRefused', { count: report.textNotSentCount }) }}</h3>
        <ul class="list-disc break-words pl-5"><li v-for="(title, index) in report.textNotSent" :key="index">{{ title }}</li></ul>
      </div>
      <p v-if="report.extra">{{ t('baseNotionExtra', { count: report.extra }) }}</p>
      <p v-if="report.unlinked">{{ t('baseNotionUnlinked', { count: report.unlinked }) }}</p>
      <p v-if="report.columnsNotSent.length" class="break-words">{{ t('baseNotionColumnsNotSent', { names: list(report.columnsNotSent) }) }}</p>
      <p class="text-[var(--c-text-muted)]">{{ t('baseNotionNotCompared') }}</p>
      <details v-if="status?.remarks?.length">
        <summary class="cursor-pointer">{{ t('baseNotionLoss') }}</summary>
        <ul class="mt-1 list-disc break-words pl-5"><li v-for="(remark, index) in status.remarks" :key="index">{{ remarkText(remark) }}</li></ul>
      </details>
      <div class="flex flex-wrap items-center justify-end gap-2">
        <button class="btn-ghost" type="button" @click="emit('close')">{{ t('close') }}</button>
        <button class="btn-ghost" type="button" @click="status = null">{{ t('baseNotionAgain') }}</button>
        <a v-if="notionAddress(report.url)" class="btn-primary" :href="notionAddress(report.url)" target="_blank" rel="noopener noreferrer">{{ t('baseNotionOpen') }}</a>
      </div>
    </template>

    <form v-else class="grid gap-4" @submit.prevent="check">
      <p>{{ t('baseNotionExplain', { name: base.name }) }}</p>
      <div v-if="status?.failure" class="grid gap-1" role="alert">
        <p class="text-red-700 dark:text-red-400">{{ failureText(status.failure.code, status.failure.message) }}</p>
        <p v-if="status.phase === 'rows'">{{ t('baseNotionSoFar', { done: status.done ?? 0, total: status.total ?? 0 }) }}</p>
        <p>{{ t('baseNotionGoOn') }}</p>
        <a v-if="notionAddress(status.url)" class="quiet-link underline" :href="notionAddress(status.url)" target="_blank" rel="noopener noreferrer">{{ t('baseNotionOpen') }}</a>
      </div>
      <p v-else-if="status?.state === 'done' || status?.state === 'failed'" class="text-[var(--c-text-muted)]">{{ t('baseNotionRanBefore') }}</p>
      <FormField :label="t('baseNotionToken')" :hint="t('baseNotionTokenHint')" for-id="base-notion-token">
        <input id="base-notion-token" v-model="token" class="input" type="password" autocomplete="off" spellcheck="false" required>
      </FormField>
      <FormField :label="t('baseNotionPage')" :hint="t('baseNotionPageHint')" for-id="base-notion-page">
        <input id="base-notion-page" v-model="parent" class="input" type="text" autocomplete="off" spellcheck="false" required>
      </FormField>
      <p v-if="error" class="text-red-700 dark:text-red-400" role="alert">{{ error }}</p>
      <div class="flex justify-end gap-2">
        <button class="btn-ghost" type="button" @click="emit('close')">{{ t('cancel') }}</button>
        <button class="btn-primary" type="submit" :disabled="busy">{{ busy ? t('loading') : t('baseNotionCheck') }}</button>
      </div>
    </form>
  </ModalDialog>
</template>
