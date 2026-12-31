import { createPinia, setActivePinia } from 'pinia'
import { flushPromises, mount } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import type { PageSummary, SpaceView } from '@/lib/api'
import { movePreview, spaceView } from '@/test/spaces'
import { usePages } from '@/stores/pages'
import { useSpaces } from '@/stores/spaces'
import MovePageDialog from './MovePageDialog.vue'

const api = vi.hoisted(() => ({
  previewMove: vi.fn(),
  previewCopy: vi.fn(),
  movePage: vi.fn(),
  movePageTree: vi.fn(),
  copyPage: vi.fn(),
  copyPageTree: vi.fn(),
  listPages: vi.fn(),
  syncedBlocks: { impact: vi.fn() },
}))

vi.mock('@/lib/api', () => ({ Api: api }))

const open = async (path: string, options: { mode?: 'move' | 'copy'; folder?: string; pages?: string[]; spaces?: SpaceView[] } = {}) => {
  const pinia = createPinia()
  setActivePinia(pinia)
  usePages().list = (options.pages ?? []).map((item) => ({ path: item })) as PageSummary[]
  useSpaces().list = options.spaces ?? []
  const wrapper = mount(MovePageDialog, {
    props: { path, mode: options.mode, folder: options.folder },
    global: { plugins: [pinia], stubs: { teleport: true } },
  })
  await settle()
  return wrapper
}
const settle = async (): Promise<void> => {
  await vi.advanceTimersByTimeAsync(300)
  await flushPromises()
}
type Dialog = Awaited<ReturnType<typeof open>>
const isBlocked = (wrapper: Dialog): boolean => wrapper.get('button[type="submit"]').attributes('disabled') !== undefined
const target = (wrapper: Dialog) => wrapper.get('input.font-mono')

describe('MovePageDialog', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.resetAllMocks()
    api.listPages.mockResolvedValue([])
    api.syncedBlocks.impact.mockResolvedValue({ pages: 0, named: [] })
    api.previewMove.mockImplementation(async (from: string, to: string) => movePreview(from, to))
    api.previewCopy.mockImplementation(async (from: string, to: string) =>
      ({ from, to, pages: [{ from, to, title: from }], subpages: 0, conflicts: [], refused: [], restrictionProblem: null, publicAfter: false }))
  })
  afterEach(() => vi.useRealTimers())

  test('moves the page into the chosen folder and reports the new path', async () => {
    api.movePage.mockResolvedValue({ path: 'help/setup' })
    const wrapper = await open('docs/setup')
    expect(isBlocked(wrapper)).toBe(true)
    expect(api.previewMove).not.toHaveBeenCalled()

    await target(wrapper).setValue('help')
    expect(isBlocked(wrapper)).toBe(true)
    await settle()
    expect(isBlocked(wrapper)).toBe(false)
    await wrapper.get('form').trigger('submit')
    await flushPromises()

    expect(api.movePage).toHaveBeenCalledWith('docs/setup', 'help/setup')
    expect(wrapper.emitted('moved')).toEqual([[{ from: 'docs/setup', to: 'help/setup' }]])
    expect(wrapper.emitted('close')).toHaveLength(1)
  })

  test('shows what the move does to readers, links and public links before anything happens', async () => {
    api.previewMove.mockImplementation(async (from: string, to: string) => movePreview(from, to, {
      access: { gainReading: 0, loseReading: 3, gainEditing: 0, loseEditing: 1, publicBefore: true, publicAfter: false },
      links: { rewritten: [], redirected: [{ path: 'docs/a', title: 'Page A' }], broken: [], toPersonal: [], redirects: true },
      shares: [{ path: from, title: 'Setup' }],
      historyHidden: true,
    }))
    const wrapper = await open('docs/setup', {
      spaces: [spaceView('docs', { name: 'Handbook', role: 'editor' }), spaceView('team', { name: 'Team', access: 'members', role: 'editor' })],
    })
    await wrapper.get('select').setValue('team')
    await settle()

    expect((target(wrapper).element as HTMLInputElement).value).toBe('team')
    const text = wrapper.get('section[aria-live]').text()
    expect(text).toContain('The space changes from Handbook to Team.')
    expect(text).toContain('3 people can no longer read it.')
    expect(text).toContain('1 person can no longer edit it.')
    expect(text).toContain('People who are not signed in can no longer read it.')
    expect(text).toContain('The public link of 1 page stops working.')
    expect(text).toContain('The links in 1 other page keep the old address.')
    expect(text).toContain('Page A')
    expect(text).toContain('Versions from before the move stay visible only to people who can open Handbook.')
    expect(api.movePage).not.toHaveBeenCalled()
  })

  test('says which other pages lose blocks to some of their readers', async () => {
    api.previewMove.mockImplementation(async (from: string, to: string) => movePreview(from, to, {
      access: { gainReading: 0, loseReading: 0, gainEditing: 0, loseEditing: 0, publicBefore: true, publicAfter: false },
    }))
    api.syncedBlocks.impact.mockResolvedValue({ pages: 2, named: [{ path: 'docs/a', title: 'Night desk' }, { path: 'docs/b', title: 'Front desk' }] })
    const wrapper = await open('docs/setup', { folder: 'help' })

    expect(api.syncedBlocks.impact).toHaveBeenCalledWith(['docs/setup'], { subtree: false })
    const text = wrapper.get('section[aria-live]').text()
    expect(text).toContain('2 other pages')
    expect(text).toContain('Shown on: Night desk, Front desk')
  })

  test('takes the pages below along unless told otherwise, also those that the list leaves out', async () => {
    api.previewMove.mockImplementation(async (from: string, to: string) => movePreview(from, to, { subpages: 1 }))
    const wrapper = await open('docs/setup', { pages: ['docs/setup', 'docs/setup-old'], folder: 'help' })
    expect(wrapper.text()).toContain('Also move the 1 page below')
    expect(api.previewMove).toHaveBeenCalledWith('docs/setup', 'help/setup', true)
    await wrapper.get('form').trigger('submit')
    await flushPromises()
    expect(api.movePageTree).toHaveBeenCalledWith('docs/setup', 'help/setup')

    const alone = await open('docs/setup', { pages: ['docs/setup/linux'], folder: 'help' })
    await alone.get('input[type="checkbox"]').setValue(false)
    await settle()
    await alone.get('form').trigger('submit')
    expect(api.movePage).toHaveBeenCalledWith('docs/setup', 'help/setup')
  })

  test('says what stands in the way and does not let the move start', async () => {
    api.previewMove.mockImplementation(async (from: string, to: string) => movePreview(from, to, {
      conflicts: [{ path: 'help/setup', inTrash: false }, { path: 'help/setup/old', inTrash: true }],
      refused: [{ path: 'docs/setup/locked', title: 'Locked' }],
    }))
    const wrapper = await open('docs/setup', { folder: 'help' })

    const text = wrapper.get('section[aria-live]').text()
    expect(text).toContain('A page already uses /help/setup')
    expect(text).toContain('A page in the trash uses /help/setup/old')
    expect(text).toContain('You cannot move "Locked"')
    expect(isBlocked(wrapper)).toBe(true)
    await wrapper.get('form').trigger('submit')
    expect(api.movePage).not.toHaveBeenCalled()
  })

  test('does not let restrictions take in a space or pages that are already there', async () => {
    api.previewMove.mockImplementation(async (from: string, to: string) => movePreview(from, to, { restrictionProblem: 'space' }))
    api.previewCopy.mockImplementation(async (from: string, to: string) =>
      ({ from, to, pages: [{ from, to, title: from }], subpages: 0, conflicts: [], refused: [], restrictionProblem: 'pages', publicAfter: false }))
    for (const [mode, message] of [['move', 'would close that whole space'], ['copy', 'would also restrict pages that are already there']] as const) {
      const wrapper = await open('docs/setup', { mode, folder: 'help' })
      expect(wrapper.get('section[aria-live]').text()).toContain(message)
      expect(isBlocked(wrapper)).toBe(true)
    }
  })

  test('says that the path is taken instead of blaming a newer edit', async () => {
    api.movePage.mockRejectedValue(Object.assign(new Error('This changed before your save finished.'), { kind: 'conflict' }))
    const wrapper = await open('docs/setup', { folder: 'help' })
    await wrapper.get('form').trigger('submit')
    await flushPromises()

    expect(wrapper.get('[role="alert"]').text()).toContain('A page already uses /help/setup')
    expect(wrapper.emitted('close')).toBeUndefined()
  })

  test('refuses to move a page below itself without calling the server', async () => {
    const wrapper = await open('docs')
    await target(wrapper).setValue('docs/archive')
    await settle()

    expect(wrapper.find('[role="alert"]').exists()).toBe(true)
    expect(api.previewMove).not.toHaveBeenCalled()
    expect(isBlocked(wrapper)).toBe(true)
  })

  test('copies to a path of its own, also into another space', async () => {
    const wrapper = await open('docs/setup', { mode: 'copy', spaces: [spaceView('docs', { role: 'editor' }), spaceView('team', { role: 'editor' })] })
    expect((target(wrapper).element as HTMLInputElement).value).toBe('docs/setup-copy')
    await wrapper.get('select').setValue('team')
    await settle()
    await wrapper.get('form').trigger('submit')
    await flushPromises()

    expect(api.copyPage).toHaveBeenCalledWith('docs/setup', 'team/setup-copy')
    expect(wrapper.emitted('copied')).toEqual([[{ from: 'docs/setup', to: 'team/setup-copy' }]])
  })
})
