<script setup lang="ts">
import { ref, onMounted, onBeforeUnmount, computed } from 'vue'
import * as Y from 'yjs'
import { WebsocketProvider } from 'y-websocket'
import { yCollab } from 'y-codemirror.next'
import { EditorState } from '@codemirror/state'
import { EditorView } from '@codemirror/view'
import { Api, getToken } from '@/lib/api'
import { WS_BASE_URL } from '@/lib/url'
import { clipboardHttpUrl } from '@/lib/linkPreview'
import { useAuth } from '@/stores/auth'
import { useMarkdownFeatures } from '@/composables/useMarkdownFeatures'
import { vMarkdownEnhance } from '@/lib/markdownEnhance'
import { useI18n } from '@/lib/i18n'
import { blockActions, markdownTextActions, mediaActions, slashCompletionSource, type EditorAction } from '@/lib/editorActions'
import EditorToolbar from '@/components/EditorToolbar.vue'
import AssetPicker from '@/components/AssetPicker.vue'
import ImageUploadDialog from '@/components/ImageUploadDialog.vue'
import { useImageUpload } from '@/composables/useImageUpload'
import { markdownEditorExtensions, useCodeMirrorCommands } from '@/composables/useCodeMirrorEditor'

const props = defineProps<{ room: string; assetFolder?: string }>()
const emit = defineEmits<{ 'update:modelValue': [value: string] }>()

const host = ref<HTMLElement | null>(null)
const uploadInput = ref<HTMLInputElement | null>(null)
const text = ref('')
const synced = ref(false)
const showAssets = ref(false)
const mode = ref<'write' | 'preview'>('write')
const { markdownFeatures, markdownRenderer } = useMarkdownFeatures()
const preview = computed(() => markdownRenderer.value.renderMarkdown(text.value).html)
const auth = useAuth()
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
})

let view: EditorView | null = null
const { replaceSelection, insertSnippet, insertPendingLinkPreview, surround, insertLinePrefix } =
  useCodeMirrorCommands(() => view)
let provider: WebsocketProvider | null = null
let ydoc: Y.Doc | null = null
let disposed = false

/** Deterministic per-user colour so remote cursors are stable & distinct. */
function userColor(seed: string): string {
  let h = 0
  for (let i = 0; i < seed.length; i++) h = (h * 31 + seed.charCodeAt(i)) % 360
  return `hsl(${h}, 70%, 55%)`
}

function chooseImage(): void {
  uploadInput.value?.click()
}

const editorActions: readonly EditorAction[] = [
  ...markdownTextActions({ insertSnippet, surround, insertLinePrefix }),
  ...blockActions(insertSnippet),
  ...mediaActions({ image: chooseImage, assets: () => { showAssets.value = true } }),
]

const slashCompletions = slashCompletionSource(() => editorActions)

function insertAsset(markdown: string): void {
  insertSnippet(markdown)
  showAssets.value = false
}

onMounted(async () => {
  disposed = false
  ydoc = new Y.Doc()
  const ytext = ydoc.getText('content')
  // WebsocketProvider connects to `${WS_BASE_URL}/api/collab/<room>` and speaks the
  // y-websocket protocol our server implements.
  const token = getToken()
  const ticket = token ? await Api.realtimeTicket().catch(() => null) : null
  if (disposed || (token && !ticket)) return
  provider = new WebsocketProvider(`${WS_BASE_URL}/api/collab`, encodeURIComponent(props.room), ydoc, {
    params: ticket ? { ticket: ticket.ticket } : {},
  })

  const name = auth.user?.name ?? t('anonymous')
  const color = userColor(name + (auth.user?.id ?? ''))
  provider.awareness.setLocalStateField('user', { name, color, colorLight: color })
  provider.on('sync', (isSynced: boolean) => {
    synced.value = isSynced
  })

  // Mirror the shared text out for the live preview + the parent's Save.
  const pushUp = (): void => {
    const value = ytext.toString()
    text.value = value
    emit('update:modelValue', value)
  }
  ytext.observe(pushUp)

  view = new EditorView({
    parent: host.value!,
    state: EditorState.create({
      doc: ytext.toString(),
      extensions: markdownEditorExtensions({
        completion: slashCompletions,
        drop: handleImageDrop,
        paste(event) {
            if (handleImagePaste(event)) return true
            const url = clipboardHttpUrl(event.clipboardData)
            if (!url) return false
            event.preventDefault()
            insertPendingLinkPreview(url)
            return true
        },
        extra: [yCollab(ytext, provider.awareness)],
      }),
    }),
  })
  pushUp()
})

onBeforeUnmount(() => {
  disposed = true
  view?.destroy()
  provider?.destroy()
  ydoc?.destroy()
})
</script>

<template>
  <div>
    <div class="flex flex-wrap items-center justify-between gap-2 mb-2">
      <div class="flex items-center gap-1.5 text-xs" :class="synced ? 'text-green-700 dark:text-green-400' : 'text-[var(--c-text-muted)]'">
        <span class="w-2 h-2 rounded-full" :class="synced ? 'bg-green-500' : 'bg-gray-400'"></span>
        {{ synced ? t('collabLive') : t('collabConnecting') }}
      </div>
      <EditorToolbar :actions="editorActions" :busy-id="uploading ? 'image' : undefined" :disabled-ids="pendingImageFiles.length ? ['image'] : []">
        <input ref="uploadInput" class="hidden" type="file" accept="image/*" multiple :aria-label="t('uploadImageFiles')" @change="onImageInput" />
      </EditorToolbar>
    </div>
    <p class="mb-2 text-xs text-[var(--c-text-muted)]">{{ t('insertMenuHint') }}</p>
    <p v-if="uploadError" class="text-sm text-red-600 dark:text-red-400 mb-2">{{ uploadError }}</p>
    <div class="inline-flex rounded-[var(--radius)] border border-[var(--c-border)] bg-[var(--c-surface)] p-1 text-sm lg:hidden">
      <button
        class="rounded px-3 py-1.5"
        :class="mode === 'write' ? 'bg-[var(--c-accent)] text-white' : 'text-[var(--c-text-muted)]'"
        type="button"
        :aria-pressed="mode === 'write'"
        @click="mode = 'write'"
      >
        {{ t('write') }}
      </button>
      <button
        class="rounded px-3 py-1.5"
        :class="mode === 'preview' ? 'bg-[var(--c-accent)] text-white' : 'text-[var(--c-text-muted)]'"
        type="button"
        :aria-pressed="mode === 'preview'"
        @click="mode = 'preview'"
      >
        {{ t('preview') }}
      </button>
    </div>
    <div class="grid grid-cols-1 gap-4 lg:grid-cols-2 lg:h-[60vh]">
      <div
        ref="host"
        class="h-[calc(100dvh-18rem)] min-h-[24rem] overflow-hidden rounded-lg border border-gray-200 dark:border-gray-800 lg:block lg:h-auto"
        :class="mode === 'write' ? 'block' : 'hidden'"
      ></div>
      <div
        class="prose dark:prose-invert h-[calc(100dvh-18rem)] min-h-[24rem] max-w-none overflow-auto rounded-lg border border-gray-200 bg-white p-5 dark:border-gray-800 dark:bg-gray-900 lg:block lg:h-auto"
        :class="mode === 'preview' ? 'block' : 'hidden'"
        v-markdown-enhance="markdownFeatures"
        v-html="preview"
      ></div>
    </div>
    <AssetPicker :open="showAssets" :folder="props.assetFolder" @close="showAssets = false" @insert="insertAsset" />
    <ImageUploadDialog
      :open="pendingImageFiles.length > 0"
      :files="pendingImageFiles"
      @cancel="cancelImageUpload"
      @complete="uploadPreparedImages"
    />
  </div>
</template>

<style>
/* Remote collaborator cursors (y-codemirror.next colours these inline). */
.cm-ySelectionCaret {
  position: relative;
  border-left: 2px solid;
  margin-left: -1px;
}
.cm-ySelectionInfo {
  position: absolute;
  top: -1.4em;
  left: -2px;
  font-size: var(--fs-2xs);
  padding: 0 4px;
  color: #fff;
  border-radius: 3px 3px 3px 0;
  white-space: nowrap;
  opacity: 0.9;
}
</style>
