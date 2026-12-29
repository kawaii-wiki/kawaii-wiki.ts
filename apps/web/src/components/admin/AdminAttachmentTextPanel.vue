<script setup lang="ts">
import { computed, ref } from 'vue'
import { Api, type AttachmentTextList, type AttachmentTextState, type AttachmentTextView } from '@/lib/api'
import { formatBytes } from '@/lib/assets'
import { friendlyError } from '@/lib/friendlyErrors'
import { useI18n, type MessageKey } from '@/lib/i18n'
import { useAsyncData } from '@/composables/useAsyncData'
import Skeleton from '@/components/Skeleton.vue'
import AdminAsyncState from './AdminAsyncState.vue'

const { formatDateTime, t } = useI18n()
const limit = 50

const states = {
  pending: 'attachmentTextPending',
  done: 'attachmentTextDone',
  'no-text': 'attachmentTextNoText',
  encrypted: 'attachmentTextEncrypted',
  corrupt: 'attachmentTextCorrupt',
  'too-large': 'attachmentTextTooLarge',
  failed: 'attachmentTextFailed',
} as const satisfies Record<AttachmentTextState, MessageKey>

const reasons = {
  damaged: 'attachmentTextReasonDamaged',
  'wrong-type': 'attachmentTextReasonWrongType',
  doctype: 'attachmentTextReasonDoctype',
  'file-size': 'attachmentTextReasonFileSize',
  'entry-count': 'attachmentTextReasonEntryCount',
  'expanded-size': 'attachmentTextReasonExpandedSize',
  'expansion-ratio': 'attachmentTextReasonExpandedSize',
  memory: 'attachmentTextReasonMemory',
  timeout: 'attachmentTextReasonTimeout',
  crash: 'attachmentTextReasonCrash',
  'missing-file': 'attachmentTextReasonMissingFile',
  storage: 'attachmentTextReasonStorage',
} as const satisfies Record<NonNullable<AttachmentTextView['reason']>, MessageKey>

const result = ref<AttachmentTextList | null>(null)
const state = ref<'all' | AttachmentTextState>('all')
const offset = ref(0)
const busy = ref(false)

const attachments = computed(() => result.value?.attachments ?? [])
const total = computed(() => result.value?.total ?? 0)
const countAll = computed(() => Object.values(result.value?.counts ?? {}).reduce((sum, count) => sum + count, 0))
const canRetryState = computed(() => state.value !== 'all' && state.value !== 'pending' && total.value > 0)

const { loading, error, reload } = useAsyncData(async () => {
  result.value = await Api.adminAttachmentTexts({ limit, offset: offset.value, ...(state.value === 'all' ? {} : { state: state.value }) })
})

function show(nextOffset: number): void {
  offset.value = Math.max(0, nextOffset)
  void reload()
}

function explanation(attachment: AttachmentTextView): string {
  if (attachment.reason) return t(reasons[attachment.reason])
  if (attachment.state === 'no-text') return t('attachmentTextHintNoText')
  if (attachment.state === 'encrypted') return t('attachmentTextHintEncrypted')
  return attachment.truncated ? t('attachmentTextHintTruncated') : ''
}

async function retry(selection: { assetIds: string[] } | { states: AttachmentTextState[] }): Promise<void> {
  busy.value = true
  try {
    await Api.adminRetryAttachmentTexts(selection)
    offset.value = 0
    await reload()
  } catch (e) {
    error.value = friendlyError(e)
  } finally {
    busy.value = false
  }
}

function retryState(): void {
  if (state.value !== 'all') void retry({ states: [state.value] })
}
</script>

<template>
  <section>
    <h2 class="text-lg font-semibold">{{ t('adminAttachmentText') }}</h2>
    <p class="mb-3 mt-1 max-w-3xl text-sm text-[var(--c-text-muted)]">{{ t('attachmentTextDescription') }}</p>
    <p v-if="result && !result.enabled" class="mb-3 rounded-md border border-[var(--c-border)] p-3 text-sm" role="status">{{ t('attachmentTextDisabled') }}</p>
    <AdminAsyncState :error="error" :loading="loading" @retry="reload" />
    <div class="card overflow-hidden">
      <div class="flex flex-wrap gap-2 border-b border-[var(--c-border)] p-3">
        <select v-model="state" class="input max-w-64" :aria-label="t('attachmentTextState')" @change="show(0)">
          <option value="all">{{ t('all') }} ({{ countAll }})</option>
          <option v-for="(key, value) in states" :key="value" :value="value">{{ t(key) }} ({{ result?.counts[value] ?? 0 }})</option>
        </select>
        <button class="btn-ghost" type="button" :disabled="loading" @click="reload">{{ t('refresh') }}</button>
        <button v-if="canRetryState" class="btn-ghost" type="button" :disabled="busy || loading" @click="retryState">
          {{ t('attachmentTextRetryAll', { count: total }) }}
        </button>
      </div>
      <div class="overflow-x-auto">
        <table class="w-full min-w-[720px] text-sm">
          <thead class="border-b border-[var(--c-border)] text-left text-[var(--c-text-muted)]">
            <tr>
              <th class="p-3 font-medium">{{ t('file') }}</th>
              <th class="p-3 font-medium">{{ t('status') }}</th>
              <th class="p-3 font-medium">{{ t('time') }}</th>
              <th class="p-3 font-medium">{{ t('actions') }}</th>
            </tr>
          </thead>
          <tbody>
            <tr v-if="loading && !attachments.length">
              <td class="p-3" colspan="4"><Skeleton :label="t('loading')" :lines="4" /></td>
            </tr>
            <tr v-else-if="!attachments.length">
              <td class="p-3 text-[var(--c-text-muted)]" colspan="4">{{ t('attachmentTextEmpty') }}</td>
            </tr>
            <tr v-for="attachment in attachments" :key="attachment.assetId" class="border-b border-[var(--c-border)] align-top last:border-0">
              <td class="max-w-80 p-3">
                <div class="break-words font-medium">{{ attachment.filename }}</div>
                <div class="text-[var(--c-text-muted)]">
                  {{ formatBytes(attachment.size) }}<template v-if="attachment.hash"> · <span class="font-mono text-xs" :title="`SHA-256 ${attachment.hash}`">{{ attachment.hash.slice(0, 12) }}</span></template>
                </div>
              </td>
              <td class="p-3">
                <div>{{ t(states[attachment.state]) }}<template v-if="attachment.attempts > 1"> · {{ t('attemptCount', { count: attachment.attempts }) }}</template></div>
                <div v-if="explanation(attachment)" class="text-[var(--c-text-muted)]">{{ explanation(attachment) }}</div>
              </td>
              <td class="whitespace-nowrap p-3 text-[var(--c-text-muted)]">{{ formatDateTime(attachment.updatedAt) }}</td>
              <td class="p-3">
                <button
                  class="btn-ghost whitespace-nowrap"
                  type="button"
                  :disabled="busy"
                  :aria-label="t('attachmentTextRetryFile', { name: attachment.filename })"
                  @click="retry({ assetIds: [attachment.assetId] })"
                >
                  {{ t('attachmentTextRetry') }}
                </button>
              </td>
            </tr>
          </tbody>
        </table>
      </div>
      <div v-if="total > limit" class="flex flex-wrap justify-end gap-2 border-t border-[var(--c-border)] p-3">
        <button class="btn-ghost" type="button" :disabled="loading || offset === 0" @click="show(offset - limit)">{{ t('previous') }}</button>
        <button class="btn-ghost" type="button" :disabled="loading || offset + attachments.length >= total" @click="show(offset + limit)">{{ t('next') }}</button>
      </div>
    </div>
  </section>
</template>
