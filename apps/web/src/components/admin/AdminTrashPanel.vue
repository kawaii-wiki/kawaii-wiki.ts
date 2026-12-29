<script setup lang="ts">
import { friendlyError } from '@/lib/friendlyErrors'
import { ref } from 'vue'
import { Api, type AssetView, type PageSummary } from '@/lib/api'
import { usePages } from '@/stores/pages'
import Skeleton from '@/components/Skeleton.vue'
import { formatBytes } from '@/lib/assets'
import { useDialogs } from '@/composables/useDialogs'
import { useAsyncData } from '@/composables/useAsyncData'
import { useI18n } from '@/lib/i18n'
import { lifecycleLabel } from '@/lib/labels'

const { t } = useI18n()
const pagesStore = usePages()
const dialogs = useDialogs()
const pageTrash = ref<PageSummary[]>([])
const assetTrash = ref<AssetView[]>([])
const { loading, error, reload: load } = useAsyncData(async () => {
  const [pageRows, assetRows] = await Promise.all([Api.trashPages(), Api.trashAssets()])
  pageTrash.value = pageRows
  assetTrash.value = assetRows
})

async function restorePage(path: string): Promise<void> {
  error.value = null
  try {
    await Api.restorePage(path)
    await Promise.all([load(), pagesStore.refresh()])
  } catch (e) {
    error.value = friendlyError(e)
  }
}

async function purgePage(path: string): Promise<void> {
  if (!await dialogs.confirm({ message: t('purgePageConfirm', { path }), danger: true, confirmLabel: t('purge') })) return
  error.value = null
  try {
    await Api.purgePage(path)
    await Promise.all([load(), pagesStore.refresh()])
  } catch (e) {
    error.value = friendlyError(e)
  }
}

async function restoreAsset(id: string): Promise<void> {
  error.value = null
  try {
    await Api.restoreAsset(id)
    await load()
  } catch (e) {
    error.value = friendlyError(e)
  }
}

async function purgeAsset(asset: AssetView): Promise<void> {
  if (!await dialogs.confirm({ message: t('purgeAssetConfirm', { name: asset.filename }), danger: true, confirmLabel: t('purge') })) return
  error.value = null
  try {
    await Api.purgeAsset(asset.id)
    await load()
  } catch (e) {
    error.value = friendlyError(e)
  }
}

</script>

<template>
  <section>
    <h2 class="text-lg font-semibold mb-3">{{ t('trashAndArchive') }}</h2>
    <p v-if="error" class="text-sm text-red-600 dark:text-red-400 mb-3">{{ error }}</p>
    <h3 class="text-sm font-semibold uppercase tracking-wide text-[var(--c-text-muted)] mb-2">{{ t('pages') }}</h3>
    <div class="card overflow-hidden">
      <table class="w-full text-sm">
        <thead class="text-left text-[var(--c-text-muted)] border-b border-gray-200 dark:border-gray-800">
          <tr><th class="p-3 font-medium">{{ t('page') }}</th><th class="p-3 font-medium">{{ t('state') }}</th><th class="p-3 font-medium w-52">{{ t('actions') }}</th></tr>
        </thead>
        <tbody>
          <tr v-if="loading && !pageTrash.length">
            <td class="p-3" colspan="3"><Skeleton :label="t('loadingTrashedPages')" :lines="3" /></td>
          </tr>
          <tr v-else-if="!pageTrash.length"><td class="p-3 text-[var(--c-text-muted)]" colspan="3">{{ t('noTrashedPages') }}</td></tr>
          <tr v-for="page in pageTrash" :key="page.path" class="border-b border-gray-100 dark:border-gray-800/60 last:border-0">
            <td class="p-3"><div class="font-medium">{{ page.title }}</div><div class="text-xs font-mono text-[var(--c-text-muted)]">/{{ page.path }}</div></td>
            <td class="p-3 text-[var(--c-text-muted)]">{{ lifecycleLabel(page.lifecycle) }}</td>
            <td class="p-3"><div class="flex flex-wrap gap-2"><button class="btn-ghost" type="button" @click="restorePage(page.path)">{{ t('restore') }}</button><button class="btn-danger" type="button" @click="purgePage(page.path)">{{ t('purge') }}</button></div></td>
          </tr>
        </tbody>
      </table>
    </div>
    <h3 class="text-sm font-semibold uppercase tracking-wide text-[var(--c-text-muted)] mt-5 mb-2">{{ t('assets') }}</h3>
    <div class="card overflow-hidden">
      <table class="w-full text-sm">
        <thead class="text-left text-[var(--c-text-muted)] border-b border-gray-200 dark:border-gray-800">
          <tr><th class="p-3 font-medium">{{ t('asset') }}</th><th class="p-3 font-medium">{{ t('type') }}</th><th class="p-3 font-medium">{{ t('size') }}</th><th class="p-3 font-medium w-52">{{ t('actions') }}</th></tr>
        </thead>
        <tbody>
          <tr v-if="loading && !assetTrash.length">
            <td class="p-3" colspan="4"><Skeleton :label="t('loadingTrashedAssets')" :lines="3" /></td>
          </tr>
          <tr v-else-if="!assetTrash.length"><td class="p-3 text-[var(--c-text-muted)]" colspan="4">{{ t('noTrashedAssets') }}</td></tr>
          <tr v-for="asset in assetTrash" :key="asset.id" class="border-b border-gray-100 dark:border-gray-800/60 last:border-0">
            <td class="p-3"><div class="font-medium">{{ asset.filename }}</div><div class="text-xs font-mono text-[var(--c-text-muted)]">{{ asset.url }}</div></td>
            <td class="p-3 text-[var(--c-text-muted)]">{{ asset.mime }}</td>
            <td class="p-3 text-[var(--c-text-muted)]">{{ formatBytes(asset.size) }}</td>
            <td class="p-3"><div class="flex flex-wrap gap-2"><button class="btn-ghost" type="button" @click="restoreAsset(asset.id)">{{ t('restore') }}</button><button class="btn-danger" type="button" @click="purgeAsset(asset)">{{ t('purge') }}</button></div></td>
          </tr>
        </tbody>
      </table>
    </div>
  </section>
</template>
