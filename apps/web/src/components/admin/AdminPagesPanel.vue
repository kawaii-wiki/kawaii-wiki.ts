<script setup lang="ts">
import { friendlyError } from '@/lib/friendlyErrors'
import { computed, ref } from 'vue'
import { Api, type AdminPageView } from '@/lib/api'
import { usePages } from '@/stores/pages'
import { useI18n } from '@/lib/i18n'
import { pageStatuses, statusLabel } from '@/lib/labels'
import StatusBadge from '@/components/StatusBadge.vue'
import Skeleton from '@/components/Skeleton.vue'
import { useDialogs } from '@/composables/useDialogs'
import { useAsyncData } from '@/composables/useAsyncData'
import AdminAsyncState from './AdminAsyncState.vue'
import { syncedImpactLine, withImpact } from '@/lib/syncedImpact'

const PAGE_SIZE = 25

const pages = ref<AdminPageView[]>([])
const total = ref(0)
const offset = ref(0)
const status = ref('')
const label = ref('')
const spaceKey = ref('')
const authorId = ref('')
const pagesStore = usePages()
const { formatDateTime, t } = useI18n()
const dialogs = useDialogs()

const pageNumber = computed(() => Math.floor(offset.value / PAGE_SIZE) + 1)
const canPrev = computed(() => offset.value > 0)
const canNext = computed(() => offset.value + PAGE_SIZE < total.value)

const labelsFor = (page: AdminPageView): string[] => page.labels

const { loading, error, reload } = useAsyncData(async () => {
    const result = await Api.adminPages({
      limit: PAGE_SIZE,
      offset: offset.value,
      status: status.value || undefined,
      label: label.value || undefined,
      spaceKey: spaceKey.value || undefined,
      authorId: authorId.value || undefined,
    })
    pages.value = result.pages
    total.value = result.total
    offset.value = result.offset
    return result
})

async function load(reset = false): Promise<void> {
  if (reset) offset.value = 0
  await reload()
}

async function archivePage(page: AdminPageView): Promise<void> {
  const message = withImpact(t('archivePathConfirm', { path: page.path }), await syncedImpactLine([page.path], 'syncedImpactGone'))
  if (!await dialogs.confirm({ title: t('archive'), message, confirmLabel: t('archive') })) return
  error.value = null
  try {
    await Api.archivePage(page.path)
    await Promise.all([load(), pagesStore.refresh()])
  } catch (e) {
    error.value = friendlyError(e)
  }
}

async function deletePage(page: AdminPageView): Promise<void> {
  const message = withImpact(t('trashPathConfirm', { path: page.path }), await syncedImpactLine([page.path], 'syncedImpactGone'))
  if (!await dialogs.confirm({ title: t('moveToTrash'), message, danger: true, confirmLabel: t('moveToTrash') })) return
  error.value = null
  try {
    await Api.deletePage(page.path)
    await Promise.all([load(), pagesStore.refresh()])
  } catch (e) {
    error.value = friendlyError(e)
  }
}

function previousPage(): void {
  if (!canPrev.value) return
  offset.value = Math.max(0, offset.value - PAGE_SIZE)
  void load()
}

function nextPage(): void {
  if (!canNext.value) return
  offset.value += PAGE_SIZE
  void load()
}

</script>

<template>
  <section>
    <div class="mb-3 flex flex-wrap items-center justify-between gap-3">
      <h2 class="text-lg font-semibold">{{ t('pages') }}</h2>
      <button class="btn-ghost" type="button" :disabled="loading" @click="load()">
        {{ loading ? t('loading') : t('refresh') }}
      </button>
    </div>
    <form class="mb-3 flex flex-wrap items-center gap-2" @submit.prevent="load(true)">
      <select v-model="status" class="input h-9 w-40 text-sm" :aria-label="t('pageStatus')">
        <option value="">{{ t('anyStatus') }}</option>
        <option v-for="option in pageStatuses" :key="option" :value="option">{{ statusLabel(option) }}</option>
      </select>
      <input v-model.trim="label" class="input h-9 w-44 text-sm" :placeholder="t('label')" :aria-label="t('label')" />
      <input v-model.trim="spaceKey" class="input h-9 w-44 text-sm" :placeholder="t('spaceFilter')" :aria-label="t('spaceFilter')" />
      <input v-model.trim="authorId" class="input h-9 w-56 text-sm" :placeholder="t('authorUserId')" :aria-label="t('authorUserId')" />
      <button class="btn-primary" type="submit" :disabled="loading">{{ t('apply') }}</button>
    </form>
    <AdminAsyncState :error="error" :loading="loading" @retry="load()" />
    <div class="card overflow-hidden">
      <table class="w-full text-sm">
        <thead class="text-left text-[var(--c-text-muted)] border-b border-[var(--c-border)]">
          <tr>
            <th class="p-3 font-medium">{{ t('page') }}</th>
            <th class="p-3 font-medium">{{ t('status') }}</th>
            <th class="p-3 font-medium">{{ t('labels') }}</th>
            <th class="p-3 font-medium">{{ t('author') }}</th>
            <th class="p-3 font-medium">{{ t('updatedColumn') }}</th>
            <th class="p-3 font-medium w-60">{{ t('actions') }}</th>
          </tr>
        </thead>
        <tbody>
          <tr v-if="loading && !pages.length">
            <td class="p-3" colspan="6"><Skeleton :label="t('loadingPages')" :lines="3" /></td>
          </tr>
          <tr v-else-if="!pages.length">
            <td class="p-3 text-[var(--c-text-muted)]" colspan="6">{{ t('noPagesMatchFilters') }}</td>
          </tr>
          <tr v-for="page in pages" :key="page.path" class="border-b border-[var(--c-border)] last:border-0">
            <td class="p-3">
              <div class="font-medium">{{ page.title }}</div>
              <div class="text-xs font-mono text-[var(--c-text-muted)]">/{{ page.path }}</div>
              <div class="mt-1 text-xs text-[var(--c-text-muted)]">{{ page.spaceKey }} · {{ page.locale }}</div>
            </td>
            <td class="p-3">
              <StatusBadge :status="page.status" />
            </td>
            <td class="p-3">
              <div class="flex flex-wrap gap-1">
                <span
                  v-for="item in labelsFor(page)"
                  :key="item"
                  class="accent-chip rounded px-2 py-0.5 text-xs"
                >
                  #{{ item }}
                </span>
                <span v-if="!labelsFor(page).length" class="text-xs text-[var(--c-text-muted)]">{{ t('none') }}</span>
              </div>
            </td>
            <td class="p-3 text-[var(--c-text-muted)]">
              <div>{{ page.authorName || t('unknown') }}</div>
              <div v-if="page.authorId" class="text-xs font-mono">{{ page.authorId }}</div>
            </td>
            <td class="p-3 text-[var(--c-text-muted)]">{{ formatDateTime(page.updatedAt) }}</td>
            <td class="p-3">
              <div class="flex flex-wrap gap-2">
                <RouterLink class="btn-ghost py-1 text-xs" :to="'/' + page.path">{{ t('view') }}</RouterLink>
                <RouterLink class="btn-ghost py-1 text-xs" :to="'/_edit/' + page.path">{{ t('edit') }}</RouterLink>
                <button class="btn-ghost py-1 text-xs" type="button" @click="archivePage(page)">{{ t('archive') }}</button>
                <button class="btn-danger py-1 text-xs" type="button" @click="deletePage(page)">{{ t('delete') }}</button>
              </div>
            </td>
          </tr>
        </tbody>
      </table>
    </div>
    <div class="mt-3 flex flex-wrap items-center justify-between gap-3 text-sm text-[var(--c-text-muted)]">
      <span>{{ t('pageListSummary', { count: total, page: pageNumber }) }}</span>
      <div class="flex gap-2">
        <button class="btn-ghost" type="button" :disabled="!canPrev || loading" @click="previousPage">{{ t('previous') }}</button>
        <button class="btn-ghost" type="button" :disabled="!canNext || loading" @click="nextPage">{{ t('next') }}</button>
      </div>
    </div>
  </section>
</template>
