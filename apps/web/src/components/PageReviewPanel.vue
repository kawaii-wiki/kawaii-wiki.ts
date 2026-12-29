<script setup lang="ts">
import type { ReviewAction } from '@kawaii-wiki/core'
import { computed, ref } from 'vue'
import type { ExternalReviewView, PageReviewView, ReviewerView, ReviewSummary } from '@/lib/api'
import { useI18n, type MessageKey } from '@/lib/i18n'
import { reviewStateLabel } from '@/lib/labels'
import ReviewDecisionDialog from '@/components/ReviewDecisionDialog.vue'

type Decision = Exclude<ReviewAction, 'submit'>

const props = defineProps<{ path: string; view: PageReviewView }>()
const emit = defineEmits<{ submit: []; changed: [] }>()

const { formatDate, formatDateTime, t } = useI18n()
const deciding = ref<Decision | null>(null)

const decisions = [
  { action: 'approve', label: 'approve' },
  { action: 'request-changes', label: 'requestChanges' },
  { action: 'withdraw', label: 'withdrawReview' },
  { action: 'revoke', label: 'revokeApproval' },
] as const satisfies ReadonlyArray<{ action: Decision; label: MessageKey }>
const decisionLabels = {
  approved: 'decisionApproved',
  'changes-requested': 'decisionChangesRequested',
  withdrawn: 'decisionWithdrawn',
  revoked: 'decisionRevoked',
} as const satisfies Record<string, MessageKey>

const review = computed(() => props.view.review)
const details = computed(() => props.view.details)
const available = computed(() => decisions.filter(({ action }) => props.view.actions.includes(action)))
// The submitter's message and requested changes are what the next person needs to read.
const openDetails = computed(() => review.value?.state === 'in-review' || review.value?.state === 'changes-requested')

const personName = (person: { readonly name: string | null }): string => person.name ?? t('unknown')
const reviewerNames = (reviewers: readonly ReviewerView[]): string =>
  reviewers.map((item) => item.type === 'group' ? t('reviewerGroup', { name: item.name ?? item.id }) : personName(item)).join(t('listSeparator'))

const statement = ({ state, outdated, submittedAt, decidedAt, expiresAt }: ReviewSummary): string => {
  const decided = formatDate(decidedAt ?? submittedAt)
  const ends = expiresAt === null ? '' : formatDate(expiresAt)
  switch (state) {
    case 'in-review': return t('reviewSubmittedOn', { date: formatDate(submittedAt) })
    case 'changes-requested': return outdated
      ? t('reviewChangesRequestedEdited', { date: decided })
      : t('reviewChangesRequestedOn', { date: decided })
    case 'approved': return t('reviewApprovedUnpublished', { date: decided })
    case 'verified': return ends ? t('reviewApprovedUntil', { date: decided, until: ends }) : t('reviewApprovedOn', { date: decided })
    case 'expired': return t('reviewExpiredOn', { date: decided, until: ends })
    case 'draft':
      if (!outdated) return t('reviewNotApproved')
      return decidedAt === null
        ? t('reviewEditedAfterSubmission', { date: decided })
        : t('reviewEditedAfterApproval', { date: decided })
  }
}
const versionLink = (revisionId: string) => ({ path: `/_history/${props.path}`, query: { revision: revisionId } })
const externalStatement = (item: ExternalReviewView): string => {
  const values = {
    state: reviewStateLabel(item),
    origin: item.origin || t('unknown'),
    date: formatDate(item.decidedAt ?? item.submittedAt),
    names: item.approvals.map(({ name }) => name || t('unknown')).join(t('listSeparator')),
  }
  return values.names ? t('externalReviewBy', values) : t('externalReview', values)
}
</script>

<template>
  <section
    v-if="review || view.external.length"
    class="mb-4 grid gap-3 rounded-md border border-[var(--c-border)] p-3 text-sm"
    :aria-label="t('pageReview')"
  >
    <div v-if="review" class="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
      <p class="min-w-0">
        {{ statement(review) }}
        <span v-if="details && review.state === 'in-review'">{{ t('approvalProgress', { count: details.approvals, required: details.requiredApprovals }) }}</span>
        {{ ' ' }}
        <RouterLink class="accent-text underline underline-offset-2" :to="versionLink(review.revisionId)">{{ t('showReviewedVersion') }}</RouterLink>
      </p>
      <div v-if="view.actions.length" class="flex flex-wrap gap-2">
        <button
          v-for="{ action, label } in available"
          :key="action"
          :class="action === 'approve' ? 'btn-primary' : 'btn-ghost'"
          type="button"
          @click="deciding = action"
        >{{ t(label) }}</button>
        <button v-if="view.actions.includes('submit')" class="btn-ghost" type="button" @click="emit('submit')">
          {{ t('submitForReview') }}
        </button>
      </div>
    </div>

    <p v-if="details?.stalled">{{ t('reviewStalled') }}</p>
    <p v-if="view.blocked" class="text-[var(--c-text-muted)]">
      {{ view.blocked === 'author' ? t('reviewBlockedAuthor') : t('reviewBlockedDecided') }}
    </p>
    <p v-if="view.lastApproval && view.lastApproval.revisionId !== review?.revisionId">
      {{ t('lastApprovedVersion', { date: formatDate(view.lastApproval.approvedAt) }) }}
      <RouterLink class="accent-text underline underline-offset-2" :to="versionLink(view.lastApproval.revisionId)">{{ t('showApprovedVersion') }}</RouterLink>
    </p>

    <details v-if="details" :key="details.id" :open="openDetails">
      <summary class="cursor-pointer font-medium">{{ t('reviewDetails') }}</summary>
      <dl class="mt-2 grid gap-x-4 gap-y-1 sm:grid-cols-[max-content_minmax(0,1fr)]">
        <dt class="text-[var(--c-text-muted)]">{{ t('reviewSubmittedBy') }}</dt>
        <dd>{{ personName(details.submittedBy) }}</dd>
        <dt class="text-[var(--c-text-muted)]">{{ t('reviewers') }}</dt>
        <dd class="break-words">{{ details.reviewers.length ? reviewerNames(details.reviewers) : t('reviewersAnyone') }}</dd>
        <template v-if="details.separateDuties">
          <dt class="text-[var(--c-text-muted)]">{{ t('reviewAuthors') }}</dt>
          <dd class="break-words">{{ details.authors.map(personName).join(t('listSeparator')) }}</dd>
        </template>
        <template v-if="details.message">
          <dt class="text-[var(--c-text-muted)]">{{ t('reviewMessage') }}</dt>
          <dd class="whitespace-pre-line break-words">{{ details.message }}</dd>
        </template>
      </dl>
      <ul v-if="details.decisions.length" class="mt-3 grid gap-2 border-t border-[var(--c-border)] pt-3">
        <li v-for="item in details.decisions" :key="`${item.person.id}:${item.decision}`">
          <p>
            {{ t(decisionLabels[item.decision], { name: personName(item.person), date: formatDateTime(item.createdAt) }) }}
            <span v-if="!item.counts && review?.state === 'in-review'" class="text-[var(--c-text-muted)]">{{ t('approvalNotCounted') }}</span>
          </p>
          <p v-if="item.comment" class="whitespace-pre-line break-words text-[var(--c-text-muted)]">{{ item.comment }}</p>
        </li>
      </ul>
    </details>

    <div v-if="view.external.length" class="grid gap-1" :class="review ? 'border-t border-[var(--c-border)] pt-3' : ''">
      <h2 class="text-sm font-semibold">{{ t('externalReviews') }}</h2>
      <p class="text-[var(--c-text-muted)]">{{ t('externalReviewsHint') }}</p>
      <ul class="grid gap-1">
        <li v-for="(item, index) in view.external" :key="index" class="break-words">
          {{ externalStatement(item) }} {{ item.outdated ? t('externalReviewOutdated') : '' }}
        </li>
      </ul>
    </div>

    <ReviewDecisionDialog
      v-if="review"
      :path="path"
      :revision-id="review.revisionId"
      :action="deciding"
      @close="deciding = null"
      @decided="emit('changed')"
    />
  </section>
</template>
