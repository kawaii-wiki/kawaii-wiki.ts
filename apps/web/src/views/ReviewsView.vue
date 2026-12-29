<script setup lang="ts">
import { Api } from '@/lib/api'
import EmptyState from '@/components/EmptyState.vue'
import Skeleton from '@/components/Skeleton.vue'
import { useAsyncData } from '@/composables/useAsyncData'
import { useI18n } from '@/lib/i18n'
import { useAuth } from '@/stores/auth'

const auth = useAuth()
const { formatDate, t } = useI18n()
const { data: reviews, loading, error, reload } = useAsyncData(
  async () => (auth.isAuthed ? await Api.waitingReviews() : []),
  { initial: [], toastErrors: false },
)
</script>

<template>
  <div class="space-y-6">
    <div class="flex flex-wrap items-center justify-between gap-3">
      <div class="min-w-0">
        <h1 class="page-title">{{ t('waitingReviews') }}</h1>
        <p class="mt-1 text-sm text-[var(--c-text-muted)]">{{ t('waitingReviewsHint') }}</p>
      </div>
      <button v-if="auth.isAuthed" class="btn-ghost" type="button" :disabled="loading" @click="reload">{{ t('refresh') }}</button>
    </div>

    <EmptyState v-if="!auth.isAuthed" :title="t('errorUnauthorized')">
      <template #actions>
        <RouterLink class="btn-primary" :to="{ name: 'login', query: { redirect: '/_reviews' } }">{{ t('signIn') }}</RouterLink>
      </template>
    </EmptyState>
    <template v-else>
      <p v-if="error" class="text-sm text-red-600 dark:text-red-400" role="alert">{{ error }}</p>
      <Skeleton v-if="loading && !reviews.length" :label="t('loading')" :lines="4" />
      <ul v-else-if="reviews.length" class="card divide-y divide-gray-100 dark:divide-gray-800">
        <li v-for="item in reviews" :key="item.path" class="grid gap-1 px-4 py-3">
          <RouterLink class="accent-text break-words font-medium hover:underline" :to="'/' + item.path">{{ item.title }}</RouterLink>
          <p class="text-sm text-[var(--c-text-muted)]">
            {{ t('reviewSubmittedByOn', { name: item.submittedBy.name ?? t('unknown'), date: formatDate(item.submittedAt) }) }}
            {{ t('approvalProgress', { count: item.approvals, required: item.requiredApprovals }) }}
          </p>
          <p v-if="item.message" class="whitespace-pre-line break-words text-sm">{{ item.message }}</p>
        </li>
      </ul>
      <EmptyState v-else-if="!error" :title="t('noWaitingReviews')" />
    </template>
  </div>
</template>
