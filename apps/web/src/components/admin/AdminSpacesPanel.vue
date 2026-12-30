<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { Api, type AbandonedSpace } from '@/lib/api'
import { friendlyError } from '@/lib/friendlyErrors'
import { useI18n } from '@/lib/i18n'
import { usePages } from '@/stores/pages'
import { useSpaces } from '@/stores/spaces'
import { useAsyncData } from '@/composables/useAsyncData'
import { useDialogs } from '@/composables/useDialogs'
import { useToast } from '@/composables/useToast'
import AdminAsyncState from '@/components/admin/AdminAsyncState.vue'
import Skeleton from '@/components/Skeleton.vue'

const pagesStore = usePages()
const spaces = useSpaces()
const dialogs = useDialogs()
const toast = useToast()
const { formatDate, t } = useI18n()

const personalSpaces = ref(false)
const publicSharing = ref(true)
const busy = ref(false)
const failure = ref<string | null>(null)
const { data: abandoned, loading, error, reload } = useAsyncData(Api.abandonedSpaces, { initial: [], toastErrors: false })
const ownerOf = (space: AbandonedSpace): string => space.owner.name ?? t('unknown')
const isEmpty = computed(() => !loading.value && !error.value && !abandoned.value.length)

async function run(change: () => Promise<string>): Promise<void> {
  busy.value = true
  failure.value = null
  try {
    toast.success(await change())
  } catch (e) {
    failure.value = friendlyError(e)
  } finally {
    busy.value = false
  }
}

const savePersonalSpaces = (): Promise<void> => run(async () => {
  personalSpaces.value = (await Api.adminUpdateSettings({ personalSpaces: personalSpaces.value })).personalSpaces
  return t('sitePolicySaved')
})

const savePublicSharing = (): Promise<void> => run(async () => {
  publicSharing.value = (await Api.adminUpdateSettings({ publicSharing: publicSharing.value })).publicSharing
  return t('sitePolicySaved')
})

async function handOver(space: AbandonedSpace): Promise<void> {
  const to = await dialogs.prompt({
    title: t('handOverSpace'),
    message: t('handOverSpaceMessage', { name: ownerOf(space), count: space.pages }),
    inputLabel: t('newPath'),
    required: true,
    confirmLabel: t('handOverSpace'),
  })
  if (!to?.trim()) return
  await run(async () => {
    const moved = await Api.handOverSpace(space.key, to.trim())
    await Promise.all([reload(), pagesStore.refresh(), spaces.refresh()])
    return t('pagesMoved', { count: moved.length })
  })
}

async function remove(space: AbandonedSpace): Promise<void> {
  if (!await dialogs.confirm({
    title: t('purgeSpace'),
    message: t('deleteAbandonedSpaceConfirm', { name: ownerOf(space), count: space.pages }),
    danger: true,
    confirmLabel: t('purgeSpace'),
  })) return
  await run(async () => {
    await Api.deleteAbandonedSpace(space.key)
    await reload()
    return t('spacePurged', { name: ownerOf(space) })
  })
}

onMounted(async () => {
  const settings = await Api.publicSettings().catch(() => null)
  personalSpaces.value = settings?.personalSpaces ?? false
  publicSharing.value = settings?.publicSharing ?? true
})
</script>

<template>
  <section>
    <h2 class="mb-1 text-lg font-semibold">{{ t('spaces') }}</h2>
    <p class="max-w-3xl text-sm text-[var(--c-text-muted)]">{{ t('adminSpacesHint') }}</p>
    <p class="mb-4 mt-1 text-sm"><RouterLink class="quiet-link" to="/_spaces">{{ t('allSpaces') }}</RouterLink></p>
    <p v-if="failure" class="mb-3 text-sm text-red-700 dark:text-red-400" role="alert">{{ failure }}</p>
    <form class="card mb-6 max-w-3xl space-y-3 p-4" @submit.prevent="savePersonalSpaces">
      <h3 class="font-semibold">{{ t('personalSpaces') }}</h3>
      <label class="flex items-start gap-2 text-sm">
        <input v-model="personalSpaces" class="mt-1 shrink-0" type="checkbox" />
        <span>
          <span class="block font-medium">{{ t('allowPersonalSpaces') }}</span>
          <span class="block text-[var(--c-text-muted)]">{{ t('allowPersonalSpacesHint') }}</span>
        </span>
      </label>
      <button class="btn-primary" type="submit" :disabled="busy">{{ t('save') }}</button>
    </form>

    <form class="card mb-6 max-w-3xl space-y-3 p-4" @submit.prevent="savePublicSharing">
      <h3 class="font-semibold">{{ t('publicLink') }}</h3>
      <label class="flex items-start gap-2 text-sm">
        <input v-model="publicSharing" class="mt-1 shrink-0" type="checkbox" />
        <span>
          <span class="block font-medium">{{ t('allowPublicSharing') }}</span>
          <span class="block text-[var(--c-text-muted)]">{{ t('allowPublicSharingHint') }}</span>
        </span>
      </label>
      <button class="btn-primary" type="submit" :disabled="busy">{{ t('save') }}</button>
    </form>

    <h3 class="font-semibold">{{ t('abandonedSpaces') }}</h3>
    <p class="mb-3 mt-1 max-w-3xl text-sm text-[var(--c-text-muted)]">{{ t('abandonedSpacesHint') }}</p>
    <AdminAsyncState :error="error" :loading="loading" @retry="reload" />
    <Skeleton v-if="loading && !abandoned.length" :label="t('loading')" :lines="2" />
    <p v-if="isEmpty" class="text-sm text-[var(--c-text-muted)]">{{ t('noAbandonedSpaces') }}</p>
    <ul v-if="abandoned.length" class="divide-y divide-[var(--c-border)] border-y border-[var(--c-border)]">
      <li v-for="space in abandoned" :key="space.key" class="flex flex-wrap items-center justify-between gap-3 py-3">
        <div class="min-w-0">
          <p class="break-words font-medium">{{ ownerOf(space) }}</p>
          <p class="text-sm text-[var(--c-text-muted)]">{{ t('pageCount', { count: space.pages }) }} · {{ t('updated', { date: formatDate(space.updatedAt) }) }}</p>
        </div>
        <div class="flex flex-wrap gap-2">
          <button class="btn-ghost" type="button" :disabled="busy || !space.pages" :aria-label="t('handOverNamedSpace', { name: ownerOf(space) })" @click="handOver(space)">{{ t('handOverSpace') }}</button>
          <button class="btn-danger" type="button" :disabled="busy" :aria-label="t('purgeNamedSpace', { name: ownerOf(space) })" @click="remove(space)">{{ t('purge') }}</button>
        </div>
      </li>
    </ul>
  </section>
</template>
