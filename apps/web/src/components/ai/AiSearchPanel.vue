<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import { AI_QUESTION_MAX_CHARS } from '@kawaii-wiki/core'
import { Api, type AiSearchResult } from '@/lib/api'
import { sourceRoute } from '@/lib/aiSources'
import { friendlyError } from '@/lib/friendlyErrors'
import { useI18n } from '@/lib/i18n'
import { useAiStatus } from '@/composables/useAiStatus'
import AiProviderNotice from './AiProviderNotice.vue'

const props = defineProps<{
  query: string
  spaceKey: string
  pathPrefix: string
  /** False while the search has filters that a search by meaning cannot follow. */
  meaningOffered: boolean
  /** The words found nothing, so this is the way on. */
  prominent: boolean
}>()
const { t } = useI18n()
const status = useAiStatus()
/** More would push what the words found off the screen. */
const SHOWN = 5
const found = ref<AiSearchResult | null>(null)
const all = ref(false)
const busy = ref(false)
const error = ref<string | null>(null)
let request: AbortController | null = null
/** Until the view has its words again, after coming back to it. */
let restoring = true

const asked = computed(() => JSON.stringify([props.query, props.spaceKey, props.pathPrefix]))
const meaning = computed(() => Boolean(status.value?.embedding) && props.meaningOffered)
const hits = computed(() => (all.value ? found.value?.hits : found.value?.hits.slice(0, SHOWN)) ?? [])

function clear(): void {
  request?.abort()
  request = null
  busy.value = false
  found.value = null
  all.value = false
  error.value = null
}

function stop(): void {
  request?.abort()
  request = null
  busy.value = false
}

/** Sent only when asked for: typing alone gives nothing to a provider. */
async function search(): Promise<void> {
  // What was found before stays until there is something to put in its place.
  stop()
  error.value = null
  const q = props.query.trim().slice(0, AI_QUESTION_MAX_CHARS)
  if (!q) return
  const mine = new AbortController()
  request = mine
  busy.value = true
  const here = asked.value
  try {
    const result = await Api.aiSearch({
      q,
      ...(props.spaceKey ? { spaceKey: props.spaceKey } : {}),
      ...(props.pathPrefix ? { pathPrefix: props.pathPrefix } : {}),
    }, mine.signal)
    if (request !== mine) return
    found.value = result
    // Kept with this entry of the history only, so that "back" shows it again. The search
    // runs again then, with the rights of that moment.
    window.history.replaceState({ ...window.history.state, aiSearch: here }, '')
  } catch (cause) {
    if (request === mine) error.value = friendlyError(cause)
  } finally {
    if (request === mine) busy.value = false
  }
}

watch(asked, (value) => {
  clear()
  if (restoring && props.meaningOffered && window.history.state?.aiSearch === value) void search()
  if (props.query) restoring = false
}, { immediate: true })
watch(() => props.meaningOffered, (offered) => {
  if (!offered) clear()
})
onBeforeUnmount(clear)
</script>

<template>
  <section v-if="status?.available && status.spaces.length && query.trim()" class="mb-5">
    <div class="flex flex-wrap gap-2">
      <button v-if="meaning" :class="prominent ? 'btn-primary' : 'btn-ghost'" type="button" :disabled="busy" @click="search">
        {{ t('aiSearchMeaning') }}
      </button>
      <RouterLink
        :class="prominent && !meaning ? 'btn-primary' : 'btn-ghost'"
        :to="{ path: '/_ask', query: { q: query.trim(), ...(spaceKey ? { space: spaceKey } : {}) } }"
      >
        {{ t('aiAskWiki') }}
      </RouterLink>
      <button v-if="busy" class="btn-ghost" type="button" @click="stop">{{ t('aiStop') }}</button>
    </div>
    <AiProviderNotice v-if="meaning && status.embedding" class="mt-1 text-sm text-[var(--c-text-muted)]" :provider="status.embedding" sentence="aiSearchSends" />
    <p v-if="busy" class="mt-2 text-sm text-[var(--c-text-muted)]" role="status">{{ t('searching') }}</p>
    <p v-if="error" class="mt-2 text-sm text-red-700 dark:text-red-400" role="alert">{{ error }}</p>
    <div v-if="found" class="mt-3 border-b border-[var(--c-border)] pb-4" aria-live="polite">
      <h2 class="font-semibold">{{ t('aiSearchResults') }}</h2>
      <p v-if="!found.hits.length" class="mt-1 text-sm text-[var(--c-text-muted)]">{{ t('aiSearchNothing') }}</p>
      <p v-else-if="!found.byMeaning" class="text-sm text-[var(--c-text-muted)]">{{ t('aiSearchWordsOnly') }}</p>
      <ul class="mt-2 space-y-3">
        <li v-for="hit in hits" :key="hit.path">
          <div class="flex flex-wrap gap-x-2">
            <RouterLink class="accent-text min-w-0 break-words font-semibold" :to="sourceRoute(hit)">{{ hit.title }}</RouterLink>
            <span v-if="hit.draft" class="text-sm font-semibold text-amber-700 dark:text-amber-400">{{ t('aiDraft') }}</span>
          </div>
          <div class="break-all font-mono text-xs text-[var(--c-text-muted)]">/{{ hit.path }}</div>
          <p class="break-words text-sm">{{ hit.snippet }}</p>
        </li>
      </ul>
      <button v-if="found.hits.length > hits.length" class="btn-ghost mt-3" type="button" @click="all = true">
        {{ t('aiShowMore', { count: found.hits.length - hits.length }) }}
      </button>
    </div>
  </section>
</template>
