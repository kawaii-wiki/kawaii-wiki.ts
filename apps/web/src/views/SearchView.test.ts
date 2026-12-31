import { mount, flushPromises } from '@vue/test-utils'
import { createRouter, createMemoryHistory, type Router } from 'vue-router'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import SearchView from './SearchView.vue'
import type { SearchHit } from '@/lib/api'

const api = vi.hoisted(() => ({
  search: vi.fn(),
  labels: vi.fn(),
  spaces: vi.fn(),
}))

vi.mock('@/lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/api')>()
  return { ...actual, Api: { ...actual.Api, ...api } }
})

const hit = (path: string, title = path): SearchHit => ({
  path,
  title,
  icon: '',
  coverUrl: '',
  coverPosition: 'center',
  snippet: '<mark>banana</mark>',
  rank: 0,
  kind: 'page',
  updatedAt: 1,
})

const makeRouter = async (): Promise<Router> => {
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: '/_search', component: SearchView },
      { path: '/:path(.*)*', component: { template: '<div />' } },
    ],
  })
  await router.push('/_search')
  await router.isReady()
  return router
}

const settle = async (): Promise<void> => {
  await flushPromises()
  await Promise.resolve()
}

describe('SearchView', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    api.search.mockReset()
    api.labels.mockResolvedValue([{ label: 'ops', count: 2 }])
    api.spaces.mockResolvedValue([{ key: 'docs', pages: 2, updatedAt: 1 }])
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  test('debounces queries, syncs filters to the route, and loads more results', async () => {
    api.search
      .mockResolvedValueOnce({ query: 'banana', hits: [hit('docs/a', 'A')], total: 2, limit: 20, offset: 0, hasMore: true })
      .mockResolvedValueOnce({ query: 'banana', hits: [hit('docs/b', 'B')], total: 2, limit: 20, offset: 1, hasMore: false })
    const router = await makeRouter()
    const wrapper = mount(SearchView, { global: { plugins: [router] } })
    await settle()

    await wrapper.find('button:nth-of-type(3)').trigger('click')
    await wrapper.find('input[placeholder="Path prefix"]').setValue('docs')
    await wrapper.find('input[placeholder="Search the wiki..."]').setValue('banana')
    await vi.advanceTimersByTimeAsync(200)
    await settle()

    expect(api.search).toHaveBeenCalledWith('banana', expect.objectContaining({
      filters: expect.objectContaining({ pathPrefix: 'docs' }),
      limit: 20,
      offset: 0,
    }))
    expect(router.currentRoute.value.query).toMatchObject({ q: 'banana', pathPrefix: 'docs' })
    expect(wrapper.text()).toContain('2 results')
    expect(wrapper.text()).toContain('A')

    await wrapper.find('button.btn-ghost.mt-4').trigger('click')
    await settle()

    expect(api.search).toHaveBeenLastCalledWith('banana', expect.objectContaining({ offset: 1 }))
    expect(wrapper.text()).toContain('B')
  })

  test('uses arrow keys and enter to open the active result', async () => {
    api.search.mockResolvedValue({
      query: 'banana',
      hits: [hit('docs/a', 'A'), hit('docs/b', 'B')],
      total: 2,
      limit: 20,
      offset: 0,
      hasMore: false,
    })
    const router = await makeRouter()
    const wrapper = mount(SearchView, { global: { plugins: [router] } })
    await wrapper.find('input[placeholder="Search the wiki..."]').setValue('banana')
    await vi.advanceTimersByTimeAsync(200)
    await settle()

    const input = wrapper.find('input[placeholder="Search the wiki..."]')
    await input.trigger('keydown', { key: 'ArrowDown' })
    await input.trigger('keydown', { key: 'Enter' })
    await settle()

    expect(router.currentRoute.value.path).toBe('/docs/b')
  })

  test('shows which file a match is in and searches only attachments of one type', async () => {
    const files = ['a', 'b'].map((id): SearchHit => ({
      ...hit('docs/legal', 'Legal'), kind: 'asset', anchor: 'attachments',
      attachment: { id, filename: `${id}.pdf`, mime: 'application/pdf', url: `/assets/${id}.pdf` },
    }))
    api.search.mockResolvedValue({ query: 'banana', hits: [hit('docs/legal', 'Legal'), ...files], total: 3, limit: 20, offset: 0, hasMore: false })
    const router = await makeRouter()
    await router.push('/_search?q=banana&type=page&fileType=pdf')
    const wrapper = mount(SearchView, { global: { plugins: [router] } })
    await settle()

    // A file type without attachments makes no sense, so it is dropped.
    expect(api.search).toHaveBeenLastCalledWith('banana', expect.objectContaining({ filters: expect.objectContaining({ type: 'page', fileType: undefined }) }))
    const results = wrapper.findAll('[role="option"]').map((item) => item.text())
    expect(results).toHaveLength(3)
    expect(results[1]).toContain('a.pdf')
    expect(results[1]).toContain('Attachment of “Legal”')
    expect(wrapper.findAll('[role="option"]')[2]!.attributes('href')).toBe('/docs/legal#attachments')
    expect(wrapper.find('select[aria-label="File type"]').exists()).toBe(false)

    const button = (name: string) => wrapper.find('[aria-label="Kind of result"]').findAll('button').find((item) => item.text() === name)!
    expect(button('Pages').attributes('aria-pressed')).toBe('true')
    await button('Attachments').trigger('click')
    await wrapper.find('select[aria-label="File type"]').setValue('docx')
    await settle()
    expect(api.search).toHaveBeenLastCalledWith('banana', expect.objectContaining({ filters: expect.objectContaining({ type: 'attachment', fileType: 'docx' }) }))
    expect(router.currentRoute.value.query).toMatchObject({ q: 'banana', type: 'attachment', fileType: 'docx' })

    await button('All').trigger('click')
    await settle()
    expect(router.currentRoute.value.query).toEqual({ q: 'banana' })
  })

  test.each(['Asia/Tokyo', 'America/New_York', 'Pacific/Kiritimati', 'Pacific/Pago_Pago', 'UTC'])('keeps the chosen days of the date filter over a reload in %s', async (zone) => {
    const before = process.env.TZ
    process.env.TZ = zone
    try {
      api.search.mockResolvedValue({ query: 'banana', hits: [hit('docs/a', 'A')], total: 1, limit: 20, offset: 0, hasMore: false })
      let router = await makeRouter()
      await router.push('/_search?q=banana')
      let wrapper = mount(SearchView, { global: { plugins: [router] } })
      await settle()
      await wrapper.findAll('button').find((button) => button.text() === 'Filters')!.trigger('click')
      await wrapper.get('input[aria-label="Updated after"]').setValue('2026-12-10')
      await wrapper.get('input[aria-label="Updated before"]').setValue('2026-12-20')
      await settle()
      const address = router.currentRoute.value.fullPath

      // Twice: each reload used to move a day further.
      for (let reload = 0; reload < 2; reload += 1) {
        wrapper.unmount()
        router = await makeRouter()
        await router.push(address)
        wrapper = mount(SearchView, { global: { plugins: [router] } })
        await settle()
        expect((wrapper.get('input[aria-label="Updated after"]').element as HTMLInputElement).value).toBe('2026-12-10')
        expect((wrapper.get('input[aria-label="Updated before"]').element as HTMLInputElement).value).toBe('2026-12-20')
        expect(api.search).toHaveBeenLastCalledWith('banana', expect.objectContaining({
          filters: expect.objectContaining({ updatedAfter: new Date('2026-12-10T00:00:00').getTime(), updatedBefore: new Date('2026-12-20T23:59:59.999').getTime() }),
        }))
      }
      wrapper.unmount()
    } finally {
      if (before === undefined) delete process.env.TZ
      else process.env.TZ = before
    }
  })

  test('says that a search failed, and not that there is nothing', async () => {
    api.search.mockRejectedValue(new Error('broken'))
    const router = await makeRouter()
    const wrapper = mount(SearchView, { global: { plugins: [router] } })
    await wrapper.get('input[placeholder="Search the wiki..."]').setValue('banana')
    // Nothing is known before the search has run.
    expect(wrapper.text()).not.toContain('No results')
    await vi.advanceTimersByTimeAsync(200)
    await settle()
    expect(wrapper.get('[role="alert"]').text()).toBeTruthy()
    expect(wrapper.text()).not.toContain('No results')
  })

  test('keeps what was found when loading more fails, and can try again', async () => {
    api.search
      .mockResolvedValueOnce({ query: 'banana', hits: [hit('docs/a', 'A')], total: 2, limit: 20, offset: 0, hasMore: true })
      .mockRejectedValueOnce(new Error('broken'))
      .mockResolvedValueOnce({ query: 'banana', hits: [hit('docs/b', 'B')], total: 2, limit: 20, offset: 1, hasMore: false })
    const router = await makeRouter()
    await router.push('/_search?q=banana')
    const wrapper = mount(SearchView, { global: { plugins: [router] } })
    await settle()
    await wrapper.get('button.btn-ghost.mt-4').trigger('click')
    await settle()
    expect(wrapper.find('[role="alert"]').exists()).toBe(true)
    expect(wrapper.text()).toContain('2 results')
    expect(wrapper.text()).not.toContain('0 results')
    await wrapper.get('button.btn-ghost.mt-4').trigger('click')
    await settle()
    expect(wrapper.findAll('[role="option"]')).toHaveLength(2)
    expect(wrapper.find('[role="alert"]').exists()).toBe(false)
  })

  test('shows the answer to the last search, whenever the others arrive', async () => {
    let failFirst: (reason: Error) => void = () => {}
    api.search
      .mockImplementationOnce(() => new Promise((_resolve, reject) => { failFirst = reject }))
      .mockResolvedValueOnce({ query: 'banana', hits: [hit('docs/a', 'A')], total: 1, limit: 20, offset: 0, hasMore: false })
    const router = await makeRouter()
    const wrapper = mount(SearchView, { global: { plugins: [router] } })
    const input = wrapper.get('input[placeholder="Search the wiki..."]')
    await input.setValue('ban')
    await vi.advanceTimersByTimeAsync(200)
    await input.setValue('banana')
    await vi.advanceTimersByTimeAsync(200)
    await settle()
    failFirst(new Error('late'))
    await settle()
    expect(wrapper.find('[role="alert"]').exists()).toBe(false)
    expect(wrapper.findAll('[role="option"]')).toHaveLength(1)
  })
})
