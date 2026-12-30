import { createPinia } from 'pinia'
import { flushPromises, mount } from '@vue/test-utils'
import { createMemoryHistory, createRouter } from 'vue-router'
import { beforeEach, describe, expect, test, vi } from 'vitest'
import type { AiStatus } from '@/lib/api'
import AskView from './AskView.vue'

const api = vi.hoisted(() => ({
  aiStatus: vi.fn(),
  aiConversations: vi.fn(),
  aiConversation: vi.fn(),
  aiAsk: vi.fn(),
  spaces: vi.fn(),
}))

vi.mock('@/lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/api')>()
  return { ...actual, Api: { ...actual.Api, ...api } }
})

const status: AiStatus = {
  available: true,
  reason: null,
  provider: { kind: 'openai', model: 'chat-model', locality: 'cloud', host: 'ai.example' },
  embedding: null,
  retentionDays: 30,
  maxInputChars: 1000,
  allowedHere: null,
}

const open = async () => {
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [{ path: '/_ask', component: AskView }, { path: '/:path(.*)*', component: { template: '<div />' } }],
  })
  await router.push('/_ask')
  await router.isReady()
  const wrapper = mount(AskView, { global: { plugins: [createPinia(), router] } })
  await flushPromises()
  return wrapper
}

beforeEach(() => {
  vi.resetAllMocks()
  api.aiStatus.mockResolvedValue(status)
  api.aiConversations.mockResolvedValue([])
  api.spaces.mockResolvedValue([])
})

describe('AskView', () => {
  test('says where text goes before anything is asked', async () => {
    const wrapper = await open()
    expect(wrapper.text()).toContain('chat-model, ai.example, outside this network')
    expect(wrapper.text()).toContain('keeps your chats for 30 days')
    expect(api.aiAsk).not.toHaveBeenCalled()
  })

  test('offers nothing where AI is off', async () => {
    api.aiStatus.mockResolvedValue({ ...status, available: false, reason: 'disabled', provider: null })
    const wrapper = await open()
    expect(wrapper.text()).toContain('AI is turned off on this site.')
    expect(wrapper.find('textarea').exists()).toBe(false)
    expect(api.aiConversations).not.toHaveBeenCalled()
  })

  test('shows an answer that loads nothing and links only to what it cites', async () => {
    api.aiAsk.mockResolvedValue({
      conversationId: null,
      answer: '![p](https://evil.example/p) <img src=x> [link](https://evil.example/l) https://evil.example/u [1] [2]',
      citations: [{ n: 1, pageId: 'p', path: 'docs/a', title: 'A', revisionId: 'r1' }],
      truncated: false,
    })
    const wrapper = await open()
    await wrapper.get('#ai-question').setValue('Where?')
    await wrapper.get('form').trigger('submit')
    await flushPromises()

    const answer = wrapper.get('.prose')
    expect(answer.findAll('img')).toHaveLength(0)
    expect(answer.findAll('a').map((link) => link.attributes('href'))).toEqual(['/docs/a'])
    expect(wrapper.findAll('article a').map((link) => link.attributes('href'))).toContain('/_history/docs/a?revision=r1')
  })

  test('shows that an answer is withheld, and nothing of it', async () => {
    api.aiConversations.mockResolvedValue([{ id: 'c1', title: 'Old question', updatedAt: 1 }])
    api.aiConversation.mockResolvedValue({
      id: 'c1',
      title: 'Old question',
      updatedAt: 1,
      messages: [
        { id: 'm1', role: 'user', content: 'Old question', citations: [], withheld: false },
        { id: 'm2', role: 'assistant', content: '', citations: [], withheld: true },
      ],
    })
    const wrapper = await open()
    await wrapper.findAll('aside li button')[0]!.trigger('click')
    await flushPromises()
    expect(wrapper.text()).toContain('a page it was made from can no longer be read')
  })

  test('keeps the question when asking fails', async () => {
    api.aiAsk.mockRejectedValue(new Error('No luck'))
    const wrapper = await open()
    await wrapper.get('#ai-question').setValue('Where?')
    await wrapper.get('form').trigger('submit')
    await flushPromises()
    expect(wrapper.text()).toContain('No luck')
    expect(wrapper.get<HTMLTextAreaElement>('#ai-question').element.value).toBe('Where?')
  })
})
