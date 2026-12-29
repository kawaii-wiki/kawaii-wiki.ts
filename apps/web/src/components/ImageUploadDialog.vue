<script setup lang="ts">
import { friendlyError } from '@/lib/friendlyErrors'
import { computed, onBeforeUnmount, reactive, ref, watch } from 'vue'
import ModalDialog from '@/components/ModalDialog.vue'
import { formatBytes } from '@/lib/assets'
import { useI18n } from '@/lib/i18n'
import {
  centeredSquareCrop,
  fitResize,
  fullImageCrop,
  normalizeCropRect,
  renderEditedImageFile,
  type ImageCropRect,
} from '@/lib/imageUpload'

const props = defineProps<{
  open: boolean
  files: readonly File[]
}>()

const emit = defineEmits<{
  cancel: []
  complete: [files: File[]]
}>()

const { t } = useI18n()
const index = ref(0)
const prepared = ref<File[]>([])
const sourceUrl = ref<string | null>(null)
const naturalWidth = ref(0)
const naturalHeight = ref(0)
const loading = ref(false)
const processing = ref(false)
const error = ref<string | null>(null)
const maxWidthInput = ref('')
const maxHeightInput = ref('')
const crop = reactive<ImageCropRect>({ x: 0, y: 0, width: 1, height: 1 })

const currentFile = computed(() => props.files[index.value] ?? null)
const currentBounds = computed(() => ({ width: naturalWidth.value || 1, height: naturalHeight.value || 1 }))
const currentCrop = computed(() => normalizeCropRect(crop, currentBounds.value))
const outputSize = computed(() =>
  fitResize(currentCrop.value, {
    maxWidth: positiveIntegerFromInput(maxWidthInput.value),
    maxHeight: positiveIntegerFromInput(maxHeightInput.value),
  }),
)
const progressLabel = computed(() => {
  const total = Math.max(props.files.length, 1)
  return t('imageProgress', { current: Math.min(index.value + 1, total), total })
})
const canApply = computed(() => Boolean(currentFile.value && naturalWidth.value && naturalHeight.value && !loading.value && !processing.value))
const cropStyle = computed(() => {
  const bounds = currentBounds.value
  const rect = currentCrop.value
  return {
    left: `${(rect.x / bounds.width) * 100}%`,
    top: `${(rect.y / bounds.height) * 100}%`,
    width: `${(rect.width / bounds.width) * 100}%`,
    height: `${(rect.height / bounds.height) * 100}%`,
    boxShadow: '0 0 0 9999px rgb(0 0 0 / 0.45)',
  }
})

function positiveIntegerFromInput(value: string): number | undefined {
  const parsed = Number(value)
  return Number.isFinite(parsed) && parsed > 0 ? Math.round(parsed) : undefined
}


function revokeSourceUrl(): void {
  if (sourceUrl.value) URL.revokeObjectURL(sourceUrl.value)
  sourceUrl.value = null
}

function assignCrop(next: ImageCropRect): void {
  const rect = normalizeCropRect(next, currentBounds.value)
  crop.x = rect.x
  crop.y = rect.y
  crop.width = rect.width
  crop.height = rect.height
}

function resetCrop(): void {
  assignCrop(fullImageCrop(currentBounds.value))
}

function squareCrop(): void {
  assignCrop(centeredSquareCrop(currentBounds.value))
}

function setCropField(field: keyof ImageCropRect, value: string): void {
  const parsed = Number(value)
  if (!Number.isFinite(parsed)) return
  assignCrop({ ...currentCrop.value, [field]: Math.round(parsed) })
}

function setResizeInput(kind: 'width' | 'height', value: string): void {
  const normalized = value.replace(/[^\d]/g, '')
  if (kind === 'width') maxWidthInput.value = normalized
  else maxHeightInput.value = normalized
}

function loadCurrentFile(): void {
  revokeSourceUrl()
  error.value = null
  naturalWidth.value = 0
  naturalHeight.value = 0
  maxWidthInput.value = ''
  maxHeightInput.value = ''
  const file = currentFile.value
  if (!props.open || !file) return

  loading.value = true
  const url = URL.createObjectURL(file)
  sourceUrl.value = url
  const image = new Image()
  image.onload = () => {
    if (sourceUrl.value !== url) return
    naturalWidth.value = image.naturalWidth || image.width || 1
    naturalHeight.value = image.naturalHeight || image.height || 1
    resetCrop()
    loading.value = false
  }
  image.onerror = () => {
    if (sourceUrl.value !== url) return
    error.value = t('imageLoadForEditFailed')
    loading.value = false
  }
  image.src = url
}

function advance(file: File): void {
  prepared.value.push(file)
  if (index.value + 1 >= props.files.length) {
    emit('complete', [...prepared.value])
    return
  }
  index.value += 1
  loadCurrentFile()
}

function uploadOriginal(): void {
  const file = currentFile.value
  if (!file || processing.value) return
  advance(file)
}

async function applyChanges(): Promise<void> {
  const file = currentFile.value
  if (!file || !canApply.value) return
  processing.value = true
  error.value = null
  try {
    const edited = await renderEditedImageFile(file, {
      crop: currentCrop.value,
      output: outputSize.value,
    })
    advance(edited)
  } catch (e) {
    error.value = friendlyError(e)
  } finally {
    processing.value = false
  }
}

function cancel(): void {
  if (processing.value) return
  emit('cancel')
}

watch(
  () => props.open,
  (open) => {
    if (!open) {
      revokeSourceUrl()
      return
    }
    index.value = 0
    prepared.value = []
    loadCurrentFile()
  },
  { immediate: true },
)

watch(
  () => props.files,
  () => {
    if (!props.open) return
    index.value = 0
    prepared.value = []
    loadCurrentFile()
  },
)

onBeforeUnmount(revokeSourceUrl)
</script>

<template>
  <ModalDialog
    :open="open"
    :title="t('prepareImageUpload')"
    container-class="items-center justify-center p-4"
    panel-class="w-full max-w-5xl max-h-[90vh] overflow-hidden rounded-lg border border-gray-200 bg-white shadow-xl dark:border-gray-800 dark:bg-gray-950"
    @close="cancel"
  >
    <div class="flex flex-wrap items-center justify-between gap-3 border-b border-gray-200 px-4 py-3 dark:border-gray-800">
      <div class="min-w-0">
        <h2 class="font-semibold">{{ t('prepareImageUpload') }}</h2>
        <div v-if="currentFile" class="truncate text-xs text-[var(--c-text-muted)]">
          {{ currentFile.name }} - {{ formatBytes(currentFile.size) }} - {{ progressLabel }}
        </div>
      </div>

    </div>

    <div class="grid max-h-[calc(90vh-8.5rem)] grid-cols-1 gap-4 overflow-auto p-4 lg:grid-cols-[minmax(0,1fr)_20rem]">
      <div class="min-h-72 overflow-hidden rounded-md border border-gray-200 bg-gray-100 dark:border-gray-800 dark:bg-gray-900">
        <div class="flex h-full min-h-72 items-center justify-center p-3">
          <div v-if="sourceUrl" class="relative max-h-[62vh] max-w-full overflow-hidden">
            <img :src="sourceUrl" :alt="currentFile?.name || t('imagePreview')" class="block max-h-[62vh] max-w-full object-contain" />
            <div
              v-if="naturalWidth && naturalHeight"
              class="pointer-events-none absolute border-2 border-white ring-1 ring-black/40"
              :style="cropStyle"
            ></div>
          </div>
          <p v-else class="text-sm text-[var(--c-text-muted)]">{{ t('noImageSelected') }}</p>
        </div>
      </div>

      <div class="space-y-4">
        <p v-if="error" class="text-sm text-red-600 dark:text-red-400">{{ error }}</p>
        <p v-else-if="loading" class="text-sm text-[var(--c-text-muted)]">{{ t('loadingImage') }}</p>

        <fieldset class="space-y-3" :disabled="!naturalWidth || !naturalHeight || processing">
          <legend class="sr-only">{{ t('crop') }}</legend>
          <div class="flex items-center justify-between gap-3">
            <div class="text-sm font-semibold">{{ t('crop') }}</div>
            <div class="flex gap-2">
              <button class="btn-ghost py-1 text-xs" type="button" @click="resetCrop">{{ t('reset') }}</button>
              <button class="btn-ghost py-1 text-xs" type="button" @click="squareCrop">{{ t('cropSquare') }}</button>
            </div>
          </div>

          <div class="grid grid-cols-2 gap-2">
            <label class="text-xs text-[var(--c-text-muted)]">
              X
              <input class="input mt-1 h-9 text-sm" type="number" min="0" :max="naturalWidth - 1" :value="currentCrop.x" @input="setCropField('x', ($event.target as HTMLInputElement).value)" />
            </label>
            <label class="text-xs text-[var(--c-text-muted)]">
              Y
              <input class="input mt-1 h-9 text-sm" type="number" min="0" :max="naturalHeight - 1" :value="currentCrop.y" @input="setCropField('y', ($event.target as HTMLInputElement).value)" />
            </label>
            <label class="text-xs text-[var(--c-text-muted)]">
              {{ t('width') }}
              <input class="input mt-1 h-9 text-sm" type="number" min="1" :max="naturalWidth - currentCrop.x" :value="currentCrop.width" @input="setCropField('width', ($event.target as HTMLInputElement).value)" />
            </label>
            <label class="text-xs text-[var(--c-text-muted)]">
              {{ t('height') }}
              <input class="input mt-1 h-9 text-sm" type="number" min="1" :max="naturalHeight - currentCrop.y" :value="currentCrop.height" @input="setCropField('height', ($event.target as HTMLInputElement).value)" />
            </label>
          </div>
        </fieldset>

        <fieldset class="space-y-3" :disabled="!naturalWidth || !naturalHeight || processing">
          <legend class="text-sm font-semibold">{{ t('resize') }}</legend>
          <div class="grid grid-cols-2 gap-2">
            <label class="text-xs text-[var(--c-text-muted)]">
              {{ t('maxWidth') }}
              <input class="input mt-1 h-9 text-sm" inputmode="numeric" :placeholder="t('originalSize')" :value="maxWidthInput" @input="setResizeInput('width', ($event.target as HTMLInputElement).value)" />
            </label>
            <label class="text-xs text-[var(--c-text-muted)]">
              {{ t('maxHeight') }}
              <input class="input mt-1 h-9 text-sm" inputmode="numeric" :placeholder="t('originalSize')" :value="maxHeightInput" @input="setResizeInput('height', ($event.target as HTMLInputElement).value)" />
            </label>
          </div>
          <div class="rounded-md bg-gray-100 px-3 py-2 text-sm text-[var(--c-text-muted)] dark:bg-gray-900 dark:text-gray-300">
            {{ t('outputSize', { width: outputSize.width, height: outputSize.height }) }}
          </div>
        </fieldset>
      </div>
    </div>

    <div class="flex flex-wrap justify-end gap-2 border-t border-gray-200 px-4 py-3 dark:border-gray-800">
      <button class="btn-ghost" type="button" :disabled="processing" @click="cancel">{{ t('cancel') }}</button>
      <button class="btn-ghost" type="button" :disabled="processing || !currentFile" @click="uploadOriginal">{{ t('uploadOriginal') }}</button>
      <button class="btn-primary" type="button" :disabled="!canApply" @click="applyChanges">
        {{ processing ? t('preparing') : t('upload') }}
      </button>
    </div>
  </ModalDialog>
</template>
