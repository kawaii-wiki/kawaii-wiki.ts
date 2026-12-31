import { flushPromises, mount } from '@vue/test-utils'
import { beforeEach, describe, expect, test, vi } from 'vitest'
import AdminAiPanel from './AdminAiPanel.vue'

const api = vi.hoisted(() => ({
  adminAi: vi.fn(), adminSetAiEnabled: vi.fn(), adminRebuildAiIndex: vi.fn(), spaces: vi.fn(), updateSpace: vi.fn(),
}))
const confirm = vi.hoisted(() => vi.fn())
vi.mock('@/lib/api', () => ({ Api: api, getToken: () => null }))
vi.mock('@/composables/useDialogs', () => ({ useDialogs: () => ({ confirm }) }))

const view = {
  configured: true,
  enabled: true,
  localOnly: false,
  provider: { kind: 'openai', model: 'm', baseUrl: 'https://ai.example/v1', locality: 'cloud', host: 'ai.example', reachable: true },
  embedding: null,
  retentionDays: 30,
  limits: {
    userDailyRequests: 1, dailyRequests: 10, dailyIndexRequests: 1, requestsPerMinute: 1,
    concurrency: 1, maxInputChars: 1, maxOutputTokens: 1, timeoutSeconds: 1,
  },
  index: null,
  requestsToday: 3,
  usage: [],
}
const space = { key: 'hr', name: 'Personnel', type: 'team', aiPolicy: 'off', pages: 4 }

const open = async () => {
  const wrapper = mount(AdminAiPanel)
  await flushPromises()
  return wrapper
}

beforeEach(() => {
  vi.resetAllMocks()
  api.adminAi.mockResolvedValue(view)
  api.spaces.mockResolvedValue([space])
})

describe('AdminAiPanel', () => {
  test('says where text goes, and asks before a space starts to send its pages', async () => {
    const wrapper = await open()
    expect(wrapper.text()).toContain('https://ai.example/v1')
    expect(wrapper.text()).toContain('3 of 10 requests')

    confirm.mockResolvedValue(false)
    const select = wrapper.get('select')
    await select.setValue('any')
    await flushPromises()
    expect(confirm.mock.lastCall![0].message).toContain('4 pages in “Personnel” can then be sent to ai.example')
    expect(api.updateSpace).not.toHaveBeenCalled()
    expect((select.element as HTMLSelectElement).value).toBe('off')

    confirm.mockResolvedValue(true)
    api.updateSpace.mockResolvedValue({})
    await select.setValue('any')
    await flushPromises()
    expect(api.updateSpace).toHaveBeenCalledWith('hr', { aiPolicy: 'any' })
  })

  test('asks nothing where the choice sends nothing', async () => {
    api.updateSpace.mockResolvedValue({})
    const wrapper = await open()
    // The only provider is outside this network, so this choice reaches no provider.
    await wrapper.get('select').setValue('local')
    await flushPromises()
    expect(confirm).not.toHaveBeenCalled()
    expect(api.updateSpace).toHaveBeenCalledWith('hr', { aiPolicy: 'local' })
  })

  test('asks before a space is opened to outside services, also while none is set up', async () => {
    api.adminAi.mockResolvedValue({
      ...view, provider: { ...view.provider, locality: 'local', host: null, baseUrl: 'http://127.0.0.1:11434' },
    })
    api.spaces.mockResolvedValue([{ ...space, aiPolicy: 'local' }])
    confirm.mockResolvedValue(false)
    const wrapper = await open()
    await wrapper.get('select').setValue('any')
    await flushPromises()
    expect(confirm.mock.lastCall![0].message).toContain('the pages of “Personnel” are sent there too')
    expect(api.updateSpace).not.toHaveBeenCalled()
  })

  test('asks before AI is turned off', async () => {
    confirm.mockResolvedValue(false)
    const wrapper = await open()
    await wrapper.findAll('button').find((button) => button.text() === 'Turn AI off')!.trigger('click')
    await flushPromises()
    expect(confirm).toHaveBeenCalled()
    expect(api.adminSetAiEnabled).not.toHaveBeenCalled()
  })
})
