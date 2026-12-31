<script setup lang="ts">
import { ref, onMounted, onBeforeUnmount, nextTick, computed, watch } from 'vue'
import * as Y from 'yjs'
import { WebsocketProvider } from 'y-websocket'
import { collabExtensions } from '@/lib/collabExtensions'
import { EditorState } from '@codemirror/state'
import { EditorView } from '@codemirror/view'
import { Api, getToken } from '@/lib/api'
import { WS_BASE_URL } from '@/lib/url'
import { clipboardHttpUrl } from '@/lib/linkPreview'
import { useAuth } from '@/stores/auth'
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
import { useImageUpload } from '@/composables/useImageUpload'
import { markdownEditorExtensions, useCodeMirrorCommands, useCodeMirrorRichBlocks } from '@/composables/useCodeMirrorEditor'
import RichBlockDialogs from '@/components/RichBlockDialogs.vue'

const props = defineProps<{
  room: string
  modelValue: string
  assetFolder?: string
  mentionPath?: string
  comments?: EditorCommentMarks
  /** Sharing stops and the editor stays as it is: what is typed from now on stays here until it is saved. */
  alone?: boolean
}>()
const emit = defineEmits<{
  'update:modelValue': [value: string]
  /** The page version that contains everything shared so far. */
  version: [updatedAt: number]
  /** The session our text is in sync with, or null while it is not. */
  session: [id: string | null]
  /** Shared editing is over for this session; the text so far stays with the parent. */
  detached: []
  openThread: [threadId: string]
}>()

/** How long to wait for the shared text before editing alone. */
const JOIN_TIMEOUT_MS = 10_000

const host = ref<HTMLElement | null>(null)
const uploadInput = ref<HTMLInputElement | null>(null)
const text = ref('')
const synced = ref(false)
const showAssets = ref(false)
const mode = ref<'write' | 'preview'>('write')
const { markdownFeatures, markdownRenderer } = useMarkdownFeatures()
const previewElement = ref<HTMLElement | null>(null)
const preview = usePreviewComments(
  previewElement,
  computed(() => markdownRenderer.value.renderMarkdown(text.value).html),
  () => props.comments,
)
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
  diagram: (markdown) => insertSnippet(`${markdown}\n`),
})

let view: EditorView | null = null
const { replaceSelection, insertSnippet, insertPendingLinkPreview, surround, insertLinePrefix } =
  useCodeMirrorCommands(() => view)
const rich = useCodeMirrorRichBlocks(() => view, { insertSnippet, replaceSelection })
let provider: WebsocketProvider | null = null
let ydoc: Y.Doc | null = null
let disposed = false
/** The shared text has arrived. Before that, ours is empty and must not reach the parent. */
let joined = false
let detached = false
let joinTimer: ReturnType<typeof setTimeout> | undefined

function detach(): void {
  if (disposed || detached) return
  detached = true
  clearTimeout(joinTimer)
  provider?.disconnect()
  emit('session', null)
  emit('detached')
}

/** Leaves the others without leaving the editor, so that the cursor stays where it is. */
watch(() => props.alone, (alone) => {
  if (!alone) return
  clearTimeout(joinTimer)
  provider?.disconnect()
  synced.value = false
  emit('session', null)
})

/** Replace only the part that differs, so that other people's cursors stay in place. */
function replaceSharedText(ytext: Y.Text, next: string): void {
  const current = ytext.toString()
  let start = 0
  while (start < current.length && start < next.length && current[start] === next[start]) start += 1
  let end = 0
  while (end < current.length - start && end < next.length - start && current.at(-1 - end) === next.at(-1 - end)) end += 1
  ytext.doc?.transact(() => {
    ytext.delete(start, current.length - start - end)
    ytext.insert(start, next.slice(start, next.length - end))
  })
}

// The parent adds text too: attachment links, for example.
watch(() => props.modelValue, (value) => {
  const ytext = ydoc?.getText('content')
  if (joined && !detached && ytext && value !== ytext.toString()) replaceSharedText(ytext, value)
})

/** Deterministic per-user colour so remote cursors are stable & distinct. */
function userColor(seed: string): string {
  let h = 0
  for (let i = 0; i < seed.length; i++) h = (h * 31 + seed.charCodeAt(i)) % 360
  return `hsl(${h}, 70%, 55%)`
}

function chooseImage(): void {
  uploadInput.value?.click()
}

const baseEditorActions = baseActions(insertSnippet)
const editorActions = computed<readonly EditorAction[]>(() => [
  ...markdownTextActions({ insertSnippet, surround, insertLinePrefix }),
  ...blockActions(insertSnippet),
  ...rich.actions.value,
  ...baseEditorActions,
  ...mediaActions({ image: chooseImage, assets: () => { showAssets.value = true } }),
])

const slashCompletions = slashCompletionSource(() => editorActions.value)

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

onMounted(async () => {
  disposed = false
  ydoc = new Y.Doc()
  const ytext = ydoc.getText('content')
  // WebsocketProvider connects to `${WS_BASE_URL}/api/collab/<room>` and speaks the
  // y-websocket protocol our server implements.
  joinTimer = setTimeout(() => { if (!joined) detach() }, JOIN_TIMEOUT_MS)
  const token = getToken()
  const ticket = token ? await Api.realtimeTicket().catch(() => null) : null
  if (disposed || detached) return
  if (token && !ticket) {
    detach()
    return
  }
  provider = new WebsocketProvider(`${WS_BASE_URL}/api/collab`, encodeURIComponent(props.room), ydoc, {
    params: ticket ? { ticket: ticket.ticket } : {},
    // Tabs sync through the server. A tab from an ended session must not merge its text into this one.
    disableBc: true,
  })

  const meta = ydoc.getMap('meta')
  meta.observe(() => {
    const updatedAt = meta.get('updatedAt')
    if (typeof updatedAt === 'number') emit('version', updatedAt)
    if (meta.get('stale') === true) detach()
  })
  // A ticket works once, so every new connection needs a fresh one. The session id
  // lets the server refuse us when our document would no longer merge with its own.
  provider.on('connection-close', () => {
    if (props.alone) return
    void Api.realtimeTicket().then((next) => {
      const session = meta.get('room')
      if (provider) provider.params = { ticket: next.ticket, ...(typeof session === 'string' ? { session } : {}) }
    }).catch(() => undefined)
  })
  provider.on('closed', detach)

  const name = auth.user?.name ?? t('anonymous')
  const color = userColor(name + (auth.user?.id ?? ''))
  provider.awareness.setLocalStateField('user', { name, color, colorLight: color })
  provider.on('sync', (isSynced: boolean) => {
    synced.value = isSynced
    const session = meta.get('room')
    if (!detached) emit('session', isSynced && typeof session === 'string' ? session : null)
    if (!isSynced || joined) return
    joined = true
    clearTimeout(joinTimer)
    pushUp()
  })

  // Mirror the shared text out for the live preview + the parent's Save.
  const pushUp = (): void => {
    if (!joined || detached) return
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
        extra: [
          collabExtensions(ytext, provider.awareness),
          commentMarks((threadId) => emit('openThread', threadId)),
          ...rich.syncedExtensions(),
        ],
      }),
    }),
  })
  showMarks(view, markedText())
})

onBeforeUnmount(() => {
  disposed = true
  clearTimeout(joinTimer)
  view?.destroy()
  provider?.destroy()
  ydoc?.destroy()
})
</script>

<template>
  <div>
    <div class="flex flex-wrap items-center justify-between gap-2 mb-2">
      <!-- Alone, there is no connection to report. -->
      <div v-if="!alone" class="flex items-center gap-1.5 text-xs" :class="synced ? 'text-green-700 dark:text-green-400' : 'text-[var(--c-text-muted)]'">
        <span class="w-2 h-2 rounded-full" :class="synced ? 'bg-green-500' : 'bg-gray-400'"></span>
        {{ synced ? t('collabLive') : t('collabConnecting') }}
      </div>
      <EditorToolbar :actions="editorActions" :busy-id="uploading ? 'image' : undefined" :disabled-ids="pendingImageFiles.length ? ['image'] : []">
        <input ref="uploadInput" class="hidden" type="file" accept="image/*" multiple :aria-label="t('uploadImageFiles')" @change="onImageInput" />
      </EditorToolbar>
    </div>
    <p class="mb-2 text-xs text-[var(--c-text-muted)]">{{ t('insertMenuHint') }}</p>
    <p v-if="uploadError" class="text-sm text-red-700 dark:text-red-400 mb-2">{{ uploadError }}</p>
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
    <div class="grid grid-cols-1 gap-4 lg:grid-cols-2 lg:h-[60vh]">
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
