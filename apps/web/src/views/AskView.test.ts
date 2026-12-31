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
  spaces: [{ key: 'docs', name: 'Docs' }],
  excludedSpaces: [{ key: 'hr', name: 'Personnel' }],
}

const open = async (at = '/_ask') => {
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [{ path: '/_ask', component: AskView }, { path: '/:path(.*)*', component: { template: '<div />' } }],
  })
  await router.push(at)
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
    expect(wrapper.text()).toContain('Your question and parts of related pages are sent to ai.example, outside this network.')
    expect(wrapper.text()).toContain('Spaces AI does not look in: Personnel')
    expect(wrapper.text()).toContain('deleted 30 days after the last message')
    expect(api.aiAsk).not.toHaveBeenCalled()
  })

  test('asks nothing where AI is off, and still shows the kept chats to read and delete', async () => {
    api.aiStatus.mockResolvedValue({ ...status, available: false, reason: 'disabled', provider: null })
    api.aiConversations.mockResolvedValue([{ id: 'c1', title: 'Old question', updatedAt: 1 }])
    const wrapper = await open()
    expect(wrapper.text()).toContain('AI is turned off on this site.')
    expect(wrapper.find('textarea').exists()).toBe(false)
    expect(wrapper.get('aside').text()).toContain('Old question')
    expect(wrapper.get('aside').text()).toContain('Delete')
  })

  test('finds the question that was on its way when the view was left', async () => {
    let arrive: (value: unknown) => void = () => {}
    api.aiAsk.mockImplementation(() => new Promise((resolve) => { arrive = resolve }))
    const first = await open()
    await first.get('#ai-question').setValue('Where?')
    await first.get('form').trigger('submit')
    const signal = api.aiAsk.mock.calls[0]![1] as AbortSignal
    first.unmount()
    expect(signal.aborted).toBe(false)

    const second = await open()
    expect(second.get('article').text()).toContain('Where?')
    expect(second.get('[role="status"]').text()).toContain('The AI is writing')
    api.aiConversation.mockResolvedValue({
      id: 'c1', title: 'Where?', updatedAt: 1,
      messages: [
        { id: 'm1', role: 'user', content: 'Where?', citations: [], withheld: false },
        { id: 'm2', role: 'assistant', content: 'There.', citations: [], withheld: false },
      ],
    })
    arrive({ conversationId: 'c1', answer: 'There.', citations: [], truncated: false })
    await flushPromises()
    // Read again from the server, not shown from what the browser held.
    expect(api.aiConversation).toHaveBeenCalledWith('c1')
    expect(second.text()).toContain('There.')
  })

  test('shows an answer that loads nothing and links only to what it cites', async () => {
    api.aiAsk.mockResolvedValue({
      conversationId: null,
      answer: '![p](https://evil.example/p) <img src=x> [link](https://evil.example/l) https://evil.example/u [1] [2]',
      citations: [{ n: 1, pageId: 'p', path: 'docs/a', title: 'A', revisionId: 'r1', excerpt: 'The words used', draft: true, changed: true }],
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
    expect(wrapper.text()).toContain('The words used')
    expect(wrapper.text()).toContain('Draft, not published')
    expect(wrapper.text()).toContain('Includes text from drafts that are not published.')
  })

  test('opens the chat that its address names, and names the one that was opened', async () => {
    api.aiConversations.mockResolvedValue([{ id: 'c1', title: 'Old question', updatedAt: 1 }])
    api.aiConversation.mockResolvedValue({
      id: 'c1', title: 'Old question', updatedAt: 1,
      messages: [{ id: 'm1', role: 'user', content: 'Old question', citations: [], withheld: false }],
    })
    const wrapper = await open('/_ask?chat=c1')
    expect(api.aiConversation).toHaveBeenCalledWith('c1')
    expect(wrapper.get('article').text()).toContain('Old question')

    await wrapper.findAll('button').find((button) => button.text() === 'New chat')!.trigger('click')
    await flushPromises()
    expect(wrapper.find('article').exists()).toBe(false)
    expect(wrapper.vm.$route.query).toEqual({})
  })

  test('says that no space allows AI rather than that nothing was found', async () => {
    api.aiStatus.mockResolvedValue({ ...status, spaces: [] })
    const wrapper = await open()
    expect(wrapper.text()).toContain('No space lets its pages go to the AI yet')
    expect(wrapper.find('textarea').exists()).toBe(false)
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
    // The question that failed is not left in the chat as if it had been asked.
    expect(wrapper.find('article').exists()).toBe(false)
  })

  const old = {
    id: 'c1', title: 'Old question', updatedAt: 1,
    messages: [{ id: 'm1', role: 'user', content: 'Old question', citations: [], withheld: false }],
  }
  const press = async (wrapper: Awaited<ReturnType<typeof open>>, text: string) => {
    await wrapper.findAll('button').find((button) => button.text().startsWith(text))!.trigger('click')
    await flushPromises()
  }

  test('does not stop a question when another chat is looked at, and leads back to it', async () => {
    let arrive: (value: unknown) => void = () => {}
    api.aiAsk.mockImplementation(() => new Promise((resolve) => { arrive = resolve }))
    api.aiConversations.mockResolvedValue([{ id: 'c1', title: 'Old question', updatedAt: 1 }])
    api.aiConversation.mockResolvedValue(old)
    const wrapper = await open()
    await wrapper.get('#ai-question').setValue('Where?')
    await wrapper.get('form').trigger('submit')

    await press(wrapper, 'Old question')
    expect((api.aiAsk.mock.calls[0]![1] as AbortSignal).aborted).toBe(false)
    expect(wrapper.get('aside').text()).toContain('Where?')
    expect(wrapper.text()).toContain('Another question is still being answered.')
    expect(wrapper.text()).not.toContain('The AI is writing')

    await press(wrapper, 'Where?')
    expect(wrapper.get('article').text()).toContain('Where?')
    expect(wrapper.text()).toContain('The AI is writing')

    await press(wrapper, 'New chat')
    arrive({ conversationId: 'c2', answer: 'There.', citations: [], truncated: false })
    await flushPromises()
    // The answer belongs to its chat, not to the one on the screen.
    expect(wrapper.find('article').exists()).toBe(false)
    expect(wrapper.get('aside').text()).not.toContain('Being answered')
  })

  test('keeps a question that failed while another chat was on the screen', async () => {
    let fail: (cause: Error) => void = () => {}
    api.aiAsk.mockImplementation(() => new Promise((_, reject) => { fail = reject }))
    api.aiConversations.mockResolvedValue([{ id: 'c1', title: 'Old question', updatedAt: 1 }])
    api.aiConversation.mockResolvedValue(old)
    const wrapper = await open()
    await wrapper.get('#ai-question').setValue('Where?')
    await wrapper.get('form').trigger('submit')
    await press(wrapper, 'Old question')
    fail(new Error('No luck'))
    await flushPromises()
    expect(wrapper.get<HTMLTextAreaElement>('#ai-question').element.value).toBe('')

    await press(wrapper, 'Where?')
    expect(wrapper.get<HTMLTextAreaElement>('#ai-question').element.value).toBe('Where?')
    expect(wrapper.text()).toContain('No luck')
  })

  test('says in a copied answer that it rests on drafts', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined)
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true })
    api.aiAsk.mockResolvedValue({
      conversationId: null,
      answer: 'There [1].',
      citations: [{ n: 1, pageId: 'p', path: 'docs/a', title: 'A', revisionId: 'r1', excerpt: '', draft: true, changed: false }],
      truncated: false,
    })
    const wrapper = await open()
    await wrapper.get('#ai-question').setValue('Where?')
    await wrapper.get('form').trigger('submit')
    await flushPromises()
    await press(wrapper, 'Copy answer')
    const [copied] = writeText.mock.calls[0]! as [string]
    expect(copied.startsWith('Includes text from drafts that are not published.\nThere [1].')).toBe(true)
    expect(copied).toContain('[1] A (Draft, not published) http')
  })
})
