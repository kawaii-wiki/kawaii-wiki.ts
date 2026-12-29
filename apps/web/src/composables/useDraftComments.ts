import { computed, onScopeDispose, shallowRef, watch, type Ref } from 'vue'
import { followAnchors, listBlocks, locateAnchor, type CommentAnchor, type ContentBlock, type MarkdownRenderer } from '@kawaii-wiki/core'
import type { CommentAnchorView } from '@/lib/api'
import { isPlaced, type Thread } from '@/lib/commentThreads'
import type { CommentMark, EditorCommentMarks } from '@/lib/editorComments'
import type { PageComments } from './usePageComments'

const TYPING_PAUSE_MS = 400

interface Followed {
  /** What the server said when this began. When it says something else, that is newer. */
  readonly from: string
  readonly anchor: CommentAnchor
}

/** The threads of a page at their places in a text that is being edited. */
export const useDraftComments = (
  /** The Markdown, or null until it is loaded. */
  content: Readonly<Ref<string | null>>,
  renderer: Readonly<Ref<MarkdownRenderer>>,
  comments: PageComments,
) => {
  const blocks = shallowRef<readonly ContentBlock[]>([])
  const followed = shallowRef<ReadonlyMap<string, Followed>>(new Map())
  let timer: ReturnType<typeof setTimeout> | null = null

  const read = (): void => {
    if (content.value === null) return
    const before = blocks.value
    const after = listBlocks(renderer.value.renderMarkdown(content.value).html)
    const known = [...followed.value]
    const moved = before.length ? followAnchors(known.map(([, { anchor }]) => anchor), before, after) : known.map(([, { anchor }]) => anchor)
    const anchors = new Map(known.map(([id, { from }], index) => [id, { from, anchor: moved[index]! }]))
    const next = new Map<string, Followed>()
    for (const { id, anchor } of comments.comments.value) {
      if (!anchor) continue
      const from = JSON.stringify(anchor)
      const current = anchors.get(id)
      next.set(id, current?.from === from ? current : { from, anchor })
    }
    blocks.value = after
    followed.value = next
  }
  const schedule = (): void => {
    if (timer) clearTimeout(timer)
    timer = setTimeout(read, TYPING_PAUSE_MS)
  }
  watch(content, schedule)
  watch([comments.comments, renderer], read, { immediate: true })
  onScopeDispose(() => { if (timer) clearTimeout(timer) })

  const threads = computed((): Thread[] => comments.threads.value.map((thread) => {
    const current = followed.value.get(thread.root.id)
    if (!current || !blocks.value.length) return thread
    const { anchor, state } = locateAnchor(current.anchor, blocks.value)
    const view: CommentAnchorView = { ...anchor, state }
    return { ...thread, root: { ...thread.root, anchor: view } }
  }))

  const markOf = ({ root }: Thread): CommentMark | null => {
    const block = root.anchor && blocks.value.find(({ id }) => id === root.anchor!.blockId)
    return block && root.anchor
      ? { threadId: root.id, block, exact: root.anchor.exact, prefix: root.anchor.prefix, suffix: root.anchor.suffix }
      : null
  }
  const marks = computed((): EditorCommentMarks => ({
    blocks: blocks.value,
    marks: threads.value.filter((thread) => isPlaced(thread) && !thread.root.resolvedAt).flatMap((thread) => markOf(thread) ?? []),
  }))

  return { threads, marks, markOf }
}
