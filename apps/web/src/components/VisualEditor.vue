<script setup lang="ts">
import { nextTick, onMounted, ref, watch } from 'vue'
import { Api } from '@/lib/api'
import { clipboardHttpUrl, linkPreviewToEmbedFence } from '@/lib/linkPreview'
import { useI18n } from '@/lib/i18n'
import AssetPicker from '@/components/AssetPicker.vue'
import ImageUploadDialog from '@/components/ImageUploadDialog.vue'
import { useDialogs } from '@/composables/useDialogs'
import { baseActions, blockActions, matchesEditorAction, mediaActions, type EditorAction } from '@/lib/editorActions'
import EditorToolbar from '@/components/EditorToolbar.vue'
import { editableDomToMarkdown, escapeAttr, escapeHtml, markdownToEditableHtml } from '@/lib/visualMarkdown'
import { useImageUpload } from '@/composables/useImageUpload'
import MentionList from '@/components/MentionList.vue'
import { useMentionSuggestions, type MentionOption } from '@/composables/useMentionSuggestions'
import { useQuoteHighlight } from '@/composables/useQuoteHighlight'
import { NO_MARKS, type CommentableEditor, type EditorCommentMarks } from '@/lib/editorComments'
import { mentionQueryAt } from '@/lib/mentionDraft'
import { markRanges, placeInEditor } from '@/lib/visualComments'
import { userMention } from '@kawaii-wiki/core'

const props = defineProps<{ modelValue: string; assetFolder?: string; mentionPath?: string; comments?: EditorCommentMarks }>()
const emit = defineEmits<{ 'update:modelValue': [value: string] }>()

const editor = ref<HTMLElement | null>(null)
const uploadInput = ref<HTMLInputElement | null>(null)
const showAssets = ref(false)
const slashMenuOpen = ref(false)
const slashQuery = ref('')
let lastEmitted = ''
let savedImageInsertRange: Range | null = null
const { t } = useI18n()
const dialogs = useDialogs()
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
  beforePrepare: saveImageInsertRange,
  afterCancel: () => { savedImageInsertRange = null },
  insert: (asset, alt) => insertImage(asset.url, alt),
})

const currentMarkdown = (): string => {
  return editor.value ? editableDomToMarkdown(editor.value) : ''
}

function renderFromMarkdown(markdown: string): void {
  if (!editor.value) return
  editor.value.innerHTML = markdownToEditableHtml(markdown)
}

function syncFromDom(): void {
  const markdown = currentMarkdown()
  lastEmitted = markdown
  emit('update:modelValue', markdown)
}

function ensureSelection(): void {
  const root = editor.value
  if (!root) return
  const selection = window.getSelection()
  if (selection?.rangeCount && root.contains(selection.anchorNode)) return
  root.focus()
  const range = document.createRange()
  range.selectNodeContents(root)
  range.collapse(false)
  selection?.removeAllRanges()
  selection?.addRange(range)
}

function insertHtml(html: string): void {
  ensureSelection()
  const selection = window.getSelection()
  if (!selection?.rangeCount) return
  const range = selection.getRangeAt(0)
  range.deleteContents()
  const fragment = range.createContextualFragment(html)
  const last = fragment.lastChild
  range.insertNode(fragment)
  if (last) {
    range.setStartAfter(last)
    range.collapse(true)
    selection.removeAllRanges()
    selection.addRange(range)
  }
  syncFromDom()
}

const wrapSelection = (tag: 'strong' | 'em' | 'a', attributes: Record<string, string> = {}): void => {
  ensureSelection()
  const selection = window.getSelection()
  if (!selection?.rangeCount) return
  const range = selection.getRangeAt(0)
  const element = document.createElement(tag)
  for (const [name, value] of Object.entries(attributes)) element.setAttribute(name, value)
  if (range.collapsed) element.appendChild(document.createTextNode('\u200b'))
  else element.appendChild(range.extractContents())
  range.insertNode(element)
  range.selectNodeContents(element)
  range.collapse(false)
  selection.removeAllRanges()
  selection.addRange(range)
  syncFromDom()
}

const replaceCurrentBlock = (tag: 'p' | 'h1' | 'h2' | 'h3'): void => {
  ensureSelection()
  const root = editor.value
  const selection = window.getSelection()
  const origin = selection?.anchorNode instanceof Element
    ? selection.anchorNode
    : selection?.anchorNode?.parentElement
  const current = origin?.closest('p,h1,h2,h3,div')
  if (!root || !current || current === root || !root.contains(current)) {
    insertHtml(`<${tag}><br></${tag}>`)
    return
  }
  const replacement = document.createElement(tag)
  replacement.innerHTML = current.innerHTML
  current.replaceWith(replacement)
  const range = document.createRange()
  range.selectNodeContents(replacement)
  range.collapse(false)
  selection?.removeAllRanges()
  selection?.addRange(range)
  syncFromDom()
}

const replaceCurrentBlockWithList = (ordered: boolean): void => {
  ensureSelection()
  const root = editor.value
  const selection = window.getSelection()
  const origin = selection?.anchorNode instanceof Element
    ? selection.anchorNode
    : selection?.anchorNode?.parentElement
  const current = origin?.closest('p,h1,h2,h3,div,li')
  if (!root || !current || current === root || !root.contains(current)) return
  const list = document.createElement(ordered ? 'ol' : 'ul')
  const item = document.createElement('li')
  item.innerHTML = current.innerHTML
  list.appendChild(item)
  current.replaceWith(list)
  const range = document.createRange()
  range.selectNodeContents(item)
  range.collapse(false)
  selection?.removeAllRanges()
  selection?.addRange(range)
  syncFromDom()
}

function selectionRangeInEditor(): Range | null {
  const root = editor.value
  const selection = window.getSelection()
  if (!root || !selection?.rangeCount || !root.contains(selection.anchorNode)) return null
  return selection.getRangeAt(0).cloneRange()
}

function restoreSelectionRange(range: Range | null): void {
  if (!range) return
  const root = editor.value
  if (!root || !root.contains(range.commonAncestorContainer)) return
  const selection = window.getSelection()
  selection?.removeAllRanges()
  selection?.addRange(range)
}

function formatBlock(tag: 'p' | 'h1' | 'h2' | 'h3'): void {
  replaceCurrentBlock(tag)
}

async function createLink(): Promise<void> {
  ensureSelection()
  const selection = window.getSelection()
  if (!selection || selection.isCollapsed) {
    insertHtml(`<a href="https://">${escapeHtml(t('snippetLink'))}</a>`)
    return
  }
  const href = await dialogs.prompt({ message: t('linkDestinationPrompt'), inputLabel: t('linkUrl'), defaultValue: 'https://', confirmLabel: t('insertLink') })
  if (!href) return
  wrapSelection('a', { href })
}

function inlineCode(): void {
  ensureSelection()
  const selection = window.getSelection()
  const selected = selection?.toString() || t('snippetCode')
  insertHtml(`<code>${escapeHtml(selected)}</code>`)
}

function insertMarkdownSnippet(markdown: string): void {
  insertHtml(markdownToEditableHtml(markdown) + '<p><br></p>')
}

async function insertPendingLinkPreview(url: string): Promise<void> {
  const range = selectionRangeInEditor()
  try {
    const preview = await Api.unfurl(url)
    restoreSelectionRange(range)
    insertMarkdownSnippet(linkPreviewToEmbedFence(preview))
  } catch {
    restoreSelectionRange(range)
    insertHtml(`<a href="${escapeAttr(url)}">${escapeHtml(url)}</a>`)
  }
}

function chooseImage(): void {
  uploadInput.value?.click()
}

const visualActions: readonly EditorAction[] = [
  { id: 'paragraph', group: 'text', label: 'toolbarParagraph', icon: 'P', detail: 'toolbarParagraphDetail', keywords: ['paragraph', '本文'], run: () => formatBlock('p') },
  { id: 'heading', group: 'text', label: 'toolbarHeading', icon: 'H2', detail: 'toolbarHeadingDetail', keywords: ['heading', '見出し'], run: () => formatBlock('h2') },
  { id: 'bold', group: 'text', label: 'toolbarBold', icon: 'B', detail: 'toolbarBoldDetail', keywords: ['bold', '太字'], run: () => wrapSelection('strong') },
  { id: 'italic', group: 'text', label: 'toolbarItalic', icon: 'I', detail: 'toolbarItalicDetail', keywords: ['italic', '斜体'], run: () => wrapSelection('em') },
  { id: 'code', group: 'text', label: 'toolbarCode', icon: '</>', detail: 'toolbarCodeDetail', keywords: ['code', 'コード'], run: inlineCode },
  { id: 'link', group: 'text', label: 'toolbarLink', icon: '[]', detail: 'toolbarVisualLinkDetail', keywords: ['link', 'url', 'リンク'], run: createLink },
  { id: 'bullets', group: 'text', label: 'toolbarUnorderedList', icon: '-', detail: 'toolbarUnorderedListDetail', keywords: ['list', '箇条書き'], run: () => replaceCurrentBlockWithList(false) },
  { id: 'numbers', group: 'text', label: 'toolbarOrderedList', icon: '1.', detail: 'toolbarOrderedListDetail', keywords: ['numbered', '番号'], run: () => replaceCurrentBlockWithList(true) },
  ...blockActions(insertMarkdownSnippet),
  ...baseActions(insertMarkdownSnippet),
  ...mediaActions({ image: chooseImage, assets: () => { showAssets.value = true } }),
]

const visibleSlashActions = (): EditorAction[] =>
  visualActions.filter((action) => matchesEditorAction(action, slashQuery.value))

function removeSlashTrigger(): void {
  const selection = window.getSelection()
  const node = selection?.anchorNode
  if (!selection || !node || node.nodeType !== Node.TEXT_NODE) return
  const offset = selection.anchorOffset
  const text = node.textContent ?? ''
  const match = text.slice(0, offset).match(/\/[\p{L}\p{N}_-]*$/u)
  if (!match) return
  const range = document.createRange()
  range.setStart(node, offset - match[0].length)
  range.setEnd(node, offset)
  range.deleteContents()
  selection.removeAllRanges()
  selection.addRange(range)
}

function updateSlashMenu(): void {
  const root = editor.value
  const selection = window.getSelection()
  if (!root || !selection?.rangeCount || !root.contains(selection.anchorNode)) {
    slashMenuOpen.value = false
    return
  }
  const node = selection.anchorNode
  if (!node || node.nodeType !== Node.TEXT_NODE) {
    slashMenuOpen.value = false
    return
  }
  const before = (node.textContent ?? '').slice(0, selection.anchorOffset)
  const match = before.match(/(?:^|\n)\s*\/([\p{L}\p{N}_-]*)$/u)
  slashMenuOpen.value = Boolean(match)
  slashQuery.value = match?.[1] ?? ''
}

function runSlashAction(action: EditorAction): void {
  removeSlashTrigger()
  slashMenuOpen.value = false
  action.run()
}

function onEditorInput(): void {
  syncFromDom()
  updateMenus()
}

// ----- mentions -----

const mentionList = `mentions-${Math.random().toString(36).slice(2)}`
const { options: mentions, active: activeMention, look: lookForMention, close: closeMentions, step: stepMention } =
  useMentionSuggestions(() => props.mentionPath ?? '', 'page')
const mentionPlace = ref({ top: '0px', left: '0px' })
watch(() => mentions.value.length > 0, (shown) => {
  if (shown) document.getElementById(mentionList)?.scrollIntoView({ block: 'nearest' })
}, { flush: 'post' })

/** The `@` and what follows it up to the cursor. */
function typedMention(): { range: Range; query: string } | null {
  const selection = window.getSelection()
  const node = selection?.anchorNode
  if (!editor.value?.contains(node ?? null) || !(node instanceof Text) || !selection?.isCollapsed) return null
  const typed = mentionQueryAt(node.data, selection.anchorOffset)
  if (!typed) return null
  const range = document.createRange()
  range.setStart(node, typed.start)
  range.setEnd(node, selection.anchorOffset)
  return { range, query: typed.query }
}

function updateMentions(): void {
  const typed = typedMention()
  if (!typed) {
    closeMentions()
    return
  }
  const box = typed.range.getBoundingClientRect()
  const frame = editor.value!.parentElement!.getBoundingClientRect()
  mentionPlace.value = {
    top: `${box.bottom - frame.top + 4}px`,
    left: `${Math.max(0, Math.min(box.left - frame.left, frame.width - 288))}px`,
  }
  lookForMention(typed.query)
}

function chooseMention(option: MentionOption): void {
  const typed = typedMention()
  closeMentions()
  if (!typed) return
  const { endContainer, endOffset } = typed.range
  const spaced = /^\s/.test(endContainer.textContent?.slice(endOffset) ?? '')
  typed.range.deleteContents()
  typed.range.collapse(true)
  restoreSelectionRange(typed.range)
  const link = markdownToEditableHtml(option.kind === 'user' ? userMention(option.user) : option.insert).replace(/^<p>|<\/p>$/g, '')
  insertHtml(spaced ? link : `${link} `)
}

function onMentionKey(event: KeyboardEvent): void {
  if (!mentions.value.length || event.isComposing) return
  if (event.key === 'ArrowDown') stepMention(1)
  else if (event.key === 'ArrowUp') stepMention(-1)
  else if (event.key === 'Enter' || event.key === 'Tab') chooseMention(mentions.value[activeMention.value]!)
  else if (event.key === 'Escape') closeMentions()
  else return
  event.preventDefault()
}

function updateMenus(): void {
  updateSlashMenu()
  updateMentions()
}
/** Keys that move the cursor. Letters come with an `input` event, and the list has its own keys. */
function onKeyup(event: KeyboardEvent): void {
  if (/^(?:Arrow(?:Left|Right)|Home|End|Backspace|Delete)$/.test(event.key)) updateMenus()
  else updateSlashMenu()
}

// ----- comments -----

const paintQuotes = useQuoteHighlight('comment-quote')
const paintComments = (): void => {
  const { marks, blocks } = props.comments ?? NO_MARKS
  if (editor.value) paintQuotes(markRanges(editor.value, marks, blocks))
}
watch(() => props.comments, () => void nextTick(paintComments), { flush: 'post' })
defineExpose<CommentableEditor>({
  currentPlace: () => (editor.value ? placeInEditor(editor.value, props.comments ?? NO_MARKS) : null),
  showMark: (mark) => {
    const [range] = editor.value ? markRanges(editor.value, [mark], (props.comments ?? NO_MARKS).blocks) : []
    if (!range || !editor.value) return
    range.startContainer.parentElement?.scrollIntoView({ block: 'center' })
    editor.value.focus({ preventScroll: true })
    range.collapse(true)
    restoreSelectionRange(range)
  },
})

function saveImageInsertRange(): void {
  const root = editor.value
  const selection = window.getSelection()
  if (!root || !selection?.rangeCount || !root.contains(selection.anchorNode)) {
    savedImageInsertRange = null
    return
  }
  savedImageInsertRange = selection.getRangeAt(0).cloneRange()
}

function restoreImageInsertRange(): void {
  if (!savedImageInsertRange || !editor.value?.contains(savedImageInsertRange.commonAncestorContainer)) return
  const selection = window.getSelection()
  selection?.removeAllRanges()
  selection?.addRange(savedImageInsertRange)
  savedImageInsertRange = null
}

function insertImage(url: string, alt: string): void {
  restoreImageInsertRange()
  insertHtml(`<p><img src="${escapeAttr(url)}" alt="${escapeAttr(alt)}" /></p><p><br></p>`)
}

function onPaste(event: ClipboardEvent): void {
  if (handleImagePaste(event)) return
  const url = clipboardHttpUrl(event.clipboardData)
  if (!url) return
  event.preventDefault()
  void insertPendingLinkPreview(url)
}

function onDrop(event: DragEvent): void {
  handleImageDrop(event)
}

function insertAsset(markdown: string): void {
  insertHtml(markdownToEditableHtml(markdown))
  showAssets.value = false
}

onMounted(() => {
  renderFromMarkdown(props.modelValue)
  paintComments()
})

watch(
  () => props.modelValue,
  async (value) => {
    if (value === lastEmitted || value === currentMarkdown()) return
    await nextTick()
    renderFromMarkdown(value)
    paintComments()
  },
)
</script>

<template>
  <div class="space-y-3">
    <EditorToolbar
      :actions="visualActions"
      :busy-id="uploading ? 'image' : undefined"
      :disabled-ids="uploading || pendingImageFiles.length ? ['image'] : []"
    >
      <input ref="uploadInput" class="hidden" type="file" accept="image/*" multiple :aria-label="t('uploadImageFiles')" @change="onImageInput" />
    </EditorToolbar>
    <p class="text-xs text-[var(--c-text-muted)]">{{ t('insertMenuHint') }}</p>
    <p v-if="uploadError" class="text-sm text-red-700 dark:text-red-400">{{ uploadError }}</p>
    <div v-if="slashMenuOpen" class="slash-menu">
      <button
        v-for="action in visibleSlashActions()"
        :key="action.id"
        class="slash-menu-button"
        type="button"
        @mousedown.prevent
        @click="runSlashAction(action)"
      >
        <span>
          <span class="mr-2 font-semibold">{{ action.icon }}</span>
          {{ t(action.label) }}
        </span>
        <span class="text-xs text-[var(--c-text-muted)]">{{ t(action.detail) }}</span>
      </button>
    </div>
    <div class="relative">
    <div
      ref="editor"
      class="visual-editor prose dark:prose-invert max-w-none min-h-[60vh] rounded-lg border border-[var(--c-border)] bg-[var(--c-surface)] p-5 outline-none"
      role="textbox"
      aria-multiline="true"
      :aria-label="t('contentEditor')"
      contenteditable="true"
      spellcheck="true"
      :aria-controls="mentions.length ? mentionList : undefined"
      :aria-activedescendant="mentions.length ? `${mentionList}-${activeMention}` : undefined"
      @input="onEditorInput"
      @keydown="onMentionKey"
      @keyup="onKeyup"
      @blur="closeMentions"
      @paste="onPaste"
      @drop="onDrop"
    ></div>
    <MentionList
      v-if="mentions.length"
      :id="mentionList"
      class="absolute z-20 w-72 shadow-lg"
      :style="mentionPlace"
      :options="mentions"
      :active="activeMention"
      @choose="chooseMention"
    />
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
