<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { Api } from '@/lib/api'
import { clipboardHttpUrl, linkPreviewToEmbedFence } from '@/lib/linkPreview'
import { useI18n, type MessageKey } from '@/lib/i18n'
import AssetPicker from '@/components/AssetPicker.vue'
import BlockToolbar, { type BlockTool } from '@/components/BlockToolbar.vue'
import ImageUploadDialog from '@/components/ImageUploadDialog.vue'
import RichBlockDialogs from '@/components/RichBlockDialogs.vue'
import { useDialogs } from '@/composables/useDialogs'
import { baseActions, blockActions, matchesEditorAction, mediaActions, type EditorAction } from '@/lib/editorActions'
import EditorToolbar from '@/components/EditorToolbar.vue'
import { editableDomToMarkdown, escapeAttr, escapeHtml, inlineEditableHtml, markdownToEditableHtml, sourceFallbacks } from '@/lib/visualMarkdown'
import { caretPathOf, createEditHistory, restoreCaret, type Snapshot } from '@/lib/editHistory'
import { localizeBlocks } from '@/lib/blockText'
import { enhanceSyncedBlocks } from '@/lib/syncedBlocks'
import { isReferenceText } from '@/lib/syncedEdit'
import { htmlToMarkdown, type PasteLoss } from '@/lib/htmlPaste'
import { clearForBlocks, endWithItsLine, keepAtBlockEdges, keepLinesApart, reachesOverBlockEdge, takeSelected } from '@/lib/visualBlockEdges'
import { CARD, cardBeside, FRAME, offerSelected, releaseFrame } from '@/lib/visualSynced'
import { useSyncedEditing } from '@/composables/useSyncedEditing'
import { useToast } from '@/composables/useToast'
import { withImpact } from '@/lib/syncedImpact'
import {
  cellBelow,
  changeColumns,
  changeTable,
  closestIn,
  elementOf,
  enterBlock,
  insertBlocks,
  neighbourCell,
  placeCaret,
  removeBlock,
  type ColumnAction,
  type TableAction,
} from '@/lib/visualEditing'
import { cellElementAt, cellPositions } from '@/lib/visualTable'
import { useImageUpload } from '@/composables/useImageUpload'
import MentionList from '@/components/MentionList.vue'
import { useMentionSuggestions, type MentionOption } from '@/composables/useMentionSuggestions'
import { useQuoteHighlight } from '@/composables/useQuoteHighlight'
import { columnsSnippet, dateRequest, statusRequest, useRichBlocks, cardRequest } from '@/composables/useRichBlocks'
import { NO_MARKS, type AssistableEditor, type EditorCommentMarks } from '@/lib/editorComments'
import { mentionQueryAt } from '@/lib/mentionDraft'
import { markRanges, placeInEditor } from '@/lib/visualComments'
import {
  DIAGRAM_KINDS,
  extractSyncedContent,
  isRichColor,
  newSyncedBlockId,
  RICH_COLORS,
  syncedReferenceMarkdown,
  userMention,
  type DiagramKind,
  type RichColor,
} from '@kawaii-wiki/core'

const props = defineProps<{ modelValue: string; assetFolder?: string; mentionPath?: string; comments?: EditorCommentMarks }>()
const emit = defineEmits<{ 'update:modelValue': [value: string] }>()

const editor = ref<HTMLElement | null>(null)
const uploadInput = ref<HTMLInputElement | null>(null)
const showAssets = ref(false)
const slashMenuOpen = ref(false)
const slashQuery = ref('')
const slashActive = ref(0)
const menuId = `slash-${Math.random().toString(36).slice(2)}`
/** How many parts are shown as source, because the editor would change them. */
const sourceParts = ref(0)
/** What could not be done, or what a paste left behind. */
const notice = ref('')
/** What a tool did, for screen readers. */
const announcement = ref('')
let lastEmitted = ''
let savedImageInsertRange: Range | null = null
/** Whether the page was changed here since it was last drawn from its Markdown. */
let edited = false
const { t } = useI18n()
const dialogs = useDialogs()
const toast = useToast()
const history = createEditHistory()
/** Present where a saved page is written, which knows how many pages show its blocks. */
const synced = useSyncedEditing()
/** Counts the cards that have been drawn, which changes what their tools offer. */
const drawnCards = ref(0)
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
  diagram: (markdown) => insertMarkdownSnippet(markdown),
})

const rich = useRichBlocks({
  block: () => {
    const range = selectionRangeInEditor()
    return (markdown) => insertMarkdownSnippet(markdown, range)
  },
  inline: () => {
    const range = selectionRangeInEditor()
    return (markdown) => insertInline(markdown, range)
  },
  mention: insertMentionTrigger,
  columns: insertColumns,
  diagram: (kind) => {
    const image = context.value.image
    if (image && image.dataset.kwDiagram === kind) editDiagram(image)
    else newDiagram(kind)
  },
})
const features = (): typeof rich.markdownFeatures.value => rich.markdownFeatures.value
// A page drawn without the site's settings can be written back with another meaning, so it
// cannot be changed before they are here, nor when they cannot be had.
const ready = rich.featuresReady
const failed = rich.featuresFailed

const currentMarkdown = (): string => {
  return editor.value ? editableDomToMarkdown(editor.value) : ''
}

/** The editor's content without the marks that only show where the tools act. */
const snapshot = (): Snapshot => ({
  html: (editor.value?.innerHTML ?? '').replace(/ data-kw-selected=""/g, ''),
  caret: editor.value ? caretPathOf(editor.value) : null,
})

function renderFromMarkdown(markdown: string): void {
  if (!editor.value) return
  editor.value.innerHTML = markdownToEditableHtml(markdown, features())
  sourceParts.value = sourceFallbacks(editor.value)
  context.value = NO_CONTEXT
  notice.value = ''
  history.reset(snapshot())
  edited = false
  showSyncedBlocks()
}

/** References show what they refer to. It is only shown: what is saved is the reference. */
const showSyncedBlocks = (): void => {
  if (!editor.value) return
  labelFrames()
  enhanceSyncedBlocks(editor.value, (content) => {
    localizeBlocks(content)
    drawnCards.value += 1
  })
}

/** Each block that the page offers says how many pages show it. */
function labelFrames(): void {
  for (const frame of editor.value?.querySelectorAll<HTMLElement>(FRAME) ?? []) {
    const count = synced?.counts.value.get(frame.dataset.mdSynced ?? '')
    const label = count ? t('syncedSourceShown', { count }) : t('syncedSourceLabel')
    if (frame.dataset.kwLabel !== label) frame.dataset.kwLabel = label
  }
}
watch(() => synced?.counts.value, () => {
  labelFrames()
  updateContext()
})

function publish(): void {
  if (!ready.value) return
  const markdown = currentMarkdown()
  edited = true
  lastEmitted = markdown
  emit('update:modelValue', markdown)
  sourceParts.value = editor.value ? sourceFallbacks(editor.value) : 0
  showSyncedBlocks()
}

function syncFromDom(typing = false): void {
  history.record(snapshot(), typing)
  publish()
}

function step(back: boolean): void {
  const state = back ? history.undo() : history.redo()
  if (!state || !editor.value) return
  editor.value.innerHTML = state.html
  editor.value.focus()
  restoreCaret(editor.value, state.caret)
  publish()
  updateContext()
  paintComments()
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
  keepBlocksApart('insertText')
  takeSelected(editor.value!, selection)
  const range = selection.getRangeAt(0)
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

/** Something that stands in a line, where the cursor was. */
function insertInline(markdown: string, range: Range | null = null): void {
  if (!editor.value) return
  editor.value.focus()
  restoreSelectionRange(range)
  insertHtml(inlineEditableHtml(markdown, features()))
}

const wrapSelection = (tag: 'strong' | 'em' | 'a', attributes: Record<string, string> = {}): void => {
  ensureSelection()
  const selection = window.getSelection()
  if (!selection?.rangeCount || refusesAtBlockEdge()) return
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

/** The line that holds the cursor, unless the cursor is where lines cannot become headings or lists. */
function currentLine(selector: string): HTMLElement | null | 'refused' {
  ensureSelection()
  const root = editor.value
  const origin = elementOf(window.getSelection()?.anchorNode)
  if (!root || !origin) return null
  if (closestIn(root, origin, 'td, th, pre, [data-md-block="embed"], [data-md-block="synced"], [data-callout-title]')) {
    notice.value = t('tableCannotChange')
    return 'refused'
  }
  const current = origin.closest<HTMLElement>(selector)
  return current && current !== root && root.contains(current) && !current.matches('.kw-columns, .kw-column, .kw-synced-source') ? current : null
}

const replaceCurrentBlock = (tag: 'p' | 'h1' | 'h2' | 'h3'): void => {
  const current = currentLine('p,h1,h2,h3,div')
  if (current === 'refused') return
  if (!current) {
    insertHtml(`<${tag}><br></${tag}>`)
    return
  }
  const selection = window.getSelection()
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
  const current = currentLine('p,h1,h2,h3,div,li')
  if (!current || current === 'refused') return
  const selection = window.getSelection()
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
  // Said before the address is asked for.
  if (refusesAtBlockEdge()) return
  const href = await dialogs.prompt({ message: t('linkDestinationPrompt'), inputLabel: t('linkUrl'), defaultValue: 'https://', confirmLabel: t('insertLink') })
  if (!href) return
  wrapSelection('a', { href })
}

function inlineCode(): void {
  ensureSelection()
  if (refusesAtBlockEdge()) return
  const selection = window.getSelection()
  const selected = selection?.toString() || t('snippetCode')
  insertHtml(`<code>${escapeHtml(selected)}</code>`)
}

/** Puts blocks of Markdown after the block with the cursor. */
function insertMarkdownSnippet(markdown: string, range: Range | null = null): void {
  const root = editor.value
  if (!root) return
  restoreSelectionRange(range)
  const block = insertBlocks(root, selectionRangeInEditor(), markdownToEditableHtml(markdown, features()))
  if (!block) return
  root.focus({ preventScroll: true })
  enterBlock(block)
  syncFromDom()
  updateContext()
  reveal(block)
}

/**
 * Far down a long page, what was put in may be out of view. It is brought to the middle,
 * so that a card also has room to fill when its content arrives.
 */
function reveal(block: Element): void {
  const { top, bottom } = block.getBoundingClientRect()
  if (top < 80 || bottom > window.innerHeight * 0.75) block.scrollIntoView?.({ block: 'center' })
}

function insertColumns(): void {
  const root = editor.value
  if (!root) return
  if (closestIn(root, window.getSelection()?.anchorNode, '.kw-column, td, th, pre, [data-md-block="callout"]')) {
    notice.value = t('columnsNotHere')
    return
  }
  insertMarkdownSnippet(columnsSnippet())
}

async function insertPendingLinkPreview(url: string): Promise<void> {
  const range = selectionRangeInEditor()
  try {
    const preview = await Api.unfurl(url)
    insertMarkdownSnippet(linkPreviewToEmbedFence(preview).trimEnd(), range)
  } catch {
    restoreSelectionRange(range)
    insertHtml(`<a href="${escapeAttr(url)}">${escapeHtml(url)}</a>`)
  }
}

function chooseImage(): void {
  uploadInput.value?.click()
}

const baseEditorActions = baseActions((markdown) => insertMarkdownSnippet(markdown))

const visualActions = computed<readonly EditorAction[]>(() => [
  { id: 'paragraph', group: 'text', label: 'toolbarParagraph', icon: 'P', detail: 'toolbarParagraphDetail', keywords: ['paragraph', '本文'], run: () => formatBlock('p') },
  { id: 'heading', group: 'text', label: 'toolbarHeading', icon: 'H2', detail: 'toolbarHeadingDetail', keywords: ['heading', '見出し'], run: () => formatBlock('h2') },
  { id: 'bold', group: 'text', label: 'toolbarBold', icon: 'B', detail: 'toolbarBoldDetail', keywords: ['bold', '太字'], run: () => wrapSelection('strong') },
  { id: 'italic', group: 'text', label: 'toolbarItalic', icon: 'I', detail: 'toolbarItalicDetail', keywords: ['italic', '斜体'], run: () => wrapSelection('em') },
  { id: 'code', group: 'text', label: 'toolbarCode', icon: '</>', detail: 'toolbarCodeDetail', keywords: ['code', 'コード'], run: inlineCode },
  { id: 'link', group: 'text', label: 'toolbarLink', icon: '[]', detail: 'toolbarVisualLinkDetail', keywords: ['link', 'url', 'リンク'], run: createLink },
  { id: 'bullets', group: 'text', label: 'toolbarUnorderedList', icon: '-', detail: 'toolbarUnorderedListDetail', keywords: ['list', '箇条書き'], run: () => replaceCurrentBlockWithList(false) },
  { id: 'numbers', group: 'text', label: 'toolbarOrderedList', icon: '1.', detail: 'toolbarOrderedListDetail', keywords: ['numbered', '番号'], run: () => replaceCurrentBlockWithList(true) },
  ...blockActions((markdown) => insertMarkdownSnippet(markdown)),
  ...rich.actions.value,
  ...syncedActions(),
  ...baseEditorActions,
  ...mediaActions({ image: chooseImage, assets: () => { showAssets.value = true } }),
])

/** Ending a synced block means two things; only the one that applies to where one is, under its own name. */
function syncedActions(): EditorAction[] {
  const { frame, reference } = context.value
  const action = (id: string, label: MessageKey, detail: MessageKey, keywords: string[], run: () => void): EditorAction =>
    ({ id, group: 'insert', label, detail, keywords: ['synced', 'sync', '同期', ...keywords], icon: '', run })
  // What a selected block offers changes when it has been drawn.
  void drawnCards.value
  const writable = reference?.dataset.kwSyncedState === 'shown' ? reference : null
  return [
    action('synced', 'toolbarSynced', 'toolbarSyncedDetail', ['reuse', '再利用', '共有'], makeSynced),
    action('synced-insert', 'toolbarSyncedInsert', 'toolbarSyncedInsertDetail', ['insert', '挿入'], chooseSynced),
    ...(writable ? [action('synced-write-out', 'toolbarSyncedWriteOut', 'toolbarSyncedWriteOutDetail', ['unsync', '解除'], () => void writeOutCard(writable))] : []),
    // What is done to the block with the cursor stands with the other actions: a bar below the text would cover it.
    ...(!reference && frame && synced?.pageId() ? [action('synced-copy', 'syncedCopyReference', 'toolbarSyncedCopyDetail', ['copy', 'コピー'], () => void copyReference(frame))] : []),
    ...(!reference && frame ? [action('synced-stop', 'toolbarSyncedStop', 'toolbarSyncedStopDetail', ['unsync', '解除', '共有'], () => void stopSharing(frame))] : []),
  ]
}

// ----- synced blocks -----

function makeSynced(): void {
  const root = editor.value
  if (!root) return
  ensureSelection()
  const fallback = t('syncedFallbackText')
  const frame = offerSelected(root, selectionRangeInEditor(), { id: newSyncedBlockId(), label: t('syncedSourceLabel'), fallback })
  if (!frame) {
    const selection = window.getSelection()
    const inside = closestIn(root, selection?.anchorNode, '[data-md-synced]')
    notice.value = t(inside && inside.contains(selection!.focusNode) ? 'syncedAlready' : 'syncedCannotOffer')
    return
  }
  root.focus()
  const line = frame.lastElementChild!
  placeCaret(line, true)
  // The words that stand in for the block are selected, so that typing replaces them.
  if (frame.textContent === fallback) window.getSelection()?.selectAllChildren(line)
  syncFromDom()
  updateContext()
}

/** Shows a block of another page where the cursor is, in place of what is selected. */
function chooseSynced(): void {
  const range = selectionRangeInEditor()
  rich.open({
    kind: 'synced',
    apply: (markdown) => {
      editor.value?.focus({ preventScroll: true })
      restoreSelectionRange(range)
      pasteBlocks(markdown)
    },
  })
}

async function stopSharing(frame: HTMLElement): Promise<void> {
  const id = frame.dataset.mdSynced ?? ''
  const shown = await synced?.warning([id], 'syncedImpactStop') ?? ''
  // When no other page shows it, there is nothing to ask about.
  if (shown && !await dialogs.confirm({ title: t('toolbarSyncedStop'), message: withImpact(shown, t('syncedWithdrawConfirm')), confirmLabel: t('toolbarSyncedStop'), danger: true })) return
  if (!editor.value?.contains(frame)) return
  releaseFrame(frame)
  synced?.accept(id)
  context.value = NO_CONTEXT
  editor.value.focus()
  syncFromDom()
  updateContext()
}

async function writeOutCard(card: HTMLElement): Promise<void> {
  const ref = { page: card.dataset.kwSyncedPage ?? '', block: card.dataset.kwSyncedBlock ?? '' }
  const answer = (await Api.syncedBlocks.resolve([ref]).catch(() => []))[0]
  if (answer?.state !== 'shown') {
    notice.value = t('syncedCannotWriteOut')
    return
  }
  if (!await dialogs.confirm({ title: t('toolbarSyncedWriteOut'), message: t('syncedWriteOutConfirm', { title: answer.source.title }), confirmLabel: t('toolbarSyncedWriteOut') })) return
  if (!editor.value?.contains(card)) return
  const template = document.createElement('template')
  template.innerHTML = markdownToEditableHtml(answer.markdown, features())
  const added = [...template.content.children]
  context.value = NO_CONTEXT
  editor.value.focus()
  if (added.length) {
    card.replaceWith(...added)
    placeCaret(added.at(-1)!, true)
  } else removeBlock(card)
  syncFromDom()
  updateContext()
}

async function copyReference(frame: HTMLElement): Promise<void> {
  const block = frame.dataset.mdSynced ?? ''
  try {
    await navigator.clipboard.writeText(syncedReferenceMarkdown({ page: synced!.pageId(), block }))
    // A block that is not saved yet has nothing to show where it is pasted.
    toast.success(t(synced!.counts.value.has(block) ? 'syncedCopied' : 'syncedCopiedUnsaved'))
  } catch {
    toast.error(t('syncedCopyFailed'))
  }
}

/** A page is opened beside the editor, so that what is being written stays. */
const openAside = (link: Element): void => {
  window.open(link.getAttribute('href') ?? '', '_blank', 'noopener')
}

// ----- the "/" menu -----

const slashActions = computed(() => visualActions.value.filter((action) => matchesEditorAction(action, slashQuery.value)))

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
  const node = selection?.anchorNode
  if (!root || !selection?.rangeCount || !node || !root.contains(node) || node.nodeType !== Node.TEXT_NODE) {
    slashMenuOpen.value = false
    return
  }
  const before = (node.textContent ?? '').slice(0, selection.anchorOffset)
  const match = before.match(/(?:^|\n)\s*\/([\p{L}\p{N}_-]*)$/u)
  if ((match?.[1] ?? '') !== slashQuery.value || !slashMenuOpen.value) slashActive.value = 0
  // Which actions are offered depends on where the cursor is.
  if (match) updateContext()
  slashMenuOpen.value = Boolean(match)
  slashQuery.value = match?.[1] ?? ''
}

function runSlashAction(action: EditorAction): void {
  removeSlashTrigger()
  slashMenuOpen.value = false
  void action.run()
}

/** Keys of the open menu, while the cursor stays in the text. Returns whether it took the key. */
function onSlashKey(event: KeyboardEvent): boolean {
  const actions = slashActions.value
  if (!slashMenuOpen.value || !actions.length || event.isComposing) return false
  if (event.key === 'ArrowDown') slashActive.value = (slashActive.value + 1) % actions.length
  else if (event.key === 'ArrowUp') slashActive.value = (slashActive.value - 1 + actions.length) % actions.length
  else if (event.key === 'Enter') runSlashAction(actions[slashActive.value] ?? actions[0]!)
  else if (event.key === 'Escape') slashMenuOpen.value = false
  else return false
  event.preventDefault()
  void nextTick(() => document.getElementById(`${menuId}-${slashActive.value}`)?.scrollIntoView({ block: 'nearest' }))
  return true
}

/** What puts something else, or nothing, where a selection was. */
const REPLACES = /^(?:delete|insert(?:Text|CompositionText|FromPaste|Paragraph|LineBreak))/

/** Before a selection is replaced: no text may move into an offered block, or out of one. */
function keepBlocksApart(inputType: string): boolean {
  const selection = window.getSelection()
  if (!REPLACES.test(inputType) || !selection?.rangeCount || selection.isCollapsed || !editor.value!.contains(selection.anchorNode)) return false
  return keepAtBlockEdges(editor.value!, selection, inputType.startsWith('delete'))
}

/** Backspace or Delete with only a cursor must not join a line to one across the edge of a block. */
function joinsOverBlockEdge(inputType: string): boolean {
  const selection = window.getSelection()
  const direction = /^delete\w*(Backward|Forward)$/.exec(inputType)?.[1]
  if (!direction || !selection?.rangeCount || !selection.isCollapsed || !editor.value!.contains(selection.anchorNode)) return false
  const answer = keepLinesApart(editor.value!, selection, direction === 'Forward')
  if (answer === 'joins') notice.value = t('syncedCannotJoin')
  else if (answer === 'removed') {
    syncFromDom()
    updateMenus()
  }
  return answer !== null
}

/** For what moves the selected text into something new, which must not take it over the edge of a block. */
function refusesAtBlockEdge(): boolean {
  const selection = window.getSelection()
  if (!selection?.rangeCount || selection.isCollapsed || !reachesOverBlockEdge(editor.value!, selection)) return false
  notice.value = t('syncedCannotFormat')
  return true
}

/** The frames that were there before something dragged is dropped. */
let framesBeforeDrop: HTMLElement[] = []
const offeredFrames = (): HTMLElement[] => [...editor.value!.querySelectorAll<HTMLElement>('[data-md-synced]')]

/**
 * A browser drops a dragged part of a block with a frame of its own around it. The
 * block stays where it was: the part is ordinary text wherever it lands, also in
 * front of the block, where its frame would otherwise count as the block.
 */
function unwrapDroppedParts(): void {
  const held = new Set(framesBeforeDrop.filter((frame) => frame.isConnected).map((frame) => frame.dataset.mdSynced))
  for (const frame of offeredFrames()) {
    if (!framesBeforeDrop.includes(frame) && held.has(frame.dataset.mdSynced)) frame.replaceWith(...frame.childNodes)
  }
}

function onEditorInput(event: Event): void {
  notice.value = ''
  if ((event as InputEvent).inputType === 'insertFromDrop') unwrapDroppedParts()
  syncFromDom(/^(?:insertText|insertCompositionText|delete)/.test((event as InputEvent).inputType ?? ''))
  updateMenus()
}

function onBeforeInput(event: Event): void {
  const { inputType } = event as InputEvent
  if (!(event as InputEvent).isComposing) holdToItsLine()
  if (inputType === 'insertFromDrop') framesBeforeDrop = offeredFrames()
  if (inputType === 'historyUndo' || inputType === 'historyRedo') {
    event.preventDefault()
    step(inputType === 'historyUndo')
  } else if ((inputType === 'insertParagraph' || inputType === 'insertLineBreak') && closestIn(editor.value!, window.getSelection()?.anchorNode, 'td, th')) {
    // A cell of a Markdown table is one line.
    event.preventDefault()
  } else if (!(event as InputEvent).isComposing && joinsOverBlockEdge(inputType)) {
    event.preventDefault()
  } else if (!(event as InputEvent).isComposing && keepBlocksApart(inputType) && inputType.startsWith('delete')) {
    // It is done with already.
    event.preventDefault()
    syncFromDom()
    updateMenus()
  }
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

/** Types the `@` that begins a mention, for those who look for it in the toolbar. */
function insertMentionTrigger(): void {
  ensureSelection()
  const selection = window.getSelection()
  if (!selection?.rangeCount) return
  keepBlocksApart('insertText')
  const range = selection.getRangeAt(0)
  range.deleteContents()
  const before = range.startContainer instanceof Text ? range.startContainer.data.slice(0, range.startOffset) : ''
  const at = document.createTextNode(before && !/\s$/.test(before) ? ' @' : '@')
  range.insertNode(at)
  const caret = document.createRange()
  caret.setStart(at, at.length)
  caret.collapse(true)
  selection.removeAllRanges()
  selection.addRange(caret)
  syncFromDom()
  updateMentions()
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
  const link = inlineEditableHtml(option.kind === 'user' ? userMention(option.user) : option.insert, features())
  insertHtml(spaced ? link : `${link} `)
}

function onMentionKey(event: KeyboardEvent): boolean {
  if (!mentions.value.length || event.isComposing) return false
  if (event.key === 'ArrowDown') stepMention(1)
  else if (event.key === 'ArrowUp') stepMention(-1)
  else if (event.key === 'Enter' || event.key === 'Tab') chooseMention(mentions.value[activeMention.value]!)
  else if (event.key === 'Escape') closeMentions()
  else return false
  event.preventDefault()
  return true
}

function updateMenus(): void {
  if (!ready.value) return
  updateSlashMenu()
  updateMentions()
}
/** Keys that move the cursor. Letters come with an `input` event, and the lists have their own keys. */
function onKeyup(event: KeyboardEvent): void {
  if (/^(?:Arrow(?:Left|Right)|Home|End|Backspace|Delete)$/.test(event.key)) updateMenus()
}

// ----- labels, cards and diagrams -----

/** Puts the new element where the old one was, with the cursor after it. */
function replaceElement(old: Element, html: string): void {
  const template = document.createElement('template')
  template.innerHTML = html
  const next = template.content.firstElementChild
  if (!next || !editor.value?.contains(old)) return
  old.replaceWith(next)
  editor.value.focus()
  const range = document.createRange()
  range.setStartAfter(next)
  range.collapse(true)
  restoreSelectionRange(range)
  syncFromDom()
  updateContext()
}

function editChip(chip: HTMLElement): void {
  const apply = (markdown: string): void => replaceElement(chip, inlineEditableHtml(markdown, features()))
  if (chip.dataset.mdInline === 'date') rich.open(dateRequest(apply, chip.getAttribute('datetime') ?? ''))
  else {
    const color = chip.dataset.color
    rich.open(statusRequest(apply, { text: chip.textContent ?? '', color: isRichColor(color) ? color : 'gray' }))
  }
}

const editCard = (card: HTMLElement): void =>
  rich.open(cardRequest(card.dataset.mdSource ?? '', (markdown) => replaceElement(card, markdownToEditableHtml(markdown, features()))))

function editDiagram(image: HTMLImageElement): void {
  const kind = DIAGRAM_KINDS.find((candidate) => candidate === image.dataset.kwDiagram)
  if (!kind) return
  rich.open({
    kind: 'diagram',
    diagram: kind,
    url: image.getAttribute('src') ?? '',
    title: image.getAttribute('alt') ?? '',
    apply: (markdown) => replaceElement(image, inlineEditableHtml(markdown, features())),
  })
}

function newDiagram(kind: DiagramKind): void {
  const range = selectionRangeInEditor()
  rich.open({ kind: 'diagram', diagram: kind, url: '', title: '', apply: (markdown) => insertMarkdownSnippet(markdown, range) })
}

/** A label, card or diagram that has the focus: Enter changes it, Delete takes it away. */
function onObjectKey(event: KeyboardEvent): boolean {
  const target = event.target as HTMLElement
  if (target === editor.value || !target.matches('[data-md-inline], [data-md-block="embed"], [data-md-block="synced"], img[data-kw-diagram]')) return false
  // What a synced block says is changed in its own page, so there is nothing to open here.
  if ((event.key === 'Enter' || event.key === ' ') && target.dataset.mdBlock !== 'synced') {
    event.preventDefault()
    if (target instanceof HTMLImageElement) editDiagram(target)
    else if (target.dataset.mdInline) editChip(target)
    else editCard(target)
  } else if (event.key === 'Delete' || event.key === 'Backspace') {
    event.preventDefault()
    editor.value!.focus()
    if (target.dataset.mdBlock) removeBlock(target)
    else {
      const range = document.createRange()
      range.setStartBefore(target)
      range.collapse(true)
      target.remove()
      restoreSelectionRange(range)
    }
    syncFromDom()
  } else return false
  return true
}

/** The first Backspace or Delete next to a shown block selects it, so that the next one is seen to take it. */
function selectsCard(event: KeyboardEvent): boolean {
  const selection = window.getSelection()
  if ((event.key !== 'Backspace' && event.key !== 'Delete') || event.target !== editor.value || event.isComposing || !selection) return false
  const card = cardBeside(editor.value!, selection, event.key === 'Delete')
  if (!card) return false
  event.preventDefault()
  card.focus()
  updateContext()
  return true
}

function onClick(event: MouseEvent): void {
  const root = editor.value!
  const target = event.target as Element
  leavingCells = false
  // A link in the page being written is text to change, not a way out of the editor.
  if (target.closest('a')) event.preventDefault()
  if (!ready.value) return
  const reference = closestIn(root, target, CARD)
  if (reference) {
    // Its links lead to the source; anywhere else on it selects it.
    const link = target.closest('a')
    if (link) openAside(link)
    else if (!target.closest('button')) {
      reference.focus()
      updateContext()
    }
    return
  }
  const chip = closestIn(root, target, '[data-md-inline]')
  const card = closestIn(root, target, '[data-md-block="embed"]')
  if (chip) editChip(chip)
  else if (card) editCard(card)
  else if (target instanceof HTMLImageElement && target.dataset.kwDiagram) {
    context.value = { ...NO_CONTEXT, image: target }
    target.focus()
  }
}

function onDoubleClick(event: MouseEvent): void {
  const target = event.target
  if (ready.value && target instanceof HTMLImageElement && target.dataset.kwDiagram) editDiagram(target)
}

// ----- the tools of tables, columns and diagrams -----

interface BlockContext {
  readonly table: HTMLTableElement | null
  /** The cells the tools act on, the one with the cursor first. */
  readonly cells: readonly HTMLTableCellElement[]
  readonly column: HTMLElement | null
  readonly image: HTMLImageElement | null
  /** The synced block that the page offers and the cursor is in. */
  readonly frame: HTMLElement | null
  /** The shown block of another page that is selected. */
  readonly reference: HTMLElement | null
}

const NO_CONTEXT: BlockContext = { table: null, cells: [], column: null, image: null, frame: null, reference: null }
const context = ref<BlockContext>(NO_CONTEXT)
const tools = ref<HTMLElement | null>(null)
const tableBar = ref<InstanceType<typeof BlockToolbar> | null>(null)
const columnBar = ref<InstanceType<typeof BlockToolbar> | null>(null)
const diagramBar = ref<InstanceType<typeof BlockToolbar> | null>(null)
const syncedBar = ref<InstanceType<typeof BlockToolbar> | null>(null)
let leavingCells = false

/** The cells of the rectangle between the two ends of a selection. */
function selectedCells(table: HTMLTableElement, first: HTMLTableCellElement, last: HTMLTableCellElement): HTMLTableCellElement[] {
  if (first === last) return [first]
  const positions = cellPositions(table)
  const [a, b] = [positions.get(first)!, positions.get(last)!]
  const between = [...positions].filter(([, { row, column }]) =>
    row >= Math.min(a.row, b.row) && row <= Math.max(a.row, b.row) && column >= Math.min(a.column, b.column) && column <= Math.max(a.column, b.column))
  return [first, ...between.map(([cell]) => cell).filter((cell) => cell !== first)]
}

function updateContext(): void {
  if (!ready.value) return
  const root = editor.value
  if (!root) return
  const focused = document.activeElement
  // The tools of a selected block keep it while they have the focus.
  if (context.value.reference && tools.value?.contains(focused)) return
  if (focused instanceof HTMLElement && root.contains(focused) && focused.matches(CARD)) {
    context.value = { ...NO_CONTEXT, reference: focused }
    return
  }
  const selection = window.getSelection()
  const node = selection?.anchorNode
  if (!node || !root.contains(node)) return
  const cell = closestIn<HTMLTableCellElement>(root, node, 'td, th')
  const table = cell?.closest('table') ?? null
  const end = closestIn<HTMLTableCellElement>(root, selection.focusNode, 'td, th')
  const cells = table && cell ? selectedCells(table, cell, end && end.closest('table') === table ? end : cell) : []
  const column = closestIn(root, node, '.kw-column')
  const image = focused instanceof HTMLImageElement && root.contains(focused) && focused.dataset.kwDiagram ? focused : null
  context.value = { table, cells, column, image, frame: closestIn(root, node, FRAME), reference: null }
}

/** The tools stay at the bottom of the window: what they act on is kept above them. */
watch(
  () => context.value.cells[0] ?? context.value.column ?? context.value.image ?? context.value.reference,
  async (target) => {
    if (!target) return
    await nextTick()
    const panel = tools.value?.getBoundingClientRect()
    const line = window.getSelection()?.anchorNode
    const place = (context.value.column && !context.value.cells.length ? elementOf(line) : target)?.getBoundingClientRect()
    if (!panel?.height || !place) return
    if (place.bottom > panel.top && place.top < panel.bottom) window.scrollBy({ top: place.bottom - panel.top + 8 })
  },
)

/** Keeps the tools while the focus is on them or in the text. */
function onFocusOut(event: FocusEvent): void {
  const next = event.relatedTarget as Node | null
  if (next && (editor.value?.contains(next) || tools.value?.contains(next))) return
  if (next) context.value = NO_CONTEXT
}

/** While the focus is on the tools, the cells they act on are marked. */
function markCells(marked: boolean): void {
  for (const cell of context.value.cells) {
    if (marked) cell.setAttribute('data-kw-selected', '')
    else cell.removeAttribute('data-kw-selected')
  }
}

function leaveTools(): void {
  const { cells, column, image, reference } = context.value
  markCells(false)
  editor.value?.focus()
  if (reference) reference.focus()
  else if (image) image.focus()
  else if (cells[0]) placeCaret(cells[0], true)
  else if (column?.firstElementChild) placeCaret(column.firstElementChild, true)
}

const tool = (id: string, label: MessageKey, pressed?: boolean): BlockTool => ({ id, label: t(label), ...(pressed === undefined ? {} : { pressed }) })

const tableTools = computed<BlockTool[]>(() => {
  const { table, cells } = context.value
  if (!table) return []
  const header = table.getAttribute('data-header')
  const [cell] = cells
  return [
    tool('row-above', 'tableRowAbove'),
    tool('row-below', 'tableRowBelow'),
    tool('row-delete', 'tableDeleteRow'),
    tool('column-left', 'tableColumnLeft'),
    tool('column-right', 'tableColumnRight'),
    tool('column-delete', 'tableDeleteColumn'),
    ...(cells.length > 1 ? [tool('merge', 'tableMergeSelected')] : [tool('merge-right', 'tableMergeRight'), tool('merge-down', 'tableMergeDown')]),
    ...(cell && (cell.colSpan > 1 || cell.rowSpan > 1) ? [tool('split', 'tableSplit')] : []),
    tool('header-row', 'tableHeaderRow', header === null || header.includes('row')),
    tool('header-column', 'tableHeaderColumn', header?.includes('column') ?? false),
    tool('wider', 'tableWider'),
    tool('narrower', 'tableNarrower'),
    ...(table.hasAttribute('data-widths') ? [tool('auto-width', 'tableAutoWidth')] : []),
    tool('delete', 'tableDelete'),
  ]
})

const cellColor = computed(() => context.value.cells[0]?.getAttribute('data-color') ?? '')

const columnTools = computed<BlockTool[]>(() => (context.value.column ? [
  tool('add', 'columnAdd'),
  tool('wider', 'columnWider'),
  tool('narrower', 'columnNarrower'),
  tool('remove', 'columnRemove'),
  tool('unwrap', 'columnsRemove'),
] : []))

const columnLabel = computed(() => {
  const column = context.value.column
  const columns = [...column?.parentElement?.children ?? []].filter((child) => child.classList.contains('kw-column'))
  return column ? `${t('columnTools')}: ${t('columnPosition', { number: columns.indexOf(column) + 1, count: columns.length })}` : ''
})

const diagramTools = computed<BlockTool[]>(() => (context.value.image ? [tool('edit', 'diagramEdit'), tool('remove', 'diagramRemove')] : []))

/** The tools of a selected block of another page. */
const syncedTools = computed<BlockTool[]>(() => {
  const { reference } = context.value
  if (!reference) return []
  void drawnCards.value
  const shown = reference.dataset.kwSyncedState === 'shown'
  return [
    ...(shown ? [
      tool('open', reference.querySelector('.kw-synced-edit') ? 'syncedBlockEdit' : 'syncedOpenSource'),
      tool('write-out', 'toolbarSyncedWriteOut'),
    ] : []),
    tool('remove', 'syncedRemoveReference'),
  ]
})

function runSyncedTool(id: string): void {
  const { reference } = context.value
  if (!reference) return
  if (id === 'write-out') void writeOutCard(reference)
  else if (id === 'open') {
    const link = reference.querySelector('.kw-synced-edit') ?? reference.querySelector('.kw-synced-header a')
    if (link) openAside(link)
  } else if (id === 'remove') {
    context.value = NO_CONTEXT
    editor.value?.focus()
    removeBlock(reference)
    syncFromDom()
    announcement.value = t('syncedRemoveReference')
  }
}

const COLOR_NAMES: Readonly<Record<RichColor, MessageKey>> = {
  gray: 'colorGray', blue: 'colorBlue', green: 'colorGreen', yellow: 'colorYellow', red: 'colorRed', purple: 'colorPurple',
}

async function runTableTool(id: string, color: RichColor | null = null): Promise<void> {
  const { table, cells } = context.value
  const root = editor.value
  if (!table || !root) return
  const action = id as TableAction
  const label = tableTools.value.find((entry) => entry.id === id)?.label ?? t('tableCellColor')
  const fromBar = tools.value?.contains(document.activeElement) ?? false
  notice.value = ''
  if (action === 'delete') {
    root.focus()
    removeBlock(table)
    context.value = NO_CONTEXT
    syncFromDom()
    announcement.value = label
    return
  }
  const change = changeTable(table, action, cells, features(), color)
  if (!change) {
    notice.value = t('tableCannotChange')
    return
  }
  context.value = { ...context.value, table: change.table, cells: [change.cell] }
  if (!fromBar) root.focus()
  placeCaret(change.cell, true)
  syncFromDom()
  paintComments()
  announcement.value = t('blockChangedAt', { action: label, row: change.row, column: change.column })
  if (fromBar) {
    await nextTick()
    markCells(true)
    // A tool that is gone, such as "Split cell", leaves the focus on its neighbour.
    if (!tools.value?.contains(document.activeElement)) tableBar.value?.focus()
  }
}

function runColumnTool(id: string): void {
  const { column } = context.value
  const root = editor.value
  if (!column || !root) return
  notice.value = ''
  const label = columnTools.value.find((entry) => entry.id === id)?.label ?? ''
  const target = changeColumns(column, id as ColumnAction)
  if (!target) {
    notice.value = t('tableCannotChange')
    return
  }
  const fromBar = tools.value?.contains(document.activeElement) ?? false
  if (!fromBar) root.focus()
  placeCaret(target, true)
  updateContext()
  syncFromDom()
  announcement.value = label
}

function runDiagramTool(id: string): void {
  const { image } = context.value
  if (!image) return
  if (id === 'edit') editDiagram(image)
  else {
    const block = image.closest('p')
    editor.value?.focus()
    if (block && !block.textContent?.trim() && block.querySelectorAll('img').length === 1) removeBlock(block)
    else image.remove()
    context.value = NO_CONTEXT
    syncFromDom()
    announcement.value = t('diagramRemove')
  }
}

/** Tab moves between the cells of a table, and Enter goes down instead of breaking the line. */
function onCellKey(event: KeyboardEvent): boolean {
  const root = editor.value!
  if (event.target !== root || event.isComposing) return false
  const cell = closestIn<HTMLTableCellElement>(root, window.getSelection()?.anchorNode, 'td, th')
  const table = cell?.closest('table')
  if (!cell || !table) return false
  if (event.key === 'Escape') {
    // The next Tab leaves the editor, as it does outside of tables.
    leavingCells = true
    return false
  }
  if (event.key === 'Enter') {
    const below = cellBelow(table, cell)
    if (below) placeCaret(below, true)
  } else if (event.key === 'Tab' && !leavingCells && !event.altKey && !event.ctrlKey && !event.metaKey) {
    const next = neighbourCell(table, cell, event.shiftKey ? -1 : 1)
    const outside = event.shiftKey ? table.previousElementSibling : table.nextElementSibling
    if (next) placeCaret(next, true)
    else if (outside) placeCaret(outside, event.shiftKey)
    else return false
  } else {
    leavingCells = false
    return false
  }
  event.preventDefault()
  updateContext()
  return true
}

function onKeydown(event: KeyboardEvent): void {
  if (!ready.value) return
  if (onMentionKey(event) || onSlashKey(event) || onObjectKey(event) || selectsCard(event)) return
  const key = event.key.toLowerCase()
  if ((event.ctrlKey || event.metaKey) && !event.altKey && (key === 'z' || key === 'y')) {
    event.preventDefault()
    step(key === 'z' && !event.shiftKey)
    return
  }
  if (event.altKey && event.key === 'F10') {
    const bar = tableBar.value ?? columnBar.value ?? diagramBar.value ?? syncedBar.value
    if (!bar) return
    event.preventDefault()
    bar.focus()
    markCells(true)
    return
  }
  onCellKey(event)
}

// ----- comments -----

const paintQuotes = useQuoteHighlight('comment-quote')
const paintComments = (): void => {
  const { marks, blocks } = props.comments ?? NO_MARKS
  if (editor.value) paintQuotes(markRanges(editor.value, marks, blocks, features()))
}
watch(() => props.comments, () => void nextTick(paintComments), { flush: 'post' })
defineExpose<AssistableEditor>({
  selectedText: () => {
    const range = selectionRangeInEditor()
    const text = range && !range.collapsed ? window.getSelection()!.toString() : ''
    return text.trim() ? { from: -1, text } : null
  },
  apply: (markdown) => {
    if (!editor.value || !ready.value) return
    history.record(snapshot(), false)
    editor.value.innerHTML = markdownToEditableHtml(markdown, features())
    context.value = NO_CONTEXT
    syncFromDom()
    editor.value.focus()
    paintComments()
  },
  currentPlace: () => (editor.value ? placeInEditor(editor.value, props.comments ?? NO_MARKS, features()) : null),
  showMark: (mark) => {
    const [range] = editor.value ? markRanges(editor.value, [mark], (props.comments ?? NO_MARKS).blocks, features()) : []
    if (!range || !editor.value) return
    range.startContainer.parentElement?.scrollIntoView({ block: 'center' })
    editor.value.focus({ preventScroll: true })
    range.collapse(true)
    restoreSelectionRange(range)
  },
})

// ----- images, files and pasting -----

function saveImageInsertRange(): void {
  savedImageInsertRange = selectionRangeInEditor()
}

function restoreImageInsertRange(): void {
  if (!savedImageInsertRange || !editor.value?.contains(savedImageInsertRange.commonAncestorContainer)) return
  restoreSelectionRange(savedImageInsertRange)
  savedImageInsertRange = null
}

/** A picture gets a paragraph of its own, with a line to go on writing in after it. */
function insertImage(url: string, alt: string): void {
  const root = editor.value
  if (!root) return
  restoreImageInsertRange()
  const image = `<img src="${escapeAttr(url)}" alt="${escapeAttr(alt)}" />`
  // In a cell, an item or a heading it stands in the line.
  if (closestIn(root, window.getSelection()?.anchorNode, 'td, th, li, h1, h2, h3, h4, h5, h6')) {
    insertHtml(image)
    return
  }
  const paragraph = insertBlocks(root, selectionRangeInEditor(), `<p>${image}</p><p><br></p>`)
  if (!paragraph) return
  root.focus()
  placeCaret(paragraph.nextElementSibling ?? paragraph)
  syncFromDom()
  updateContext()
}

const PASTE_LOSSES: Readonly<Record<PasteLoss, MessageKey>> = {
  styles: 'pasteStyles', 'nested-tables': 'pasteNestedTables', images: 'pasteImages', 'cell-blocks': 'pasteCellBlocks', columns: 'pasteColumns', other: 'pasteOther',
}

/** Markdown that stands for more than words in a line. */
const BLOCK_MARKDOWN = /\n|^(?:#{1,6}\s|[-*+]\s|\d+[.)]\s|>|\||```|~~~|<!--|---$)/

function insertPasted(markdown: string, lost: readonly PasteLoss[]): void {
  const root = editor.value!
  const inCell = closestIn(root, window.getSelection()?.anchorNode, 'td, th')
  const losses = new Set(lost)
  if (inCell && BLOCK_MARKDOWN.test(markdown)) losses.add('cell-blocks')
  if (inCell) insertInline(markdown.replace(/\n+/g, ' '))
  else if (BLOCK_MARKDOWN.test(markdown)) pasteBlocks(markdown)
  else insertInline(markdown)
  notice.value = losses.size ? t('pastedWithout', { what: [...losses].map((loss) => t(PASTE_LOSSES[loss])).join(', ') }) : ''
}

/** Pasted blocks take the place of what is selected, as pasted words do. */
function pasteBlocks(markdown: string): void {
  const selection = window.getSelection()
  if (editor.value && selection && editor.value.contains(selection.anchorNode)) clearForBlocks(editor.value, selection)
  insertMarkdownSnippet(markdown)
}

/** Source and callout titles take text only. */
const TEXT_ONLY = 'pre, [data-callout-title]'

/** A line of those that is selected whole is replaced by itself, without what follows. */
function holdToItsLine(): void {
  const selection = window.getSelection()
  if (selection && editor.value?.contains(selection.anchorNode)) endWithItsLine(editor.value, selection, TEXT_ONLY)
}

/** Where text that replaces the selection begins, if that is in a line of those. */
const textOnlyStart = (): Element | null => {
  const selection = window.getSelection()
  return selection?.rangeCount ? closestIn(editor.value!, selection.getRangeAt(0).startContainer, TEXT_ONLY) : null
}

/** A selection that reaches out of source or of a title is replaced as any other is. */
const takesTextOnly = (): boolean => {
  const held = textOnlyStart()
  return Boolean(held) && held!.contains(window.getSelection()!.getRangeAt(0).endContainer)
}

function insertPlainText(text: string): void {
  const selection = window.getSelection()
  const held = textOnlyStart()
  const lines = text.replace(/\r\n?/g, '\n')
  // A title is one line.
  const words = held?.matches('[data-callout-title]') ? lines.replace(/\s*\n\s*/g, ' ') : lines
  if (!takesTextOnly()) {
    // In source a line break is a character of the text. An element for it would not be saved.
    if (words) insertHtml(held ? escapeHtml(words) : escapeHtml(words).replace(/\n/g, '<br>'))
    return
  }
  if (!selection?.rangeCount) return
  const range = selection.getRangeAt(0)
  range.deleteContents()
  range.insertNode(document.createTextNode(words))
  range.collapse(false)
  syncFromDom()
}

/** A text offers a block once. One that it has already is pasted as what it holds. */
const withoutHeldBlocks = (markdown: string): string => {
  const held = extractSyncedContent(markdown).blocks.filter(({ id }) => editor.value!.querySelector(`[data-md-synced="${id}"]`))
  const marks = new Set(held.flatMap(({ lines: [first, after] }) => [first, after - 1]))
  // Without the empty lines that stood around the marks, a line of words stays a line of words.
  return markdown.split('\n').filter((_, line) => !marks.has(line)).join('\n').trim()
}

/**
 * Puts in what pasted or dropped HTML stands for. None of the HTML itself enters
 * the editor, so the caller has to keep the browser from doing it on its own.
 */
function insertForeignHtml(html: string, text: string): void {
  if (takesTextOnly()) {
    insertPlainText(text)
    return
  }
  const { markdown, lost } = htmlToMarkdown(html)
  if (markdown) {
    insertPasted(withoutHeldBlocks(markdown), lost)
    return
  }
  insertPlainText(text)
  notice.value = lost.length ? t('pastedWithout', { what: lost.map((loss) => t(PASTE_LOSSES[loss])).join(', ') }) : ''
}

function onPaste(event: ClipboardEvent): void {
  if (!ready.value) {
    event.preventDefault()
    return
  }
  if (handleImagePaste(event)) return
  const data = event.clipboardData
  holdToItsLine()
  if (takesTextOnly()) {
    event.preventDefault()
    insertPlainText(data?.getData('text/plain') ?? '')
    return
  }
  // A copied reference becomes the block it names, not the lines that name it.
  const text = data?.getData('text/plain').replace(/\r\n?/g, '\n').trim() ?? ''
  if (isReferenceText(text)) {
    event.preventDefault()
    pasteBlocks(text)
    return
  }
  const url = clipboardHttpUrl(data)
  if (url) {
    event.preventDefault()
    void insertPendingLinkPreview(url)
    return
  }
  const html = data?.getData('text/html')
  if (html) {
    event.preventDefault()
    insertForeignHtml(html, data!.getData('text/plain'))
  } else if (textOnlyStart()?.matches('[data-callout-title]')) {
    // Left to the browser, words pasted over a selection that begins in a title would split it.
    event.preventDefault()
    insertPlainText(data?.getData('text/plain') ?? '')
  }
}

/** Set while something of the editor itself is dragged, which the browser may move as it is. */
let draggingOwn = false

function placeCaretAt(x: number, y: number): void {
  const position = document.caretPositionFromPoint?.(x, y)
  let range = position ? null : (document.caretRangeFromPoint?.(x, y) ?? null)
  if (position) {
    range = document.createRange()
    range.setStart(position.offsetNode, position.offset)
    range.collapse(true)
  }
  restoreSelectionRange(range)
}

function onDrop(event: DragEvent): void {
  const own = draggingOwn
  draggingOwn = false
  if (!ready.value) {
    event.preventDefault()
    return
  }
  if (own || handleImageDrop(event)) return
  const html = event.dataTransfer?.getData('text/html')
  if (!html) return
  event.preventDefault()
  editor.value?.focus()
  placeCaretAt(event.clientX, event.clientY)
  insertForeignHtml(html, event.dataTransfer!.getData('text/plain'))
}

function insertAsset(markdown: string): void {
  if (BLOCK_MARKDOWN.test(markdown.trim())) insertMarkdownSnippet(markdown.trim())
  else insertInline(markdown.trim())
  showAssets.value = false
}

onMounted(() => {
  renderFromMarkdown(props.modelValue)
  paintComments()
  document.addEventListener('selectionchange', updateContext)
})
onBeforeUnmount(() => document.removeEventListener('selectionchange', updateContext))

watch(
  () => props.modelValue,
  async (value) => {
    if (value === lastEmitted || value === currentMarkdown()) return
    await nextTick()
    renderFromMarkdown(value)
    paintComments()
  },
)

// How a page reads depends on the settings of the site, such as whether it shows formulas or
// how it writes dates: it is drawn again when they change, until it is changed here.
watch(() => JSON.stringify(rich.markdownFeatures.value), () => {
  if (edited) return
  renderFromMarkdown(props.modelValue)
  paintComments()
})
</script>

<template>
  <div class="space-y-3">
    <EditorToolbar
      :actions="visualActions"
      :busy-id="uploading ? 'image' : undefined"
      :disabled-ids="!ready ? visualActions.map((action) => action.id) : uploading || pendingImageFiles.length ? ['image'] : []"
    >
      <input ref="uploadInput" class="hidden" type="file" accept="image/*" multiple :aria-label="t('uploadImageFiles')" @change="onImageInput" />
    </EditorToolbar>
    <p class="text-xs text-[var(--c-text-muted)]">{{ t('insertMenuHint') }} {{ t('visualBlockKeys') }}</p>
    <div v-if="failed" class="flex flex-wrap items-center gap-2 text-sm text-red-700 dark:text-red-400" role="alert">
      <span>{{ t('visualNoSettings') }}</span>
      <button type="button" class="btn-ghost" @click="rich.loadFeatures()">{{ t('retry') }}</button>
    </div>
    <p v-if="uploadError" class="text-sm text-red-700 dark:text-red-400">{{ uploadError }}</p>
    <p v-if="sourceParts" class="text-sm text-[var(--c-text-muted)]" role="status">{{ t('visualSourceParts', { count: sourceParts }) }}</p>
    <p v-if="notice" class="text-sm text-[var(--c-text)]" role="alert">{{ notice }}</p>
    <p class="sr-only" role="status">{{ announcement }}</p>
    <div v-if="slashMenuOpen && slashActions.length" :id="menuId" class="slash-menu max-h-80 overflow-auto" role="listbox" :aria-label="t('slashMenuLabel')">
      <div
        v-for="(action, index) in slashActions"
        :id="`${menuId}-${index}`"
        :key="action.id"
        class="slash-menu-button cursor-pointer"
        role="option"
        :aria-selected="index === slashActive"
        @mousedown.prevent
        @click="runSlashAction(action)"
      >
        <span>
          <span v-if="action.icon" class="mr-2 font-semibold" aria-hidden="true">{{ action.icon }}</span>
          {{ t(action.label) }}
        </span>
        <span class="text-xs text-[var(--c-text-muted)]">{{ t(action.detail) }}</span>
      </div>
    </div>
    <div class="relative" @focusout="onFocusOut">
      <div
        ref="editor"
        class="visual-editor prose dark:prose-invert max-w-none min-h-[60vh] rounded-lg border border-[var(--c-border)] bg-[var(--c-surface)] p-5 outline-none"
        role="textbox"
        aria-multiline="true"
        :aria-label="t('contentEditor')"
        :aria-readonly="!ready"
        :contenteditable="ready"
        spellcheck="true"
        :aria-controls="mentions.length ? mentionList : slashMenuOpen && slashActions.length ? menuId : undefined"
        :aria-activedescendant="mentions.length ? `${mentionList}-${activeMention}` : slashMenuOpen && slashActions.length ? `${menuId}-${slashActive}` : undefined"
        @input="onEditorInput"
        @beforeinput="onBeforeInput"
        @focusin="updateContext"
        @keydown="onKeydown"
        @keyup="onKeyup"
        @click="onClick"
        @dblclick="onDoubleClick"
        @blur="closeMentions"
        @compositionstart="keepBlocksApart('insertCompositionText')"
        @paste="onPaste"
        @drop="onDrop"
        @dragstart="draggingOwn = true"
        @dragend="draggingOwn = false"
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
      <div v-if="context.table || context.column || context.image || context.reference" ref="tools" class="block-tools" @focusout="markCells(false)" @focusin="markCells(true)">
        <BlockToolbar v-if="context.table" ref="tableBar" :label="t('tableTools')" :tools="tableTools" @run="runTableTool" @leave="leaveTools">
          <label class="flex items-center gap-1">
            <span>{{ t('tableCellColor') }}</span>
            <select
              class="input w-auto py-1"
              tabindex="-1"
              :value="cellColor"
              @change="runTableTool('color', (($event.target as HTMLSelectElement).value || null) as RichColor | null)"
            >
              <option value="">{{ t('colorNone') }}</option>
              <option v-for="color in RICH_COLORS" :key="color" :value="color">{{ t(COLOR_NAMES[color]) }}</option>
            </select>
          </label>
        </BlockToolbar>
        <BlockToolbar v-if="context.column" ref="columnBar" :label="columnLabel" :tools="columnTools" @run="runColumnTool" @leave="leaveTools" />
        <BlockToolbar v-if="context.image" ref="diagramBar" :label="t('diagramTools')" :tools="diagramTools" @run="runDiagramTool" @leave="leaveTools" />
        <BlockToolbar v-if="context.reference" ref="syncedBar" :label="t('syncedReferenceTools')" :tools="syncedTools" @run="runSyncedTool" @leave="leaveTools" />
      </div>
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
