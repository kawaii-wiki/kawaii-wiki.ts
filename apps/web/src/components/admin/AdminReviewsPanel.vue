<script setup lang="ts">
import { REVIEW_STATES } from '@kawaii-wiki/core'
import { computed, ref } from 'vue'
import { Api, type AdminUserView, type ReviewOverview, type ReviewOverviewShow } from '@/lib/api'
import { useI18n, type MessageKey } from '@/lib/i18n'
import { reviewStateLabel, statusLabel } from '@/lib/labels'
import ReviewBadge from '@/components/ReviewBadge.vue'
import SegmentedControl from '@/components/SegmentedControl.vue'
import Skeleton from '@/components/Skeleton.vue'
import { useAsyncData } from '@/composables/useAsyncData'
import AdminAsyncState from './AdminAsyncState.vue'

const PAGE_SIZE = 25

const { formatDate, t } = useI18n()
const show = ref<ReviewOverviewShow>('stale')
const state = ref('')
const spaceKey = ref('')
const ownerId = ref('')
const offset = ref(0)
const people = ref<AdminUserView[]>([])

const groups = [
  { value: 'stale', label: 'reviewsStale' },
  { value: 'unverified', label: 'reviewsUnverified' },
  { value: 'verified', label: 'verified' },
  { value: 'all', label: 'reviewsAll' },
] as const satisfies ReadonlyArray<{ value: ReviewOverviewShow; label: MessageKey }>

const { data, loading, error, reload } = useAsyncData<ReviewOverview>(async () => {
  if (!people.value.length) people.value = await Api.adminUsers().catch(() => [])
  return await Api.adminReviews({
    show: show.value,
    state: state.value || undefined,
    spaceKey: spaceKey.value || undefined,
    ownerId: ownerId.value || undefined,
    limit: PAGE_SIZE,
    offset: offset.value,
  })
})

const showOptions = computed(() => groups.map(({ value, label }) => ({
  value,
  label: data.value ? t('labelWithCount', { label: t(label), count: data.value.counts[value] }) : t(label),
})))
const pages = computed(() => data.value?.pages ?? [])
const total = computed(() => data.value?.total ?? 0)
const pageNumber = computed(() => Math.floor(offset.value / PAGE_SIZE) + 1)
const canNext = computed(() => offset.value + PAGE_SIZE < total.value)

function load(nextOffset = 0): void {
  offset.value = Math.max(0, nextOffset)
  void reload()
}

function showGroup(value: string): void {
  show.value = groups.find((group) => group.value === value)?.value ?? 'all'
  load()
}
</script>

<template>
  <section>
    <div class="mb-3 flex flex-wrap items-center justify-between gap-3">
      <h2 class="text-lg font-semibold">{{ t('adminReviews') }}</h2>
      <button class="btn-ghost" type="button" :disabled="loading" @click="load(offset)">
        {{ loading ? t('loading') : t('refresh') }}
      </button>
    </div>
    <p class="mb-3 text-sm text-[var(--c-text-muted)]">{{ t('adminReviewsHint') }}</p>
    <SegmentedControl class="mb-3 max-w-full flex-wrap" :model-value="show" :options="showOptions" :label="t('pagesShown')" @update:model-value="showGroup" />
    <form class="mb-3 flex flex-wrap items-center gap-2" @submit.prevent="load()">
      <select v-model="state" class="input w-auto max-w-full text-sm" :aria-label="t('reviewState')">
        <option value="">{{ t('anyReviewState') }}</option>
        <option value="none">{{ t('neverReviewed') }}</option>
        <option v-for="option in REVIEW_STATES" :key="option" :value="option">{{ reviewStateLabel({ state: option, outdated: false }) }}</option>
      </select>
      <select v-model="ownerId" class="input w-auto max-w-full text-sm" :aria-label="t('pageOwner')">
        <option value="">{{ t('anyOwner') }}</option>
        <option v-for="person in people" :key="person.id" :value="person.id">{{ person.name }}</option>
      </select>
      <input v-model.trim="spaceKey" class="input w-44 max-w-full text-sm" :placeholder="t('spaceFilter')" :aria-label="t('spaceFilter')" />
      <button class="btn-primary" type="submit" :disabled="loading">{{ t('apply') }}</button>
    </form>
    <AdminAsyncState :error="error" :loading="loading" @retry="load(offset)" />
    <div class="card overflow-x-auto" role="region" tabindex="0" :aria-label="t('pages')">
      <table class="w-full text-sm">
        <thead class="border-b border-[var(--c-border)] text-left text-[var(--c-text-muted)]">
          <tr>
            <th class="p-3 font-medium">{{ t('page') }}</th>
            <th class="p-3 font-medium">{{ t('pageReview') }}</th>
            <th class="p-3 font-medium">{{ t('pageOwner') }}</th>
            <th class="p-3 font-medium">{{ t('validUntil') }}</th>
            <th class="p-3 font-medium">{{ t('updatedColumn') }}</th>
          </tr>
        </thead>
        <tbody>
          <tr v-if="loading && !pages.length">
            <td class="p-3" colspan="5"><Skeleton :label="t('loadingPages')" :lines="3" /></td>
          </tr>
          <tr v-else-if="!pages.length">
            <td class="p-3 text-[var(--c-text-muted)]" colspan="5">{{ t('noPagesMatchFilters') }}</td>
          </tr>
          <tr v-for="page in pages" :key="page.path" class="border-b border-[var(--c-border)] last:border-0">
            <td class="p-3">
              <RouterLink class="accent-text font-medium hover:underline" :to="'/' + page.path">{{ page.title }}</RouterLink>
              <div class="break-all font-mono text-xs text-[var(--c-text-muted)]">/{{ page.path }}</div>
            </td>
            <td class="p-3">
              <ReviewBadge v-if="page.review" :review="page.review" />
              <span v-else class="text-[var(--c-text-muted)]">{{ t('neverReviewed') }}</span>
              <div class="mt-1 text-xs text-[var(--c-text-muted)]">{{ t('statusOfPage', { status: statusLabel(page.status) }) }}</div>
            </td>
            <td class="p-3 text-[var(--c-text-muted)]">{{ page.owner ? page.owner.name ?? t('unknown') : t('none') }}</td>
            <td class="p-3 text-[var(--c-text-muted)]">
              <template v-if="page.review?.expiresAt">{{ formatDate(page.review.expiresAt) }}</template>
              <template v-else-if="page.reviewAt">{{ t('review', { date: formatDate(page.reviewAt) }) }}</template>
              <template v-else>{{ t('noEndDate') }}</template>
            </td>
            <td class="p-3 text-[var(--c-text-muted)]">{{ formatDate(page.updatedAt) }}</td>
          </tr>
        </tbody>
      </table>
    </div>
    <div class="mt-3 flex flex-wrap items-center justify-between gap-3 text-sm text-[var(--c-text-muted)]">
      <span>{{ t('pageListSummary', { count: total, page: pageNumber }) }}</span>
      <div class="flex gap-2">
        <button class="btn-ghost" type="button" :disabled="!offset || loading" @click="load(offset - PAGE_SIZE)">{{ t('previous') }}</button>
        <button class="btn-ghost" type="button" :disabled="!canNext || loading" @click="load(offset + PAGE_SIZE)">{{ t('next') }}</button>
      </div>
    </div>
  </section>
</template>
