<script setup lang="ts">
import { friendlyError } from '@/lib/friendlyErrors'
import { ref } from 'vue'
import { Api, type AdminStats, type AnalyticsSummary, type SearchIndexStatus } from '@/lib/api'
import Skeleton from '@/components/Skeleton.vue'
import { useDialogs } from '@/composables/useDialogs'
import { useAsyncData } from '@/composables/useAsyncData'
import { useI18n } from '@/lib/i18n'

const stats = ref<AdminStats | null>(null)
const analytics = ref<AnalyticsSummary | null>(null)
const searchIndex = ref<SearchIndexStatus | null>(null)
const rebuilding = ref(false)
const dialogs = useDialogs()
const { t } = useI18n()

const { loading, error, reload: load } = useAsyncData(async () => {
  const [nextStats, nextAnalytics, nextSearchIndex] = await Promise.all([
      Api.adminStats(),
      Api.adminAnalytics(),
      Api.adminSearchIndex(),
  ])
  stats.value = nextStats
  analytics.value = nextAnalytics
  searchIndex.value = nextSearchIndex
})

function percent(value: number): string {
  return `${Math.round(value * 100)}%`
}

async function rebuildSearchIndex(): Promise<void> {
  const external = searchIndex.value?.backend === 'elasticsearch'
  const message = external
    ? t('rebuildElasticsearchConfirm')
    : t('rebuildTrigramConfirm')
  if (!await dialogs.confirm({ message, confirmLabel: external ? t('rebuildElasticsearch') : t('rebuildTrigram') })) return
  rebuilding.value = true
  error.value = null
  try {
    searchIndex.value = await Api.adminRebuildSearchIndex('trigram')
  } catch (e) {
    error.value = friendlyError(e)
  } finally {
    rebuilding.value = false
  }
}

</script>

<template>
  <section class="space-y-6">
    <h2 class="text-xl font-semibold">{{ t('adminStats') }}</h2>
    <p v-if="error" class="text-sm text-red-600 dark:text-red-400">{{ error }}</p>
    <Skeleton v-if="loading" :label="t('loadingStats')" title :lines="4" />
    <div v-if="stats" class="grid grid-cols-3 gap-4 max-w-xl">
      <div class="card p-4">
        <div class="text-2xl font-bold">{{ stats.users }}</div>
        <div class="text-sm text-[var(--c-text-muted)] mt-1">{{ t('adminUsers') }}</div>
      </div>
      <div class="card p-4">
        <div class="text-2xl font-bold">{{ stats.pages }}</div>
        <div class="text-sm text-[var(--c-text-muted)] mt-1">{{ t('pages') }}</div>
      </div>
      <div class="card p-4">
        <div class="text-2xl font-bold">{{ stats.revisions }}</div>
        <div class="text-sm text-[var(--c-text-muted)] mt-1">{{ t('totalRevisions') }}</div>
      </div>
    </div>
    <div v-if="searchIndex" class="max-w-xl">
      <h2 class="text-lg font-semibold mb-3">{{ t('searchIndex') }}</h2>
      <div class="card p-4 space-y-3">
        <div class="grid sm:grid-cols-2 gap-3 text-sm">
          <div>
            <div class="text-[var(--c-text-muted)]">{{ t('backend') }}</div>
            <div class="font-mono">{{ searchIndex.backend }}</div>
          </div>
          <div>
            <div class="text-[var(--c-text-muted)]">{{ t('currentTokenizer') }}</div>
            <div class="font-mono">{{ searchIndex.tokenizer }}</div>
          </div>
          <div>
            <div class="text-[var(--c-text-muted)]">{{ t('configuredTokenizer') }}</div>
            <div class="font-mono">{{ searchIndex.configuredTokenizer }}</div>
          </div>
          <div>
            <div class="text-[var(--c-text-muted)]">{{ t('cjkPages') }}</div>
            <div>{{ searchIndex.cjkPages }} / {{ searchIndex.totalPages }} ({{ percent(searchIndex.cjkPageRatio) }})</div>
          </div>
          <div>
            <div class="text-[var(--c-text-muted)]">{{ t('cjkCharacters') }}</div>
            <div>{{ searchIndex.cjkCharacters }} / {{ searchIndex.indexedCharacters }} ({{ percent(searchIndex.cjkCharacterRatio) }})</div>
          </div>
        </div>
        <p v-if="searchIndex.needsTrigram" class="rounded-md border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-900 dark:border-amber-900 dark:bg-amber-950 dark:text-amber-100">
          {{ t('cjkRebuildHint') }}
        </p>
        <button class="btn-primary" type="button" :disabled="rebuilding" @click="rebuildSearchIndex">
          {{ rebuilding ? t('rebuilding') : searchIndex.backend === 'elasticsearch' ? t('rebuildElasticsearch') : t('rebuildTrigram') }}
        </button>
      </div>
    </div>
    <div v-if="analytics" class="max-w-xl">
      <h2 class="text-lg font-semibold mb-3">{{ t('insights') }}</h2>
      <div class="card p-4">
        <div class="text-2xl font-bold">{{ analytics.totalViews }}</div>
        <div class="text-sm text-[var(--c-text-muted)] mt-1">{{ t('totalPageViews') }}</div>
        <div v-if="analytics.topPages.length" class="mt-4 space-y-2">
          <RouterLink
            v-for="page in analytics.topPages"
            :key="page.path"
            :to="'/' + page.path"
            class="flex items-center justify-between gap-3 rounded-md px-2 py-1 hover:bg-gray-100 dark:hover:bg-gray-800"
          >
            <span class="truncate font-mono text-sm">/{{ page.path }}</span>
            <span class="text-sm text-[var(--c-text-muted)]">{{ page.views }}</span>
          </RouterLink>
        </div>
      </div>
    </div>
  </section>
</template>
