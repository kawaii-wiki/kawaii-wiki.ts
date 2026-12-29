<script setup lang="ts">
import type { ReviewAction } from '@kawaii-wiki/core'
import { computed, ref, watch } from 'vue'
import { Api } from '@/lib/api'
import { friendlyError } from '@/lib/friendlyErrors'
import { useI18n, type MessageKey } from '@/lib/i18n'
import { useToast } from '@/composables/useToast'
import FormField from '@/components/FormField.vue'
import ModalDialog from '@/components/ModalDialog.vue'

type Decision = Exclude<ReviewAction, 'submit'>

const props = defineProps<{
  path: string
  /** The version on the screen. The server refuses a decision on another one. */
  revisionId: string
  /** The decision being made; the dialog is open while this is set. */
  action: Decision | null
}>()
const emit = defineEmits<{ close: []; decided: [] }>()

const { t } = useI18n()
const toast = useToast()
const comment = ref('')
const busy = ref(false)
const error = ref<string | null>(null)

interface DecisionText {
  readonly label: MessageKey
  readonly hint: MessageKey
  readonly comment: MessageKey
  readonly done: MessageKey
  readonly commentRequired: boolean
}
const texts: Record<Decision, DecisionText> = {
  approve: { label: 'approve', hint: 'approveHint', comment: 'commentOptional', done: 'approvalSaved', commentRequired: false },
  'request-changes': { label: 'requestChanges', hint: 'requestChangesHint', comment: 'changesNeeded', done: 'changesRequestedSaved', commentRequired: true },
  withdraw: { label: 'withdrawReview', hint: 'withdrawReviewHint', comment: 'commentOptional', done: 'reviewWithdrawnSaved', commentRequired: false },
  revoke: { label: 'revokeApproval', hint: 'revokeApprovalHint', comment: 'reviewReason', done: 'approvalRevokedSaved', commentRequired: true },
}
const text = computed(() => (props.action ? texts[props.action] : null))
const send = {
  approve: Api.approveReview,
  'request-changes': Api.requestReviewChanges,
  withdraw: Api.withdrawReview,
  revoke: Api.revokeApproval,
} as const

watch(() => props.action, () => {
  comment.value = ''
  error.value = null
})

function close(): void {
  if (!busy.value) emit('close')
}

async function decide(): Promise<void> {
  if (!props.action || !text.value || busy.value) return
  busy.value = true
  error.value = null
  try {
    await send[props.action]({ path: props.path, revisionId: props.revisionId, comment: comment.value })
    toast.success(t(text.value.done))
    emit('decided')
    emit('close')
  } catch (e) {
    error.value = friendlyError(e)
  } finally {
    busy.value = false
  }
}
</script>

<template>
  <ModalDialog :open="action !== null" :title="text ? t(text.label) : ''" @close="close">
    <form v-if="text" class="grid gap-4" @submit.prevent="decide">
      <div>
        <h2 class="text-lg font-semibold">{{ t(text.label) }}</h2>
        <p class="mt-1 text-sm text-[var(--c-text-muted)]">{{ t(text.hint) }}</p>
      </div>
      <FormField :label="t(text.comment)" for-id="review-comment">
        <textarea id="review-comment" v-model="comment" class="input" rows="4" maxlength="2000" :required="text.commentRequired"></textarea>
      </FormField>
      <p v-if="error" class="text-sm text-red-700 dark:text-red-400" role="alert">{{ error }}</p>
      <div class="flex flex-wrap justify-end gap-2">
        <button class="btn-ghost" type="button" :disabled="busy" @click="close">{{ t('cancel') }}</button>
        <button
          :class="action === 'revoke' ? 'btn-danger-solid' : 'btn-primary'"
          type="submit"
          :disabled="busy || (text.commentRequired && !comment.trim())"
        >{{ t(text.label) }}</button>
      </div>
    </form>
  </ModalDialog>
</template>
