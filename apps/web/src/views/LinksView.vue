<script setup lang="ts">
import { computed } from 'vue'
import { Api, type BrokenLink } from '@/lib/api'
import Skeleton from '@/components/Skeleton.vue'
import { useAsyncData } from '@/composables/useAsyncData'
import { useI18n } from '@/lib/i18n'

const { t } = useI18n()
const { data: links, loading, error, reload: load } = useAsyncData<BrokenLink[]>(Api.brokenLinks, { initial: [] })

// Group broken targets by the missing page so the same dead link isn't repeated.
const byTarget = computed(() => {
  const map = new Map<string, BrokenLink[]>()
  for (const link of links.value) {
    const list = map.get(link.target) ?? []
    list.push(link)
    map.set(link.target, list)
  }
  return [...map.entries()].sort((a, b) => b[1].length - a[1].length || a[0].localeCompare(b[0]))
})
</script>

<template>
  <div class="space-y-6">
    <div class="flex flex-wrap items-center justify-between gap-3">
      <div>
        <h1 class="page-title">{{ t('brokenLinks') }}</h1>
        <p class="mt-1 text-sm text-[var(--c-text-muted)]">{{ t('brokenLinksDescription') }}</p>
      </div>
      <button class="btn-ghost" type="button" :disabled="loading" @click="load">{{ t('refresh') }}</button>
    </div>

    <p v-if="error" class="text-sm text-red-700 dark:text-red-400">{{ error }}</p>
    <Skeleton v-if="loading" :label="t('loadingBrokenLinks')" :lines="4" />

    <div v-if="byTarget.length" class="space-y-4">
      <div v-for="[target, sources] in byTarget" :key="target" class="card p-4">
        <div class="flex flex-wrap items-center justify-between gap-2">
          <div class="min-w-0 font-mono text-sm">
            <span class="text-red-700 dark:text-red-400">/{{ target }}</span>
            <span class="ml-2 text-xs text-[var(--c-text-muted)]">{{ t('linkCount', { count: sources.length }) }}</span>
          </div>
          <RouterLink class="btn-ghost" :to="'/' + target">{{ t('createPage') }}</RouterLink>
        </div>
        <div class="mt-2 flex flex-wrap gap-x-3 gap-y-1 text-sm text-[var(--c-text-muted)]">
          <span class="text-xs uppercase tracking-wide text-[var(--c-text-muted)]">{{ t('linkedFrom') }}</span>
          <RouterLink v-for="source in sources" :key="source.path" class="quiet-link" :to="'/' + source.path">
            {{ source.title || source.path }}
          </RouterLink>
        </div>
      </div>
    </div>

    <p v-if="!loading && !links.length" class="text-[var(--c-text-muted)]">{{ t('noBrokenLinks') }}</p>
  </div>
</template>
