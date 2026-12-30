<script setup lang="ts">
import { friendlyError } from '@/lib/friendlyErrors'
import { computed, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { Api, type SharedPage } from '@/lib/api'
import { setPageMeta } from '@/lib/meta'
import { useI18n } from '@/lib/i18n'
import { useMarkdownFeatures } from '@/composables/useMarkdownFeatures'
import { vMarkdownEnhance } from '@/lib/markdownEnhance'
import { SHARED_ROUTE, vSharedContent, type SharedContent } from '@/lib/sharedContent'
import Skeleton from '@/components/Skeleton.vue'

const route = useRoute()
const router = useRouter()
const { t } = useI18n()
const { markdownFeatures } = useMarkdownFeatures()

const shared = ref<SharedPage | null>(null)
const loading = ref(false)
const error = ref<string | null>(null)
const token = computed(() => String(route.params.token ?? ''))
const pageId = computed(() => String(route.params.pageId ?? '') || undefined)
const page = computed(() => shared.value?.page ?? null)

const routeOf = (id?: string): string => `/_share/${encodeURIComponent(token.value)}${id ? `/${encodeURIComponent(id)}` : ''}`

/** The pages of the link in the order of the tree, each with how deep it lies below the shared one. */
const tree = computed(() => {
  const found = shared.value
  if (!found?.pages.length) return []
  const byParent = Map.groupBy(found.pages, (entry) => entry.parentId)
  const rows: Array<{ id?: string; title: string; icon: string; depth: number }> = [
    { title: found.root.title, icon: found.root.icon, depth: 0 },
  ]
  const visit = (parentId: string | null, depth: number): void => {
    for (const entry of byParent.get(parentId) ?? []) {
      rows.push({ id: entry.id, title: entry.title, icon: entry.icon, depth })
      visit(entry.id, depth + 1)
    }
  }
  visit(null, 1)
  return rows
})

const content = computed<SharedContent | null>(() => {
  const found = shared.value
  if (!found) return null
  return {
    html: found.page.renderedHtml,
    token: token.value,
    routes: new Map([
      [found.root.path, routeOf()],
      ...found.pages.map((entry): [string, string] => [entry.path, routeOf(entry.id)]),
    ]),
  }
})

async function load(): Promise<void> {
  const wanted = [token.value, pageId.value] as const
  if (!wanted[0]) return
  const isStale = (): boolean => wanted[0] !== token.value || wanted[1] !== pageId.value
  loading.value = true
  error.value = null
  try {
    const found = await Api.sharedPage(...wanted)
    if (isStale()) return
    shared.value = found
    setPageMeta(found.page)
  } catch (e) {
    if (isStale()) return
    shared.value = null
    error.value = friendlyError(e)
  } finally {
    if (!isStale()) loading.value = false
  }
}

/** A link to another page of the same public link is followed without loading the app again. */
function follow(event: MouseEvent): void {
  const link = (event.target as Element).closest(`a[${SHARED_ROUTE}]`)
  if (!link || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
  event.preventDefault()
  void router.push(link.getAttribute('href')!)
}

watch([token, pageId], load, { immediate: true })
</script>

<template>
  <main class="min-h-screen bg-[var(--c-surface-muted)] text-[var(--c-text)]">
    <div class="mx-auto flex flex-col gap-8 px-5 py-10 sm:py-14" :class="tree.length ? 'max-w-5xl lg:flex-row' : 'max-w-3xl'">
      <nav v-if="tree.length" class="min-w-0 shrink-0 lg:w-60" :aria-label="t('sharedPages')">
        <h2 class="mb-2 text-sm font-semibold">{{ t('sharedPages') }}</h2>
        <ul class="flex flex-col gap-0.5">
          <li v-for="row in tree" :key="row.id ?? ''" class="min-w-0" :style="{ paddingLeft: row.depth * 0.75 + 'rem' }">
            <RouterLink
              :to="routeOf(row.id)"
              class="page-tree-row"
              :class="{ 'page-tree-row-active': row.id === pageId }"
              :aria-current="row.id === pageId ? 'page' : undefined"
            >
              <span v-if="row.icon" class="shrink-0" aria-hidden="true">{{ row.icon }}</span>
              <span class="min-w-0 truncate" :title="row.title">{{ row.title }}</span>
            </RouterLink>
          </li>
        </ul>
      </nav>

      <article class="min-w-0 max-w-3xl flex-1">
        <Skeleton v-if="loading" :label="t('loading')" title :lines="5" />

        <div v-else-if="page && content">
          <div class="mb-6 border-b border-[var(--c-border)] pb-5">
            <p class="accent-text mb-2 text-xs font-semibold uppercase tracking-wide">
              {{ t('sharedPage') }}
            </p>
            <h1 class="page-title break-words">{{ page.title }}</h1>
            <p class="mt-2 break-all font-mono text-sm text-[var(--c-text-muted)]">/{{ page.path }}</p>
          </div>
          <div
            v-shared-content="content"
            v-markdown-enhance="markdownFeatures"
            class="prose max-w-none dark:prose-invert"
            @click="follow"
          ></div>
        </div>

        <div v-else class="rounded border border-[var(--c-border)] bg-[var(--c-surface)] p-6 shadow-sm">
          <h1 class="page-title">{{ t('sharedPageUnavailable') }}</h1>
          <p v-if="error" class="mt-2 text-sm text-[var(--c-text-muted)]">{{ error }}</p>
        </div>
      </article>
    </div>
  </main>
</template>
