<script setup lang="ts">
import { friendlyError, isConflict } from '@/lib/friendlyErrors'
import { computed, ref, watch } from 'vue'
import { starterProperties } from '@/lib/bases'
import { Api, type Page, type PageExportFormat, type ReviewSummary, type PageInsight, type PageShareView } from '@/lib/api'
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
import MovePageDialog from '@/components/MovePageDialog.vue'
import { useRouter } from 'vue-router'
import AppIcon from '@/components/AppIcon.vue'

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

const share = ref<PageShareView | null>(null)
const shareBusy = ref(false)
const movePath = ref<string | null>(null)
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
const shareUrl = computed(() =>
  share.value ? `${window.location.origin}/_share/${encodeURIComponent(share.value.token)}` : '',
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

async function exportPage(format: PageExportFormat): Promise<void> {
  // Browsers allow a new tab during the click only, not after waiting for the address.
  const tab = format === 'print' ? window.open('', '_blank') : null
  try {
    const url = await Api.pageExportUrl(props.page.path, format)
    ;(tab ?? window).location.assign(url)
  } catch (e) {
    tab?.close()
    toast.error(friendlyError(e))
  }
}

async function loadShare(): Promise<void> {
  if (!props.canEdit) {
    share.value = null
    return
  }
  try {
    share.value = await Api.currentPageShare(props.page.path)
  } catch {
    share.value = null
  }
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

async function duplicatePage(): Promise<void> {
  const suggested = `${props.page.path}-copy`
  const newPath = await dialogs.prompt({
    title: t('duplicatePage'),
    message: t('duplicatePageMessage'),
    inputLabel: t('newPath'),
    defaultValue: suggested,
    required: true,
    confirmLabel: t('duplicate'),
  })
  if (!newPath?.trim()) return
  try {
    const copy = await Api.copyPage(props.page.path, newPath.trim())
    await router.push(`/_edit/${copy.path}`)
  } catch (e) {
    toast.error(isConflict(e) ? t('pathTaken', { path: newPath.trim() }) : friendlyError(e))
  }
}

async function archivePage(): Promise<void> {
  const { title, path } = props.page
  if (!await dialogs.confirm({ message: t('archivePageConfirm', { title, path }), confirmLabel: t('archive') })) return
  await leaveAfter(Api.archivePage(path), t('pageArchived'))
}

async function trashPage(): Promise<void> {
  const { title, path } = props.page
  if (!await dialogs.confirm({ message: t('deletePageConfirm', { title, path }), danger: true, confirmLabel: t('moveToTrash') })) return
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
const copyShareLink = (): Promise<void> => copyUrl(shareUrl.value, t('shareLinkCopied'))

async function createShareLink(): Promise<void> {
  if (!await dialogs.confirm({
    title: t('share'),
    message: t('shareConfirm'),
    confirmLabel: t('createShareLink'),
  })) return
  shareBusy.value = true
  try {
    share.value = await Api.createPageShare(props.page.path)
    await copyShareLink()
  } catch (e) {
    toast.error(friendlyError(e))
  } finally {
    shareBusy.value = false
  }
}

async function revokeShareLink(): Promise<void> {
  const token = share.value?.token
  if (!token || !await dialogs.confirm({
    title: t('revokeShare'),
    message: t('revokeShareConfirm'),
    danger: true,
    confirmLabel: t('revokeShare'),
  })) return
  shareBusy.value = true
  try {
    await Api.revokePageShare(token)
    share.value = null
    toast.success(t('shareStopped'))
  } catch (e) {
    toast.error(friendlyError(e))
  } finally {
    shareBusy.value = false
  }
}

watch(() => [props.page.path, props.canEdit] as const, () => {
  closeMoreMenu()
  movePath.value = null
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
          <button v-if="canEdit" class="btn-ghost" type="button" :disabled="shareBusy" @click="share ? copyShareLink() : createShareLink()">
            {{ share ? t('copyShareLink') : t('share') }}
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
              <button v-if="canEdit && share" class="menu-item" type="button" :disabled="shareBusy" @click="revokeShareLink">{{ t('revokeShare') }}</button>
              <template v-if="canEdit">
                <hr class="my-1 border-[var(--c-border)]" />
                <RouterLink :to="{ name: 'new', query: { path: childPath } }" class="menu-item">{{ t('newChild') }}</RouterLink>
                <button class="menu-item" type="button" @click="addBase">{{ t('baseAdd') }}</button>
                <button class="menu-item" type="button" @click="duplicatePage">{{ t('duplicate') }}</button>
                <button class="menu-item" type="button" @click="movePath = page.path">{{ t('move') }}</button>
              </template>
              <button v-if="canSubmitReview" class="menu-item" type="button" @click="emit('submitReview')">{{ t('submitForReview') }}</button>
              <hr class="my-1 border-[var(--c-border)]" />
              <RouterLink :to="'/_history/' + page.path" class="menu-item">{{ t('history') }}</RouterLink>
              <button class="menu-item" type="button" :aria-expanded="insightsOpen" aria-controls="page-insights" @click="toggleInsights">{{ t('insights') }}</button>
              <hr class="my-1 border-[var(--c-border)]" />
              <button class="menu-item" type="button" @click="exportPage('markdown')">{{ t('downloadMarkdown') }}</button>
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
                  :key="contributor.authorId ?? 'unknown'"
                  class="flex items-center justify-between gap-3"
                >
                  <span class="min-w-0 truncate">{{ contributor.authorName }}</span>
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
    <MovePageDialog :path="movePath" @close="movePath = null" @moved="router.push('/' + $event.to)" />
  </header>
</template>
