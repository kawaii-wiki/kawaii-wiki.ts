<script setup lang="ts">
import { ref, onMounted, onBeforeUnmount, nextTick, watch, computed } from 'vue'
import { EditorState } from '@codemirror/state'
import { EditorView } from '@codemirror/view'
import {
  parseIcsEvents,
  calendarEventToFence,
  type CalendarEvent,
} from '@kawaii-wiki/core'
import { clipboardHttpUrl } from '@/lib/linkPreview'
import { useMarkdownFeatures } from '@/composables/useMarkdownFeatures'
import { vMarkdownEnhance } from '@/lib/markdownEnhance'
import { useI18n } from '@/lib/i18n'
import { baseActions, blockActions, markdownTextActions, mediaActions, mentionCompletionSource, slashCompletionSource, type EditorAction } from '@/lib/editorActions'
import { usePreviewComments } from '@/composables/usePreviewComments'
import { NO_MARKS, type AssistableEditor, type EditorCommentMarks } from '@/lib/editorComments'
import { commentMarks, placeAtCursor, scrollToMark, selectedText, showMarks } from '@/lib/sourceComments'
import EditorToolbar from '@/components/EditorToolbar.vue'
import AssetPicker from '@/components/AssetPicker.vue'
import ImageUploadDialog from '@/components/ImageUploadDialog.vue'
import ModalDialog from '@/components/ModalDialog.vue'
import { useImageUpload } from '@/composables/useImageUpload'
import { markdownEditorExtensions, useCodeMirrorCommands, useCodeMirrorRichBlocks } from '@/composables/useCodeMirrorEditor'
import RichBlockDialogs from '@/components/RichBlockDialogs.vue'

const props = defineProps<{ modelValue: string; assetFolder?: string; mentionPath?: string; comments?: EditorCommentMarks }>()
const emit = defineEmits<{ 'update:modelValue': [value: string]; openThread: [threadId: string] }>()

const host = ref<HTMLElement | null>(null)
const uploadInput = ref<HTMLInputElement | null>(null)
const icsInput = ref<HTMLInputElement | null>(null)
const showIcs = ref(false)
const showAssets = ref(false)
const icsText = ref('')
const mode = ref<'write' | 'preview'>('write')
let view: EditorView | null = null
const { replaceSelection, insertSnippet, insertPendingLinkPreview, surround, insertLinePrefix } =
  useCodeMirrorCommands(() => view)
const rich = useCodeMirrorRichBlocks(() => view, { insertSnippet, replaceSelection })
const { markdownFeatures, markdownRenderer } = useMarkdownFeatures()
const { t } = useI18n()
const {
  uploading,
  uploadError,
  pendingImageFiles,
  cancelImageUpload,
  uploadPreparedImages,
  onImageInput,
  handleImagePaste,
  handleImageDrop,
} = useImageUpload({
  folder: () => props.assetFolder,
  insert: (asset, alt) => insertSnippet(`![${alt}](${asset.url})\n`),
  diagram: (markdown) => insertSnippet(`${markdown}\n`),
})

// Live preview shares the EXACT renderer the server uses on save.
const previewElement = ref<HTMLElement | null>(null)
const preview = usePreviewComments(
  previewElement,
  computed(() => markdownRenderer.value.renderMarkdown(props.modelValue).html),
  () => props.comments,
)
const icsEvents = computed(() => parseIcsEvents(icsText.value))

const baseEditorActions = baseActions(insertSnippet)
const editorActions = computed<readonly EditorAction[]>(() => [
  ...markdownTextActions({ insertSnippet, surround, insertLinePrefix }),
  ...blockActions(insertSnippet),
  ...rich.actions.value,
  ...baseEditorActions,
  ...mediaActions({ image: chooseImage, assets: () => { showAssets.value = true } }),
  {
    id: 'ics',
    group: 'media',
    label: 'toolbarIcs',
    icon: '.ics',
    detail: 'toolbarIcsDetail',
    keywords: ['ics', 'calendar', '予定'],
    run: chooseIcs,
  },
])

const slashCompletions = slashCompletionSource(() => editorActions.value)

function chooseImage(): void {
  uploadInput.value?.click()
}

function chooseIcs(): void {
  icsInput.value?.click()
}

async function onIcsInput(event: Event): Promise<void> {
  const input = event.target as HTMLInputElement
  const file = input.files?.[0]
  if (file) {
    icsText.value = await file.text()
    showIcs.value = true
  }
  input.value = ''
}

function insertIcsEvent(event: CalendarEvent): void {
  insertSnippet(calendarEventToFence(event))
  showIcs.value = false
}

function insertAsset(markdown: string): void {
  insertSnippet(markdown)
  showAssets.value = false
}

const markedText = (): EditorCommentMarks => props.comments ?? NO_MARKS
watch(() => props.comments, () => showMarks(view, markedText()))
defineExpose<AssistableEditor>({
  currentPlace: () => (view ? placeAtCursor(view.state, markedText()) : null),
  selectedText: () => selectedText(view),
  focus: () => view?.focus(),
  showMark: (mark) => {
    mode.value = 'write'
    void nextTick(() => scrollToMark(view, mark, markedText()))
  },
})

onMounted(() => {
  view = new EditorView({
    parent: host.value!,
    state: EditorState.create({
      doc: props.modelValue,
      extensions: markdownEditorExtensions({
        completions: [slashCompletions, mentionCompletionSource(() => props.mentionPath ?? '')],
        drop: handleImageDrop,
        paste(event) {
            if (handleImagePaste(event)) return true
            const url = clipboardHttpUrl(event.clipboardData)
            if (!url) return false
            event.preventDefault()
            insertPendingLinkPreview(url)
            return true
        },
        extra: [commentMarks((threadId) => emit('openThread', threadId)), EditorView.updateListener.of((update) => {
          if (update.docChanged) emit('update:modelValue', update.state.doc.toString())
        }), ...rich.syncedExtensions()],
      }),
    }),
  })
  showMarks(view, markedText())
})

// Keep the editor in sync if the value is replaced from the outside.
watch(
  () => props.modelValue,
  (value) => {
    if (view && value !== view.state.doc.toString()) {
      view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: value } })
    }
  },
)

onBeforeUnmount(() => view?.destroy())
</script>

<template>
  <div class="space-y-3">
    <EditorToolbar :actions="editorActions" :busy-id="uploading ? 'image' : undefined" :disabled-ids="pendingImageFiles.length ? ['image'] : []">
      <input ref="uploadInput" class="hidden" type="file" accept="image/*" multiple :aria-label="t('uploadImageFiles')" @change="onImageInput" />
      <input ref="icsInput" class="hidden" type="file" accept=".ics,text/calendar" :aria-label="t('importIcs')" @change="onIcsInput" />
    </EditorToolbar>
    <p class="text-xs text-[var(--c-text-muted)]">{{ t('insertMenuHint') }}</p>
    <p v-if="uploadError" class="text-sm text-red-700 dark:text-red-400">{{ uploadError }}</p>
    <div class="inline-flex rounded-[var(--radius)] border border-[var(--c-border)] bg-[var(--c-surface)] p-1 text-sm lg:hidden">
      <button
        class="rounded px-3 py-1.5"
        :class="mode === 'write' ? 'bg-[var(--c-accent)] text-[var(--c-on-accent)]' : 'text-[var(--c-text-muted)]'"
        type="button"
        :aria-pressed="mode === 'write'"
        @click="mode = 'write'"
      >
        {{ t('write') }}
      </button>
      <button
        class="rounded px-3 py-1.5"
        :class="mode === 'preview' ? 'bg-[var(--c-accent)] text-[var(--c-on-accent)]' : 'text-[var(--c-text-muted)]'"
        type="button"
        :aria-pressed="mode === 'preview'"
        @click="mode = 'preview'"
      >
        {{ t('preview') }}
      </button>
    </div>
    <div class="grid grid-cols-1 gap-4 lg:grid-cols-2 lg:h-[65vh]">
      <div
        ref="host"
        class="h-[calc(100dvh-18rem)] min-h-[24rem] overflow-hidden rounded-lg border border-[var(--c-border)] lg:block lg:h-auto"
        :class="mode === 'write' ? 'block' : 'hidden'"
      ></div>
      <div
        ref="previewElement"
        class="prose dark:prose-invert h-[calc(100dvh-18rem)] min-h-[24rem] max-w-none overflow-auto rounded-lg border border-[var(--c-border)] bg-[var(--c-surface)] p-5 lg:block lg:h-auto"
        :class="mode === 'preview' ? 'block' : 'hidden'"
        data-kw-editable
        v-markdown-enhance="markdownFeatures"
        v-html="preview"
      ></div>
    </div>

    <ModalDialog
      :open="showIcs"
      :title="t('importIcs')"
      panel-class="card w-full max-w-2xl p-4 space-y-4"
      @close="showIcs = false"
    >
        <div class="flex items-center justify-between gap-3">
          <h2 class="text-lg font-semibold">{{ t('importIcs') }}</h2>
          <button class="btn-ghost" type="button" @click="showIcs = false">{{ t('close') }}</button>
        </div>
        <textarea v-model="icsText" class="input min-h-38 font-mono text-sm" spellcheck="false" :aria-label="t('importIcsContent')"></textarea>
        <div v-if="icsEvents.length" class="space-y-2 max-h-64 overflow-auto">
          <div
            v-for="(event, index) in icsEvents"
            :key="index"
            class="rounded-md border border-[var(--c-border)] p-3 flex items-start justify-between gap-3"
          >
            <div class="min-w-0">
              <div class="font-semibold truncate">{{ event.title }}</div>
              <div class="text-sm text-[var(--c-text-muted)]">{{ event.start }}<template v-if="event.end"> - {{ event.end }}</template></div>
              <div v-if="event.location" class="text-sm text-[var(--c-text-muted)] truncate">{{ event.location }}</div>
            </div>
            <button class="btn-primary shrink-0" type="button" @click="insertIcsEvent(event)">{{ t('insert') }}</button>
          </div>
        </div>
        <p v-else class="text-sm text-[var(--c-text-muted)]">{{ t('noEventsFound') }}</p>
    </ModalDialog>
    <RichBlockDialogs :request="rich.request.value" :folder="props.assetFolder" :drawio-url="rich.markdownFeatures.value.drawioUrl" @close="rich.request.value = null" />
    <AssetPicker :open="showAssets" :folder="props.assetFolder" @close="showAssets = false" @insert="insertAsset" />
    <ImageUploadDialog
      :open="pendingImageFiles.length > 0"
      :files="pendingImageFiles"
      @cancel="cancelImageUpload"
      @complete="uploadPreparedImages"
    />
  </div>
</template>
