<script setup lang="ts">
import { nextTick, ref } from 'vue'
import CommentComposer from '@/components/CommentComposer.vue'
import { useDialogs } from '@/composables/useDialogs'
import { useMarkdownFeatures } from '@/composables/useMarkdownFeatures'
import type { PageComments } from '@/composables/usePageComments'
import type { PageComment } from '@/lib/api'
import { friendlyError } from '@/lib/friendlyErrors'
import { useI18n } from '@/lib/i18n'
import { vMarkdownEnhance } from '@/lib/markdownEnhance'

const props = defineProps<{ comment: PageComment; comments: PageComments; path: string }>()

const { t, formatDateTime } = useI18n()
const { markdownFeatures, markdownRenderer } = useMarkdownFeatures()
const dialogs = useDialogs()
const editing = ref(false)
const error = ref<string | null>(null)

// The same Markdown as on pages, which allows no HTML.
const html = (body: string): string => markdownRenderer.value.renderMarkdown(body).html

const editButton = ref<HTMLButtonElement | null>(null)
const endEdit = async (): Promise<void> => {
  editing.value = false
  await nextTick()
  editButton.value?.focus()
}

const remove = async (): Promise<void> => {
  if (!await dialogs.confirm({ message: t('deleteCommentConfirm'), danger: true, confirmLabel: t('delete') })) return
  error.value = null
  try {
    await props.comments.remove(props.comment.id)
  } catch (reason) {
    error.value = friendlyError(reason)
  }
}
</script>

<template>
  <div class="min-w-0">
    <p class="flex flex-wrap items-baseline gap-x-2 text-xs text-[var(--c-text-muted)]">
      <span v-if="!comment.deleted" class="font-medium text-[var(--c-text)]">{{ comment.authorName || t('anonymous') }}</span>
      <time :datetime="new Date(comment.createdAt).toISOString()">{{ formatDateTime(comment.createdAt) }}</time>
      <span v-if="comment.importedAt">{{ t('commentImported') }}</span>
    </p>
    <CommentComposer
      v-if="editing"
      class="mt-2"
      :path="path"
      :label="t('editComment')"
      :submit-label="t('save')"
      :initial="comment.body"
      :drafts="comments.drafts"
      :draft-key="`edit:${comment.id}`"
      :send="(body) => comments.edit(comment.id, body)"
      cancellable
      autofocus
      @sent="endEdit"
      @cancel="endEdit"
    />
    <p v-else-if="comment.deleted" class="mt-1 text-sm italic text-[var(--c-text-muted)]">{{ t('commentDeleted') }}</p>
    <div v-else v-markdown-enhance="markdownFeatures" class="comment-body prose dark:prose-invert mt-1 max-w-none text-sm" v-html="html(comment.body)"></div>
    <div v-if="!editing && comments.canChange(comment)" class="mt-1 flex flex-wrap gap-1">
      <button ref="editButton" class="btn-ghost px-2 py-1 text-xs" type="button" @click="editing = true">{{ t('edit') }}</button>
      <button class="btn-danger px-2 py-1 text-xs" type="button" @click="remove">{{ t('delete') }}</button>
    </div>
    <p v-if="error" class="mt-1 text-sm text-red-700 dark:text-red-400" role="alert">{{ error }}</p>
  </div>
</template>
