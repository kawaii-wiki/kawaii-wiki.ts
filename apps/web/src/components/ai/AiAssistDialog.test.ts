import { flushPromises, mount } from '@vue/test-utils'
import { beforeEach, describe, expect, test, vi } from 'vitest'
import type { AiStatus } from '@/lib/api'
import AiAssistDialog from './AiAssistDialog.vue'

const aiAssist = vi.hoisted(() => vi.fn())
vi.mock('@/lib/api', () => ({ Api: { aiAssist } }))

const status: AiStatus = {
  available: true,
  reason: null,
  provider: { kind: 'ollama', model: 'llama', locality: 'local', host: null },
  embedding: null,
  retentionDays: 0,
  maxInputChars: 20,
  allowedHere: true,
}

const open = (text = 'Some text') => mount(AiAssistDialog, {
  props: { open: true, status, path: 'docs/a', target: { whole: true, from: 0, text } },
  global: { stubs: { teleport: true, transition: true } },
})

beforeEach(() => vi.resetAllMocks())

describe('AiAssistDialog', () => {
  test('sends nothing until asked, then shows the suggestion as text to take or leave', async () => {
    aiAssist.mockResolvedValue({ text: '<img src=x> better', removed: ['https[:]//evil[.]example'], truncated: true })
    const wrapper = open()
    expect(wrapper.text()).toContain('llama, a server on this network')
    expect(aiAssist).not.toHaveBeenCalled()
    await wrapper.get('form').trigger('submit')
    await flushPromises()

    expect(aiAssist.mock.calls[0]![0]).toEqual({ action: 'rewrite', path: 'docs/a', text: 'Some text' })
    expect(wrapper.find('img').exists()).toBe(false)
    expect(wrapper.get<HTMLTextAreaElement>('textarea[readonly]').element.value).toBe('<img src=x> better')
    expect(wrapper.text()).toContain('https[:]//evil[.]example')
    expect(wrapper.emitted('apply')).toBeUndefined()

    await wrapper.findAll('button').find((button) => button.text() === 'Replace page text')!.trigger('click')
    expect(wrapper.emitted('apply')).toEqual([['<img src=x> better', 'replace']])
  })

  test('can be stopped, and then shows nothing of what arrives', async () => {
    let arrive: (value: unknown) => void = () => {}
    aiAssist.mockImplementation(() => new Promise((resolve) => { arrive = resolve }))
    const wrapper = open()
    await wrapper.get('form').trigger('submit')
    await wrapper.findAll('button').find((button) => button.text() === 'Stop')!.trigger('click')
    expect((aiAssist.mock.calls[0]![1] as AbortSignal).aborted).toBe(true)
    arrive({ text: 'late', removed: [], truncated: false })
    await flushPromises()
    expect(wrapper.find('textarea[readonly]').exists()).toBe(false)
  })

  test('asks for a part when the text is too long', async () => {
    const wrapper = open('x'.repeat(21))
    expect(wrapper.text()).toContain('longer than 20 characters')
    expect(wrapper.get('button[type="submit"]').attributes('disabled')).toBeDefined()
  })
})
