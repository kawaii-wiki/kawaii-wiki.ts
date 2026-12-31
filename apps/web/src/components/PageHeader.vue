<script setup lang="ts">
import { friendlyError } from '@/lib/friendlyErrors'
import { computed, ref, watch } from 'vue'
import { starterProperties } from '@/lib/bases'
import { extractSyncedContent, isPersonalPath } from '@kawaii-wiki/core'
import { Api, type CurrentPageShare, type Page, type PageExportFormat, type ReviewSummary, type PageInsight } from '@/lib/api'
import WikiBreadcrumbs from '@/components/WikiBreadcrumbs.vue'
import { useI18n } from '@/lib/i18n'
import ReviewBadge from '@/components/ReviewBadge.vue'
import StatusBadge from '@/components/StatusBadge.vue'
import { useAuth } from '@/stores/auth'
import { useCopyUrl } from '@/composables/useCopyUrl'
import { useDialogs } from '@/composables/useDialogs'
import { useMenuDismiss } from '@/composables/useMenuDismiss'
import { useToast } from '@/composables/useToast'
import { usePages } from '@/stores/pages'
import { useSpaces } from '@/stores/spaces'
import MovePageDialog from '@/components/MovePageDialog.vue'
import PageAccessDialog from '@/components/PageAccessDialog.vue'
import PageShareDialog from '@/components/PageShareDialog.vue'
import { useRouter } from 'vue-router'
import AppIcon from '@/components/AppIcon.vue'
import { syncedImpactLine, withImpact } from '@/lib/syncedImpact'

const props = defineProps<{
  page: Page
  canEdit: boolean
  homePath?: string
  review?: ReviewSummary | null
  /** The page can be submitted for its first review. */
  canSubmitReview?: boolean
}>()
const emit = defineEmits<{ submitReview: []; baseAdded: [] }>()
const auth = useAuth()
const dialogs = useDialogs()
const router = useRouter()
const toast = useToast()
const copyUrl = useCopyUrl()
const pagesStore = usePages()
const spaces = useSpaces()

const sharing = ref<CurrentPageShare | null>(null)
const shareOpen = ref(false)
const accessOpen = ref(false)
const movePath = ref<string | null>(null)
const moveMode = ref<'move' | 'copy'>('move')
/** A space can turn public links off. Without a set-up space they are on. */
const canShare = computed(() => props.canEdit && spaces.at(props.page.path)?.publicSharing !== false)
/** Personal spaces have no restrictions: only their owner is in them anyway. */
const canSeeAccess = computed(() => auth.isAuthed && !isPersonalPath(props.page.path))
const isRestricted = computed(() => Boolean(pagesStore.list.find(({ path }) => path === props.page.path)?.restricted))
const sharedFrom = computed(() => sharing.value?.openedBy[0] ?? null)
const insightsOpen = ref(false)
const insightsLoading = ref(false)
const insightsError = ref<string | null>(null)
const insights = ref<PageInsight | null>(null)
const watching = ref(false)
const watchBusy = ref(false)
const actionRow = ref<HTMLElement | null>(null)
const { formatDate, formatDateTime, t } = useI18n()

const closeMoreMenu = useMenuDismiss(actionRow)

const closeMoreMenuAfterAction = (event: MouseEvent): void => {
  const target = event.target as Element | null
  if (target?.closest('button, a')) closeMoreMenu()
}


const updated = computed(() =>
  formatDateTime(props.page.updatedAt),
)
const coverStyle = computed(() =>
  props.page.coverUrl
    ? {
        backgroundImage: `url(${JSON.stringify(props.page.coverUrl)})`,
        backgroundPosition: props.page.coverPosition || 'center',
      }
    : {},
)

// A reviewed page shows what the review says. These two say something that it does not.
const showsStatus = computed(() => !props.review || props.page.status === 'draft' || props.page.status === 'outdated')
const childPath = computed(() => `${props.page.path}/new-page`)
const labels = computed(() => props.page.labels.filter((label) => !label.startsWith('kawaii-wiki-')))
const reviewDate = computed(() =>
  props.page.reviewAt ? formatDate(props.page.reviewAt) : null,
)
const plainText = computed(() =>
  props.page.content
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/`[^`]*`/g, ' ')
    .replace(/!\[[^\]]*]\([^)]*\)/g, ' ')
    .replace(/\[[^\]]*]\([^)]*\)/g, ' ')
    .replace(/[#>*_~|[\]()-]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim(),
)
const readingStats = computed(() => {
  const text = plainText.value
  const cjkChars = text.match(/[\u3040-\u30ff\u3400-\u9fff]/g)?.length ?? 0
  const latinWords = text
    .replace(/[\u3040-\u30ff\u3400-\u9fff]/g, ' ')
    .match(/[A-Za-z0-9]+(?:[-'][A-Za-z0-9]+)*/g)?.length ?? 0
  const wordLikeCount = latinWords + cjkChars
  const readingUnits = latinWords + Math.ceil(cjkChars / 2)
  return {
    words: wordLikeCount,
    minutes: Math.max(1, Math.ceil(readingUnits / 220)),
  }
})

/** A downloaded Markdown file has the text of the synced blocks, as the page does. */
const showsSyncedBlocks = computed(() => extractSyncedContent(props.page.content).uses.length > 0)

async function exportPage(format: PageExportFormat, options: { expandSynced?: boolean } = {}): Promise<void> {
  // Browsers allow a new tab during the click only, not after waiting for the address.
  const tab = format === 'print' ? window.open('', '_blank') : null
  try {
    const url = await Api.pageExportUrl(props.page.path, format, options)
    ;(tab ?? window).location.assign(url)
  } catch (e) {
    tab?.close()
    toast.error(friendlyError(e))
  }
}

async function loadShare(): Promise<void> {
  if (!canShare.value) {
    sharing.value = null
    return
  }
  const path = props.page.path
  const found = await Api.currentPageShare(path).catch(() => null)
  if (path === props.page.path) sharing.value = found
}

/** A restriction ends links and closes pages, so both are asked for again. */
async function accessChanged(): Promise<void> {
  await Promise.all([pagesStore.refresh(), loadShare()])
}

async function loadWatch(): Promise<void> {
  if (!auth.isAuthed) return
  watching.value = (await Api.pageWatch(props.page.path).catch(() => ({ watching: false }))).watching
}

async function toggleWatch(): Promise<void> {
  watchBusy.value = true
  try {
    watching.value = (await Api.setPageWatch(props.page.path, !watching.value)).watching
  } catch (e) {
    toast.error(friendlyError(e))
  } finally {
    watchBusy.value = false
  }
}

function openMove(mode: 'move' | 'copy'): void {
  moveMode.value = mode
  movePath.value = props.page.path
}

async function addBase(): Promise<void> {
  const name = await dialogs.prompt({
    title: t('baseAdd'), message: t('baseAddMessage'), inputLabel: t('name'), defaultValue: props.page.title, required: true, confirmLabel: t('baseAdd'),
  })
  if (!name?.trim()) return
  try {
    await Api.bases.create({ page: props.page.path, name: name.trim(), kind: 'page', viewName: t('baseTable'), properties: starterProperties() })
    emit('baseAdded')
  } catch (e) {
    toast.error(friendlyError(e))
  }
}

/** What putting this page away would take from the pages that show its blocks. */
const goneElsewhere = async (): Promise<string> =>
  props.page.content.includes('kw:synced') ? await syncedImpactLine([props.page.path], 'syncedImpactGone') : ''

async function archivePage(): Promise<void> {
  const { title, path } = props.page
  const message = withImpact(t('archivePageConfirm', { title, path }), await goneElsewhere())
  if (!await dialogs.confirm({ title: t('archive'), message, confirmLabel: t('archive') })) return
  await leaveAfter(Api.archivePage(path), t('pageArchived'))
}

async function trashPage(): Promise<void> {
  const { title, path } = props.page
  const message = withImpact(t('deletePageConfirm', { title, path }), await goneElsewhere())
  if (!await dialogs.confirm({ title: t('moveToTrash'), message, danger: true, confirmLabel: t('moveToTrash') })) return
  await leaveAfter(Api.deletePage(path), t('pageTrashed'))
}

/** The page is gone once the request succeeds, so go home and say what happened. */
async function leaveAfter(request: Promise<unknown>, message: string): Promise<void> {
  try {
    await request
    await pagesStore.refresh()
    toast.success(message)
    await router.push('/')
  } catch (e) {
    toast.error(friendlyError(e))
  }
}

async function loadInsights(): Promise<void> {
  insightsLoading.value = true
  insightsError.value = null
  try {
    insights.value = await Api.pageInsights(props.page.path)
  } catch (e) {
    insightsError.value = friendlyError(e)
  } finally {
    insightsLoading.value = false
  }
}

async function toggleInsights(): Promise<void> {
  insightsOpen.value = !insightsOpen.value
  if (insightsOpen.value && !insights.value && !insightsLoading.value) await loadInsights()
}


const copyLink = (): Promise<void> => copyUrl(`${window.location.origin}/${props.page.path}`, t('linkCopied'))

watch(() => [props.page.path, canShare.value] as const, () => {
  closeMoreMenu()
  movePath.value = null
  shareOpen.value = false
  accessOpen.value = false
  sharing.value = null
  insightsOpen.value = false
  insights.value = null
  insightsError.value = null
  void loadShare()
  void loadWatch()
}, { immediate: true })
</script>

<template>
  <header class="mb-5 min-w-0 border-b border-[var(--c-border)] pb-5">
    <div
      v-if="page.coverUrl"
      class="mb-5 h-48 overflow-hidden rounded-md bg-[var(--c-surface-muted)] bg-cover sm:h-64"
      :style="coverStyle"
      aria-hidden="true"
    ></div>
    <WikiBreadcrumbs :path="page.path" :home-path="homePath" :current-icon="page.icon" />

    <h1 class="page-title mt-3 flex min-w-0 items-center gap-3">
      <span v-if="page.icon" class="shrink-0 text-4xl leading-none" aria-hidden="true">{{ page.icon }}</span>
      <span class="min-w-0 break-words">{{ page.title }}</span>
    </h1>
    <!-- Below the title, so that a long title has the whole width. -->
    <div class="mt-2 flex min-w-0 flex-wrap items-start justify-between gap-x-4 gap-y-3">
      <div class="min-w-0">
        <div class="flex min-h-8 flex-wrap items-center gap-x-3 gap-y-1 text-sm text-[var(--c-text-muted)]">
          <ReviewBadge v-if="review" :review="review" />
          <StatusBadge v-if="showsStatus" :status="page.status" />
          <button v-if="isRestricted && canSeeAccess" class="quiet-link inline-flex items-center gap-1" type="button" @click="accessOpen = true">
            <AppIcon name="lock" :size="14" />{{ t('restricted') }}
          </button>
          <button v-if="sharing?.share" class="quiet-link inline-flex items-center gap-1" type="button" @click="shareOpen = true">
            <AppIcon name="link" :size="14" />{{ t('publicLink') }}
          </button>
          <button v-else-if="sharedFrom" class="quiet-link inline-flex items-center gap-1 text-left" type="button" @click="shareOpen = true">
            <AppIcon name="link" :size="14" />{{ t('publicThrough', { title: sharedFrom.title }) }}
          </button>
          <time :datetime="new Date(page.updatedAt).toISOString()">{{ t('updated', { date: updated }) }}</time>
          <span v-if="reviewDate">{{ t('review', { date: reviewDate }) }}</span>
        </div>
        <div v-if="labels.length" class="mt-3 flex flex-wrap gap-1.5">
          <RouterLink
            v-for="label in labels"
            :key="label"
            :to="{ name: 'search', query: { q: label, label } }"
            class="accent-chip rounded px-2 py-0.5 text-xs font-medium"
          >
            #{{ label }}
          </RouterLink>
        </div>
      </div>

      <div class="w-full min-w-0 space-y-2 sm:w-auto">
        <div ref="actionRow" class="relative flex flex-wrap justify-start gap-2 sm:justify-end">
          <button v-if="auth.isAuthed" class="btn-ghost gap-1.5" type="button" :disabled="watchBusy" :aria-pressed="watching" @click="toggleWatch">
            <AppIcon name="eye" :size="16" />
            {{ watching ? t('watching') : t('watch') }}
          </button>
          <button v-if="canShare" class="btn-ghost" type="button" @click="shareOpen = true">
            {{ t('share') }}
          </button>
          <RouterLink v-if="canEdit" :to="'/_edit/' + page.path" class="btn-primary gap-1.5">
            <AppIcon name="edit" :size="16" />
            {{ t('editPage') }}
          </RouterLink>
          <!-- On narrow screens the menu spans the action row, so it cannot leave the screen. -->
          <details class="sm:relative">
            <summary class="btn-ghost cursor-pointer list-none gap-1.5"><AppIcon name="more" :size="16" />{{ t('moreActions') }}</summary>
            <div class="absolute inset-x-0 z-20 mt-2 rounded-md border border-[var(--c-border)] bg-[var(--c-surface)] p-1 shadow-lg sm:left-auto sm:w-64" @click="closeMoreMenuAfterAction">
              <button class="menu-item" type="button" @click="copyLink">{{ t('copyLink') }}</button>
              <button v-if="canSeeAccess" class="menu-item" type="button" @click="accessOpen = true">{{ t('pageAccess') }}</button>
              <template v-if="canEdit">
                <hr class="my-1 border-[var(--c-border)]" />
                <RouterLink :to="{ name: 'new', query: { path: childPath } }" class="menu-item">{{ t('newChild') }}</RouterLink>
                <button class="menu-item" type="button" @click="addBase">{{ t('baseAdd') }}</button>
                <button class="menu-item" type="button" @click="openMove('copy')">{{ t('duplicate') }}</button>
                <button class="menu-item" type="button" @click="openMove('move')">{{ t('move') }}</button>
              </template>
              <button v-if="canSubmitReview" class="menu-item" type="button" @click="emit('submitReview')">{{ t('submitForReview') }}</button>
              <hr class="my-1 border-[var(--c-border)]" />
              <RouterLink :to="'/_history/' + page.path" class="menu-item">{{ t('history') }}</RouterLink>
              <button class="menu-item" type="button" :aria-expanded="insightsOpen" aria-controls="page-insights" @click="toggleInsights">{{ t('insights') }}</button>
              <hr class="my-1 border-[var(--c-border)]" />
              <button class="menu-item" type="button" @click="exportPage('markdown', { expandSynced: showsSyncedBlocks })">{{ t('downloadMarkdown') }}</button>
              <button class="menu-item" type="button" @click="exportPage('html')">{{ t('downloadHtml') }}</button>
              <button class="menu-item" type="button" @click="exportPage('print')">{{ t('printPdf') }}</button>
              <template v-if="canEdit">
                <hr class="my-1 border-[var(--c-border)]" />
                <button class="menu-item" type="button" @click="archivePage">{{ t('archive') }}</button>
                <button class="menu-item text-red-700 dark:text-red-400" type="button" @click="trashPage">{{ t('moveToTrash') }}</button>
              </template>
            </div>
          </details>
        </div>

        <div
          v-if="insightsOpen"
          id="page-insights"
          class="ml-auto w-full max-w-md rounded-md border border-[var(--c-border)] bg-[var(--c-surface)] p-3 text-sm shadow-sm"
        >
          <p v-if="insightsError" class="text-red-700 dark:text-red-400">{{ insightsError }}</p>
          <p v-else-if="insightsLoading" class="text-[var(--c-text-muted)]">{{ t('loadingInsights') }}</p>
          <div v-else class="grid gap-3">
            <div class="grid grid-cols-3 gap-2 text-center">
              <div class="rounded-md bg-[var(--c-surface-muted)] px-2 py-2">
                <span class="block text-lg font-semibold">{{ insights?.views ?? 0 }}</span>
                <span class="text-xs text-[var(--c-text-muted)]">{{ t('views') }}</span>
              </div>
              <div class="rounded-md bg-[var(--c-surface-muted)] px-2 py-2">
                <span class="block text-lg font-semibold">{{ t('readingMinutes', { count: readingStats.minutes }) }}</span>
                <span class="text-xs text-[var(--c-text-muted)]">{{ t('wordCount', { count: readingStats.words }) }}</span>
              </div>
              <div class="rounded-md bg-[var(--c-surface-muted)] px-2 py-2">
                <span class="block text-lg font-semibold">{{ insights?.revisionCount ?? 0 }}</span>
                <span class="text-xs text-[var(--c-text-muted)]">{{ t('revisions') }}</span>
              </div>
            </div>
            <p v-if="insights?.lastViewedAt" class="text-xs text-[var(--c-text-muted)]">
              {{ t('lastViewed', { date: formatDateTime(insights.lastViewedAt) }) }}
            </p>
            <div>
              <h2 class="mb-1 text-xs font-semibold uppercase text-[var(--c-text-muted)]">{{ t('contributors') }}</h2>
              <ul v-if="insights?.contributors.length" class="space-y-1">
                <li
                  v-for="contributor in insights.contributors"
                  :key="contributor.authorId ?? `name:${contributor.authorName}`"
                  class="flex items-center justify-between gap-3"
                >
                  <span class="min-w-0 break-words">{{ contributor.imported ? t('nameFromSource', { name: contributor.authorName }) : contributor.authorName }}</span>
                  <span class="shrink-0 text-xs text-[var(--c-text-muted)]">
                    {{ t('contributorRevisions', { count: contributor.revisions }) }} · {{ formatDate(contributor.lastContributionAt) }}
                  </span>
                </li>
              </ul>
              <p v-else class="text-xs text-[var(--c-text-muted)]">{{ t('noRevisionsYet') }}</p>
            </div>
          </div>
        </div>
      </div>
    </div>
    <PageShareDialog :open="shareOpen" :path="page.path" :current="sharing" @close="shareOpen = false" @changed="loadShare" />
    <PageAccessDialog :open="accessOpen" :path="page.path" @close="accessOpen = false" @changed="accessChanged" />
    <MovePageDialog
      :path="movePath"
      :mode="moveMode"
      @close="movePath = null"
      @moved="router.push('/' + $event.to)"
      @copied="router.push('/_edit/' + $event.to)"
    />
  </header>
</template>
