import { createPinia, setActivePinia } from 'pinia'
import { flushPromises, mount } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import type { RestrictionView } from '@/lib/api'
import { useAuth } from '@/stores/auth'
import PageAccessDialog from './PageAccessDialog.vue'

const api = vi.hoisted(() => ({
  pageAccess: vi.fn(),
  pageAccessCandidates: vi.fn(),
  previewPageAccess: vi.fn(),
  restrictPage: vi.fn(),
  unrestrictPage: vi.fn(),
  explainPageAccess: vi.fn(),
  syncedBlocks: { impact: vi.fn() },
}))

vi.mock('@/lib/api', () => ({ Api: api }))

const nothing = { lockout: { read: false, edit: false, manage: false }, loseReading: 0, loseEditing: 0, gainReading: 0, gainEditing: 0, endsLinks: 0, publicBefore: false, publicAfter: false }
const shownOn = (pages: number) => ({ pages, named: [{ path: 'docs/a', title: 'Night desk' }] })
const open: RestrictionView = { path: 'docs/plan', restriction: null, inherited: [], canManage: true }

const show = async () => {
  const pinia = createPinia()
  setActivePinia(pinia)
  useAuth().user = { id: 'me', name: 'Me', email: 'me@example.test', role: 'editor' } as ReturnType<typeof useAuth>['user']
  const wrapper = mount(PageAccessDialog, {
    props: { open: true, path: 'docs/plan' },
    global: { plugins: [pinia], stubs: { teleport: true, RouterLink: true } },
  })
  await settle()
  return wrapper
}
const settle = async (): Promise<void> => {
  await vi.advanceTimersByTimeAsync(300)
  await flushPromises()
}
type Dialog = Awaited<ReturnType<typeof show>>
const button = (wrapper: Dialog, text: string) => wrapper.findAll('button').find((item) => item.text() === text)!
const submit = (wrapper: Dialog) => wrapper.get('button[type="submit"]')

describe('PageAccessDialog', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.resetAllMocks()
    api.pageAccess.mockResolvedValue(open)
    api.pageAccessCandidates.mockResolvedValue([{ subjectType: 'group', subjectId: 'team', name: 'Team' }])
    api.previewPageAccess.mockResolvedValue({ ...nothing, loseReading: 2 })
    api.restrictPage.mockResolvedValue({ ...open, restriction: { scope: 'page', members: [{ subjectType: 'user', subjectId: 'me', role: 'full', name: 'Me', active: true }] } })
  })
  afterEach(() => vi.useRealTimers())

  test('says what a restriction changes before it is saved, and keeps its maker in', async () => {
    const wrapper = await show()
    await button(wrapper, 'Restrict this page').trigger('click')
    await settle()

    expect(api.previewPageAccess).toHaveBeenCalledWith('docs/plan', { scope: 'page', members: [{ subjectType: 'user', subjectId: 'me', role: 'full' }] })
    expect(wrapper.text()).toContain('2 people can no longer read it.')
    await wrapper.get('form').trigger('submit')
    await flushPromises()

    expect(api.restrictPage).toHaveBeenCalledWith('docs/plan', { scope: 'page', members: [{ subjectType: 'user', subjectId: 'me', role: 'full' }] }, false)
    expect(wrapper.emitted('changed')).toHaveLength(1)
  })

  test('says on how many other pages the blocks of the page would be gone', async () => {
    api.syncedBlocks.impact.mockResolvedValue(shownOn(3))
    const wrapper = await show()
    await button(wrapper, 'Restrict this page').trigger('click')
    await settle()

    expect(api.syncedBlocks.impact).toHaveBeenCalledWith(['docs/plan'], { subtree: false })
    expect(wrapper.text()).toContain('3 other pages')
    expect(wrapper.text()).toContain('Shown on: Night desk and 2 more')
  })

  test('says that lifting a restriction lets visitors read it, and its blocks in other pages', async () => {
    api.pageAccess.mockResolvedValue({ ...open, restriction: { scope: 'page', members: [{ subjectType: 'user', subjectId: 'me', role: 'full', name: 'Me', active: true }] } })
    api.previewPageAccess.mockResolvedValue({ ...nothing, publicAfter: true })
    api.syncedBlocks.impact.mockResolvedValue(shownOn(1))
    const wrapper = await show()
    await button(wrapper, 'Remove restriction').trigger('click')
    await settle()

    expect(api.previewPageAccess).toHaveBeenLastCalledWith('docs/plan', null)
    expect(wrapper.text()).toContain('People who are not signed in can read it.')
    expect(wrapper.text()).toContain('Whoever can newly open this will see them there too.')
    expect(wrapper.text()).not.toContain('Nobody gains or loses access.')
  })

  test('saves a change that takes something from its maker only when they say so', async () => {
    api.previewPageAccess.mockResolvedValue({ ...nothing, lockout: { read: false, edit: true, manage: true } })
    const wrapper = await show()
    await button(wrapper, 'Restrict this page').trigger('click')
    await settle()

    expect(wrapper.text()).toContain('You will no longer be able to edit this page.')
    expect(submit(wrapper).attributes('disabled')).toBeDefined()
    await wrapper.get('input[type="checkbox"]').setValue(true)
    await wrapper.get('form').trigger('submit')
    await flushPromises()

    expect(api.restrictPage).toHaveBeenCalledWith('docs/plan', expect.anything(), true)
    expect(wrapper.emitted('close')).toHaveLength(1)
  })

  test('shows who may not change a restriction no list and no form', async () => {
    api.pageAccess.mockResolvedValue({ path: 'docs/plan', restriction: { scope: 'subtree', members: null }, inherited: [{ path: 'docs', title: null, members: null }], canManage: false })
    const wrapper = await show()

    expect(wrapper.text()).toContain('Only people who may change a restriction see who is listed in it.')
    expect(wrapper.find('select').exists()).toBe(false)
    expect(api.pageAccessCandidates).not.toHaveBeenCalled()
  })
})
