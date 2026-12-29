<script setup lang="ts">
import { computed, nextTick, ref } from 'vue'
import CommentComposer from '@/components/CommentComposer.vue'
import CommentItem from '@/components/CommentItem.vue'
import type { PageComments } from '@/composables/usePageComments'
import { isPlaced, type Thread } from '@/lib/commentThreads'
import { friendlyError } from '@/lib/friendlyErrors'
import { useI18n } from '@/lib/i18n'

const props = withDefaults(defineProps<{
  thread: Thread
  comments: PageComments
  path: string
  /** Next to the text itself, only a quote that differs from it says something. */
  beside?: boolean
}>(), { beside: false })
const emit = defineEmits<{ show: [thread: Thread]; attach: [thread: Thread] }>()

const { t, formatDateTime } = useI18n()
const replying = ref(false)
const busy = ref(false)
const error = ref<string | null>(null)

const anchor = computed(() => props.thread.root.anchor)
const placed = computed(() => isPlaced(props.thread))
const showsQuote = computed(() => Boolean(anchor.value?.quote) && (!props.beside || anchor.value?.state !== 'attached' || Boolean(anchor.value.exact)))
const manageable = computed(() => props.comments.canManage(props.thread))

const replyButton = ref<HTMLButtonElement | null>(null)
const endReply = async (): Promise<void> => {
  replying.value = false
  await nextTick()
  replyButton.value?.focus()
}

const setResolved = async (resolved: boolean): Promise<void> => {
  busy.value = true
  error.value = null
  try {
    await props.comments.setResolved(props.thread, resolved)
  } catch (reason) {
    error.value = friendlyError(reason)
  } finally {
    busy.value = false
  }
}
</script>

<template>
  <div class="comment-thread grid gap-2">
    <template v-if="anchor">
      <blockquote v-if="showsQuote" class="comment-quote line-clamp-3 border-l-2 border-[var(--c-accent-text)] pl-3 text-sm text-[var(--c-text-muted)] [overflow-wrap:anywhere]">{{ anchor.quote }}</blockquote>
      <p v-if="anchor.state === 'detached'" class="text-sm">{{ t('commentDetached') }}</p>
      <p v-else-if="anchor.state === 'changed'" class="text-xs text-[var(--c-text-muted)]">{{ t('commentTextChanged') }}</p>
      <div v-if="(!beside && placed) || (anchor.state === 'detached' && manageable)">
        <button v-if="placed" class="quiet-link text-sm" type="button" @click="emit('show', thread)">{{ t('showInText') }}</button>
        <button v-else class="btn-ghost border border-[var(--c-border)]" type="button" @click="emit('attach', thread)">{{ t('attachAgain') }}</button>
      </div>
    </template>

    <CommentItem :comment="thread.root" :comments="comments" :path="path" />
    <ol v-if="thread.replies.length" class="grid gap-3 border-l border-[var(--c-border)] pl-3" :aria-label="t('replies')">
      <li v-for="reply in thread.replies" :id="beside ? undefined : `comment-${reply.id}`" :key="reply.id" tabindex="-1">
        <CommentItem :comment="reply" :comments="comments" :path="path" />
      </li>
    </ol>

    <p v-if="thread.root.resolvedAt" class="text-xs text-[var(--c-text-muted)]">{{ t('resolved', { date: formatDateTime(thread.root.resolvedAt) }) }}</p>
    <p v-if="error" class="text-sm text-red-700 dark:text-red-400" role="alert">{{ error }}</p>
    <CommentComposer
      v-if="replying"
      :path="path"
      :label="t('reply')"
      :submit-label="t('reply')"
      :drafts="comments.drafts"
      :draft-key="`reply:${thread.root.id}`"
      :send="(body) => comments.add(body, { threadId: thread.root.id })"
      cancellable
      autofocus
      @sent="endReply"
      @cancel="endReply"
    />
    <div v-else class="flex flex-wrap gap-1">
      <button v-if="comments.policy.value.writable" ref="replyButton" class="btn-ghost px-2 py-1" type="button" @click="replying = true">{{ t('reply') }}</button>
      <button v-if="manageable" class="btn-ghost px-2 py-1" type="button" :disabled="busy" @click="setResolved(!thread.root.resolvedAt)">
        {{ thread.root.resolvedAt ? t('reopen') : t('resolve') }}
      </button>
    </div>
  </div>
</template>
