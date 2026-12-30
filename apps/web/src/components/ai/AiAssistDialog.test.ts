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
  spaces: [],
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
    expect(wrapper.text()).toContain('Text is sent to a server on this network.')
    expect(aiAssist).not.toHaveBeenCalled()
    await wrapper.get('form').trigger('submit')
    await flushPromises()

    expect(aiAssist.mock.calls[0]![0]).toEqual({ action: 'rewrite', path: 'docs/a', text: 'Some text' })
    expect(wrapper.find('img').exists()).toBe(false)
    // A rewrite is first shown by what it changes.
    expect(wrapper.get('pre').text()).toContain('better')
    await wrapper.findAll('button').find((button) => button.text() === 'Suggestion')!.trigger('click')
    expect(wrapper.get<HTMLTextAreaElement>('textarea[readonly]').element.value).toBe('<img src=x> better')
    expect(wrapper.text()).toContain('https[:]//evil[.]example')
    expect(wrapper.emitted('apply')).toBeUndefined()

    // Cut off, so replacing is possible but not what is offered first.
    expect(wrapper.get('section[aria-live] .btn-primary').text()).toBe('Add to end of page')
    await wrapper.findAll('button').find((button) => button.text() === 'Replace page text')!.trigger('click')
    expect(wrapper.emitted('apply')).toEqual([['<img src=x> better', 'replace']])
  })

  test('offers no replacing for a continuation, and keeps a suggestion that was closed away', async () => {
    aiAssist.mockResolvedValue({ text: 'And more.', removed: [], truncated: false })
    const wrapper = open()
    await wrapper.get('#ai-action').setValue('continue')
    await wrapper.get('form').trigger('submit')
    await flushPromises()
    expect(wrapper.findAll('section[aria-live] button').map((button) => button.text()))
      .toEqual(['Add to end of page', 'Copy suggestion', 'Discard suggestion'])

    await wrapper.setProps({ open: false })
    await wrapper.setProps({ open: true, target: { whole: true, from: 0, text: 'Some text' } })
    expect(wrapper.get<HTMLTextAreaElement>('textarea[readonly]').element.value).toBe('And more.')
    await wrapper.setProps({ open: false })
    await wrapper.setProps({ open: true, target: { whole: true, from: 0, text: 'Other text' } })
    expect(wrapper.find('textarea[readonly]').exists()).toBe(false)
  })

  test('says why nothing can be done where the space does not allow it', () => {
    const wrapper = mount(AiAssistDialog, {
      props: { open: true, status: { ...status, allowedHere: false }, path: 'docs/a', target: { whole: true, from: 0, text: 'x' } },
      global: { stubs: { teleport: true, transition: true, RouterLink: true } },
    })
    expect(wrapper.text()).toContain('does not let its text go to the AI')
    expect(wrapper.find('form').exists()).toBe(false)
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
