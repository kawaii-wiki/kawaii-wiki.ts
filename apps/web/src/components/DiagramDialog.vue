<script setup lang="ts">
import { nextTick, onBeforeUnmount, onMounted, ref, shallowRef } from 'vue'
import { diagramFilename, diagramKindOfPng, diagramMarkdown } from '@kawaii-wiki/core'
import ModalDialog from './ModalDialog.vue'
import { useDialogs } from '@/composables/useDialogs'
import type { DiagramRequest } from '@/composables/useRichBlocks'
import { Api } from '@/lib/api'
import type { DiagramEditor } from '@/lib/diagramEditor'
import { activeLocale, useI18n } from '@/lib/i18n'

const props = defineProps<{ request: DiagramRequest; folder?: string; drawioUrl: string }>()
const emit = defineEmits<{ close: [] }>()

const { t } = useI18n()
const dialogs = useDialogs()
const host = ref<HTMLElement | null>(null)
const heading = props.request.diagram === 'drawio' ? t('drawioTitle') : t('sketchTitle')
const name = ref(props.request.title || (props.request.diagram === 'drawio' ? t('diagramDefaultName') : t('sketchDefaultName')))
const editor = shallowRef<DiagramEditor | null>(null)
const loading = ref(true)
const saving = ref(false)
const problem = ref('')
let gone = false

const reasonOf = (error: unknown): string => (error instanceof Error ? error.message : String(error))

/** Keeps the picture as a new file, so that older versions of the page keep theirs. */
async function keep(png: Blob): Promise<void> {
  saving.value = true
  problem.value = ''
  try {
    const title = name.value.trim() || heading
    const file = new File([png], diagramFilename(props.request.diagram, title), { type: 'image/png' })
    const asset = await Api.uploadAsset(file, props.folder, props.folder)
    props.request.apply(diagramMarkdown({ kind: props.request.diagram, url: asset.url, title }))
  } catch (error) {
    problem.value = t('diagramSaveFailed', { reason: reasonOf(error) })
    throw error
  } finally {
    saving.value = false
  }
}

async function saveSketch(): Promise<void> {
  const png = await editor.value?.save?.().catch((error: unknown) => {
    problem.value = t('diagramSaveFailed', { reason: reasonOf(error) })
    return undefined
  })
  if (png === undefined) return
  // Nothing was drawn: there is nothing to keep.
  if (png) await keep(png).then(() => emit('close'), () => undefined)
  else emit('close')
}

async function cancel(): Promise<void> {
  if (editor.value?.changed() && !await dialogs.confirm({ message: t('diagramDiscard'), confirmLabel: t('diagramDiscardConfirm'), danger: true })) return
  emit('close')
}

/** The picture to change, when it holds a diagram of this kind. */
async function sourceOf(url: string): Promise<Blob | null> {
  if (!url) return null
  const blob = await Api.assetBlob(url)
  if (diagramKindOfPng(new Uint8Array(await blob.arrayBuffer())) !== props.request.diagram) throw new Error(t('diagramNotEditable'))
  return blob
}

onMounted(async () => {
  try {
    if (props.request.diagram === 'drawio' && !props.drawioUrl) throw new Error(t('drawioNotConfigured'))
    const source = await sourceOf(props.request.url)
    await nextTick()
    if (gone || !host.value) return
    const options = { source, language: activeLocale() === 'ja' ? 'ja' as const : 'en' as const, dark: document.documentElement.classList.contains('dark') }
    const opened = props.request.diagram === 'drawio'
      ? await (await import('@/lib/drawio')).openDrawio(host.value, {
          ...options,
          url: props.drawioUrl,
          title: heading,
          onSave: keep,
          onExit: () => emit('close'),
        })
      : await (await import('@/lib/sketchEditor')).openSketch(host.value, options)
    if (gone) opened.destroy()
    else editor.value = opened
  } catch (error) {
    problem.value = t('diagramOpenFailed', { reason: reasonOf(error) })
  } finally {
    loading.value = false
  }
})

onBeforeUnmount(() => {
  gone = true
  editor.value?.destroy()
})
</script>

<template>
  <ModalDialog
    open
    :title="heading"
    :close-on-escape="false"
    container-class="items-stretch justify-center p-2 sm:p-4"
    panel-class="card flex w-full max-w-6xl flex-col gap-2 overflow-auto p-3"
    @close="cancel"
  >
    <div class="flex flex-wrap items-end gap-2">
      <h2 class="text-lg font-semibold mr-auto">{{ heading }}</h2>
      <label class="flex min-w-0 flex-wrap items-center gap-2 text-sm">
        <span>{{ t('diagramName') }}</span>
        <input v-model="name" class="input w-48 max-w-full" type="text" maxlength="200" />
      </label>
      <button v-if="request.diagram === 'excalidraw'" class="btn-primary" type="button" :disabled="!editor || saving" @click="saveSketch">
        {{ saving ? t('saving') : t('diagramSave') }}
      </button>
      <button class="btn-ghost" type="button" @click="cancel">{{ t('cancel') }}</button>
    </div>
    <p v-if="problem" class="text-sm text-red-700 dark:text-red-400" role="alert">{{ problem }}</p>
    <p v-else-if="loading" class="text-sm text-[var(--c-text-muted)]" role="status">{{ t('diagramLoading') }}</p>
    <p v-else-if="saving && request.diagram === 'drawio'" class="text-sm text-[var(--c-text-muted)]" role="status">{{ t('drawioSaving') }}</p>
    <div ref="host" class="diagram-host"></div>
  </ModalDialog>
</template>
