<script setup lang="ts">
import { friendlyError } from '@/lib/friendlyErrors'
import { ref } from 'vue'
import { Api, type Page } from '@/lib/api'
import { downloadBlob } from '@/lib/download'
import { importCounts, importSummary } from '@/lib/importResults'
import { usePages } from '@/stores/pages'
import { useSpaces } from '@/stores/spaces'
import { useI18n } from '@/lib/i18n'
import { pageStatuses, statusLabel } from '@/lib/labels'
import FileInput from '@/components/FileInput.vue'

const pagesStore = usePages()
const spacesStore = useSpaces()
const { t } = useI18n()
const path = ref('')
const content = ref('')
const labels = ref('')
const status = ref<Page['status']>('draft')
const importing = ref(false)
const loading = ref(false)
const withPersonalSpaces = ref(false)
const error = ref<string | null>(null)
const resultMessage = ref('')
/** The chosen files held no Markdown, as an archive from Notion does: its pages are in archives inside it. */
const nothingFound = ref(false)
const installingDocs = ref(false)

async function exportSite(): Promise<void> {
  loading.value = true
  error.value = null
  try {
    const backup = await Api.exportSite(withPersonalSpaces.value)
    downloadBlob(new Blob([JSON.stringify(backup, null, 2)], { type: 'application/json' }), `kawaii-wiki.ts-backup-${backup.exportedAt.slice(0, 10)}.json`)
  } catch (e) {
    error.value = friendlyError(e)
  } finally {
    loading.value = false
  }
}

async function exportZip(): Promise<void> {
  loading.value = true
  error.value = null
  try {
    downloadBlob(await Api.exportSiteZip(withPersonalSpaces.value), `kawaii-wiki.ts-${new Date().toISOString().slice(0, 10)}.zip`)
  } catch (e) {
    error.value = friendlyError(e)
  } finally {
    loading.value = false
  }
}

async function importBackup(files: FileList | null): Promise<void> {
  const file = files?.[0]
  if (!file) return
  importing.value = true
  error.value = null
  try {
    const manifest = JSON.parse(await file.text()) as Parameters<typeof Api.importSite>[0]
    const result = await Api.importSite(manifest)
    resultMessage.value = importSummary(result)
    await Promise.all([pagesStore.refresh(), spacesStore.refresh()])
  } catch (e) {
    error.value = friendlyError(e)
  } finally {
    importing.value = false
  }
}

async function importBulk(files: FileList | null): Promise<void> {
  if (!files?.length) return
  importing.value = true
  error.value = null
  resultMessage.value = ''
  nothingFound.value = false
  try {
    const result = await Api.importBulk([...files])
    const { failed, ...counts } = importCounts(result.results)
    nothingFound.value = counts.total === 0
    if (nothingFound.value) return
    resultMessage.value = failed ? t('importedFilesPartly', { ...counts, failed }) : t('importedFiles', counts)
    await pagesStore.refresh()
  } catch (e) {
    error.value = friendlyError(e)
  } finally {
    importing.value = false
  }
}

async function importMarkdown(): Promise<void> {
  importing.value = true
  error.value = null
  try {
    await Api.importMarkdown({
      path: path.value,
      content: content.value,
      labels: labels.value.split(',').map((label) => label.trim()).filter(Boolean),
      status: status.value,
    })
    path.value = ''
    content.value = ''
    labels.value = ''
    status.value = 'draft'
    await pagesStore.refresh()
  } catch (e) {
    error.value = friendlyError(e)
  } finally {
    importing.value = false
  }
}

async function installOfficialDocs(): Promise<void> {
  installingDocs.value = true
  error.value = null
  try {
    const result = await Api.installOfficialDocs()
    resultMessage.value = t('docsInstalled', { version: result.version, count: result.results.length })
    await pagesStore.refresh()
  } catch (e) {
    error.value = friendlyError(e)
  } finally {
    installingDocs.value = false
  }
}
</script>

<template>
  <section>
    <h2 class="text-lg font-semibold mb-3">{{ t('backupAndImport') }}</h2>
    <p v-if="error" class="text-sm text-red-700 dark:text-red-400 mb-3">{{ error }}</p>
    <p v-else-if="resultMessage" class="mb-3 text-sm text-emerald-700 dark:text-emerald-300">{{ resultMessage }}</p>
    <div class="admin-import-grid">
      <section class="admin-full-row card p-4">
        <div class="flex flex-wrap items-start justify-between gap-3">
          <div class="max-w-2xl">
            <h3 class="font-semibold">{{ t('officialDocumentation') }}</h3>
            <p class="mt-1 text-sm text-[var(--c-text-muted)]">{{ t('officialDocumentationHint') }}</p>
          </div>
          <button class="btn-primary" type="button" :disabled="installingDocs" @click="installOfficialDocs">{{ installingDocs ? t('installing') : t('installUpdateDocs') }}</button>
        </div>
      </section>
      <section class="card p-4">
        <h3 class="font-semibold mb-3">{{ t('siteExport') }}</h3>
        <label class="flex items-start gap-2 text-sm">
          <input v-model="withPersonalSpaces" class="mt-1 shrink-0" type="checkbox" aria-describedby="export-personal-hint" />
          {{ t('exportPersonalSpaces') }}
        </label>
        <p id="export-personal-hint" class="mb-4 mt-1 text-sm text-[var(--c-text-muted)]">{{ t('exportPersonalSpacesHint') }}</p>
        <div class="flex flex-wrap gap-2">
          <button class="btn-primary" type="button" :disabled="loading" @click="exportSite">{{ t('downloadJson') }}</button>
          <button class="btn-ghost" type="button" :disabled="loading" @click="exportZip">{{ t('downloadMarkdownZip') }}</button>
        </div>
        <label class="mt-4 grid gap-1 text-sm"><span>{{ t('restoreJsonBackup') }}</span><FileInput accept="application/json,.json" :disabled="importing" @change="importBackup($event)" /></label>
      </section>
      <form class="card p-4 space-y-3" @submit.prevent="importMarkdown">
        <h3 class="font-semibold">{{ t('markdownImport') }}</h3>
        <input v-model="path" class="input" :placeholder="t('pathPlaceholder')" :aria-label="t('pagePath')" />
        <textarea v-model="content" class="input min-h-40 font-mono text-sm" :placeholder="t('markdownContent')" :aria-label="t('markdownContent')"></textarea>
        <input v-model="labels" class="input" :placeholder="t('labelsCommaSeparated')" :aria-label="t('labels')" />
        <select v-model="status" class="input" :aria-label="t('pageStatus')"><option v-for="option in pageStatuses" :key="option" :value="option">{{ statusLabel(option) }}</option></select>
        <button class="btn-primary" type="submit" :disabled="importing || !path || !content">{{ importing ? t('importing') : t('importMarkdown') }}</button>
      </form>
      <section class="admin-full-row card p-4">
        <h3 class="font-semibold">{{ t('bulkMarkdownImport') }}</h3>
        <p class="mt-1 text-sm text-[var(--c-text-muted)]">{{ t('bulkMarkdownImportHint') }}</p>
        <p class="mt-1 text-sm text-[var(--c-text-muted)]">
          {{ t('bulkImportElsewhere') }} <a class="quiet-link" href="#migrations">{{ t('adminMigrations') }}</a>
        </p>
        <FileInput class="mt-3" accept="text/markdown,.md,application/zip,.zip" multiple :disabled="importing" @change="importBulk($event)" />
        <p v-if="nothingFound" class="mt-2 text-sm text-red-700 dark:text-red-400" role="alert">
          {{ t('bulkImportNothing') }} <a class="quiet-link" href="#migrations">{{ t('adminMigrations') }}</a>
        </p>
      </section>
    </div>
  </section>
</template>
