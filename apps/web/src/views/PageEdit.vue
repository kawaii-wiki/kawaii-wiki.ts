<script setup lang="ts">
import { friendlyError } from '@/lib/friendlyErrors'
import { ref, computed, defineAsyncComponent, nextTick, onMounted, onBeforeUnmount, provide, watch } from 'vue'
import { useRoute, useRouter, onBeforeRouteLeave } from 'vue-router'
import { normalizePath, offersSyncedBlocks, spaceKeyOf } from '@kawaii-wiki/core'
import { Api, ApiClientError, type AssetUpload, type AssetView, type Page, type UserPreferenceMap } from '@/lib/api'
import { paramToPath } from '@/router'
import { useAuth } from '@/stores/auth'
import { usePages } from '@/stores/pages'
import { useSpaces } from '@/stores/spaces'
import { usePresence } from '@/composables/usePresence'
import { useMarkdownFeatures } from '@/composables/useMarkdownFeatures'
import { assetFolderFromPagePath, attachmentsForPage } from '@/lib/assets'
import { losesReaders, moveEffects, restrictionObstacle } from '@/lib/pageMove'
import { baseInsertionKey } from '@/lib/editorActions'
import { useI18n, type MessageKey } from '@/lib/i18n'
import { useDialogs } from '@/composables/useDialogs'
import { useToast } from '@/composables/useToast'
import { unsupportedVisualMarkdownFeatures } from '@/lib/visualMarkdownCapabilities'
import { provideSyncedEditing } from '@/composables/useSyncedEditing'
import { offeredDifference, syncedImpactLine, withImpact } from '@/lib/syncedImpact'
import Skeleton from '@/components/Skeleton.vue'
import FormField from '@/components/FormField.vue'
import SegmentedControl from '@/components/SegmentedControl.vue'
import PageMetaBar from '@/components/PageMetaBar.vue'
import AppIcon from '@/components/AppIcon.vue'
import FileInput from '@/components/FileInput.vue'
import { usePageEditor } from '@/composables/usePageEditor'
import EditorComments from '@/components/EditorComments.vue'
import { useDraftComments } from '@/composables/useDraftComments'
import { usePageComments } from '@/composables/usePageComments'
import { useAiStatus } from '@/composables/useAiStatus'
import { aimAt, applySuggestion, type AiSuggestionMode, type AiTarget } from '@/lib/aiSuggestion'
import type { CommentPlace } from '@/lib/api'
import type { Thread } from '@/lib/commentThreads'
import type { AssistableEditor, CommentableEditor } from '@/lib/editorComments'
import { rendererForMarkdownFeatures } from '@/lib/markdownEnhance'
import { onWikiEvent } from '@/lib/realtime'
import {
  browserTimeZone,
  builtInPageTemplates,
  pageTemplateToOption,
  templateMetadataFromPageDraft,
  type PageTemplateOption,
} from '@/lib/pageTemplates'

const MarkdownEditor = defineAsyncComponent(() => import('@/components/MarkdownEditor.vue'))
const CollabEditor = defineAsyncComponent(() => import('@/components/CollabEditor.vue'))
const VisualEditor = defineAsyncComponent(() => import('@/components/VisualEditor.vue'))
const AiAssistDialog = defineAsyncComponent(() => import('@/components/ai/AiAssistDialog.vue'))
const BaseInsertDialog = defineAsyncComponent(() => import('@/components/bases/BaseInsertDialog.vue'))
const PageAttachments = defineAsyncComponent(() => import('@/components/PageAttachments.vue'))

const route = useRoute()
const router = useRouter()
const auth = useAuth()
const spaces = useSpaces()
const pagesStore = usePages()
const { t, locale: interfaceLocale } = useI18n()
const dialogs = useDialogs()
const toast = useToast()
const { markdownFeatures, markdownRenderer } = useMarkdownFeatures()

const isEdit = computed(() => route.name === 'edit')
const {
  title,
  path,
  originalPath,
  pageId,
  originalUpdatedAt,
  content,
  icon,
  coverUrl,
  coverPosition,
  labelsText,
  status,
  reviewAtDate,
  publishAtDateTime,
  locale,
  navOrderText,
  pinned,
  conflictDraft,
  dirty,
  savedContent,
  dirtyBesideText,
  captureDraft,
  applyDraft,
  applyPage: applyPageState,
  markSaved,
  labels,
  reviewAt,
  publishAt,
  navOrder,
  changes,
  dateInputValue,
} = usePageEditor()
const synced = provideSyncedEditing({
  path: () => (isEdit.value ? originalPath.value : ''),
  pageId: () => (isEdit.value ? pageId.value : ''),
  saved: () => savedContent.value,
})
const defaultLocale = ref('und')
const initializing = ref(true)
const saving = ref(false)
const error = ref<string | null>(null)
const selectedTemplate = ref('builtin:blank')
let skipNextTemplateWatch = false
const editorMode = ref<'markdown' | 'visual'>('markdown')
const editorModeLoaded = ref(false)
const editorModeOptions = computed(() => [
  { value: 'markdown', label: t('markdown') },
  { value: 'visual', label: t('visual') },
])
const collabDisabledForSession = ref(false)
/** Shared editing ended by itself, so say why the editor changed. */
const collabLeft = ref(false)
const collabSession = ref<string | null>(null)

function leaveSharedEditing(): void {
  collabDisabledForSession.value = true
  collabLeft.value = true
}
const pathManuallyEdited = ref(false)
const advancedPathOpen = ref(false)
const createParentPath = ref('')
const attachments = ref<AssetView[]>([])
const attachmentsLoading = ref(false)
const attachmentsLoaded = ref(false)
const builtInTemplates = computed(() => builtInPageTemplates(browserTimeZone(), interfaceLocale.value))
const customTemplates = ref<PageTemplateOption[]>([])
const templateOptions = computed(() => [...builtInTemplates.value, ...customTemplates.value])
const templateQuery = ref('')
type CommentMode = 'off' | 'read-only' | 'authenticated' | 'group' | 'open'
const COMMENT_LABEL_PREFIX = 'kawaii-wiki-comments-'
const rawLabels = (): string[] => labelsText.value.split(',').map((label) => label.trim()).filter(Boolean)
const commentMode = computed<CommentMode>({
  get: () => {
    const values = rawLabels()
    if (values.includes(`${COMMENT_LABEL_PREFIX}off`)) return 'off'
    if (values.includes(`${COMMENT_LABEL_PREFIX}read-only`)) return 'read-only'
    if (values.includes(`${COMMENT_LABEL_PREFIX}open`)) return 'open'
    if (values.some((label) => label.startsWith(`${COMMENT_LABEL_PREFIX}group-`))) return 'group'
    return 'authenticated'
  },
  set: (mode) => {
    const labels = rawLabels().filter((label) => !label.startsWith(COMMENT_LABEL_PREFIX))
    if (mode === 'off') labels.push(`${COMMENT_LABEL_PREFIX}off`)
    if (mode === 'read-only') labels.push(`${COMMENT_LABEL_PREFIX}read-only`)
    if (mode === 'open') labels.push(`${COMMENT_LABEL_PREFIX}open`)
    if (mode === 'group') labels.push(`${COMMENT_LABEL_PREFIX}group-viewers`)
    labelsText.value = labels.join(', ')
  },
})
const commentGroup = computed({
  get: () => rawLabels().find((label) => label.startsWith(`${COMMENT_LABEL_PREFIX}group-`))?.slice(`${COMMENT_LABEL_PREFIX}group-`.length) ?? 'viewers',
  set: (groupKey: string) => {
    const labels = rawLabels().filter((label) => !label.startsWith(`${COMMENT_LABEL_PREFIX}group-`))
    labels.push(`${COMMENT_LABEL_PREFIX}group-${normalizePath(groupKey).replaceAll('/', '-') || 'viewers'}`)
    labelsText.value = labels.join(', ')
  },
})
const userLabelsText = computed({
  get: () => rawLabels().filter((label) => !label.startsWith(COMMENT_LABEL_PREFIX)).join(', '),
  set: (value: string) => {
    const systemLabels = rawLabels().filter((label) => label.startsWith(COMMENT_LABEL_PREFIX))
    const userLabels = value.split(',').map((label) => label.trim()).filter(Boolean)
    labelsText.value = [...userLabels, ...systemLabels].join(', ')
  },
})
const builtInTemplateKeys: Record<string, MessageKey> = {
  'builtin:blank': 'templateBlank',
  'builtin:decision': 'templateDecision',
  'builtin:how-to': 'templateHowTo',
  'builtin:talent-profile': 'templateTalentProfile',
  'builtin:stream-log': 'templateStreamLog',
  'builtin:song-list': 'templateSongList',
  'builtin:glossary': 'templateGlossary',
  'builtin:event-announcement': 'templateEventAnnouncement',
  'builtin:meeting': 'templateMeetingNotes',
  'builtin:journal': 'templateDailyNote',
  'builtin:spec': 'templateSpec',
}
const templateDisplayLabel = (template: PageTemplateOption): string => {
  const key = builtInTemplateKeys[template.key]
  return key ? t(key) : template.label
}
const filteredTemplateOptions = computed(() => {
  const query = templateQuery.value.trim().toLocaleLowerCase()
  if (!query) return templateOptions.value
  return templateOptions.value.filter((template) => [
    templateDisplayLabel(template),
    template.label,
    template.description,
    template.metadata.title ?? '',
    template.metadata.path ?? '',
    ...(template.metadata.labels ?? []),
  ].some((value) => value.toLocaleLowerCase().includes(query)))
})
const templatesLoading = ref(false)
const showTemplateSave = ref(false)
const templateName = ref('')
const templateDescription = ref('')
const templateIcon = ref('')
const savingTemplate = ref(false)
const coverUploading = ref(false)
type EditorView = 'settings' | 'content'
const editorView = computed<EditorView>(() => {
  const requested = queryString(route.query.view)
  if (requested === 'settings') return 'settings'
  if (requested === 'content' && (isEdit.value || title.value.trim())) return 'content'
  return isEdit.value ? 'content' : 'settings'
})
const selectedTemplateOption = computed(() =>
  templateOptions.value.find((item) => item.key === selectedTemplate.value) ?? null,
)
const selectedTemplateLabel = computed(() =>
  selectedTemplateOption.value ? templateDisplayLabel(selectedTemplateOption.value) : t('templateBlank'),
)
const selectedTemplatePreview = computed(() =>
  selectedTemplateOption.value
    ? markdownRenderer.value.renderMarkdown(selectedTemplateOption.value.content).html
    : '',
)

let openedFromEditor = false
const viewHeading = ref<HTMLElement | null>(null)

/** The controls of the other view are gone, so the keyboard continues from the new heading. */
watch(editorView, async () => {
  await nextTick()
  viewHeading.value?.focus()
})

function switchEditorView(view: EditorView): void {
  if (view === 'content' && !title.value.trim()) return
  if (view === 'content' && !isEdit.value && selectedTemplate.value === 'builtin:blank') {
    const blank = builtInTemplates.value.find((template) => template.key === 'builtin:blank')
    if (blank && content.value === blank.content) {
      content.value = blank.content.replace(/^# .*$/m, `# ${title.value.trim()}`)
    }
  }
  // Coming back is going back, so that the browser's Back button never leads through old visits.
  if (isEdit.value && view === 'content' && openedFromEditor) router.back()
  else void router.push({ query: { ...route.query, view } })
  openedFromEditor = view === 'settings'
}
const attachmentUploading = ref(false)

const insertBase = ref<((markdown: string) => void) | null>(null)
provide(baseInsertionKey, (insert) => {
  if (originalPath.value) insertBase.value = insert
  else toast.show(t('baseNeedsSavedPage'))
})
function onBaseChosen(markdown: string): void {
  insertBase.value?.(markdown)
  insertBase.value = null
}
const comments = usePageComments(originalPath)
const {
  threads: draftThreads,
  marks: commentMarks,
  markOf,
} = useDraftComments(
  computed(() => (initializing.value ? null : content.value)),
  computed(() => rendererForMarkdownFeatures(markdownFeatures.value, true)),
  comments,
)
const openThreadCount = computed(() => draftThreads.value.filter(({ root }) => !root.resolvedAt).length)
const commentsShown = ref(false)
const editorElement = ref<(CommentableEditor & Partial<AssistableEditor>) | null>(null)
const editorComments = ref<InstanceType<typeof EditorComments> | null>(null)
// The comments go below the editor when the text would get too narrow, also because it is enlarged.
// The source has its preview beside it, and needs more.
const editorWidth = computed(() => (editorMode.value === 'visual' ? 'basis-[32rem]' : 'basis-[44rem]'))
const mentionPath = computed(() => originalPath.value || createPathPreview.value)

async function toggleComments(): Promise<void> {
  commentsShown.value = !commentsShown.value
  if (!commentsShown.value) return
  await nextTick()
  editorComments.value?.focus()
}
async function openThread(threadId: string): Promise<void> {
  commentsShown.value = true
  await nextTick()
  await editorComments.value?.reveal(threadId)
}
const showThread = (thread: Thread): void => {
  const mark = markOf(thread)
  if (mark) editorElement.value?.showMark(mark)
}
const textOfPlace = (place: CommentPlace): string =>
  place.exact || commentMarks.value.blocks.find(({ id }) => id === place.blockId)?.text || ''
onBeforeUnmount(onWikiEvent((event) => {
  if (event.path === originalPath.value) void comments.load()
}))

const saveStatus = computed(() => {
  if (saving.value) return t('saving')
  if (error.value) return t('saveFailed')
  if (dirty.value) return t('unsavedChanges')
  return t('saved')
})
/**
 * A block that other pages can show is published by Save alone, so a page that has
 * one is not edited together: the autosave of a shared session would publish what is
 * half typed. 'opened': the page had one. 'made': one was made in this edit.
 */
const blockFound = ref<'' | 'opened' | 'made'>('')
watch([content, savedContent], () => {
  if (blockFound.value) return
  if (offersSyncedBlocks(savedContent.value)) blockFound.value = 'opened'
  else if (offersSyncedBlocks(content.value)) blockFound.value = 'made'
})
// A shared editor that is on screen when a block is made stays there, without the others. Once the
// page settings have taken its place, none comes back: a new one would join the others and put their
// older text over what is typed here.
watch([editorView, blockFound], ([view, found]) => {
  if (view === 'settings' && found) collabDisabledForSession.value = true
})
const useCollaborativeMarkdown = computed(
  () => isEdit.value && editorMode.value === 'markdown' && originalPath.value && !collabDisabledForSession.value && blockFound.value !== 'opened',
)
/** What is typed is saved by itself as it goes. */
const autosaving = computed(() => Boolean(useCollaborativeMarkdown.value && !blockFound.value && collabSession.value))
/** Something of this edit was saved that way. */
const autosaved = ref(false)
watch(content, () => { if (autosaving.value) autosaved.value = true })
/** Leaving loses nothing where the text is saved by itself and nothing else was changed. */
const losesOnLeaving = computed(() => dirty.value && !(autosaving.value && !dirtyBesideText.value))
const pagePath = computed(() => path.value || originalPath.value)
const assetFolder = computed(() => assetFolderFromPagePath(pagePath.value))
const existingPaths = computed(() => new Set(pagesStore.list.map((page) => page.path)))
const createPathPreview = computed(() => path.value || nextAvailablePath(suggestedCreatePath()))

// Writing help is offered where the space of the page allows it; the server checks again.
const assistPath = computed(() => (isEdit.value ? originalPath.value : createPathPreview.value))
const ai = useAiStatus(() => (editorView.value === 'content' && !initializing.value ? assistPath.value : null), () => assistPath.value)
/** What the dialog was last opened for. It stays, so that closing the dialog loses nothing. */
const assistTarget = ref<AiTarget | null>(null)
const assistOpen = ref(false)
const assistSelectionUnused = ref(false)
const assistProblem = ref<string | null>(null)
const assistDialog = ref<{ readonly holding: boolean } | null>(null)
// Another page in the same editor starts afresh.
watch(() => originalPath.value, () => {
  assistOpen.value = false
  assistTarget.value = null
})

/** Points the writing help at the text as it is now, never at what it was when last opened. */
function aim(selected: { readonly from: number; readonly text: string } | null): void {
  const aimed = aimAt(content.value, selected, assistDialog.value?.holding ? assistTarget.value : null)
  if (!aimed) return
  assistTarget.value = aimed.target
  assistSelectionUnused.value = aimed.selectionUnused
}
// Somebody else may write while the dialog is open.
watch(() => content.value, () => {
  if (assistOpen.value) aim(null)
})

function openAssist(): void {
  aim(editorElement.value?.selectedText?.() ?? null)
  assistProblem.value = null
  assistOpen.value = true
}

/** `made` is the text that the suggestion was written for. */
async function useSuggestion(suggestion: string, mode: AiSuggestionMode, made: AiTarget): Promise<void> {
  const next = applySuggestion(content.value, made, suggestion, mode)
  if (next === null) {
    assistProblem.value = t('aiTargetChanged')
    return
  }
  // The dialog gives the focus back first, so that the editor can then take it.
  assistOpen.value = false
  await nextTick()
  if (editorElement.value?.apply) {
    editorElement.value.apply(next)
  } else {
    content.value = next
    await nextTick()
    // Where it was before the dialog, so that undo works right away.
    editorElement.value?.focus?.()
  }
  assistTarget.value = null
}
const titlePathSegment = (): string => normalizePath(title.value || 'new-page') || 'new-page'

function applyPage(page: Page): void {
  applyPageState(page)
  pathManuallyEdited.value = true
}

function nextAvailablePath(base: string): string {
  const normalized = normalizePath(base) || 'new-page'
  if (!existingPaths.value.has(normalized)) return normalized
  let index = 2
  while (existingPaths.value.has(`${normalized}-${index}`)) index += 1
  return `${normalized}-${index}`
}

function suggestedCreatePath(): string {
  const segment = titlePathSegment()
  return createParentPath.value ? `${createParentPath.value}/${segment}` : segment
}

function applyAutoPath(): void {
  if (isEdit.value || pathManuallyEdited.value) return
  path.value = nextAvailablePath(suggestedCreatePath())
}

function setManualPath(value: string): void {
  pathManuallyEdited.value = true
  path.value = value
}

/** The space of the new page. Choosing one also goes back to the path that follows the title. */
const createSpace = computed({
  get: () => {
    const key = spaceKeyOf(createPathPreview.value)
    return createPathPreview.value !== key && spaces.editable.some((space) => space.key === key) ? key : ''
  },
  set: (key) => {
    createParentPath.value = key
    pathManuallyEdited.value = false
    applyAutoPath()
  },
})

function seedCreatePathFromRoute(): void {
  const seed = normalizePath(String(route.query.path ?? ''))
  createParentPath.value = ''
  pathManuallyEdited.value = false
  advancedPathOpen.value = false
  if (!seed) {
    // Somebody who can only edit in some spaces starts in one of them.
    if (!auth.canEdit) createParentPath.value = spaces.editable[0]?.key ?? ''
    applyAutoPath()
    return
  }
  if (seed.endsWith('/new-page')) {
    createParentPath.value = seed.replace(/\/new-page$/, '')
    applyAutoPath()
    return
  }
  path.value = seed
  pathManuallyEdited.value = true
  advancedPathOpen.value = true
}

function queryString(value: unknown): string {
  return Array.isArray(value) ? String(value[0] ?? '') : String(value ?? '')
}

function applyTemplate(key: string): void {
  const template = templateOptions.value.find((item) => item.key === key)
  if (!template) return
  title.value = template.metadata.title ?? template.label
  if (template.metadata.path && !isEdit.value) {
    path.value = nextAvailablePath(template.metadata.path)
    pathManuallyEdited.value = true
  }
  labelsText.value = template.metadata.labels?.join(', ') ?? ''
  status.value = template.metadata.status ?? 'draft'
  reviewAtDate.value = dateInputValue(template.metadata.reviewAt ?? null)
  publishAtDateTime.value = ''
  locale.value = template.metadata.locale ?? defaultLocale.value
  content.value = template.content
}

function selectTemplate(key: string): void {
  if (selectedTemplate.value !== key) {
    skipNextTemplateWatch = true
    selectedTemplate.value = key
  }
  applyTemplate(key)
}

function applyCreateQueryOverrides(): void {
  const requestedTemplate = queryString(route.query.template).trim()
  if (requestedTemplate && templateOptions.value.some((item) => item.key === requestedTemplate)) {
    selectTemplate(requestedTemplate)
  }
  const requestedTitle = queryString(route.query.title).trim().slice(0, 160)
  if (requestedTitle) {
    title.value = requestedTitle
    content.value = content.value.replace(/^# .*(\r?\n|$)/, `# ${requestedTitle}\n`)
  }
}

async function loadTemplates(): Promise<void> {
  templatesLoading.value = true
  try {
    customTemplates.value = (await Api.templates()).map(pageTemplateToOption)
  } catch {
    customTemplates.value = []
  } finally {
    templatesLoading.value = false
  }
}

function openSaveTemplate(): void {
  templateName.value = title.value || t('pageTemplate')
  templateDescription.value = ''
  templateIcon.value = ''
  showTemplateSave.value = true
}

async function saveCurrentAsTemplate(): Promise<void> {
  if (!templateName.value.trim()) return
  savingTemplate.value = true
  error.value = null
  try {
    const template = await Api.createTemplate({
      name: templateName.value,
      description: templateDescription.value,
      icon: templateIcon.value,
      content: content.value,
      metadata: templateMetadataFromPageDraft({
        title: title.value,
        path: path.value,
        labels: labels(),
        status: status.value,
        locale: locale.value,
        reviewAt: reviewAt(),
      }),
    })
    customTemplates.value = [
      pageTemplateToOption(template),
      ...customTemplates.value.filter((item) => item.key !== `custom:${template.id}`),
    ]
    selectedTemplate.value = `custom:${template.id}`
    showTemplateSave.value = false
  } catch (e) {
    error.value = friendlyError(e)
  } finally {
    savingTemplate.value = false
  }
}

async function setEditorMode(mode: 'markdown' | 'visual'): Promise<void> {
  if (mode === editorMode.value) return
  if (mode === 'visual') {
    const unsupported = unsupportedVisualMarkdownFeatures(content.value)
    if (unsupported.length && !await dialogs.confirm({
      title: t('switchVisualEditorTitle'),
      message: t('switchVisualEditorMessage', { features: unsupported.join(', ') }),
      confirmLabel: t('switchEditor'),
    })) return
  }
  if (mode === 'visual' && isEdit.value) collabDisabledForSession.value = true
  editorMode.value = mode
  if (editorModeLoaded.value && auth.isAuthed) {
    void Api.updatePreferences({ 'editor:mode': mode } as UserPreferenceMap).catch(() => {})
  }
}

const onEditorModeInput = (mode: string): void => {
  if (mode === 'markdown' || mode === 'visual') void setEditorMode(mode)
}

async function loadAttachments(pagePath: string): Promise<void> {
  attachmentsLoading.value = true
  attachmentsLoaded.value = false
  try {
    attachments.value = attachmentsForPage(await Api.assetUsage(pagePath), pagePath)
  } catch {
    attachments.value = []
  } finally {
    attachmentsLoading.value = false
    attachmentsLoaded.value = true
  }
}

async function uploadCover(files: FileList | null): Promise<void> {
  if (!files?.[0]) return
  coverUploading.value = true
  error.value = null
  try {
    const asset = await Api.uploadAsset(files[0], assetFolder.value, pagePath.value)
    coverUrl.value = asset.url
  } catch (e) {
    error.value = friendlyError(e)
  } finally {
    coverUploading.value = false
  }
}

async function uploadAttachments(files: FileList | null): Promise<void> {
  if (!files?.length) return
  attachmentUploading.value = true
  error.value = null
  try {
    const uploaded: Array<{ asset: AssetUpload; file: File }> = []
    for (const file of Array.from(files)) uploaded.push({ asset: await Api.uploadAsset(file, assetFolder.value, pagePath.value), file })
    const links = uploaded.map(({ asset, file }) => file.type.startsWith('image/')
      ? `![${asset.filename}](${asset.url})`
      : `[${asset.filename}](${asset.url})`)
    content.value = `${content.value.trimEnd()}\n\n${links.join('\n')}\n`
  } catch (e) {
    error.value = friendlyError(e)
  } finally {
    attachmentUploading.value = false
  }
}

// Announce "editing" presence so readers of this page see "… is editing".
usePresence(originalPath, 'editing')

onMounted(async () => {
  try {
    if (!spaces.canEditSomewhere) {
      router.replace({ name: 'login', query: { redirect: route.fullPath } })
      return
    }
    await pagesStore.refresh()
    const publicSettings = await Api.publicSettings().catch(() => null)
    defaultLocale.value = publicSettings?.defaultLocale ?? 'und'
    const preferences = auth.isAuthed ? await Api.preferences().catch(() => ({} as UserPreferenceMap)) : {}
    const preferredMode = preferences['editor:mode'] === 'markdown' || preferences['editor:mode'] === 'visual'
      ? preferences['editor:mode']
      : publicSettings?.defaultEditorMode ?? 'visual'
    editorMode.value = preferredMode
    if (preferredMode === 'visual' && isEdit.value) collabDisabledForSession.value = true
    editorModeLoaded.value = true
    void loadTemplates()
    if (isEdit.value) {
      const target = paramToPath(route.params.path)
      try {
        const page = await Api.getPage(target)
        applyPage(page)
        markSaved()
        void loadAttachments(page.path)
      } catch (e) {
        error.value = friendlyError(e)
      }
    } else {
      title.value = ''
      content.value = builtInTemplates.value[0]?.content ?? ''
      labelsText.value = ''
      icon.value = ''
      coverUrl.value = ''
      coverPosition.value = 'center'
      status.value = 'draft'
      reviewAtDate.value = ''
      publishAtDateTime.value = ''
      locale.value = defaultLocale.value
      navOrderText.value = ''
      pinned.value = false
      originalUpdatedAt.value = null
      attachments.value = []
      attachmentsLoaded.value = false
      seedCreatePathFromRoute()
      applyCreateQueryOverrides()
      markSaved()
    }
  } finally {
    initializing.value = false
  }
})

watch(selectedTemplate, (key, previous) => {
  if (skipNextTemplateWatch) {
    skipNextTemplateWatch = false
    return
  }
  if (!isEdit.value && key !== previous) applyTemplate(key)
})

watch(title, applyAutoPath)

function beforeUnload(event: BeforeUnloadEvent): void {
  if (!losesOnLeaving.value || saving.value) return
  event.preventDefault()
  event.returnValue = ''
}

window.addEventListener('beforeunload', beforeUnload)
onBeforeUnmount(() => window.removeEventListener('beforeunload', beforeUnload))
onBeforeRouteLeave(async () => {
  if (!losesOnLeaving.value || saving.value) return true
  const message = t(autosaved.value ? 'discardBesideAutosave' : 'discardUnsavedChanges')
  return dialogs.confirm({ message, danger: true, confirmLabel: t('discardChanges') })
})

async function save(): Promise<void> {
  saving.value = true
  error.value = null
  /** How many other pages show blocks that this save changes, and blocks that it takes from them. */
  let reached = { updated: 0, dropped: 0 }
  try {
    if (!isEdit.value && !path.value) path.value = createPathPreview.value
    if (isEdit.value) {
      if (path.value !== originalPath.value) {
        const preview = await Api.previewMove(originalPath.value, path.value, false)
        if (preview.conflicts.length) {
          error.value = t('pathTaken', { path: preview.to })
          return
        }
        if (preview.restrictionProblem) {
          error.value = restrictionObstacle(preview.restrictionProblem)
          return
        }
        const unseen = losesReaders(preview) ? await syncedImpactLine([originalPath.value], 'syncedImpactRestrict') : ''
        const effects = moveEffects(preview, spaces.nameOf, unseen).map(({ text }) => text)
        // The last one is about the old address. On its own it is no reason to ask.
        if (effects.length > 1 && !await dialogs.confirm({
          title: t('movePage'),
          message: [t('movePageConfirm', { from: preview.from, to: preview.to }), ...effects].join('\n'),
          confirmLabel: t('move'),
        })) {
          path.value = originalPath.value
          return
        }
      }
      const edits = changes()
      // A draft, and a page that is scheduled for later, show their blocks to those who can edit them only.
      const hides = edits.status === 'draft' || (edits.publishAt ?? 0) > Date.now()
      const hidden = hides && savedContent.value.includes('kw:synced') ? await syncedImpactLine([originalPath.value], 'syncedImpactDraft') : ''
      if (hidden && !await dialogs.confirm({ title: t('save'), message: hidden, confirmLabel: t('save') })) return
      const session = autosaving.value ? collabSession.value : null
      if (edits.content !== undefined) {
        const { gone, changed } = offeredDifference(savedContent.value, edits.content)
        const unasked = gone.filter((block) => !synced.accepted.has(block))
        const shown = unasked.length ? await synced.warning(unasked, 'syncedImpactSave') : ''
        if (shown && !await dialogs.confirm({ title: t('syncedSaveAnyway'), message: shown, confirmLabel: t('syncedSaveAnyway'), danger: true })) return
        const pagesOf = async (blocks: readonly string[]): Promise<number> => blocks.length
          ? (await Api.syncedBlocks.impact([originalPath.value], { blocks }).catch(() => ({ pages: 0 }))).pages
          : 0
        reached = { updated: await pagesOf(changed), dropped: await pagesOf(gone) }
      }
      if (Object.keys(edits).length) {
        const updated = await Api.updatePage(originalPath.value, {
          ...edits,
          expectedUpdatedAt: originalUpdatedAt.value,
          ...(session ? { collabSession: session } : {}),
        })
        originalUpdatedAt.value = updated.updatedAt
      }
      if (path.value !== originalPath.value) {
        const moved = await Api.movePage(originalPath.value, path.value)
        path.value = moved.path
        comments.moveDrafts(moved.path)
        originalPath.value = moved.path
        originalUpdatedAt.value = moved.updatedAt
      }
    } else {
      const created = await Api.createPage({
        path: path.value,
        title: title.value,
        content: content.value,
        labels: labels(),
        icon: icon.value,
        coverUrl: coverUrl.value,
        coverPosition: coverPosition.value,
        status: status.value,
        reviewAt: reviewAt(),
        publishAt: publishAt(),
        locale: locale.value,
        navOrder: navOrder(),
        pinned: pinned.value,
      })
      originalUpdatedAt.value = created.updatedAt
    }
    conflictDraft.value = null
    await pagesStore.refresh()
    markSaved()
    toast.success(savedMessage(reached))
    router.push('/' + path.value)
  } catch (e) {
    const apiError = e instanceof ApiClientError ? e : null
    const message = friendlyError(e)
    const rawMessage = apiError?.rawMessage ?? message
    if (isEdit.value && (apiError?.kind === 'conflict' || /changed since you opened|reload the latest/i.test(rawMessage))) {
      conflictDraft.value = captureDraft()
      // Resolve it alone: the shared text belongs to the version that lost.
      collabDisabledForSession.value = true
      collabLeft.value = false
      await nextTick()
      try {
        const latest = await Api.getPage(originalPath.value)
        applyPage(latest)
        markSaved()
        error.value = `${message} ${t('conflictMergeHint')}`
        switchEditorView('content')
      } catch {
        error.value = message
      }
    } else if (!isEdit.value && (apiError?.kind === 'conflict' || /already exists|duplicate/i.test(rawMessage))) {
      const taken = path.value
      const suggested = nextAvailablePath(taken || suggestedCreatePath())
      path.value = suggested
      pathManuallyEdited.value = true
      advancedPathOpen.value = true
      error.value = `${t('pathTaken', { path: taken })} ${t('suggestedPath', { path: suggested })}`
    } else {
      error.value = message
    }
  } finally {
    saving.value = false
  }
}

/** What became of the pages that show blocks of this one, beside that it is saved. */
const savedMessage = ({ updated, dropped }: { updated: number; dropped: number }): string => {
  if (!dropped) return updated ? t('pageSavedSynced', { count: updated }) : t('pageSaved')
  return updated
    ? `${t('pageSavedSynced', { count: updated })} ${t('syncedAlsoGone', { count: dropped })}`
    : t('pageSavedSyncedGone', { count: dropped })
}

function restoreConflictDraft(): void {
  if (!conflictDraft.value) return
  applyDraft(conflictDraft.value)
}

function discardConflictDraft(): void {
  conflictDraft.value = null
}

/** What putting this page away would take from the pages that show its blocks. */
const goneElsewhere = async (path: string): Promise<string> =>
  savedContent.value.includes('kw:synced') ? await syncedImpactLine([path], 'syncedImpactGone') : ''

async function remove(): Promise<void> {
  const targetPath = originalPath.value
  const shown = await goneElsewhere(targetPath)
  const message = withImpact(t('deletePageConfirm', { title: title.value, path: targetPath }), shown)
  if (!await dialogs.confirm({ title: t('moveToTrash'), message, danger: true, confirmLabel: t('moveToTrash') })) return
  try {
    await Api.deletePage(targetPath)
    await pagesStore.refresh()
    toast.success(t('pageTrashed'))
    router.push('/')
  } catch (e) {
    error.value = friendlyError(e)
  }
}

async function archive(): Promise<void> {
  const targetPath = originalPath.value
  const shown = await goneElsewhere(targetPath)
  const message = withImpact(t('archivePageConfirm', { title: title.value, path: targetPath }), shown)
  if (!await dialogs.confirm({ title: t('archive'), message, confirmLabel: t('archive') })) return
  try {
    await Api.archivePage(targetPath)
    await pagesStore.refresh()
    toast.success(t('pageArchived'))
    router.push('/')
  } catch (e) {
    error.value = friendlyError(e)
  }
}
</script>

<template>
  <div class="min-w-0">
    <Skeleton v-if="initializing" :label="t('loadingEditor')" title :lines="8" />
    <section v-else-if="editorView === 'settings'">
    <div class="mb-4 flex flex-wrap items-center justify-between gap-3 border-b border-[var(--c-border)] pb-3">
      <h1 ref="viewHeading" class="page-title" tabindex="-1">{{ isEdit ? t('pageSettings') : t('newPage') }}</h1>
      <button :class="isEdit ? 'btn-ghost' : 'btn-primary'" type="button" :disabled="!title.trim()" @click="switchEditorView('content')">
        {{ isEdit ? t('backToEditor') : t('startWriting') }}
      </button>
    </div>
    <p v-if="error" class="mb-3 text-sm text-red-700 dark:text-red-400" role="alert">{{ error }}</p>
    <PageMetaBar
      v-model:title="title"
      v-model:status="status"
      v-model:review-at-date="reviewAtDate"
      v-model:publish-at-date-time="publishAtDateTime"
      v-model:locale="locale"
      v-model:pinned="pinned"
      v-model:nav-order-text="navOrderText"
      v-model:icon="icon"
      v-model:cover-url="coverUrl"
      v-model:cover-position="coverPosition"
      :is-edit="isEdit"
      :saving="saving"
      :saving-template="savingTemplate"
      :cover-uploading="coverUploading"
      :can-save="Boolean(title && path)"
      @save="save"
      @archive="archive"
      @remove="remove"
      @save-template="openSaveTemplate"
      @upload-cover="uploadCover"
    />

    <section v-if="!isEdit" class="mb-4 space-y-3">
      <div class="rounded-md border border-[var(--c-border)] bg-[var(--c-surface-muted)] px-3 py-2 text-sm">
        <span class="text-[var(--c-text-muted)]">{{ t('pagePathLabel') }}</span>
        <span class="font-mono">/{{ createPathPreview }}</span>
      </div>
      <FormField v-if="spaces.editable.length" :label="t('space')" for-id="new-page-space">
        <select id="new-page-space" v-model="createSpace" class="input">
          <option v-if="auth.canEdit || !createSpace" value="">{{ t('noSpaceChosen') }}</option>
          <option v-for="space in spaces.editable" :key="space.key" :value="space.key">{{ space.name }}</option>
        </select>
      </FormField>
      <details
        class="rounded-md border border-[var(--c-border)] bg-[var(--c-surface)] p-3"
        :open="advancedPathOpen"
        @toggle="advancedPathOpen = ($event.target as HTMLDetailsElement).open"
      >
        <summary class="cursor-pointer text-sm font-medium">{{ t('advancedPath') }}</summary>
        <div class="mt-3 grid gap-2 sm:grid-cols-[minmax(0,1fr)_auto]">
          <input
            class="input font-mono text-sm"
            :value="path"
            :placeholder="t('pathPlaceholder')"
            :aria-label="t('pathPlaceholder')"
            @input="setManualPath(($event.target as HTMLInputElement).value)"
          />
          <button
            class="btn-ghost"
            type="button"
            @click="pathManuallyEdited = false; applyAutoPath(); advancedPathOpen = false"
          >
            {{ t('auto') }}
          </button>
        </div>
      </details>

      <details class="rounded-md border border-[var(--c-border)] bg-[var(--c-surface)] p-3">
        <summary class="cursor-pointer text-sm font-medium">
          {{ t('templatePickerSummary', { name: selectedTemplateLabel }) }}
        </summary>
        <section class="mt-3 space-y-2">
        <div class="flex items-center justify-between gap-3">
          <h2 class="text-sm font-semibold">{{ t('chooseTemplate') }}</h2>
          <Skeleton v-if="templatesLoading" class="w-40" :label="t('loadingTemplates')" :lines="1" />
        </div>
        <div class="flex flex-wrap items-center gap-2">
          <label class="relative min-w-[14rem] flex-1">
            <span class="sr-only">{{ t('searchTemplates') }}</span>
            <input v-model="templateQuery" class="input h-10 w-full pl-9" type="search" :placeholder="t('searchTemplates')" />
            <AppIcon class="pointer-events-none absolute left-3 top-3 text-[var(--c-text-muted)]" name="search" :size="15" />
          </label>
          <span class="text-sm text-[var(--c-text-muted)]">{{ t('templateCount', { count: filteredTemplateOptions.length }) }}</span>
        </div>
        <div class="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
          <button
            v-for="template in filteredTemplateOptions"
            :key="template.key"
            class="rounded-md border p-3 text-left transition-colors"
            :class="selectedTemplate === template.key ? 'border-[var(--c-accent-text)] bg-[var(--c-surface-muted)]' : 'border-[var(--c-border)] bg-[var(--c-surface)] hover:bg-[var(--c-surface-muted)]'"
            type="button"
            @click="selectTemplate(template.key)"
          >
            <span class="mb-2 flex items-start justify-between gap-3">
              <span>
                <span class="block text-sm font-semibold">{{ template.icon ? `${template.icon} ` : '' }}{{ templateDisplayLabel(template) }}</span>
                <span class="block text-xs text-[var(--c-text-muted)]">{{ template.description || (template.builtIn ? t('builtInStarter') : t('customTemplate')) }}</span>
              </span>
              <span v-if="selectedTemplate === template.key" class="text-xs font-semibold text-[var(--c-accent-text)]">{{ t('selected') }}</span>
            </span>
          </button>
        </div>
        <section
          v-if="selectedTemplateOption"
          class="rounded-md border border-[var(--c-border)] bg-[var(--c-surface-muted)] p-3"
          data-testid="selected-template-preview"
        >
          <div class="flex flex-wrap items-start justify-between gap-2">
            <div>
              <p class="text-xs font-semibold uppercase tracking-wide text-[var(--c-accent-text)]">{{ t('preview') }}</p>
              <h3 class="mt-1 text-sm font-semibold">
                {{ selectedTemplateOption.icon ? `${selectedTemplateOption.icon} ` : '' }}{{ selectedTemplateLabel }}
              </h3>
              <p v-if="selectedTemplateOption.description" class="mt-1 text-xs text-[var(--c-text-muted)]">
                {{ selectedTemplateOption.description }}
              </p>
            </div>
            <span class="rounded-full bg-[var(--c-surface)] px-2 py-1 text-xs text-[var(--c-text-muted)]">
              {{ selectedTemplateOption.builtIn ? t('builtInStarter') : t('customTemplate') }}
            </span>
          </div>
          <div
            class="mt-3 max-h-64 overflow-auto rounded-md border border-[var(--c-border)] bg-[var(--c-surface)] p-4"
            inert
            aria-hidden="true"
          >
            <div class="prose max-w-none text-sm dark:prose-invert" v-html="selectedTemplatePreview"></div>
          </div>
        </section>
        <p v-if="!filteredTemplateOptions.length" class="rounded-md border border-dashed border-[var(--c-border)] p-6 text-center text-sm text-[var(--c-text-muted)]">
          {{ t('noMatchingTemplates') }}
        </p>
        </section>
      </details>
    </section>

    <details v-else class="mb-3 rounded-md border border-[var(--c-border)] bg-[var(--c-surface)] p-3">
      <summary class="cursor-pointer text-sm font-medium">{{ t('path') }}</summary>
      <input v-model="path" class="input mt-3 font-mono text-sm max-w-xs" :placeholder="t('pathPlaceholder')" :aria-label="t('pathPlaceholder')" />
    </details>
    <section v-if="showTemplateSave" class="mb-4 rounded-md border border-[var(--c-border)] bg-[var(--c-surface)] p-3">
      <form class="grid gap-2 sm:grid-cols-[4rem_minmax(0,1fr)_minmax(0,1fr)_auto_auto]" @submit.prevent="saveCurrentAsTemplate">
        <input v-model="templateIcon" class="input" maxlength="24" :placeholder="t('templateIcon')" :aria-label="t('templateIcon')" />
        <input v-model="templateName" class="input" required :placeholder="t('templateName')" :aria-label="t('templateName')" />
        <input v-model="templateDescription" class="input" :placeholder="t('description')" :aria-label="t('templateDescription')" />
        <button class="btn-primary" type="submit" :disabled="savingTemplate || !templateName">
          {{ savingTemplate ? t('saving') : t('saveTemplate') }}
        </button>
        <button class="btn-ghost" type="button" @click="showTemplateSave = false">{{ t('cancel') }}</button>
      </form>
    </section>
    <FormField class="mb-3" :label="t('labels')" for-id="page-labels" :hint="t('labelsHint')">
      <input id="page-labels" v-model="userLabelsText" class="input" :placeholder="t('labelsPlaceholder')" />
    </FormField>
    <section class="mb-4 rounded-md border border-[var(--c-border)] bg-[var(--c-surface)] p-4">
      <div class="grid gap-3 sm:grid-cols-2 sm:items-end">
        <label class="grid gap-1 text-sm">
          <span class="font-medium">{{ t('commentSettings') }}</span>
          <select v-model="commentMode" class="input">
            <option value="off">{{ t('commentsHidden') }}</option>
            <option value="read-only">{{ t('commentsReadOnly') }}</option>
            <option value="authenticated">{{ t('commentsAuthenticated') }}</option>
            <option value="group">{{ t('commentsGroup') }}</option>
            <option value="open">{{ t('commentsOpen') }}</option>
          </select>
        </label>
        <label v-if="commentMode === 'group'" class="grid gap-1 text-sm">
          <span class="font-medium">{{ t('commentGroupKey') }}</span>
          <input v-model.trim="commentGroup" class="input font-mono" placeholder="viewers" />
        </label>
      </div>
      <p class="mt-2 text-xs text-[var(--c-text-muted)]">{{ t('commentSettingsHint') }}</p>
    </section>
    </section>

    <section v-else>
    <div class="mb-4 flex flex-wrap items-center justify-between gap-3 border-b border-[var(--c-border)] pb-3">
      <div class="min-w-0">
        <h1 ref="viewHeading" class="page-title truncate" tabindex="-1">{{ title }}</h1>
        <p class="truncate font-mono text-xs text-[var(--c-text-muted)]">/{{ path || createPathPreview }}</p>
      </div>
      <div class="flex flex-wrap gap-2">
        <RouterLink class="btn-ghost" :to="'/' + originalPath">{{ t('close') }}</RouterLink>
        <button class="btn-ghost" type="button" @click="switchEditorView('settings')">{{ t('pageSettings') }}</button>
        <button class="btn-primary" type="button" :disabled="saving || !title || !(path || createPathPreview) || (isEdit && !dirty)" @click="save">
          {{ saving ? t('saving') : t('save') }}
        </button>
      </div>
    </div>
    <div class="mb-3 flex flex-wrap items-center gap-3 text-sm">
      <span
        class="font-medium"
        :class="error ? 'text-red-700 dark:text-red-400' : dirty ? 'text-amber-700 dark:text-amber-400' : 'text-green-700 dark:text-green-400'"
      >
        {{ saveStatus }}
      </span>
      <RouterLink v-if="isEdit && originalPath" class="quiet-link" :to="'/_history/' + originalPath">
        {{ t('history') }}
      </RouterLink>
      <Skeleton v-if="templatesLoading" class="w-40" :label="t('loadingTemplates')" :lines="1" />
      <SegmentedControl :model-value="editorMode" :options="editorModeOptions" :label="t('editorMode')" @update:model-value="onEditorModeInput" />
      <!-- Pressing it keeps what is selected in the editor. -->
      <button v-if="ai?.available" class="btn-ghost" type="button" @mousedown.prevent @click="openAssist">{{ t('aiAssist') }}</button>
      <button v-if="isEdit && comments.policy.value.visible" class="btn-ghost" type="button" :aria-expanded="commentsShown" @click="toggleComments">
        <AppIcon name="comment" :size="16" />{{ t('editorComments', { count: openThreadCount }) }}
      </button>
    </div>
    <p v-if="error" class="text-sm text-red-700 dark:text-red-400 mb-3">{{ error }}</p>
    <p v-if="isEdit && editorMode === 'markdown' && blockFound" role="status" class="mb-3 text-sm text-[var(--c-text-muted)]">{{ t('syncedNotShared') }}</p>
    <p v-else-if="collabLeft" role="status" class="mb-3 text-sm text-amber-700 dark:text-amber-400">{{ t('collabLeft') }}</p>
    <section v-if="conflictDraft" class="mb-4 rounded-md border border-amber-300 bg-amber-50 p-3 dark:border-amber-900 dark:bg-amber-950/30">
      <div class="flex flex-wrap items-center justify-between gap-2">
        <h2 class="text-sm font-semibold text-amber-900 dark:text-amber-100">{{ t('unsavedDraftKept') }}</h2>
        <div class="flex flex-wrap gap-2">
          <button class="btn-ghost" type="button" @click="restoreConflictDraft">{{ t('restoreDraft') }}</button>
          <button class="btn-ghost" type="button" @click="discardConflictDraft">{{ t('keepLatest') }}</button>
        </div>
      </div>
      <textarea
        class="input mt-3 min-h-32 font-mono text-xs"
        :value="conflictDraft.content"
        :aria-label="t('conflictDraftContent')"
        readonly
      ></textarea>
    </section>
    <div class="flex flex-wrap gap-6">
      <div class="min-w-0 grow-999" :class="editorWidth">
        <VisualEditor
          v-if="editorMode === 'visual'"
          ref="editorElement"
          v-model="content"
          :asset-folder="assetFolder"
          :mention-path="mentionPath"
          :comments="commentMarks"
        />
        <template v-else-if="isEdit">
          <CollabEditor
            v-if="useCollaborativeMarkdown"
            ref="editorElement"
            v-model="content"
            :room="originalPath"
            :asset-folder="assetFolder"
            :mention-path="mentionPath"
            :comments="commentMarks"
            :alone="Boolean(blockFound)"
            @version="originalUpdatedAt = $event"
            @session="collabSession = $event"
            @detached="leaveSharedEditing"
            @open-thread="openThread"
          />
          <MarkdownEditor
            v-else-if="originalPath"
            ref="editorElement"
            v-model="content"
            :asset-folder="assetFolder"
            :mention-path="mentionPath"
            :comments="commentMarks"
            @open-thread="openThread"
          />
          <Skeleton v-else :label="t('loadingEditor')" title :lines="5" />
        </template>
        <MarkdownEditor v-else ref="editorElement" v-model="content" :asset-folder="assetFolder" :mention-path="mentionPath" />
      </div>
      <EditorComments
        v-if="commentsShown"
        ref="editorComments"
        class="grow basis-[20rem] xl:max-h-[75vh] xl:overflow-y-auto"
        :path="originalPath"
        :comments="comments"
        :threads="draftThreads"
        :current-place="() => editorElement?.currentPlace() ?? null"
        :text-of="textOfPlace"
        @show="showThread"
      />
    </div>
    <AiAssistDialog
      v-if="assistTarget && ai"
      ref="assistDialog"
      :open="assistOpen"
      :status="ai"
      :path="assistPath"
      :target="assistTarget"
      :content="content"
      :selection-unused="assistSelectionUnused"
      :problem="assistProblem"
      @close="assistOpen = false"
      @apply="useSuggestion"
    />
    <BaseInsertDialog v-if="originalPath" :open="Boolean(insertBase)" :page="originalPath" @close="insertBase = null" @insert="onBaseChosen" />
    <section class="mt-6 rounded-md border border-[var(--c-border)] bg-[var(--c-surface)] p-4">
      <h2 class="font-semibold">{{ t('attachments') }}</h2>
      <p class="mt-1 text-sm text-[var(--c-text-muted)]">{{ t('attachmentUploadHint') }}</p>
      <FileInput
        class="mt-3"
        accept="image/*,.pdf,.txt,.md,.csv,.json,.zip,.docx,.xlsx,.pptx,.odt,.ods,.odp"
        multiple
        :disabled="attachmentUploading"
        :aria-label="t('addAttachments')"
        @change="uploadAttachments"
      />
      <p v-if="attachmentUploading" class="mt-2 text-xs text-[var(--c-text-muted)]">{{ t('uploading') }}</p>
    </section>
    <PageAttachments
      v-if="isEdit && (attachmentsLoading || attachmentsLoaded)"
      :assets="attachments"
      :loading="attachmentsLoading"
      show-empty
    />
    </section>
  </div>
</template>
