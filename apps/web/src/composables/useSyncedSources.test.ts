import { flushPromises, mount } from '@vue/test-utils'
import { afterEach, describe, expect, test, vi } from 'vitest'
import { defineComponent, h, ref } from 'vue'
import { Api } from '@/lib/api'
import { useSyncedSources } from './useSyncedSources'

afterEach(() => {
  document.body.innerHTML = ''
  vi.restoreAllMocks()
})

/** A page that offers one block, which pages numbered like these show. */
const show = async (numbers: readonly number[], limited?: 'unpublished' | 'restricted') => {
  const root = document.createElement('div')
  root.innerHTML = '<div class="kw-synced-source" data-kw-synced-id="abcd1234"><p>Text</p></div>'
  document.body.append(root)
  vi.spyOn(Api.syncedBlocks, 'ofPage').mockResolvedValue({
    page: 'p1',
    path: 'docs/source',
    limited,
    blocks: [{ id: 'abcd1234', markdown: 'Text', shownOn: numbers.map((number) => ({ path: `docs/page-${number}`, title: `Page ${number}` })) }],
  })
  // The text of a page arrives after the view is there.
  const content = ref<HTMLElement | null>(null)
  mount(defineComponent({
    setup() {
      useSyncedSources(content, () => ({ id: 'p1', path: 'docs/source' }), () => root.innerHTML)
      return () => h('div')
    },
  }))
  content.value = root
  await flushPromises()
  const listed = (): string[] => [...root.querySelectorAll<HTMLElement>('li')].filter((item) => !item.hidden).map((item) => item.textContent!)
  return { root, listed }
}

describe('where the blocks of a page are shown', () => {
  test('is listed in the order a person would give it, with the place of each page', async () => {
    const { root, listed } = await show([10, 2, 1])
    expect(root.querySelector('summary')!.textContent).toBe('Shown on 3 pages')
    expect(root.querySelector('details p')!.textContent).toBe('Only pages that you can open are counted.')
    expect(listed()).toEqual(['Page 1 /docs/page-1', 'Page 2 /docs/page-2', 'Page 10 /docs/page-10'])
    expect(root.querySelector('input')).toBeNull()
  })

  test('can be narrowed by typing when it is long', async () => {
    const { root, listed } = await show(Array.from({ length: 12 }, (_, index) => index + 1))
    const filter = root.querySelector('input')!
    filter.value = 'page-1'
    filter.dispatchEvent(new Event('input'))
    expect(listed()).toEqual(['Page 1 /docs/page-1', 'Page 10 /docs/page-10', 'Page 11 /docs/page-11', 'Page 12 /docs/page-12'])
    const none = root.querySelector<HTMLElement>('[role="status"]')!
    expect(none.hidden).toBe(true)

    filter.value = 'nowhere'
    filter.dispatchEvent(new Event('input'))
    expect([listed(), none.hidden, none.textContent]).toEqual([[], false, 'No page matches.'])
  })

  test.each([
    ['unpublished' as const, 'only people who can edit it see the block'],
    ['restricted' as const, 'only people who can open it see the block'],
  ])('says that not every reader of the other pages sees the block of a %s page', async (limited, said) => {
    const { root } = await show([1], limited)
    expect(root.querySelector('.kw-synced-limited')!.textContent).toContain(said)
  })
})
