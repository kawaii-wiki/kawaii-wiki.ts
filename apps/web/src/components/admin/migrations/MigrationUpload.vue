<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { Api, type MigrationJobDetails } from '@/lib/api'
import { formatBytes } from '@/lib/assets'
import { DOCUMENT_TYPES, documentsArchive } from '@/lib/documentFiles'
import { friendlyError } from '@/lib/friendlyErrors'
import { useI18n } from '@/lib/i18n'
import FileInput from '@/components/FileInput.vue'

const props = defineProps<{
  job: MigrationJobDetails
  /** Chosen when the job was made, and sent right away. */
  given?: File | null
}>()
const emit = defineEmits<{ uploaded: []; changed: [job: MigrationJobDetails]; sending: [isSending: boolean] }>()
const { t } = useI18n()

const file = ref<File | null>(props.given ?? null)
const upload = ref<AbortController | null>(null)
const error = ref<string | null>(null)
const isDocuments = computed(() => props.job.adapter === 'documents')
/** Several documents become one file before it is sent. */
let choices = 0
async function choose(files: FileList | null): Promise<void> {
  const choice = ++choices
  const chosen = Array.from(files ?? [])
  file.value = isDocuments.value ? null : chosen[0] ?? null
  error.value = null
  if (!isDocuments.value || !chosen.length) return
  try {
    const packed = await documentsArchive(chosen)
    if (choice === choices) file.value = packed
  } catch (e) {
    if (choice === choices) error.value = (e as Error).message
  }
}

const progress = computed(() => t('migrationUploading', { done: formatBytes(props.job.sourceSize), total: formatBytes(file.value?.size ?? 0) }))

/** Whatever has arrived stays there, so an upload that was cut off goes on from that point. */
async function start(): Promise<void> {
  const chosen = file.value
  if (!chosen) return
  const { id, partSize } = props.job
  let arrived = props.job.sourceSize
  error.value = null
  if (arrived > chosen.size || (arrived < chosen.size && arrived % partSize !== 0)) {
    error.value = t(isDocuments.value ? 'migrationUploadOtherFiles' : 'migrationUploadOtherFile')
    return
  }
  const control = new AbortController()
  upload.value = control
  try {
    while (arrived < chosen.size) {
      const job = await Api.adminUploadMigrationPart(id, arrived, chosen.slice(arrived, arrived + partSize), control.signal)
      arrived = job.sourceSize
      emit('changed', job)
    }
    emit('uploaded')
  } catch (e) {
    // The browser says of a lost connection only that the request failed, in its own language.
    if (!control.signal.aborted) error.value = e instanceof TypeError ? t('migrationUploadLost') : friendlyError(e)
  } finally {
    upload.value = null
  }
}

watch(() => upload.value !== null, (isSending) => emit('sending', isSending))
onMounted(() => {
  if (props.given) void start()
})
onBeforeUnmount(() => {
  upload.value?.abort()
  emit('sending', false)
})
</script>

<template>
  <form class="grid gap-3" @submit.prevent="start">
    <div class="grid gap-1.5">
      <span class="text-sm font-medium">{{ t(isDocuments ? 'migrationDocuments' : 'migrationArchive') }}</span>
      <!-- Also in the moment after the last part, before the job takes the next step. -->
      <p v-if="file && file === given && !error && (upload || job.sourceSize >= file.size)" class="break-all text-sm">{{ file.name }}</p>
      <FileInput
        v-else
        :droppable="isDocuments"
        :multiple="isDocuments"
        :accept="isDocuments ? DOCUMENT_TYPES : 'application/zip,.zip'"
        :aria-label="t(isDocuments ? 'migrationDocuments' : 'migrationArchive')"
        :disabled="upload !== null"
        @change="choose"
      />
      <!-- With the file at hand, the button goes on by itself: there is nothing to choose. -->
      <p v-if="job.sourceSize && !upload && !file" class="text-sm text-[var(--c-text-muted)]">{{ t(isDocuments ? 'migrationUploadContinueFiles' : 'migrationUploadContinue', { done: formatBytes(job.sourceSize) }) }}</p>
    </div>
    <div v-if="upload" class="grid max-w-lg gap-1.5">
      <progress class="w-full accent-[var(--c-accent)]" :value="job.sourceSize" :max="file?.size ?? 1" :aria-label="t(isDocuments ? 'migrationDocuments' : 'migrationArchive')"></progress>
      <p class="text-sm">{{ progress }}</p>
    </div>
    <p v-if="error" class="text-sm text-red-700 dark:text-red-400" role="alert">{{ error }}</p>
    <div class="flex flex-wrap gap-2">
      <button class="btn-primary" type="submit" :disabled="!file || upload !== null">{{ t('migrationUpload') }}</button>
      <button v-if="upload" class="btn-ghost" type="button" @click="upload.abort()">{{ t('migrationCancel') }}</button>
    </div>
  </form>
</template>
