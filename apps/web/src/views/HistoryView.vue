<script setup lang="ts">
import { friendlyError } from '@/lib/friendlyErrors'
import { computed, ref, watch } from 'vue'
import { diffWordsWithSpace, type Change } from 'diff'
import { useRoute, useRouter } from 'vue-router'
import { Api, type Page, type PageRevision } from '@/lib/api'
import { paramToPath } from '@/router'
import { usePages } from '@/stores/pages'
import { useSpaces } from '@/stores/spaces'
import SegmentedControl from '@/components/SegmentedControl.vue'
import Skeleton from '@/components/Skeleton.vue'
import { useDialogs } from '@/composables/useDialogs'
import { useToast } from '@/composables/useToast'
import { useI18n } from '@/lib/i18n'
import { revisionActionLabel } from '@/lib/labels'
import { offeredDifference, syncedImpactLine, withImpact } from '@/lib/syncedImpact'

const route = useRoute()
const router = useRouter()
const pagesStore = usePages()
const spaces = useSpaces()
const dialogs = useDialogs()
const toast = useToast()
const { formatDateTime, t } = useI18n()

const path = computed(() => paramToPath(route.params.path))
const page = ref<Page | null>(null)
const revisions = ref<PageRevision[]>([])
const selectedId = ref<string | null>(null)
const compareId = ref<string>('current')
const diffMode = ref('unified')
const loading = ref(false)
const restoring = ref(false)
const error = ref<string | null>(null)

const selectedIndex = computed(() =>
  revisions.value.findIndex((revision) => revision.id === selectedId.value),
)
const selectedRevision = computed(() =>
  selectedIndex.value >= 0 ? revisions.value[selectedIndex.value] : null,
)
const authorOf = ({ authorName, imported }: PageRevision): string =>
  imported && authorName ? t('nameFromSource', { name: authorName }) : authorName ?? ''
const contentFor = (id: string | null): string =>
  id === 'current'
    ? page.value?.content ?? ''
    : revisions.value.find((revision) => revision.id === id)?.content ?? ''
const compareRevision = computed(() => compareId.value === 'current' ? null : revisions.value.find((revision) => revision.id === compareId.value) ?? null)
const newerContent = computed(() => contentFor(compareId.value))
const diff = computed<Change[]>(() =>
  selectedRevision.value ? diffWordsWithSpace(selectedRevision.value.content, newerContent.value) : [],
)


async function load(): Promise<void> {
  loading.value = true
  error.value = null
  try {
    const [nextPage, nextRevisions] = await Promise.all([
      Api.getPage(path.value),
      Api.history(path.value),
    ])
    page.value = nextPage
    revisions.value = nextRevisions
    // A link from a review names the revision that it is about.
    const linked = nextRevisions.find((revision) => revision.id === route.query.revision)
    selectedId.value = (linked ?? nextRevisions[0])?.id ?? null
    compareId.value = 'current'
  } catch (e) {
    error.value = friendlyError(e)
  } finally {
    loading.value = false
  }
}

const selectedIsCurrent = computed(() =>
  selectedRevision.value?.content === page.value?.content && selectedRevision.value?.title === page.value?.title,
)
const diffModes = computed(() => [
  { value: 'unified', label: t('diffUnified') },
  { value: 'side-by-side', label: t('diffSideBySide') },
])

async function restore(): Promise<void> {
  const revision = selectedRevision.value
  if (!revision || !spaces.canEditAt(path.value)) return
  // Going back can take blocks away that other pages show.
  const { gone } = offeredDifference(page.value?.content ?? '', revision.content)
  const shown = gone.length ? await syncedImpactLine([path.value], 'syncedImpactSave', { blocks: gone }) : ''
  if (!await dialogs.confirm({
    title: t('restoreRevision'),
    message: withImpact(t('restoreRevisionConfirm', { date: formatDateTime(revision.createdAt) }), shown),
    confirmLabel: t('restoreRevision'),
  })) return
  restoring.value = true
  error.value = null
  try {
    await Api.restoreRevision(path.value, revision.id)
    await pagesStore.refresh()
    toast.success(t('revisionRestoredNotice'))
    router.push('/' + path.value)
  } catch (e) {
    error.value = friendlyError(e)
  } finally {
    restoring.value = false
  }
}

watch(path, load, { immediate: true })
</script>

<template>
  <div class="space-y-5">
    <div class="flex flex-wrap items-start justify-between gap-3">
      <div>
        <RouterLink :to="'/' + path" class="quiet-link text-sm">{{ t('backToPage') }}</RouterLink>
        <h1 class="page-title mt-2">{{ t('history') }}</h1>
        <p class="mt-1 font-mono text-sm text-[var(--c-text-muted)]">/{{ path }}</p>
      </div>
      <button
        v-if="spaces.canEditAt(path) && selectedRevision"
        class="btn-primary"
        type="button"
        :disabled="restoring || selectedIsCurrent"
        :title="selectedIsCurrent ? t('revisionIsCurrent') : undefined"
        @click="restore"
      >
        {{ restoring ? t('restoring') : t('restoreRevision') }}
      </button>
    </div>

    <p v-if="error" class="text-sm text-red-700 dark:text-red-400">{{ error }}</p>
    <Skeleton v-if="loading" :label="t('loadingHistory')" title :lines="5" />

    <div v-else class="grid grid-cols-1 lg:grid-cols-[18rem_minmax(0,1fr)] gap-5">
      <aside class="card p-2">
        <button
          v-for="revision in revisions"
          :key="revision.id"
          class="w-full text-left rounded-md px-3 py-2 hover:bg-[var(--c-surface-muted)]"
          :class="revision.id === selectedId ? 'bg-[var(--c-surface-muted)]' : ''"
          type="button"
          @click="selectedId = revision.id"
        >
          <div class="font-semibold">{{ revisionActionLabel(revision.action) }}</div>
          <div class="text-xs text-[var(--c-text-muted)]">
            {{ formatDateTime(revision.createdAt) }}<span v-if="revision.authorName"> · {{ authorOf(revision) }}</span>
          </div>
          <div class="mt-1 text-xs font-mono text-[var(--c-text-muted)] truncate">/{{ revision.path }}</div>
        </button>
        <p v-if="!revisions.length" class="p-3 text-sm text-[var(--c-text-muted)]">{{ t('noRevisionsYet') }}</p>
      </aside>

      <section class="card overflow-hidden">
        <div class="border-b border-[var(--c-border)] px-4 py-3 flex flex-wrap items-center justify-between gap-3">
          <div class="min-w-0">
            <h2 class="font-semibold truncate">{{ selectedRevision?.title ?? page?.title ?? t('currentPage') }}</h2>
            <p v-if="selectedRevision" class="text-xs text-[var(--c-text-muted)]">
              {{ formatDateTime(selectedRevision.createdAt) }}<span v-if="selectedRevision.authorName"> · {{ t('byAuthor', { name: authorOf(selectedRevision) }) }}</span>
            </p>
          </div>
          <div class="flex items-center gap-3 text-xs">
            <span class="text-green-700 dark:text-green-400">+ {{ t('added') }}</span>
            <span class="text-red-700 dark:text-red-400">− {{ t('removed') }}</span>
          </div>
        </div>
        <div class="flex flex-wrap items-end gap-3 border-b border-[var(--c-border)] p-3 text-sm">
          <label class="grid gap-1">
            <span class="text-xs text-[var(--c-text-muted)]">{{ t('from') }}</span>
            <select v-model="selectedId" class="input py-1">
              <option v-for="revision in revisions" :key="revision.id" :value="revision.id">{{ formatDateTime(revision.createdAt) }} · {{ revisionActionLabel(revision.action) }}</option>
            </select>
          </label>
          <label class="grid gap-1">
            <span class="text-xs text-[var(--c-text-muted)]">{{ t('to') }}</span>
            <select v-model="compareId" class="input py-1">
              <option value="current">{{ t('currentPage') }}</option>
              <option v-for="revision in revisions" :key="revision.id" :value="revision.id">{{ formatDateTime(revision.createdAt) }} · {{ revisionActionLabel(revision.action) }}</option>
            </select>
          </label>
          <SegmentedControl v-model="diffMode" :options="diffModes" :label="t('diffLayout')" />
        </div>
        <pre v-if="diffMode === 'unified'" tabindex="0" role="region" :aria-label="t('changes')" class="m-0 max-h-[70vh] overflow-auto whitespace-pre-wrap p-4 text-sm leading-6"><template v-for="(part, index) in diff" :key="index"><component
          :is="part.added ? 'ins' : part.removed ? 'del' : 'span'"
          :class="part.added ? 'history-added' : part.removed ? 'history-removed' : 'history-same'"
        >{{ part.value }}</component></template></pre>
        <div v-else tabindex="0" role="region" :aria-label="t('changes')" class="grid max-h-[70vh] divide-y divide-[var(--c-border)] overflow-auto sm:grid-cols-2 sm:divide-x sm:divide-y-0">
          <section><h3 class="sticky top-0 bg-[var(--c-surface-muted)] px-3 py-2 text-xs font-semibold">{{ selectedRevision?.title || t('from') }}</h3><pre class="m-0 whitespace-pre-wrap p-3 text-sm">{{ selectedRevision?.content }}</pre></section>
          <section><h3 class="sticky top-0 bg-[var(--c-surface-muted)] px-3 py-2 text-xs font-semibold">{{ compareRevision?.title || t('currentPage') }}</h3><pre class="m-0 whitespace-pre-wrap p-3 text-sm">{{ newerContent }}</pre></section>
        </div>
      </section>
    </div>
  </div>
</template>
