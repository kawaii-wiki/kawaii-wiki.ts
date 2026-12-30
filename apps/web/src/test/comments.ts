import { computed, ref } from 'vue'
import { anchorAt, listBlocks, type ContentBlock, type MarkdownRenderer } from '@kawaii-wiki/core'
import type { CommentAnchorView, CommentPlace, PageComment } from '@/lib/api'
import { threadsOf } from '@/lib/commentThreads'
import { defaultMarkdownFeatureSettings, rendererForMarkdownFeatures } from '@/lib/markdownEnhance'
import type { PageComments } from '@/composables/usePageComments'

export const comment = (patch: Partial<PageComment> = {}): PageComment => ({
  id: 'c1',
  path: 'docs/deploy',
  body: 'Is this still true?',
  authorId: 'u1',
  authorName: 'Ada',
  mentions: [],
  resolvedAt: null,
  createdAt: 1,
  updatedAt: 1,
  threadId: null,
  anchor: null,
  mentionedUsers: [],
  deleted: false,
  importedAt: null,
  ...patch,
})

export const sourceRenderer: MarkdownRenderer = rendererForMarkdownFeatures(defaultMarkdownFeatureSettings, true)

export const blocksOf = (markdown: string): ContentBlock[] => listBlocks(sourceRenderer.renderMarkdown(markdown).html)

/** An anchor on these words of the page, or on all of the block that has them. */
export const anchorOn = (markdown: string, words: string, whole = false): CommentAnchorView => {
  const block = blocksOf(markdown).find(({ text }) => text.includes(words))
  if (!block) throw new Error(`No block has "${words}"`)
  const start = block.text.indexOf(words)
  return { ...anchorAt({ block, range: whole ? null : { start, end: start + words.length } }), state: 'attached' }
}

export const pageComments = (initial: PageComment[], patch: Partial<PageComments> = {}): PageComments => {
  const comments = ref(initial)
  let begunAt: CommentPlace | null = null
  return {
    comments,
    policy: ref({ mode: 'authenticated', visible: true, writable: true, groupKey: null, manageable: true, archived: false }),
    loading: ref(false),
    loadedPath: ref('docs/deploy'),
    error: ref(null),
    drafts: new Map(),
    begunAt: () => begunAt,
    beginAt: (place) => { begunAt = place },
    moveDrafts: () => undefined,
    load: async () => undefined,
    threads: computed(() => threadsOf(comments.value)),
    canChange: () => true,
    canManage: () => true,
    add: async () => comment(),
    edit: async () => comment(),
    setResolved: async () => comment(),
    attach: async () => comment(),
    remove: async () => undefined,
    ...patch,
  } as PageComments
}
