<script setup lang="ts">
/** All threads of a page, below its text. */
import { computed, nextTick, ref } from 'vue'
import CommentComposer from '@/components/CommentComposer.vue'
import CommentGroups from '@/components/CommentGroups.vue'
import SegmentedControl from '@/components/SegmentedControl.vue'
import Skeleton from '@/components/Skeleton.vue'
import type { PageComments } from '@/composables/usePageComments'
import { hasText, PAGE_DRAFT } from '@/lib/commentDrafts'
import { threadWith, type Thread } from '@/lib/commentThreads'
import { useI18n } from '@/lib/i18n'
import type { MentionDraft } from '@/lib/mentionDraft'
import { useAuth } from '@/stores/auth'

const props = defineProps<{ path: string; comments: PageComments }>()
const emit = defineEmits<{ show: [thread: Thread]; attach: [thread: Thread] }>()

const auth = useAuth()
const { t } = useI18n()
const { policy, threads, loading, error } = props.comments

const shown = ref<'open' | 'resolved'>('open')
const withState = (state: 'open' | 'resolved'): Thread[] =>
  threads.value.filter(({ root }) => Boolean(root.resolvedAt) === (state === 'resolved'))
const states = computed(() => [
  { value: 'open', label: t('openThreads', { count: withState('open').length }) },
  { value: 'resolved', label: t('resolvedThreads', { count: withState('resolved').length }) },
])

const listed = computed(() => withState(shown.value))
/** With nothing but comments on the whole page, headings would only repeat that. */
const hasPlaces = computed(() => threads.value.some(({ root }) => root.anchor))

/** Bring a comment into view, as for a link to it. */
const reveal = async (commentId: string): Promise<void> => {
  const thread = threadWith(threads.value, commentId)
  if (!thread) return
  shown.value = thread.root.resolvedAt ? 'resolved' : 'open'
  await nextTick()
  const element = document.getElementById(`comment-${commentId}`)
  element?.scrollIntoView({ block: 'center' })
  element?.focus({ preventScroll: true })
}

const continued = ref(0)
/** Go on with a text that was begun elsewhere. Returns false when another one is in the field. */
const compose = (draft: MentionDraft): boolean => {
  if (hasText(props.comments.drafts.get(PAGE_DRAFT))) return false
  props.comments.drafts.set(PAGE_DRAFT, draft)
  continued.value += 1
  return true
}
defineExpose({ reveal, compose })
</script>

<template>
  <section v-if="policy.visible || loading || error" id="comments" class="mt-10 border-t border-[var(--c-border)] pt-5">
    <div class="flex flex-wrap items-center justify-between gap-3">
      <h2 class="text-sm font-semibold uppercase tracking-wide text-[var(--c-text-muted)]">{{ t('comments') }}</h2>
      <SegmentedControl
        v-if="withState('resolved').length"
        :model-value="shown"
        :options="states"
        :label="t('threadsByState')"
        @update:model-value="shown = $event === 'resolved' ? 'resolved' : 'open'"
      />
    </div>

    <p v-if="error" class="mt-3 text-sm text-red-700 dark:text-red-400" role="alert">{{ error }}</p>
    <Skeleton v-if="loading" class="mt-3" :label="t('loadingComments')" :lines="2" />

    <template v-else>
      <CommentGroups
        :threads="listed"
        :comments="comments"
        :path="path"
        :titles="hasPlaces"
        @show="emit('show', $event)"
        @attach="emit('attach', $event)"
      />
      <p v-if="!listed.length" class="mt-3 text-sm text-[var(--c-text-muted)]">{{ threads.length ? t('noThreadsInState') : t('noCommentsYet') }}</p>
    </template>

    <CommentComposer
      v-if="policy.writable"
      :key="`${continued}:${path}`"
      class="comments-form mt-4"
      :path="path"
      :label="t('commentBody')"
      :submit-label="t('postComment')"
      :drafts="comments.drafts"
      :draft-key="PAGE_DRAFT"
      :autofocus="continued > 0"
      :send="(body) => comments.add(body)"
      @sent="shown = 'open'"
    />
    <RouterLink v-else-if="!auth.isAuthed && policy.visible && policy.mode !== 'read-only'" to="/_login" class="btn-ghost mt-4">{{ t('signInToComment') }}</RouterLink>
    <p v-else-if="policy.mode === 'read-only'" class="mt-4 text-sm text-[var(--c-text-muted)]">{{ t('commentsReadOnly') }}</p>
    <p v-else-if="policy.mode === 'group'" class="mt-4 text-sm text-[var(--c-text-muted)]">{{ t('commentsGroupOnly', { group: policy.groupKey || '' }) }}</p>
  </section>
</template>
