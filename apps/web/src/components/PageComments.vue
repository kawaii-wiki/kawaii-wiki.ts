<script setup lang="ts">
/** All threads of a page, below its text. */
import { computed, nextTick, ref } from 'vue'
import CommentComposer from '@/components/CommentComposer.vue'
import CommentThread from '@/components/CommentThread.vue'
import SegmentedControl from '@/components/SegmentedControl.vue'
import Skeleton from '@/components/Skeleton.vue'
import type { PageComments } from '@/composables/usePageComments'
import { groupThreads, threadWith, type Thread } from '@/lib/commentThreads'
import { useI18n, type MessageKey } from '@/lib/i18n'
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

const GROUPS = [
  { key: 'placed', title: 'commentsOnText' },
  { key: 'detached', title: 'commentsDetached' },
  { key: 'page', title: 'commentsOnPage' },
] as const satisfies ReadonlyArray<{ key: string; title: MessageKey }>
const groups = computed(() => {
  const byPlace = groupThreads(withState(shown.value))
  return GROUPS.map(({ key, title }) => ({ key, title, threads: byPlace[key] })).filter((group) => group.threads.length > 0)
})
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
defineExpose({ reveal })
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
      <div v-for="group in groups" :key="group.key" class="mt-4">
        <h3 v-if="hasPlaces" class="text-sm font-semibold">{{ t(group.title) }}</h3>
        <ul class="divide-y divide-[var(--c-border)]">
          <li v-for="thread in group.threads" :id="`comment-${thread.root.id}`" :key="thread.root.id" class="py-4" tabindex="-1">
            <CommentThread
              :thread="thread"
              :comments="comments"
              :path="path"
              @show="emit('show', $event)"
              @attach="emit('attach', $event)"
            />
          </li>
        </ul>
      </div>
      <p v-if="!groups.length" class="mt-3 text-sm text-[var(--c-text-muted)]">{{ threads.length ? t('noThreadsInState') : t('noCommentsYet') }}</p>
    </template>

    <CommentComposer
      v-if="policy.writable"
      :key="path"
      class="comments-form mt-4"
      :path="path"
      :label="t('commentBody')"
      :submit-label="t('postComment')"
      :drafts="comments.drafts"
      draft-key="page"
      :send="(body) => comments.add(body)"
      @sent="shown = 'open'"
    />
    <RouterLink v-else-if="!auth.isAuthed && policy.visible && policy.mode !== 'read-only'" to="/_login" class="btn-ghost mt-4">{{ t('signInToComment') }}</RouterLink>
    <p v-else-if="policy.mode === 'read-only'" class="mt-4 text-sm text-[var(--c-text-muted)]">{{ t('commentsReadOnly') }}</p>
    <p v-else-if="policy.mode === 'group'" class="mt-4 text-sm text-[var(--c-text-muted)]">{{ t('commentsGroupOnly', { group: policy.groupKey || '' }) }}</p>
  </section>
</template>
