<script setup lang="ts">
/** The text of a page with the comments beside it. */
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { anchorAt, findAnchor, findPlace, type ContentBlock } from '@kawaii-wiki/core'
import AnchoredPanel from '@/components/AnchoredPanel.vue'
import CommentComposer from '@/components/CommentComposer.vue'
import CommentRail from '@/components/CommentRail.vue'
import CommentThread from '@/components/CommentThread.vue'
import { placeRanges, useBlockThreads } from '@/composables/useBlockThreads'
import { useQuoteHighlight } from '@/composables/useQuoteHighlight'
import { useSyncedSources, type SyncedSourcePage } from '@/composables/useSyncedSources'
import type { PageComments } from '@/composables/usePageComments'
import type { CommentPlace } from '@/lib/api'
import { blockElement, selectedPlace } from '@/lib/blockDom'
import { newThreadDraft } from '@/lib/commentDrafts'
import type { Thread } from '@/lib/commentThreads'
import { friendlyError } from '@/lib/friendlyErrors'
import { useI18n } from '@/lib/i18n'
import { vMarkdownEnhance, type MarkdownFeatureSettings } from '@/lib/markdownEnhance'
import type { MentionDraft } from '@/lib/mentionDraft'
import { refreshSyncedBlocks } from '@/lib/syncedBlocks'

const props = defineProps<{
  path: string
  /** With the blocks marked. */
  html: string
  blocks: readonly ContentBlock[]
  features: MarkdownFeatureSettings
  comments: PageComments
  /** Narrow, for lines that are easy to read. */
  narrow: boolean
  textClass: string
  /** The thread that somebody is choosing a new place for. */
  attaching: Thread | null
  /** Show a button beside every block. */
  commenting: boolean
  /** On a wide screen, a side column leaves a gap where the buttons fit without taking room from the text. */
  beside: boolean
  /** Set for somebody who can edit the page: the blocks it offers to other places are then marked. */
  sourcePage?: SyncedSourcePage | null
}>()
const emit = defineEmits<{ attached: []; cancelAttach: [] }>()

const { t } = useI18n()
const host = ref<HTMLElement | null>(null)
const content = ref<HTMLElement | null>(null)
const rail = ref<InstanceType<typeof CommentRail> | null>(null)
useSyncedSources(content, () => props.sourcePage ?? null, () => props.html)
// Whether the reader may edit the page can be known after its text was drawn, and what a block says depends on it.
watch(() => Boolean(props.sourcePage), () => refreshSyncedBlocks(), { flush: 'post' })
const { policy, threads } = props.comments
const { byBlock, counts, blockOf } = useBlockThreads(threads, computed(() => props.blocks))

const writable = computed(() => policy.value.writable || Boolean(props.attaching))
const hasRail = computed(() => policy.value.visible && (writable.value || counts.value.size > 0))
/** On a narrow screen the text needs the space, unless there is something to show. */
const railClass = computed(() => {
  if (!hasRail.value) return ''
  const always = counts.value.size > 0 || props.commenting || Boolean(props.attaching)
  return `${always ? 'pr-9' : 'sm:pr-9'} ${props.beside ? 'xl:pr-0' : ''}`
})
/** A Base in the text may use all the width, and the buttons stand beside it, not on it. */
const hasBase = computed(() => props.html.includes('data-wiki-base'))
const widthClass = computed(() => {
  if (!props.narrow || hasBase.value) return 'max-w-none'
  if (!hasRail.value) return 'max-w-[72ch]'
  return props.beside ? 'max-w-[calc(72ch+2.25rem)] xl:max-w-[72ch]' : 'max-w-[calc(72ch+2.25rem)]'
})

interface OpenPlace {
  readonly blockId: string
  readonly button: HTMLElement
  /** Words that a new thread would be about. */
  readonly place: CommentPlace | null
}
const open = ref<OpenPlace | null>(null)
/** Counts the openings, so that each has a panel of its own. */
const opened = ref(0)
const composing = ref(false)
const attachError = ref<string | null>(null)

const here = computed(() => {
  const all = open.value ? byBlock.value.get(open.value.blockId) ?? [] : []
  return { open: all.filter(({ root }) => !root.resolvedAt), resolved: all.filter(({ root }) => root.resolvedAt) }
})
const blockText = computed(() => props.blocks.find(({ id }) => id === open.value?.blockId)?.text ?? '')
const newPlace = computed((): CommentPlace | null => open.value && (open.value.place ?? { blockId: open.value.blockId }))
const newQuote = computed(() => open.value?.place?.exact ?? blockText.value)

// ----- words that somebody selected -----

const selected = ref<{ place: CommentPlace; top: number; left: number } | null>(null)
let selectionTimer: ReturnType<typeof setTimeout> | null = null

const readSelection = (): void => {
  const selection = document.getSelection()
  const range = selection?.rangeCount ? selection.getRangeAt(0) : null
  if (!host.value || !content.value || !writable.value || !range) {
    selected.value = null
    return
  }
  const place = selectedPlace(content.value, range)
  const box = range.getBoundingClientRect()
  const origin = host.value.getBoundingClientRect()
  selected.value = place && {
    place,
    top: box.bottom - origin.top + 6,
    left: Math.max(0, Math.min(box.left - origin.left, origin.width - 160)),
  }
}
const onSelection = (): void => {
  if (selectionTimer) clearTimeout(selectionTimer)
  selectionTimer = setTimeout(readSelection, 200)
}
onMounted(() => document.addEventListener('selectionchange', onSelection))
onBeforeUnmount(() => {
  document.removeEventListener('selectionchange', onSelection)
  if (selectionTimer) clearTimeout(selectionTimer)
})

// ----- opening, commenting and attaching -----

const attachTo = async (place: CommentPlace): Promise<void> => {
  if (!props.attaching) return
  attachError.value = null
  try {
    await props.comments.attach(props.attaching, place)
    selected.value = null
    emit('attached')
  } catch (reason) {
    attachError.value = friendlyError(reason)
  }
}

const openAt = (blockId: string, button: HTMLElement, place: CommentPlace | null = null): void => {
  open.value = { blockId, button, place }
  opened.value += 1
  composing.value = Boolean(place) || !byBlock.value.has(blockId)
}

const choose = (blockId: string, button: HTMLElement): void => {
  const place = selected.value?.place.blockId === blockId ? selected.value.place : null
  if (props.attaching) void attachTo(place ?? { blockId })
  else if (open.value?.blockId === blockId && !place) open.value = null
  else openAt(blockId, button, place)
}

const chooseSelection = (): void => {
  const place = selected.value?.place
  if (!place) return
  if (props.attaching) {
    void attachTo(place)
    return
  }
  const button = rail.value?.buttonOf(place.blockId)
  if (button) openAt(place.blockId, button, place)
  selected.value = null
}

const closePanel = (reason: 'escape' | 'outside' | 'done'): void => {
  // A press in a dialog that the panel opened is not a press outside.
  if (reason === 'outside' && document.querySelector('[role="dialog"][aria-modal="true"]')) return
  open.value = null
}

/** Show a thread beside its text. Returns false when its place is not on the screen. */
const reveal = async (thread: Thread): Promise<boolean> => {
  await nextTick()
  const blockId = blockOf(thread)
  const button = blockId ? rail.value?.buttonOf(blockId) : null
  if (!blockId || !button || !content.value) return false
  blockElement(content.value, blockId)?.scrollIntoView({ block: 'center' })
  openAt(blockId, button)
  composing.value = false
  return true
}
/** Go on with a comment that was begun in the editor. Returns false when what it is about is not on the screen. */
const compose = async (begunAt: CommentPlace, draft: MentionDraft): Promise<boolean> => {
  await nextTick()
  const found = findPlace(props.blocks, begunAt)
  const button = found && rail.value?.buttonOf(found.block.id)
  if (!found || !button || !content.value) return false
  const { blockId, exact, prefix, suffix } = anchorAt(found)
  const place = { blockId, ...(found.range ? { exact, prefix, suffix } : {}) }
  props.comments.drafts.set(newThreadDraft(place), draft)
  blockElement(content.value, blockId)?.scrollIntoView({ block: 'center' })
  openAt(blockId, button, place)
  return true
}
defineExpose({ reveal, compose, content })

const newThreadButton = ref<HTMLButtonElement | null>(null)
const endComposing = async (): Promise<void> => {
  composing.value = false
  await nextTick()
  newThreadButton.value?.focus()
}

watch(() => props.path, () => { open.value = null })
/** Somebody edited the block that a panel is open for. */
watch(() => props.blocks, async (blocks, before) => {
  const current = open.value
  if (!current || blocks.some(({ id }) => id === current.blockId)) return
  const block = before.find(({ id }) => id === current.blockId)
  const blockId = block && findAnchor(anchorAt({ block, range: null }), blocks)?.block.id
  await nextTick()
  const button = blockId ? rail.value?.buttonOf(blockId) : null
  open.value = blockId && button ? { blockId, button, place: current.place && { ...current.place, blockId } } : null
}, { flush: 'post' })
watch(() => props.attaching, async (thread) => {
  attachError.value = null
  if (!thread) return
  open.value = null
  await nextTick()
  host.value?.scrollIntoView({ block: 'start' })
  rail.value?.focusFirst()
})

// ----- the words that comments are about -----

const paintQuotes = useQuoteHighlight('comment-quote')
const paintActive = useQuoteHighlight('comment-quote-active')
const placeOf = (thread: Thread): CommentPlace => ({ ...thread.root.anchor!, blockId: blockOf(thread)! })
watch([content, () => props.html, byBlock, open], () => {
  if (!content.value) return
  const openThreads = [...byBlock.value.values()].flat().filter(({ root }) => !root.resolvedAt)
  paintQuotes(placeRanges(content.value, openThreads.map(placeOf)))
  paintActive(placeRanges(content.value, open.value?.place ? [open.value.place] : here.value.open.map(placeOf)))
}, { flush: 'post' })
</script>

<template>
  <div
    v-if="attaching"
    class="sticky top-16 z-10 mb-3 flex flex-wrap items-center gap-2 rounded-md border border-[var(--c-accent-text)] bg-[var(--c-surface)] p-3 text-sm"
    role="status"
  >
    <p class="min-w-0 flex-1 basis-60 [overflow-wrap:anywhere]">{{ t('attachHint', { quote: attaching.root.anchor?.quote.slice(0, 80) ?? '' }) }}</p>
    <button class="btn-ghost" type="button" @click="emit('cancelAttach')">{{ t('cancel') }}</button>
    <p v-if="attachError" class="basis-full text-red-700 dark:text-red-400" role="alert">{{ attachError }}</p>
  </div>
  <div
    ref="host"
    class="relative"
    :class="[textClass, railClass, widthClass]"
  >
    <div class="page-text">
      <div
        ref="content"
        v-markdown-enhance="features"
        class="prose dark:prose-invert"
        :data-kw-editable="sourcePage ? '' : undefined"
        :class="[textClass, narrow && hasBase ? 'max-w-[72ch]' : 'max-w-none']"
        v-html="html"
      ></div>
    </div>
    <button
      v-if="selected"
      class="btn-primary absolute z-10"
      type="button"
      :style="{ top: `${selected.top}px`, left: `${selected.left}px` }"
      @pointerdown.prevent
      @click="chooseSelection"
    >
      {{ attaching ? t('attachToSelection') : t('commentOnSelection') }}
    </button>
    <CommentRail
      v-if="hasRail"
      ref="rail"
      :class="[counts.size || commenting || attaching ? '' : 'max-sm:invisible', beside ? 'right-0 xl:-right-7.5' : 'right-0']"
      :content="content"
      :revision="html"
      :counts="counts"
      :open="open?.blockId ?? null"
      :writable="writable"
      :all="commenting || Boolean(attaching)"
      :purpose="attaching ? 'attach' : 'comment'"
      @choose="choose"
    />
  </div>

  <AnchoredPanel
    v-if="open"
    :key="opened"
    :anchor="open.button"
    :label="t('commentsOnBlock')"
    panel-class="w-88 p-3"
    @close="closePanel"
  >
    <template #default="{ close }">
      <div class="flex items-start justify-between gap-2">
        <h2 class="text-sm font-semibold">{{ t('commentsOnBlock') }}</h2>
        <button class="btn-ghost h-7 w-7 shrink-0 justify-center px-0" type="button" :aria-label="t('close')" @click="close">×</button>
      </div>
      <ul v-if="here.open.length" class="divide-y divide-[var(--c-border)]">
        <li v-for="thread in here.open" :key="thread.root.id" class="py-3">
          <CommentThread :thread="thread" :comments="comments" :path="path" beside />
        </li>
      </ul>
      <details v-if="here.resolved.length" class="py-2">
        <summary class="cursor-pointer text-[var(--c-text-muted)]">{{ t('resolvedThreads', { count: here.resolved.length }) }}</summary>
        <ul class="divide-y divide-[var(--c-border)]">
          <li v-for="thread in here.resolved" :key="thread.root.id" class="py-3">
            <CommentThread :thread="thread" :comments="comments" :path="path" beside />
          </li>
        </ul>
      </details>
      <template v-if="policy.writable && newPlace">
        <div v-if="composing" class="grid gap-2 pt-2">
          <blockquote v-if="newQuote" class="line-clamp-3 border-l-2 border-[var(--c-accent-text)] pl-3 text-[var(--c-text-muted)] [overflow-wrap:anywhere]">{{ newQuote }}</blockquote>
          <CommentComposer
            :path="path"
            :label="t('commentBody')"
            :submit-label="t('postComment')"
            :drafts="comments.drafts"
            :draft-key="newThreadDraft(newPlace)"
            :send="(body) => comments.add(body, { anchor: newPlace ?? undefined })"
            autofocus
            @sent="endComposing"
          />
        </div>
        <button v-else ref="newThreadButton" class="btn-ghost mt-1 border border-[var(--c-border)]" type="button" @click="composing = true">{{ t('newThreadHere') }}</button>
      </template>
    </template>
  </AnchoredPanel>
</template>
