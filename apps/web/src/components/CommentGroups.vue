<script setup lang="ts">
/** Threads by where they belong: on the text, on text that is gone, on the page as a whole. */
import { computed } from 'vue'
import CommentThread from '@/components/CommentThread.vue'
import type { PageComments } from '@/composables/usePageComments'
import { groupThreads, type Thread } from '@/lib/commentThreads'
import { useI18n, type MessageKey } from '@/lib/i18n'

const props = defineProps<{ threads: readonly Thread[]; comments: PageComments; path: string; titles: boolean }>()
const emit = defineEmits<{ show: [thread: Thread]; attach: [thread: Thread] }>()

const { t } = useI18n()
const GROUPS = [
  { key: 'placed', title: 'commentsOnText' },
  { key: 'detached', title: 'commentsDetached' },
  { key: 'page', title: 'commentsOnPage' },
] as const satisfies ReadonlyArray<{ key: string; title: MessageKey }>
const groups = computed(() => {
  const byPlace = groupThreads(props.threads)
  return GROUPS.map(({ key, title }) => ({ key, title, threads: byPlace[key] })).filter((group) => group.threads.length > 0)
})
</script>

<template>
  <div v-for="group in groups" :key="group.key" class="mt-4">
    <h3 v-if="titles" class="text-sm font-semibold">{{ t(group.title) }}</h3>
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
</template>
