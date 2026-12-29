import { mount } from '@vue/test-utils'
import { defineComponent, h, nextTick, ref, shallowRef } from 'vue'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import type { EditorCommentMarks } from '@/lib/editorComments'
import { anchorOn, blocksOf, sourceRenderer } from '@/test/comments'
import { usePreviewComments } from './usePreviewComments'

const PAGE = 'The rollback takes **about ten** minutes.\n\n- Ask the operator\n'

describe('the preview of an editor', () => {
  const highlights = new Map<string, Range[]>()
  beforeEach(() => {
    highlights.clear()
    vi.stubGlobal('Highlight', class { constructor(...ranges: Range[]) { return ranges } })
    vi.stubGlobal('CSS', { highlights })
  })
  afterEach(() => vi.unstubAllGlobals())

  test('marks the words and the blocks that have comments, and forgets them with the comments', async () => {
    const blocks = blocksOf(PAGE)
    const markOn = (words: string, whole: boolean) => {
      const { blockId, exact, prefix, suffix } = anchorOn(PAGE, words, whole)
      return { threadId: words, block: blocks.find(({ id }) => id === blockId)!, exact, prefix, suffix }
    }
    const comments = shallowRef<EditorCommentMarks>()
    const wrapper = mount(defineComponent({
      setup: () => {
        const element = ref<HTMLElement | null>(null)
        const html = usePreviewComments(element, ref(sourceRenderer.renderMarkdown(PAGE).html), () => comments.value)
        return () => h('div', { ref: element, innerHTML: html.value })
      },
    }), { attachTo: document.body })
    expect(wrapper.find('[data-block-id]').exists()).toBe(false)

    comments.value = { blocks, marks: [markOn('ten minutes', false), markOn('operator', true)] }
    await nextTick()
    expect(highlights.get('comment-quote')?.map(String)).toEqual(['ten minutes', 'Ask the operator'])
    comments.value = { blocks, marks: [] }
    await nextTick()
    expect(highlights.has('comment-quote')).toBe(false)
  })
})
