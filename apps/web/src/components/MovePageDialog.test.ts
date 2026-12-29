import { createPinia } from 'pinia'
import { flushPromises, mount } from '@vue/test-utils'
import { beforeEach, describe, expect, test, vi } from 'vitest'
import MovePageDialog from './MovePageDialog.vue'

const api = vi.hoisted(() => ({
  backlinks: vi.fn(),
  movePage: vi.fn(),
  listPages: vi.fn(),
}))

vi.mock('@/lib/api', () => ({ Api: api }))

const open = async (path: string) => {
  const wrapper = mount(MovePageDialog, {
    props: { path },
    global: { plugins: [createPinia()], stubs: { teleport: true } },
  })
  await flushPromises()
  return wrapper
}

describe('MovePageDialog', () => {
  beforeEach(() => {
    vi.resetAllMocks()
    api.backlinks.mockResolvedValue([])
    api.listPages.mockResolvedValue([])
  })

  test('moves the page into the chosen folder and reports the new path', async () => {
    api.movePage.mockResolvedValue({ path: 'help/setup' })
    const wrapper = await open('docs/setup')
    expect(wrapper.get('button[type="submit"]').attributes('disabled')).toBeDefined()

    await wrapper.get('input').setValue('help')
    await wrapper.get('form').trigger('submit')
    await flushPromises()

    expect(api.movePage).toHaveBeenCalledWith('docs/setup', 'help/setup')
    expect(wrapper.emitted('moved')).toEqual([[{ from: 'docs/setup', to: 'help/setup' }]])
    expect(wrapper.emitted('close')).toHaveLength(1)
  })

  test('says that the path is taken instead of blaming a newer edit', async () => {
    api.movePage.mockRejectedValue(Object.assign(new Error('This changed before your save finished.'), { kind: 'conflict' }))
    const wrapper = await open('docs/setup')
    await wrapper.get('input').setValue('help')
    await wrapper.get('form').trigger('submit')
    await flushPromises()

    expect(wrapper.get('[role="alert"]').text()).toContain('A page already uses /help/setup')
    expect(wrapper.emitted('close')).toBeUndefined()
  })

  test('refuses to move a page below itself without calling the server', async () => {
    const wrapper = await open('docs')
    await wrapper.get('input').setValue('docs/archive')
    await wrapper.get('form').trigger('submit')

    expect(wrapper.find('[role="alert"]').exists()).toBe(true)
    expect(api.movePage).not.toHaveBeenCalled()
  })
})
