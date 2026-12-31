import { flushPromises, mount } from '@vue/test-utils'
import { annotateBlocks } from '@kawaii-wiki/core'
import { createPinia } from 'pinia'
import { afterEach, describe, expect, test, vi } from 'vitest'
import { Api } from '@/lib/api'
import { defaultMarkdownFeatureSettings } from '@/lib/markdownEnhance'
import { forgetSyncedBlocks } from '@/lib/syncedBlocks'
import { comment, pageComments, sourceRenderer } from '@/test/comments'
import PageBody from './PageBody.vue'

const PAGE = 'Clear the cache.\n\nThen clear the cache of the proxy, and the cache of the browser.\n'

describe('PageBody', () => {
  afterEach(() => {
    document.body.innerHTML = ''
    vi.restoreAllMocks()
    vi.useRealTimers()
  })

  // The spaces of a reader can arrive after the page: an editor of one is then known late.
  test('names the source of a block once the reader turns out to edit the page', async () => {
    vi.useFakeTimers()
    forgetSyncedBlocks()
    const resolve = vi.spyOn(Api.syncedBlocks, 'resolve').mockResolvedValue([{
      page: 'p1', block: 'abcd1234', state: 'shown', html: '<p>Shared text</p>', markdown: 'Shared text', revision: 'r1',
      source: { path: 'docs/source', title: 'Source', canEdit: false },
    }])
    vi.spyOn(Api.syncedBlocks, 'ofPage').mockResolvedValue({ page: 'p2', path: 'docs/deploy', blocks: [] })
    const html = '<div class="kw-synced" data-kw-synced-page="p1" data-kw-synced-block="abcd1234"></div>'
    const wrapper = mount(PageBody, {
      attachTo: document.body,
      props: {
        path: 'docs/deploy', html, blocks: [], features: defaultMarkdownFeatureSettings, comments: pageComments([], {}),
        narrow: false, textClass: '', attaching: null, commenting: false, beside: false,
      },
      global: { plugins: [createPinia()] },
    })
    await vi.advanceTimersByTimeAsync(600)
    expect(wrapper.text()).toContain('Shared text')
    expect(wrapper.find('.kw-synced-header').exists()).toBe(false)

    await wrapper.setProps({ sourcePage: { id: 'p2', path: 'docs/deploy' } })
    await vi.advanceTimersByTimeAsync(600)
    expect(wrapper.get('.kw-synced-header').text()).toBe('Synced from Source')
    expect(resolve).toHaveBeenCalledTimes(2)
  })

  test('goes on with a comment that was begun in the editor, at its words', async () => {
    // Only blocks with a height get a button.
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 100, 20))
    const add = vi.fn().mockResolvedValue(comment())
    const { html, blocks } = annotateBlocks(sourceRenderer.renderMarkdown(PAGE).html)
    const wrapper = mount(PageBody, {
      attachTo: document.body,
      props: {
        path: 'docs/deploy', html, blocks, features: defaultMarkdownFeatureSettings, comments: pageComments([], { add }),
        narrow: false, textClass: '', attaching: null, commenting: false, beside: false,
      },
      global: { plugins: [createPinia()] },
    })
    await flushPromises()
    const draft = { text: 'Which one?', people: new Map() }
    expect(await wrapper.vm.compose({ blockId: 'p-unknown', exact: 'words that nobody saved' }, draft)).toBe(false)
    expect(document.querySelector('textarea')).toBeNull()

    // In the editor, the block had another id.
    const place = { exact: 'the cache', prefix: 'Then clear the cache of the proxy, and ', suffix: ' of the browser.' }
    expect(await wrapper.vm.compose({ blockId: 'p-unknown', ...place }, draft)).toBe(true)
    await flushPromises()
    const panel = document.querySelector('[role="dialog"]')!
    expect(panel.querySelector('blockquote')!.textContent).toBe('the cache')
    expect(panel.querySelector('textarea')!.value).toBe('Which one?')
    panel.querySelector('form')!.dispatchEvent(new Event('submit', { cancelable: true }))
    await flushPromises()
    expect(add).toHaveBeenCalledWith('Which one?', { anchor: { blockId: blocks[1]!.id, ...place } })
  })
})
