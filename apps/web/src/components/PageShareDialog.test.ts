import { flushPromises, mount } from '@vue/test-utils'
import { beforeEach, describe, expect, test, vi } from 'vitest'
import type { CurrentPageShare } from '@/lib/api'
import PageShareDialog from './PageShareDialog.vue'

const api = vi.hoisted(() => ({
  createPageShare: vi.fn(),
  updatePageShare: vi.fn(),
  rotatePageShare: vi.fn(),
  revokePageShare: vi.fn(),
}))

vi.mock('@/lib/api', () => ({ Api: api }))

const share = {
  token: 'the-token-of-a-link', path: 'docs/plan', createdBy: 'me', expiresAt: null, revokedAt: null, createdAt: 1,
  includeSubpages: true, allowIndexing: false, subpages: { open: 2, closed: 1 },
}
const show = ({ borrows = { page: false, subpages: false }, ...current }: Omit<CurrentPageShare, 'borrows'> & Partial<Pick<CurrentPageShare, 'borrows'>>) => mount(PageShareDialog, {
  props: { open: true, path: 'docs/plan', current: { ...current, borrows } },
  global: { stubs: { teleport: true, RouterLink: true } },
})
type Dialog = ReturnType<typeof show>
const button = (wrapper: Dialog, text: string) => wrapper.findAll('button').find((item) => item.text() === text)!

describe('PageShareDialog', () => {
  beforeEach(() => {
    vi.resetAllMocks()
    api.createPageShare.mockResolvedValue(share)
    api.updatePageShare.mockResolvedValue(share)
  })

  test('makes a link as chosen', async () => {
    const wrapper = show({ share: null, openedBy: [], blockedBy: null })
    const [subpages] = wrapper.findAll('input[type="checkbox"]')
    await subpages!.setValue(true)
    await wrapper.get('form').trigger('submit')
    await flushPromises()

    expect(api.createPageShare).toHaveBeenCalledWith('docs/plan', { includeSubpages: true, allowIndexing: false })
    expect(wrapper.emitted('changed')).toHaveLength(1)
  })

  test('counts the pages below, saves what changed, and asks before it ends a link', async () => {
    const wrapper = show({ share, openedBy: [], blockedBy: null })
    expect(wrapper.text()).toContain('2 pages below are open through this link.')
    expect(wrapper.text()).toContain('1 page below is left out')
    expect(wrapper.get('button[type="submit"]').attributes('disabled')).toBeDefined()

    await wrapper.get('input[type="date"]').setValue('2999-01-01')
    await wrapper.get('form').trigger('submit')
    await flushPromises()
    expect(api.updatePageShare).toHaveBeenCalledWith(share.token, {
      includeSubpages: true, allowIndexing: false, expiresAt: new Date('2999-01-01T23:59:59').getTime(),
    })

    await button(wrapper, 'Stop sharing').trigger('click')
    expect(api.revokePageShare).not.toHaveBeenCalled()
    await button(wrapper, 'Stop sharing').trigger('click')
    await flushPromises()
    expect(api.revokePageShare).toHaveBeenCalledWith(share.token)
  })

  test('says before a link is made that blocks of other pages are not shown through it', async () => {
    const wrapper = show({ share: null, openedBy: [], blockedBy: null, borrows: { page: true, subpages: false } })
    const NOTE = 'Synced blocks of other pages are not shown to people who open this link.'
    expect(wrapper.text()).toContain(NOTE)
    // With the pages below, the link opens the sources of what this page shows.
    await wrapper.findAll('input[type="checkbox"]')[0]!.setValue(true)
    expect(wrapper.text()).not.toContain(NOTE)
  })

  test('says why a page cannot have a link', () => {
    const wrapper = show({ share: null, openedBy: [], blockedBy: 'restricted' })
    expect(wrapper.text()).toContain('A restricted page cannot have a public link.')
    expect(wrapper.find('input[type="checkbox"]').exists()).toBe(false)
    expect(wrapper.find('button[type="submit"]').exists()).toBe(false)
  })
})
