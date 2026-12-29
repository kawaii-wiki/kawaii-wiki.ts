<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { useRouter } from 'vue-router'
import { Api, type SpaceView } from '@/lib/api'
import { friendlyError } from '@/lib/friendlyErrors'
import { useI18n } from '@/lib/i18n'
import { spaceAccessLabel, spaceRoleLabel } from '@/lib/labels'
import { useAuth } from '@/stores/auth'
import { usePages } from '@/stores/pages'
import { useSpaces } from '@/stores/spaces'
import { useDialogs } from '@/composables/useDialogs'
import { useToast } from '@/composables/useToast'
import AppIcon from '@/components/AppIcon.vue'
import CreateSpaceDialog from '@/components/CreateSpaceDialog.vue'
import EmptyState from '@/components/EmptyState.vue'
import Skeleton from '@/components/Skeleton.vue'

const auth = useAuth()
const pagesStore = usePages()
const spaces = useSpaces()
const dialogs = useDialogs()
const router = useRouter()
const toast = useToast()
const { t } = useI18n()

const creating = ref(false)
const busy = ref(false)
const error = ref<string | null>(null)
const personalSpaces = ref(false)
const deleted = ref<SpaceView[]>([])

const setUp = computed(() => spaces.list.filter(({ createdAt }) => createdAt !== null))
const ordered = computed(() => setUp.value.filter(({ type }) => type !== 'personal'))
/** First segments of page addresses that nobody has set up as a space. */
const others = computed(() => spaces.list.filter(({ createdAt }) => createdAt === null))
const canOpenPersonal = computed(() => auth.isAuthed && personalSpaces.value && !spaces.personal && spaces.canEditSomewhere)

const factsOf = (space: SpaceView): string => [
  ...(space.state === 'archived' ? [t('lifecycleArchived')] : []),
  spaceAccessLabel(space),
  ...(space.role && space.type !== 'personal' ? [t('yourRole', { role: spaceRoleLabel(space.role) })] : []),
  t('pageCount', { count: space.pages }),
].join(' · ')

async function loadDeleted(): Promise<void> {
  deleted.value = auth.isAuthed ? await Api.spaces('deleted').catch(() => []) : []
}

async function refresh(): Promise<void> {
  await Promise.all([spaces.refresh(), pagesStore.refresh(), loadDeleted()])
}

async function run(change: () => Promise<unknown>): Promise<boolean> {
  busy.value = true
  error.value = null
  try {
    await change()
    await refresh()
    return true
  } catch (e) {
    error.value = friendlyError(e)
    return false
  } finally {
    busy.value = false
  }
}

async function openCreated(space: SpaceView): Promise<void> {
  await spaces.refresh()
  await router.push(`/_spaces/${space.key}`)
}

async function openPersonal(): Promise<void> {
  await run(async () => openCreated((await Api.openPersonalSpace(t('personalSpace'))).space))
}

async function move(space: SpaceView, delta: -1 | 1): Promise<void> {
  const keys = ordered.value.map(({ key }) => key)
  const index = keys.indexOf(space.key)
  const other = keys[index + delta]
  if (index < 0 || other === undefined) return
  keys[index + delta] = space.key
  keys[index] = other
  await run(() => Api.orderSpaces(keys))
}

const restore = (space: SpaceView): Promise<boolean> => run(() => Api.restoreSpace(space.key))

async function purge(space: SpaceView): Promise<void> {
  if (!await dialogs.confirm({
    title: t('purgeSpace'),
    message: t(space.access === 'members' ? 'purgeClosedSpaceConfirm' : 'purgeSpaceConfirm', { name: space.name }),
    danger: true,
    confirmLabel: t('purgeSpace'),
  })) return
  if (await run(() => Api.purgeSpace(space.key))) toast.success(t('spacePurged', { name: space.name }))
}

onMounted(() => {
  void spaces.refresh()
  void loadDeleted()
  Api.publicSettings().then((settings) => { personalSpaces.value = settings.personalSpaces }).catch(() => {})
})
</script>

<template>
  <div class="space-y-6">
    <div class="flex flex-wrap items-start justify-between gap-3">
      <div class="min-w-0">
        <h1 class="page-title">{{ t('spaces') }}</h1>
        <p class="mt-1 max-w-3xl text-sm text-[var(--c-text-muted)]">{{ t('spacesHint') }}</p>
      </div>
      <div class="flex flex-wrap gap-2">
        <button v-if="canOpenPersonal" class="btn-ghost" type="button" :disabled="busy" @click="openPersonal">{{ t('createPersonalSpace') }}</button>
        <button v-if="auth.canEdit" class="btn-primary" type="button" @click="creating = true">{{ t('createSpace') }}</button>
      </div>
    </div>
    <p v-if="error" class="text-sm text-red-700 dark:text-red-400" role="alert">{{ error }}</p>

    <Skeleton v-if="!spaces.loaded" :label="t('loading')" :lines="4" />
    <ul v-else-if="setUp.length" class="divide-y divide-[var(--c-border)] border-y border-[var(--c-border)]">
      <li v-for="space in setUp" :key="space.key" class="grid items-center gap-2 py-3 sm:grid-cols-[minmax(0,1fr)_auto] sm:gap-3">
        <div class="min-w-0">
          <RouterLink class="accent-text break-words font-medium hover:underline" :to="`/_spaces/${space.key}`">
            <span v-if="space.icon" class="mr-1" aria-hidden="true">{{ space.icon }}</span>{{ space.name }}
          </RouterLink>
          <p v-if="space.description" class="line-clamp-2 break-words text-sm">{{ space.description }}</p>
          <p class="text-sm text-[var(--c-text-muted)]">{{ factsOf(space) }}</p>
        </div>
        <div v-if="auth.isAdmin && space.type !== 'personal' && ordered.length > 1" class="flex gap-1">
          <button class="btn-ghost px-2" type="button" :disabled="busy || ordered[0] === space" :aria-label="t('moveNamedUp', { name: space.name })" @click="move(space, -1)">
            <AppIcon name="chevron-up" :size="16" />
          </button>
          <button class="btn-ghost px-2" type="button" :disabled="busy || ordered.at(-1) === space" :aria-label="t('moveNamedDown', { name: space.name })" @click="move(space, 1)">
            <AppIcon name="chevron-down" :size="16" />
          </button>
        </div>
      </li>
    </ul>
    <EmptyState v-else :title="t('noSpaces')" :message="t('noSpacesHint')" />

    <details v-if="others.length">
      <summary class="cursor-pointer text-sm font-medium">{{ t('otherSpaces', { count: others.length }) }}</summary>
      <p class="mt-2 max-w-3xl text-sm text-[var(--c-text-muted)]">{{ t('otherSpacesHint') }}</p>
      <ul class="mt-3 divide-y divide-[var(--c-border)] border-y border-[var(--c-border)]">
        <li v-for="space in others" :key="space.key" class="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1 py-2 text-sm">
          <RouterLink class="accent-text break-all font-mono hover:underline" :to="`/_spaces/${space.key}`">{{ space.key }}</RouterLink>
          <span class="text-[var(--c-text-muted)]">{{ t('pageCount', { count: space.pages }) }}</span>
        </li>
      </ul>
    </details>

    <section v-if="deleted.length">
      <h2 class="mb-3 text-lg font-semibold">{{ t('deletedSpaces') }}</h2>
      <ul class="divide-y divide-[var(--c-border)] border-y border-[var(--c-border)]">
        <li v-for="space in deleted" :key="space.key" class="flex flex-wrap items-center justify-between gap-3 py-3">
          <p class="min-w-0 break-words font-medium">{{ space.name }}</p>
          <div class="flex flex-wrap gap-2">
            <button class="btn-ghost" type="button" :disabled="busy" :aria-label="t('restoreNamedSpace', { name: space.name })" @click="restore(space)">{{ t('restore') }}</button>
            <button v-if="auth.isAdmin || space.type === 'personal'" class="btn-danger" type="button" :disabled="busy" :aria-label="t('purgeNamedSpace', { name: space.name })" @click="purge(space)">{{ t('purge') }}</button>
          </div>
        </li>
      </ul>
    </section>

    <CreateSpaceDialog :open="creating" @close="creating = false" @created="openCreated" />
  </div>
</template>
