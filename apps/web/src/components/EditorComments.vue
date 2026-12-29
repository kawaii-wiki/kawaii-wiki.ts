<script setup lang="ts">
/** The open threads of a page beside its editor. */
import { computed, nextTick, ref } from 'vue'
import CommentComposer from '@/components/CommentComposer.vue'
import CommentGroups from '@/components/CommentGroups.vue'
import type { PageComments } from '@/composables/usePageComments'
import type { CommentPlace } from '@/lib/api'
import { EDITOR_DRAFT } from '@/lib/commentDrafts'
import type { Thread } from '@/lib/commentThreads'
import { friendlyError } from '@/lib/friendlyErrors'
import { useI18n } from '@/lib/i18n'

const props = defineProps<{
  path: string
  comments: PageComments
  /** With their places in the text that is being edited. */
  threads: readonly Thread[]
  /** Where a comment would go now. */
  currentPlace: () => CommentPlace | null
  textOf: (place: CommentPlace) => string
}>()
const emit = defineEmits<{ show: [thread: Thread] }>()

const { t } = useI18n()
const { policy } = props.comments
const heading = ref<HTMLElement | null>(null)
const place = ref<CommentPlace | null>(props.comments.begunAt())
const setPlace = (next: CommentPlace | null): void => {
  place.value = next
  props.comments.beginAt(next)
}
const error = ref<string | null>(null)
const open = computed(() => props.threads.filter(({ root }) => !root.resolvedAt))

const withPlace = async (use: (chosen: CommentPlace) => unknown): Promise<void> => {
  error.value = null
  const chosen = props.currentPlace()
  if (!chosen) {
    error.value = t('commentNeedsCursor')
    return
  }
  try {
    await use(chosen)
  } catch (reason) {
    error.value = friendlyError(reason)
  }
}
const begin = (): Promise<void> => withPlace(setPlace)
const attach = (thread: Thread): Promise<void> => withPlace((chosen) => props.comments.attach(thread, chosen))

const reveal = async (threadId: string): Promise<void> => {
  await nextTick()
  const element = document.getElementById(`comment-${threadId}`)
  element?.scrollIntoView({ block: 'nearest' })
  element?.focus({ preventScroll: true })
}
defineExpose({ reveal, focus: () => heading.value?.focus() })
</script>

<template>
  <section class="min-w-0" aria-labelledby="editor-comments-title">
    <h2 id="editor-comments-title" ref="heading" class="text-sm font-semibold uppercase tracking-wide text-[var(--c-text-muted)]" tabindex="-1">{{ t('comments') }}</h2>
    <p v-if="error" class="mt-2 text-sm text-red-700 dark:text-red-400" role="alert">{{ error }}</p>
    <template v-if="policy.writable">
      <div v-if="place" class="mt-3 grid gap-2">
        <blockquote class="line-clamp-3 border-l-2 border-[var(--c-accent-text)] pl-3 text-sm text-[var(--c-text-muted)] [overflow-wrap:anywhere]">{{ textOf(place) }}</blockquote>
        <CommentComposer
          :path="path"
          :label="t('commentBody')"
          :submit-label="t('postComment')"
          :drafts="comments.drafts"
          :draft-key="EDITOR_DRAFT"
          :send="(body) => comments.add(body, { anchor: place ?? undefined })"
          cancellable
          autofocus
          @sent="setPlace(null)"
          @cancel="setPlace(null)"
        />
      </div>
      <!-- The press must not take the selection out of the editor. -->
      <button v-else class="btn-ghost mt-3 border border-[var(--c-border)]" type="button" @pointerdown.prevent @click="begin">{{ t('commentAtCursor') }}</button>
    </template>
    <CommentGroups :threads="open" :comments="comments" :path="path" titles @show="emit('show', $event)" @attach="attach" />
    <p v-if="!open.length" class="mt-3 text-sm text-[var(--c-text-muted)]">{{ t('noThreadsInState') }}</p>
  </section>
</template>
