<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { Api, type Page, type PageReviewView, type ReviewerView } from '@/lib/api'
import { friendlyError } from '@/lib/friendlyErrors'
import { useI18n } from '@/lib/i18n'
import { useAuth } from '@/stores/auth'
import { useToast } from '@/composables/useToast'
import FormField from '@/components/FormField.vue'
import ModalDialog from '@/components/ModalDialog.vue'
import Skeleton from '@/components/Skeleton.vue'

const props = defineProps<{ open: boolean; page: Page; rules: PageReviewView['rules'] }>()
const emit = defineEmits<{ close: []; submitted: [] }>()

const { formatDate, t } = useI18n()
const auth = useAuth()
const toast = useToast()
const candidates = ref<ReviewerView[]>([])
const selected = ref<string[]>([])
const message = ref('')
const loading = ref(false)
const busy = ref(false)
const error = ref<string | null>(null)

const keyOf = ({ type, id }: Pick<ReviewerView, 'type' | 'id'>): string => `${type}:${id}`
const nameOf = (item: ReviewerView): string =>
  item.type === 'group' ? t('reviewerGroup', { name: item.name ?? item.id }) : item.name ?? t('unknown')
const fixedReviewers = computed(() => props.rules?.reviewers ?? [])
const choices = computed(() => props.rules?.separateDuties
  ? candidates.value.filter(({ type, id }) => type !== 'user' || id !== auth.user?.id)
  : candidates.value)
const needs = computed(() => t('approvalsNeeded', { count: props.rules?.requiredApprovals ?? 1 }))
const validity = computed(() => {
  const { validDays } = props.rules ?? {}
  if (validDays) return t('approvalValidDays', { count: validDays })
  return props.page.reviewAt && props.page.reviewAt > Date.now()
    ? t('approvalValidUntil', { date: formatDate(props.page.reviewAt) })
    : ''
})

watch(() => props.open, async (open) => {
  if (!open) return
  selected.value = []
  message.value = ''
  error.value = null
  candidates.value = []
  if (fixedReviewers.value.length) return
  loading.value = true
  try {
    candidates.value = await Api.reviewerCandidates(props.page.path)
  } catch (e) {
    error.value = friendlyError(e)
  } finally {
    loading.value = false
  }
})

function close(): void {
  if (!busy.value) emit('close')
}

async function submit(): Promise<void> {
  if (busy.value) return
  busy.value = true
  error.value = null
  try {
    await Api.submitReview({
      path: props.page.path,
      expectedUpdatedAt: props.page.updatedAt,
      reviewers: choices.value.filter((item) => selected.value.includes(keyOf(item))).map(({ type, id }) => ({ type, id })),
      message: message.value,
    })
    toast.success(t('reviewSubmittedSaved'))
    emit('submitted')
    emit('close')
  } catch (e) {
    error.value = friendlyError(e)
  } finally {
    busy.value = false
  }
}
</script>

<template>
  <ModalDialog :open="open" :title="t('submitForReview')" panel-class="card max-h-full w-full max-w-lg overflow-y-auto p-4" @close="close">
    <form class="grid gap-4" @submit.prevent="submit">
      <div>
        <h2 class="text-lg font-semibold">{{ t('submitForReview') }}</h2>
        <p class="mt-1 text-sm text-[var(--c-text-muted)]">{{ t('submitForReviewHint') }} {{ needs }} {{ validity }}</p>
      </div>
      <p v-if="fixedReviewers.length" class="text-sm">
        {{ t('reviewersByPolicy', { names: fixedReviewers.map(nameOf).join(t('listSeparator')) }) }}
      </p>
      <fieldset v-else class="grid min-w-0 gap-1.5">
        <legend class="mb-1.5 text-sm font-medium">{{ t('reviewers') }}</legend>
        <Skeleton v-if="loading" :label="t('loading')" :lines="2" />
        <div v-else-if="choices.length" class="max-h-48 overflow-y-auto rounded-md border border-[var(--c-border)] p-1">
          <label v-for="item in choices" :key="keyOf(item)" class="flex items-center gap-2 rounded px-2 py-1.5 text-sm hover:bg-[var(--c-surface-muted)]">
            <input v-model="selected" type="checkbox" :value="keyOf(item)" />
            <span class="min-w-0 break-words">{{ nameOf(item) }}</span>
          </label>
        </div>
        <p v-if="!loading" class="text-xs text-[var(--c-text-muted)]">{{ choices.length ? t('reviewersHint') : t('noReviewerCandidates') }}</p>
      </fieldset>
      <FormField :label="t('messageToReviewers')" for-id="review-message">
        <textarea id="review-message" v-model="message" class="input" rows="3" maxlength="2000"></textarea>
      </FormField>
      <p v-if="error" class="text-sm text-red-700 dark:text-red-400" role="alert">{{ error }}</p>
      <div class="flex flex-wrap justify-end gap-2">
        <button class="btn-ghost" type="button" :disabled="busy" @click="close">{{ t('cancel') }}</button>
        <button class="btn-primary" type="submit" :disabled="busy || loading">{{ t('submitForReview') }}</button>
      </div>
    </form>
  </ModalDialog>
</template>
