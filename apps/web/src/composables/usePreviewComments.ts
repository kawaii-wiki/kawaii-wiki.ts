import { computed, watch, type Ref } from 'vue'
import { annotateBlocks } from '@kawaii-wiki/core'
import { NO_MARKS, type EditorCommentMarks } from '@/lib/editorComments'
import { placeRanges } from './useBlockThreads'
import { useQuoteHighlight } from './useQuoteHighlight'

/** Marks what has comments in the preview of an editor. Returns the HTML to show there. */
export const usePreviewComments = (
  preview: Readonly<Ref<HTMLElement | null>>,
  html: Readonly<Ref<string>>,
  comments: () => EditorCommentMarks | undefined,
) => {
  const marks = computed(() => (comments() ?? NO_MARKS).marks)
  const shown = computed(() => (marks.value.length ? annotateBlocks(html.value).html : html.value))
  const paint = useQuoteHighlight('comment-quote')
  watch([preview, shown, marks], () => {
    if (!preview.value) return
    paint(placeRanges(preview.value, marks.value.map(({ block, exact, prefix, suffix }) =>
      ({ blockId: block.id, exact: exact || block.text, prefix, suffix }))))
  }, { flush: 'post' })
  return shown
}
