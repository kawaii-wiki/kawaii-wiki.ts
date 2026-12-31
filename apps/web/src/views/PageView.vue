<script setup lang="ts">
import { friendlyError } from '@/lib/friendlyErrors'
import { annotateBlocks } from '@kawaii-wiki/core'
import { computed, defineAsyncComponent, nextTick, onUnmounted, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { Api, ApiClientError, type AssetView, type Page, type PageBacklink, type PageBases, type PageLookup, type PageReviewView, type ReviewSummary } from '@/lib/api'
import { paramToPath } from '@/router'
import { useAuth } from '@/stores/auth'
import { useSpaces } from '@/stores/spaces'
import { onAccessChange, onWikiEvent } from '@/lib/realtime'
import { ANONYMOUS_NAME, type PresenceViewer } from '@/lib/presence'
import { usePresence } from '@/composables/usePresence'
import { useMarkdownFeatures } from '@/composables/useMarkdownFeatures'
import { useMenuDismiss } from '@/composables/useMenuDismiss'
import { attachmentsForPage } from '@/lib/assets'
import { settingsFromLink } from '@/lib/bases'
import { EDITOR_DRAFT, hasText } from '@/lib/commentDrafts'
import { commentIdFromHash, isPlaced, threadWith, type Thread } from '@/lib/commentThreads'
import { usePageComments } from '@/composables/usePageComments'
import { setPageMeta } from '@/lib/meta'
import { textWithoutTitle } from '@/lib/pageText'
import EmptyState from '@/components/EmptyState.vue'
import InteractiveGraph from '@/components/InteractiveGraph.vue'
import PageBody from '@/components/PageBody.vue'
import PageComments from '@/components/PageComments.vue'
import PageHeader from '@/components/PageHeader.vue'
import PageReviewPanel from '@/components/PageReviewPanel.vue'
import SubmitReviewDialog from '@/components/SubmitReviewDialog.vue'
import PageAttachments from '@/components/PageAttachments.vue'
import PageToc from '@/components/PageToc.vue'
import Skeleton from '@/components/Skeleton.vue'
import type { PageGraph } from '@/lib/api'
import { useI18n, type MessageKey } from '@/lib/i18n'
import { useReadingPreferences } from '@/composables/useReadingPreferences'
import AppIcon from '@/components/AppIcon.vue'
import { SYNCED_DRAWN } from '@/lib/syncedBlocks'

const BaseBlock = defineAsyncComponent(() => import('@/components/bases/BaseBlock.vue'))
const BaseEmbeds = defineAsyncComponent(() => import('@/components/bases/BaseEmbeds.vue'))
const BasePageProperties = defineAsyncComponent(() => import('@/components/bases/BasePageProperties.vue'))

const route = useRoute()
const router = useRouter()
const auth = useAuth()
const spaces = useSpaces()
const { formatDateTime, t } = useI18n()
const { markdownFeatures } = useMarkdownFeatures()
const reading = useReadingPreferences()
const readingControls = ref<HTMLElement | null>(null)
useMenuDismiss(readingControls)
const readingFontSizes = [
  { value: 'small', label: 'fontSizeSmall' },
  { value: 'medium', label: 'fontSizeMedium' },
  { value: 'large', label: 'fontSizeLarge' },
] as const satisfies ReadonlyArray<{ value: string; label: MessageKey }>
// A graph is a secondary aid, so every page starts with the article visible
// and the graph closed. Opening it is intentionally scoped to this view.
const graphVisible = ref(false)
const graphLoading = ref(false)

const page = ref<Page | null>(null)
const graph = ref<PageGraph>({ nodes: [], edges: [] })
const backlinks = ref<PageBacklink[]>([])
const attachments = ref<AssetView[]>([])
const NO_BASES: PageBases = { bases: [], row: null }
const bases = ref<PageBases>(NO_BASES)
const linkedView = computed(() => typeof route.query.view === 'string' ? route.query.view : undefined)
const linkedSettings = computed(() => settingsFromLink(route.query.settings))
const separateBases = computed(() => bases.value.bases.filter(({ inText }) => !inText))
const review = ref<PageReviewView | null>(null)
const reviewSummary = ref<ReviewSummary | null>(null)
const submittingReview = ref(false)
const error = ref<string | null>(null)
const missing = ref(false)
const loading = ref(false)
const redirectedFrom = ref<string[]>([])
const homePath = ref('home')
const publicationNotice = computed(() => {
  if (page.value?.status === 'draft') return t('draftNotice')
  const publishAt = page.value?.publishAt
  return publishAt && publishAt > Date.now() ? t('scheduledNotice', { date: formatDateTime(publishAt) }) : ''
})

const path = computed(() => paramToPath(route.params.path) || homePath.value)
const routeRedirectedFrom = computed(() => typeof route.query.redirectedFrom === 'string' ? route.query.redirectedFrom : null)
const { viewers } = usePresence(path)
const editors = computed(() => viewers.value.filter((v) => v.mode === 'editing'))
const viewerName = (viewer: PresenceViewer): string =>
  !viewer.userId && viewer.name === ANONYMOUS_NAME ? t('anonymous') : viewer.name
const editorsLabel = computed(() => {
  const [first, second, ...others] = editors.value.map(viewerName)
  if (first && !second) return t('editingOne', { name: first })
  if (first && second && !others.length) return t('editingTwo', { first, second })
  return t('editingMany', { count: editors.value.length })
})
const toc = computed(() => page.value?.toc ?? [])
const ownToc = computed(() => toc.value.filter((entry, index) => !(
  index === 0
  && entry.level === 1
  && entry.text.trim().toLocaleLowerCase() === page.value?.title.trim().toLocaleLowerCase()
)))
/** The contents with the headings of blocks shown from other pages, which are read on this one too. */
const drawnToc = ref<typeof toc.value | null>(null)
const contentToc = computed(() => drawnToc.value ?? ownToc.value)
/** The blocks get their ids before the title goes, so that they are the ids of the server. */
const renderedContent = computed(() => {
  const { html, blocks } = annotateBlocks(page.value?.renderedHtml ?? '')
  return { html: textWithoutTitle({ title: page.value?.title ?? '', renderedHtml: html }), blocks }
})

async function refreshBases(): Promise<void> {
  const shown = page.value?.path
  if (!shown) return
  const next = await Api.bases.ofPage(shown).catch(() => null)
  if (next && page.value?.path === shown) bases.value = next
}

const pagePath = computed(() => page.value?.path ?? '')
const comments = usePageComments(pagePath)
const body = ref<InstanceType<typeof PageBody> | null>(null)
const commentSection = ref<InstanceType<typeof PageComments> | null>(null)
const commenting = ref(false)
const readHeadings = (): void => {
  // A page that asks for no contents gets none from what it shows either.
  if (/^---\n(?:(?!---)[^\n]*\n)*?toc:\s*false\b/.test(page.value?.content ?? '')) return
  const own = new Map(ownToc.value.map((entry) => [entry.id, entry]))
  const headings = [...body.value?.content?.querySelectorAll<HTMLElement>('h1[id], h2[id], h3[id]') ?? []]
    .filter((heading) => own.has(heading.id) || heading.closest('.kw-synced-body'))
  drawnToc.value = headings.some((heading) => !own.has(heading.id))
    ? headings.map((heading) => own.get(heading.id) ?? { id: heading.id, level: Number(heading.tagName[1]), text: heading.textContent?.trim() ?? '' })
    : null
}
watch(() => body.value?.content, (element, previous) => {
  previous?.removeEventListener(SYNCED_DRAWN, readHeadings)
  element?.addEventListener(SYNCED_DRAWN, readHeadings)
})
watch(renderedContent, () => { drawnToc.value = null })
const attaching = ref<Thread | null>(null)

const hasSideColumn = computed(() => graphVisible.value || contentToc.value.length > 0)
/** Beside the text if it is about a place there, and in the list below otherwise. */
async function showComment(id: string): Promise<boolean> {
  const thread = threadWith(comments.threads.value, id)
  if (!thread) return false
  await nextTick()
  if (!isPlaced(thread) || thread.root.resolvedAt || !await body.value?.reveal(thread)) await commentSection.value?.reveal(id)
  return true
}
watch([() => route.hash, comments.loadedPath, body], async ([hash, loaded, element], [previousHash]) => {
  const id = commentIdFromHash(hash)
  if (!id || !loaded || !element) return
  // Somebody may have written it after this page was opened.
  if (!await showComment(id) && hash !== previousHash) {
    await comments.load()
    await showComment(id)
  }
}, { flush: 'post' })

// The heading that the address names is not there yet when the router looks for it.
watch([() => route.hash, body, () => page.value?.id], async ([hash, element]) => {
  if (!hash || commentIdFromHash(hash) || !element) return
  await nextTick()
  document.getElementById(hash.slice(1))?.scrollIntoView?.({ block: 'start' })
}, { flush: 'post' })

/** A comment on words that were not saved yet, begun in the editor, goes on here after the page was saved. */
watch([comments.loadedPath, body], async ([loaded, element]) => {
  const place = comments.begunAt()
  const draft = comments.drafts.get(EDITOR_DRAFT)
  if (!loaded || !element || !place || !hasText(draft) || !comments.policy.value.writable || commentIdFromHash(route.hash)) return
  if (!await element.compose(place, draft) && !commentSection.value?.compose(draft)) return
  comments.drafts.delete(EDITOR_DRAFT)
  comments.beginAt(null)
}, { flush: 'post' })

async function setGraphVisible(next: boolean): Promise<void> {
  graphVisible.value = next
  if (!next || graph.value.nodes.length || graphLoading.value) return
  graphLoading.value = true
  try {
    graph.value = await Api.graph()
  } catch {
    graph.value = { nodes: [], edges: [] }
  } finally {
    graphLoading.value = false
  }
}

/**
 * The page may change between the two answers. Then it is read again, so the
 * text on the screen is never older than the review that people decide on.
 */
async function loadPageAndReview(): Promise<{ result: PageLookup; view: PageReviewView | null }> {
  const result = await Api.getPageResult(path.value)
  const view = await Api.pageReview(result.page.path).catch(() => null)
  return view && view.pageUpdatedAt !== result.page.updatedAt
    ? { result: await Api.getPageResult(path.value), view }
    : { result, view }
}

async function refreshPage(options: { showLoading: boolean; clearBefore?: boolean }): Promise<void> {
  if (options.showLoading) loading.value = true
  if (options.clearBefore) {
    error.value = null
    missing.value = false
    page.value = null
    graph.value = { nodes: [], edges: [] }
    backlinks.value = []
    attachments.value = []
    bases.value = NO_BASES
    review.value = null
    reviewSummary.value = null
    submittingReview.value = false
    redirectedFrom.value = routeRedirectedFrom.value ? [routeRedirectedFrom.value] : []
  }
  try {
    const { result, view } = await loadPageAndReview()
    const loadGraph = options.showLoading && graphVisible.value
    const [nextGraph, nextBacklinks, nextUsage, nextBases] = options.showLoading
      ? await Promise.all([
          loadGraph ? Api.graph().catch((): PageGraph => ({ nodes: [], edges: [] })) : Promise.resolve({ nodes: [], edges: [] } as PageGraph),
          Api.backlinks(result.page.path).catch(() => []),
          Api.assetUsage(result.page.path).catch(() => []),
          Api.bases.ofPage(result.page.path).catch(() => NO_BASES),
        ])
      : [graph.value, backlinks.value, [], await Api.bases.ofPage(result.page.path).catch(() => bases.value)]
    review.value = view
    reviewSummary.value = view?.review ?? result.review ?? null
    page.value = result.page
    missing.value = false
    graph.value = nextGraph
    backlinks.value = nextBacklinks
    bases.value = nextBases
    if (options.showLoading) attachments.value = attachmentsForPage(nextUsage, result.page.path)
    setPageMeta(result.page)
    redirectedFrom.value = result.redirectedFrom.length ? [...result.redirectedFrom] : redirectedFrom.value
    if (result.redirectedFrom.length && result.page.path !== path.value) {
      await router.replace({ path: `/${result.page.path}`, query: { redirectedFrom: result.redirectedFrom[0] } })
    }
  } catch (e) {
    const isGone = e instanceof ApiClientError && e.kind === 'not_found'
    // What is on the screen stays when the network fails, but not when the page is gone for this reader.
    if (!options.showLoading && !isGone) return
    page.value = null
    graph.value = { nodes: [], edges: [] }
    backlinks.value = []
    attachments.value = []
    missing.value = isGone
    error.value = missing.value ? null : friendlyError(e)
  } finally {
    if (options.showLoading) loading.value = false
  }
}

watch(path, () => {
  commenting.value = false
  attaching.value = null
  void refreshPage({ showLoading: true, clearBefore: true })
}, { immediate: true })

Api.publicSettings()
  .then((settings) => {
    homePath.value = settings.homePath || 'home'
  })
  .catch(() => {})

const stopRealtime = onWikiEvent((event) => {
  if (event.path !== path.value && event.from !== path.value) return
  void refreshPage({ showLoading: false })
  void comments.load()
})
onUnmounted(stopRealtime)

/** The page may have to go from the screen, or come back to it. */
const stopAccessChange = onAccessChange(() => void refreshPage({ showLoading: !page.value }))
onUnmounted(stopAccessChange)
</script>

<template>
  <Skeleton v-if="loading" :label="t('loading')" title :lines="5" />

  <div v-else-if="page" class="flex min-w-0 max-w-full gap-4 xl:gap-8">
    <article class="w-full min-w-0 flex-1">
      <PageHeader
        :page="page"
        :can-edit="spaces.canEditAt(page.path)"
        :home-path="homePath"
        :review="reviewSummary"
        :can-submit-review="Boolean(review && !review.review && review.actions.includes('submit'))"
        @submit-review="submittingReview = true"
        @base-added="refreshBases"
      />
      <PageReviewPanel
        v-if="review"
        :path="page.path"
        :view="review"
        @submit="submittingReview = true"
        @changed="refreshPage({ showLoading: false })"
      />
      <SubmitReviewDialog
        :open="submittingReview"
        :page="page"
        :rules="review?.rules ?? null"
        @close="submittingReview = false"
        @submitted="refreshPage({ showLoading: false })"
      />
      <p v-if="spaces.at(page.path)?.state === 'archived'" class="mb-4 rounded border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-900 dark:border-amber-800 dark:bg-amber-950/30 dark:text-amber-100">
        {{ t('spaceArchivedNotice') }}
      </p>
      <p v-if="publicationNotice" class="mb-4 rounded border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-900 dark:border-amber-800 dark:bg-amber-950/30 dark:text-amber-100">
        {{ publicationNotice }}
      </p>
      <p v-if="redirectedFrom.length" class="mb-4 text-sm text-[var(--c-text-muted)]">
        {{ t('redirectedFrom', { path: redirectedFrom[0] ?? '' }) }}
      </p>
      <div v-if="viewers.length > 1" class="page-presence flex items-center gap-2 -mt-2 mb-4">
        <div class="flex -space-x-2">
          <span
            v-for="(v, i) in viewers.slice(0, 5)"
            :key="i"
            :title="v.mode === 'editing' ? t('viewerEditing', { name: viewerName(v) }) : viewerName(v)"
            class="w-6 h-6 rounded-full text-white text-xs font-medium flex items-center justify-center ring-2 ring-white dark:ring-gray-950"
            :class="v.mode === 'editing' ? 'bg-amber-700' : 'bg-[var(--c-accent)]'"
          >
            {{ (viewerName(v)[0] ?? '?').toUpperCase() }}
          </span>
        </div>
        <span
          class="text-xs"
          :class="editors.length ? 'text-amber-700 dark:text-amber-400' : 'text-[var(--c-text-muted)]'"
        >
          <template v-if="editors.length">✏ {{ editorsLabel }}</template>
          <template v-else>{{ t('viewingNow', { count: viewers.length }) }}</template>
        </span>
      </div>
      <BasePageProperties v-if="bases.row" :entry="bases.row" />
      <details
        v-if="contentToc.length"
        class="mb-4 xl:hidden"
      >
        <summary class="btn-ghost inline-flex cursor-pointer list-none items-center gap-2 px-3 py-1.5 text-sm font-medium">
          <AppIcon name="book" :size="15" />
          {{ t('onThisPage') }}
        </summary>
        <div class="mt-2 max-w-xl rounded-[var(--radius)] border border-[var(--c-border)] bg-[var(--c-surface)] p-3">
          <PageToc :entries="contentToc" :sticky="false" :show-title="false" />
        </div>
      </details>
      <div ref="readingControls" class="page-reading-controls relative mb-4 flex w-full min-w-0 flex-wrap items-center justify-end gap-2 text-xs text-[var(--c-text-muted)] print:hidden">
        <details class="sm:relative">
          <summary class="btn-ghost inline-flex cursor-pointer list-none items-center gap-1.5 px-2 py-1.5 text-xs">
            <AppIcon name="sliders" :size="15" />{{ t('reading') }}
          </summary>
          <div class="absolute inset-x-0 z-20 mt-2 grid gap-3 rounded-md border border-[var(--c-border)] bg-[var(--c-surface)] p-3 shadow-lg sm:left-auto sm:w-72">
            <div class="flex items-center justify-between gap-3">
              <span>{{ t('readingWidth') }}</span>
              <div class="inline-flex rounded border border-[var(--c-border)] p-0.5">
                <button class="rounded px-2 py-1" :class="reading.width.value === 'comfortable' ? 'bg-[var(--c-accent)] text-[var(--c-on-accent)]' : ''" type="button" :aria-pressed="reading.width.value === 'comfortable'" @click="reading.setWidth('comfortable')">{{ t('narrow') }}</button>
                <button class="rounded px-2 py-1" :class="reading.width.value === 'wide' ? 'bg-[var(--c-accent)] text-[var(--c-on-accent)]' : ''" type="button" :aria-pressed="reading.width.value === 'wide'" @click="reading.setWidth('wide')">{{ t('wide') }}</button>
              </div>
            </div>
            <div class="flex items-center justify-between gap-3">
              <span>{{ t('readingFontSize') }}</span>
              <div class="inline-flex rounded border border-[var(--c-border)] p-0.5">
                <button v-for="size in readingFontSizes" :key="size.value" class="rounded px-2 py-1" :class="reading.fontSize.value === size.value ? 'bg-[var(--c-accent)] text-[var(--c-on-accent)]' : ''" type="button" :aria-pressed="reading.fontSize.value === size.value" @click="reading.setFontSize(size.value)">{{ t(size.label) }}</button>
              </div>
            </div>
          </div>
        </details>
        <button
          v-if="comments.policy.value.writable"
          class="btn-ghost gap-1 px-2 py-1 text-xs"
          type="button"
          :aria-pressed="commenting"
          :aria-label="t('commentOnText')"
          @click="commenting = !commenting"
        >
          <AppIcon name="comment" :size="16" />
          <!-- On a phone, all three buttons have to fit in one row above the text. -->
          <span class="sm:hidden">{{ t('commentOnSelection') }}</span>
          <span class="max-sm:hidden">{{ t('commentOnText') }}</span>
        </button>
        <button
          class="btn-ghost gap-1 px-2 py-1 text-xs"
          type="button"
          :aria-pressed="graphVisible"
          :title="graphVisible ? t('hideGraph') : t('showGraph')"
          @click="setGraphVisible(!graphVisible)"
        >
          <AppIcon name="graph" :size="16" />
          {{ graphVisible ? t('hideGraph') : t('showGraph') }}
        </button>
      </div>
      <div v-if="graphVisible" class="page-inline-graph mb-5 max-w-2xl xl:hidden">
        <Skeleton v-if="graphLoading" :label="t('loading')" :lines="3" />
        <InteractiveGraph v-else :graph="graph" :focus-path="page.path" compact />
      </div>
      <PageBody
        ref="body"
        :path="page.path"
        :html="renderedContent.html"
        :blocks="renderedContent.blocks"
        :features="markdownFeatures"
        :comments="comments"
        :narrow="reading.width.value === 'comfortable'"
        :text-class="reading.fontSize.value === 'small' ? 'text-sm' : reading.fontSize.value === 'large' ? 'text-lg' : 'text-base'"
        :attaching="attaching"
        :commenting="commenting"
        :beside="hasSideColumn"
        :source-page="spaces.canEditAt(page.path) ? page : null"
        @attached="attaching = null"
        @cancel-attach="attaching = null"
      />
      <BaseEmbeds v-if="renderedContent.html.includes('data-wiki-base')" :container="body?.content ?? null" :html="renderedContent.html" :page="page.path" :linked-view="linkedView" :linked-settings="linkedSettings" />
      <BaseBlock
        v-for="base in separateBases" :key="base.id" class="mt-8" :base="base.id" :view="linkedView" :settings="linkedSettings" :page="page.path"
        :linked="Boolean(linkedView) && separateBases.length === 1 && !renderedContent.html.includes(linkedView!)" @removed="refreshBases"
      />
      <PageAttachments :assets="attachments" />
      <section v-if="backlinks.length" class="mt-10 border-t border-[var(--c-border)] pt-5">
        <h2 class="text-sm font-semibold uppercase tracking-wide text-[var(--c-text-muted)]">{{ t('linkedFrom') }}</h2>
        <div class="mt-3 flex flex-wrap gap-2">
          <RouterLink
            v-for="link in backlinks"
            :key="`${link.path}:${link.kind}`"
            :to="'/' + link.path"
            class="btn-ghost"
            :title="link.label"
          >
            {{ link.title }}
          </RouterLink>
        </div>
      </section>
      <PageComments
        ref="commentSection"
        :path="page.path"
        :comments="comments"
        @show="showComment($event.root.id)"
        @attach="attaching = $event"
      />
    </article>

    <aside v-if="hasSideColumn" class="page-rail hidden w-64 max-w-full shrink-0 space-y-6 xl:block">
      <InteractiveGraph v-if="graphVisible" :graph="graph" :focus-path="page.path" compact />
      <PageToc v-if="contentToc.length" :entries="contentToc" />
    </aside>
  </div>

  <section v-else-if="error" class="card mx-auto max-w-xl p-6 text-center">
    <h1 class="page-title">{{ t('couldNotLoadPage') }}</h1>
    <p class="mt-2 text-sm text-[var(--c-text-muted)]">{{ error }}</p>
    <button class="btn-primary mt-4" type="button" @click="refreshPage({ showLoading: true })">{{ t('retry') }}</button>
  </section>

  <EmptyState
    v-else-if="missing"
    :title="t('thisPageMissing')"
    :message="`/${path}`"
  >
    <template #actions>
      <RouterLink v-if="spaces.canEditAt(path)" :to="{ name: 'new', query: { path } }" class="btn-primary">
        {{ t('createThisPage') }}
      </RouterLink>
      <RouterLink v-else-if="!auth.isAuthed" to="/_login" class="btn-ghost">{{ t('signInCreate') }}</RouterLink>
    </template>
  </EmptyState>
</template>
