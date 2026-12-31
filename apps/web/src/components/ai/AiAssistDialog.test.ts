import { flushPromises, mount } from '@vue/test-utils'
import { createPinia } from 'pinia'
import { beforeEach, describe, expect, test, vi } from 'vitest'
import type { AiStatus } from '@/lib/api'
import AiAssistDialog from './AiAssistDialog.vue'

const aiAssist = vi.hoisted(() => vi.fn())
vi.mock('@/lib/api', () => ({ Api: { aiAssist }, getToken: () => null }))

const status: AiStatus = {
  available: true,
  reason: null,
  provider: { kind: 'ollama', model: 'llama', locality: 'local', host: null },
  embedding: null,
  retentionDays: 0,
  maxInputChars: 20,
  allowedHere: true,
  spaces: [],
  excludedSpaces: [],
}

const open = (text = 'Some text', extra: Record<string, unknown> = {}) => mount(AiAssistDialog, {
  props: { open: true, status, path: 'docs/a', target: { whole: true, from: 0, text }, content: text, ...extra },
  global: { plugins: [createPinia()], stubs: { teleport: true, transition: true, RouterLink: true } },
})

type Dialog = ReturnType<typeof open>
const button = (wrapper: Dialog, label: string) => wrapper.findAll('button').find((found) => found.text() === label)!
const offered = (wrapper: Dialog) => wrapper.findAll('section[aria-live] button').map((found) => found.text())
const suggestion = (wrapper: Dialog) => wrapper.find<HTMLTextAreaElement>('textarea[aria-label="Suggestion"]')

beforeEach(() => {
  vi.resetAllMocks()
  window.localStorage?.clear()
})

describe('AiAssistDialog', () => {
  test('sends nothing until asked, then shows the suggestion as text to take or leave', async () => {
    aiAssist.mockResolvedValue({ text: '<img src=x> better', removed: ['https[:]//evil[.]example'], truncated: true })
    const wrapper = open()
    expect(wrapper.text()).toContain('The text above and your instruction are sent to a server on this network.')
    expect(aiAssist).not.toHaveBeenCalled()
    await wrapper.get('form').trigger('submit')
    await flushPromises()

    expect(aiAssist.mock.calls[0]![0]).toEqual({ action: 'rewrite', path: 'docs/a', text: 'Some text' })
    expect(wrapper.find('img').exists()).toBe(false)
    // A rewrite is first shown by what it changes.
    expect(wrapper.get('ins').text()).toContain('better')
    expect(wrapper.get('del').text()).toContain('Some text')
    await button(wrapper, 'Suggestion').trigger('click')
    expect(suggestion(wrapper).element.value).toBe('<img src=x> better')
    expect(wrapper.text()).toContain('https[:]//evil[.]example')
    expect(wrapper.emitted('apply')).toBeUndefined()

    // A cut-off page would lose its end, so copying comes first, and nothing appends the page to itself.
    expect(wrapper.get('section[aria-live] .btn-primary').text()).toBe('Copy suggestion')
    expect(offered(wrapper)).not.toContain('Add to end of page')
    await suggestion(wrapper).setValue('Corrected by hand')
    await button(wrapper, 'Replace page text').trigger('click')
    expect(wrapper.emitted('apply')).toEqual([['Corrected by hand', 'replace', { whole: true, from: 0, text: 'Some text' }]])
  })

  test('offers no replacing for a continuation, and keeps a suggestion that was closed away', async () => {
    aiAssist.mockResolvedValue({ text: 'And more.', removed: [], truncated: false })
    const wrapper = open()
    await wrapper.get('#ai-action').setValue('continue')
    await wrapper.get('form').trigger('submit')
    await flushPromises()
    expect(offered(wrapper)).toEqual(['Add to end of page', 'Copy suggestion', 'Change the request', 'Discard suggestion', 'Close'])
    // The form makes room for the suggestion until it is asked for again.
    expect(wrapper.find('form').exists()).toBe(false)

    await wrapper.setProps({ open: false })
    await wrapper.setProps({ open: true, target: { whole: true, from: 0, text: 'Some text' } })
    expect(suggestion(wrapper).element.value).toBe('And more.')
    // Selecting other text is a new request.
    await wrapper.setProps({ open: false })
    await wrapper.setProps({ open: true, target: { whole: false, from: 0, text: 'Some' } })
    expect(suggestion(wrapper).exists()).toBe(false)
  })

  test('keeps a suggestion for a page that was written on since, and replaces nothing with it', async () => {
    aiAssist.mockResolvedValue({ text: 'Better.', removed: [], truncated: false })
    const wrapper = open()
    await wrapper.get('form').trigger('submit')
    await flushPromises()
    await wrapper.setProps({ open: false })
    await wrapper.setProps({ open: true, target: { whole: true, from: 0, text: 'Some more text' } })
    expect(suggestion(wrapper).exists() || wrapper.find('ins').exists()).toBe(true)
    expect(wrapper.text()).toContain('The page has changed since this was written')
    expect(offered(wrapper)).not.toContain('Replace page text')
    expect(wrapper.get('section[aria-live] .btn-primary').text()).toBe('Copy suggestion')

    // Asking again sends the page as it is now.
    await button(wrapper, 'Change the request').trigger('click')
    await wrapper.get('form').trigger('submit')
    await flushPromises()
    expect(aiAssist.mock.calls[1]![0]).toMatchObject({ text: 'Some more text' })
    expect(wrapper.text()).not.toContain('The page has changed since this was written')
  })

  test('offers only copying once the part that was worked on is gone', async () => {
    aiAssist.mockResolvedValue({ text: 'Better.', removed: [], truncated: false })
    const wrapper = open('Some text', { target: { whole: false, from: 0, text: 'Some' } })
    await wrapper.get('form').trigger('submit')
    await flushPromises()
    await wrapper.setProps({ target: { whole: true, from: 0, text: 'Other text' } })
    expect(offered(wrapper).slice(2)).toEqual(['Copy suggestion', 'Change the request', 'Discard suggestion', 'Close'])
  })

  test('keeps the suggestion while another is written, and after that one fails', async () => {
    aiAssist.mockResolvedValueOnce({ text: 'First.', removed: [], truncated: false })
    aiAssist.mockRejectedValueOnce(new Error('No luck'))
    const wrapper = open()
    await wrapper.get('#ai-action').setValue('summarize')
    await wrapper.get('form').trigger('submit')
    await flushPromises()
    await button(wrapper, 'Change the request').trigger('click')
    await wrapper.get('form').trigger('submit')
    await flushPromises()
    expect(wrapper.text()).toContain('No luck')
    expect(suggestion(wrapper).element.value).toBe('First.')
  })

  test('offers copying first when the selection could not be found in the page', async () => {
    aiAssist.mockResolvedValue({ text: 'Better.', removed: [], truncated: false })
    const wrapper = open('Some text', { selectionUnused: true })
    await wrapper.get('form').trigger('submit')
    await flushPromises()
    expect(wrapper.get('section[aria-live] .btn-primary').text()).toBe('Copy suggestion')
  })

  test('says why nothing can be done where the space does not allow it', () => {
    const wrapper = open('x', { status: { ...status, allowedHere: false } })
    expect(wrapper.text()).toContain('does not let its text go to the AI')
    expect(wrapper.text()).toContain('Somebody who manages the space can change this.')
    expect(wrapper.find('form').exists()).toBe(false)
  })

  test('goes on when it is closed, and is stopped by its button', async () => {
    let arrive: (value: unknown) => void = () => {}
    aiAssist.mockImplementation(() => new Promise((resolve) => { arrive = resolve }))
    const wrapper = open()
    await wrapper.get('form').trigger('submit')
    const signal = aiAssist.mock.calls[0]![1] as AbortSignal
    await wrapper.setProps({ open: false })
    expect(signal.aborted).toBe(false)
    await wrapper.setProps({ open: true })
    await button(wrapper, 'Stop').trigger('click')
    expect(signal.aborted).toBe(true)
    arrive({ text: 'late', removed: [], truncated: false })
    await flushPromises()
    expect(wrapper.find('section[aria-live]').exists()).toBe(false)
  })

  test('takes nothing that would load or lead away where it is put', async () => {
    // The server saw only the selected words; the page around them gives "[TODO]" a meaning.
    aiAssist.mockResolvedValue({ text: '[TODO]: https\\://evil.example/?d=S', removed: [], truncated: false })
    const wrapper = open('Later.', { content: 'Finish [TODO] soon.\n\nLater.', target: { whole: false, from: 21, text: 'Later.' } })
    await wrapper.get('form').trigger('submit')
    await flushPromises()
    await button(wrapper, 'Replace selected text').trigger('click')
    expect(wrapper.emitted('apply')).toBeUndefined()
    expect(wrapper.text()).toContain('Nothing was put into the page')
    expect(wrapper.text()).toContain('https://evil.example/?d=S')

    // What the person writes into the suggestion is theirs to add.
    await button(wrapper, 'Suggestion').trigger('click')
    await suggestion(wrapper).setValue('See https://mine.example/x.')
    expect(wrapper.text()).not.toContain('Nothing was put into the page')
    await button(wrapper, 'Replace selected text').trigger('click')
    expect(wrapper.emitted('apply')).toEqual([['See https://mine.example/x.', 'replace', { whole: false, from: 21, text: 'Later.' }]])
  })

  test('asks for a part when the text is too long', async () => {
    const wrapper = open('x'.repeat(21))
    expect(wrapper.text()).toContain('longer than 20 characters')
    expect(wrapper.get('button[type="submit"]').attributes('disabled')).toBeDefined()
  })
})
