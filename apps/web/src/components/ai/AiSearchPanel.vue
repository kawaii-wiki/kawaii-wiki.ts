<script setup lang="ts">
import { onBeforeUnmount, ref, watch } from 'vue'
import { AI_QUESTION_MAX_CHARS } from '@kawaii-wiki/core'
import { Api, type AiSearchResult } from '@/lib/api'
import { friendlyError } from '@/lib/friendlyErrors'
import { useI18n, type MessageKey } from '@/lib/i18n'
import { useAiStatus } from '@/composables/useAiStatus'
import AiProviderNotice from './AiProviderNotice.vue'

const props = defineProps<{ query: string; spaceKey: string; pathPrefix: string }>()
const { t } = useI18n()
const status = useAiStatus()
const found = ref<AiSearchResult | null>(null)
const busy = ref(false)
const error = ref<string | null>(null)
let request: AbortController | null = null

const matches = { words: 'aiMatchWords', meaning: 'aiMatchMeaning', both: 'aiMatchBoth' } as const satisfies Record<string, MessageKey>

function clear(): void {
  request?.abort()
  request = null
  busy.value = false
  found.value = null
  error.value = null
}

/** Sent only when asked for: typing alone gives nothing to a provider. */
async function search(): Promise<void> {
  clear()
  const q = props.query.trim().slice(0, AI_QUESTION_MAX_CHARS)
  if (!q) return
  const mine = new AbortController()
  request = mine
  busy.value = true
  try {
    const result = await Api.aiSearch({
      q,
      ...(props.spaceKey ? { spaceKey: props.spaceKey } : {}),
      ...(props.pathPrefix ? { pathPrefix: props.pathPrefix } : {}),
    }, mine.signal)
    if (request === mine) found.value = result
  } catch (cause) {
    if (request === mine) error.value = friendlyError(cause)
  } finally {
    if (request === mine) busy.value = false
  }
}

watch(() => [props.query, props.spaceKey, props.pathPrefix], clear)
onBeforeUnmount(clear)
</script>

<template>
  <section v-if="status?.available && query.trim()" class="mb-5">
    <div class="flex flex-wrap gap-2">
      <button v-if="status.embedding" class="btn-ghost" type="button" :disabled="busy" @click="search">{{ t('aiSearchMeaning') }}</button>
      <RouterLink class="btn-ghost" :to="{ path: '/_ask', query: { q: query.trim() } }">{{ t('aiAskWiki') }}</RouterLink>
    </div>
    <AiProviderNotice v-if="status.embedding" class="mt-1 text-sm text-[var(--c-text-muted)]" :provider="status.embedding" sentence="aiSearchSends" />
    <p v-if="busy" class="mt-2 text-sm text-[var(--c-text-muted)]" role="status">{{ t('searching') }}</p>
    <p v-if="error" class="mt-2 text-sm text-red-700 dark:text-red-400" role="alert">{{ error }}</p>
    <div v-if="found" class="mt-3 border-b border-[var(--c-border)] pb-4" aria-live="polite">
      <h2 class="font-semibold">{{ t('aiSearchResults') }}</h2>
      <p v-if="!found.byMeaning" class="text-sm text-[var(--c-text-muted)]">{{ t('aiSearchWordsOnly') }}</p>
      <p v-if="!found.hits.length" class="mt-1 text-sm text-[var(--c-text-muted)]">{{ t('aiSearchNothing') }}</p>
      <ul class="mt-2 space-y-3">
        <li v-for="hit in found.hits" :key="hit.path">
          <RouterLink class="accent-text break-words font-semibold" :to="'/' + hit.path">{{ hit.title }}</RouterLink>
          <div class="break-all font-mono text-xs text-[var(--c-text-muted)]">/{{ hit.path }}</div>
          <p class="break-words text-sm">{{ hit.snippet }}</p>
          <p class="text-xs text-[var(--c-text-muted)]">{{ t(matches[hit.match]) }}</p>
        </li>
      </ul>
    </div>
  </section>
</template>
