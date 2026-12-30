import { createPinia, setActivePinia } from 'pinia'
import { flushPromises, mount } from '@vue/test-utils'
import { beforeEach, describe, expect, test, vi } from 'vitest'
import type { PublicUser, SpaceView } from '@/lib/api'
import { spaceView } from '@/test/spaces'
import { useAuth } from '@/stores/auth'
import SpacesView from './SpacesView.vue'

const api = vi.hoisted(() => ({
  spaces: vi.fn(),
  listPages: vi.fn(),
  publicSettings: vi.fn(),
  orderSpaces: vi.fn(),
  openPersonalSpace: vi.fn(),
  restoreSpace: vi.fn(),
}))
const push = vi.hoisted(() => vi.fn())
vi.mock('@/lib/api', () => ({ Api: api }))
vi.mock('vue-router', () => ({ useRouter: () => ({ push }) }))

const open = async (role: PublicUser['role'], list: SpaceView[], deleted: SpaceView[] = []) => {
  api.spaces.mockImplementation(async (state?: string) => state === 'deleted' ? deleted : list)
  const pinia = createPinia()
  setActivePinia(pinia)
  useAuth().user = { id: 'u1', role } as PublicUser
  const wrapper = mount(SpacesView, {
    global: { plugins: [pinia], stubs: { teleport: true, RouterLink: { props: ['to'], template: '<a :href="to"><slot /></a>' } } },
  })
  await flushPromises()
  return wrapper
}
const button = (wrapper: Awaited<ReturnType<typeof open>>, name: string) =>
  wrapper.findAll('button').find((item) => item.text() === name || item.attributes('aria-label') === name)

describe('SpacesView', () => {
  beforeEach(() => {
    vi.resetAllMocks()
    api.listPages.mockResolvedValue([])
    api.publicSettings.mockResolvedValue({ personalSpaces: true })
  })

  test('says of each space who can open it, what the reader may do, and keeps plain folders apart', async () => {
    const wrapper = await open('viewer', [
      spaceView('team', { name: 'Team', access: 'members', role: 'editor', pages: 2 }),
      spaceView('old', { name: 'Old', state: 'archived', pages: 1 }),
      spaceView('misc', { createdAt: null, pages: 4 }),
    ])

    const rows = wrapper.findAll('div > ul > li').map((row) => row.text())
    expect(rows[0]).toContain('Members only · Your role: Can edit · 2 pages')
    expect(rows[1]).toContain('Archived · Open to the site · Your role: Viewer · 1 page')
    expect(wrapper.get('details').text()).toContain('misc')
    expect(button(wrapper, 'Create space')).toBeUndefined()
    expect(button(wrapper, 'Move Team up')).toBeUndefined()
  })

  test('offers a personal space only where it is allowed and missing', async () => {
    api.openPersonalSpace.mockResolvedValue({ space: spaceView('~0123456789abcdef', { type: 'personal' }), created: true })
    const wrapper = await open('editor', [])
    await button(wrapper, 'Create personal space')!.trigger('click')
    await flushPromises()
    expect(push).toHaveBeenCalledWith('/_spaces/~0123456789abcdef')

    const owner = await open('editor', [spaceView('~0123456789abcdef', { type: 'personal', access: 'members', role: 'full' })])
    expect(button(owner, 'Create personal space')).toBeUndefined()
    api.publicSettings.mockResolvedValue({ personalSpaces: false })
    expect(button(await open('editor', []), 'Create personal space')).toBeUndefined()
  })

  test('lets administrators change the order and bring deleted spaces back', async () => {
    const wrapper = await open('admin', [spaceView('a', { name: 'A' }), spaceView('b', { name: 'B' })], [spaceView('gone', { name: 'Gone', state: 'deleted' })])
    expect(button(wrapper, 'Move A up')!.attributes('disabled')).toBeDefined()
    await button(wrapper, 'Move B up')!.trigger('click')
    await flushPromises()
    expect(api.orderSpaces).toHaveBeenCalledWith(['b', 'a'])

    await button(wrapper, 'Restore Gone')!.trigger('click')
    expect(api.restoreSpace).toHaveBeenCalledWith('gone')
  })
})
