<script setup lang="ts">
import { computed, onUnmounted, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { spaceKeyOf } from '@kawaii-wiki/core'
import { Api, ApiClientError, type SpaceView } from '@/lib/api'
import { friendlyError } from '@/lib/friendlyErrors'
import { useI18n } from '@/lib/i18n'
import { spaceAccessLabel, spaceRoleLabel } from '@/lib/labels'
import { onAccessChange } from '@/lib/realtime'
import { usePages } from '@/stores/pages'
import { useSpaces } from '@/stores/spaces'
import EmptyState from '@/components/EmptyState.vue'
import SegmentedControl from '@/components/SegmentedControl.vue'
import Skeleton from '@/components/Skeleton.vue'
import SpaceMembers from '@/components/SpaceMembers.vue'
import SpaceSettings from '@/components/SpaceSettings.vue'

const LISTED_PAGES = 100

const route = useRoute()
const router = useRouter()
const pagesStore = usePages()
const spaces = useSpaces()
const { formatDate, t } = useI18n()

const space = ref<SpaceView | null>(null)
const loading = ref(false)
const missing = ref(false)
const error = ref<string | null>(null)

const key = computed(() => String(route.params.key ?? ''))
const canManage = computed(() => space.value?.role === 'full')
const sections = computed(() => [
  { value: 'pages', label: t('pages') },
  ...(space.value?.type === 'personal' ? [] : [{ value: 'members', label: t('members') }]),
  { value: 'settings', label: t('spaceSettings') },
])
const section = computed(() => {
  const wanted = String(route.query.section ?? '')
  return canManage.value && sections.value.some(({ value }) => value === wanted) ? wanted : 'pages'
})
const pages = computed(() => pagesStore.list
  .filter(({ path }) => spaceKeyOf(path) === key.value)
  .sort((a, b) => a.path.localeCompare(b.path)))
const facts = computed(() => space.value ? [
  spaceAccessLabel(space.value),
  ...(space.value.role && space.value.type !== 'personal' ? [t('yourRole', { role: spaceRoleLabel(space.value.role) })] : []),
  ...(space.value.owner && space.value.type !== 'personal' ? [t('ownedBy', { name: space.value.owner.name ?? t('unknown') })] : []),
] : [])

async function load(): Promise<void> {
  const wanted = key.value
  loading.value = !space.value
  error.value = null
  try {
    const next = await Api.space(wanted)
    if (key.value !== wanted) return
    space.value = next
    missing.value = false
  } catch (e) {
    if (key.value !== wanted) return
    space.value = null
    missing.value = e instanceof ApiClientError && e.kind === 'not_found'
    error.value = missing.value ? null : friendlyError(e)
  } finally {
    loading.value = false
  }
}

async function reload(): Promise<void> {
  await Promise.all([load(), spaces.refresh(), pagesStore.refresh()])
}

const showSection = (value: string): void => {
  void router.replace({ query: value === 'pages' ? {} : { section: value } })
}

async function leave(): Promise<void> {
  await Promise.all([spaces.refresh(), pagesStore.refresh()])
  await router.push('/_spaces')
}

watch(key, () => {
  space.value = null
  void load()
}, { immediate: true })
onUnmounted(onAccessChange(() => void load()))
</script>

<template>
  <Skeleton v-if="loading" :label="t('loading')" title :lines="5" />
  <div v-else-if="space" class="space-y-6">
    <div>
      <RouterLink to="/_spaces" class="quiet-link text-sm">{{ t('allSpaces') }}</RouterLink>
      <div class="mt-2 flex flex-wrap items-start justify-between gap-3">
        <h1 class="page-title flex min-w-0 items-center gap-3">
          <span v-if="space.icon" class="shrink-0" aria-hidden="true">{{ space.icon }}</span>
          <span class="min-w-0 break-words">{{ space.name }}</span>
        </h1>
        <RouterLink v-if="spaces.canEditAt(space.key)" class="btn-primary" :to="{ name: 'new', query: { path: `${space.key}/new-page` } }">{{ t('newPage') }}</RouterLink>
      </div>
      <p v-if="space.description" class="mt-2 max-w-3xl whitespace-pre-line break-words">{{ space.description }}</p>
      <p class="mt-2 text-sm text-[var(--c-text-muted)]">{{ facts.join(' · ') }}</p>
    </div>
    <p v-if="space.state === 'archived'" class="rounded border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-900 dark:border-amber-800 dark:bg-amber-950/30 dark:text-amber-100">
      {{ t('spaceArchivedNotice') }}
    </p>
    <SegmentedControl v-if="canManage" :model-value="section" :options="sections" :label="t('spaceSections')" @update:model-value="showSection" />

    <SpaceMembers v-if="section === 'members'" :space="space" @changed="reload" />
    <SpaceSettings v-else-if="section === 'settings'" :space="space" @changed="reload" @removed="leave" />
    <section v-else>
      <h2 class="mb-3 text-lg font-semibold">{{ t('pages') }}</h2>
      <template v-if="pages.length">
        <ul class="divide-y divide-[var(--c-border)] border-y border-[var(--c-border)]">
          <li v-for="page in pages.slice(0, LISTED_PAGES)" :key="page.path" class="grid gap-1 py-3 sm:grid-cols-[minmax(0,1fr)_auto] sm:gap-3">
            <div class="min-w-0">
              <RouterLink class="accent-text break-words font-medium hover:underline" :to="'/' + page.path">{{ page.title }}</RouterLink>
              <p class="break-all font-mono text-sm text-[var(--c-text-muted)]">/{{ page.path }}</p>
            </div>
            <p class="text-sm text-[var(--c-text-muted)]">{{ t('updated', { date: formatDate(page.updatedAt) }) }}</p>
          </li>
        </ul>
        <RouterLink v-if="pages.length > LISTED_PAGES" class="quiet-link mt-3 inline-block text-sm" :to="{ name: 'search', query: { spaceKey: space.key } }">
          {{ t('morePagesInSpace', { count: pages.length - LISTED_PAGES }) }}
        </RouterLink>
      </template>
      <EmptyState v-else :title="t('noPagesInSpace')" />
    </section>
  </div>
  <section v-else-if="error" class="card mx-auto max-w-xl p-6 text-center">
    <h1 class="page-title">{{ t('couldNotLoadSpace') }}</h1>
    <p class="mt-2 text-sm text-[var(--c-text-muted)]">{{ error }}</p>
    <button class="btn-primary mt-4" type="button" @click="load">{{ t('retry') }}</button>
  </section>
  <EmptyState v-else-if="missing" :title="t('spaceMissing')" :message="key">
    <template #actions><RouterLink class="btn-ghost" to="/_spaces">{{ t('allSpaces') }}</RouterLink></template>
  </EmptyState>
</template>
