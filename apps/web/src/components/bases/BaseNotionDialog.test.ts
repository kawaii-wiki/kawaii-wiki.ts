/** Sending a Base to Notion: nothing is sent before the preview is confirmed. */
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import BaseNotionDialog from './BaseNotionDialog.vue'

const notionSend = vi.hoisted(() => ({ status: vi.fn(), preview: vi.fn(), send: vi.fn(), stop: vi.fn() }))
vi.mock('@/lib/api', async (original) => ({ ...await original<typeof import('@/lib/api')>(), Api: { notionSend } }))
enableAutoUnmount(afterEach)
const { ApiClientError } = await import('@/lib/api')

const preview = {
  parent: { title: 'Home' }, existing: null, rows: 2, confirm: 'seen',
  columns: [{ name: 'Name', kind: 'title' }], remarks: [{ code: 'computed-values', column: 'Twice' }],
}
const dialog = (): HTMLElement => document.querySelector<HTMLElement>('[role=dialog]')!
const button = (label: string): HTMLButtonElement =>
  [...dialog().querySelectorAll('button')].find((item) => item.textContent?.trim() === label)!
const open = async () => {
  const wrapper = mount(BaseNotionDialog, { attachTo: document.body, props: { open: true, base: { id: 'b', name: 'Plan' } } })
  await flushPromises()
  return wrapper
}
const check = async (): Promise<void> => {
  for (const [id, value] of [['base-notion-token', 'secret'], ['base-notion-page', 'page']] as const) {
    const input = dialog().querySelector<HTMLInputElement>(`#${id}`)!
    input.value = value
    input.dispatchEvent(new Event('input'))
  }
  dialog().querySelector('form')!.dispatchEvent(new Event('submit'))
  await flushPromises()
}

beforeEach(() => {
  vi.clearAllMocks()
  notionSend.status.mockResolvedValue({ state: 'none' })
  notionSend.preview.mockResolvedValue(preview)
  notionSend.send.mockResolvedValue({ state: 'running', phase: 'rows', done: 1, total: 2 })
})

describe('BaseNotionDialog', () => {
  test('shows what will not carry over, and sends only when that is confirmed', async () => {
    await open()
    await check()
    expect(dialog().textContent).toContain('“Twice”: the values go, not the formula or rollup.')
    expect(notionSend.send).not.toHaveBeenCalled()
    button('Send 2 rows to Notion').click()
    await flushPromises()
    expect(notionSend.send).toHaveBeenCalledWith('b', { token: 'secret', parent: 'page', confirm: 'seen' })
    expect(dialog().textContent).toContain('Adding rows: 1 of 2')
    notionSend.stop.mockResolvedValue({
      state: 'failed', phase: 'rows', done: 1, total: 2, failure: { code: 'stopped', message: 'x' },
      parent: { address: 'page', title: 'Home' }, url: 'https://www.notion.so/abc',
    })
    button('Stop sending').click()
    await flushPromises()
    expect(dialog().textContent).toContain('Sending was stopped.')
    expect(dialog().textContent).toContain('This run added at least 1 of 2 rows.')
  })

  test('keeps the preview when somebody changes the Base meanwhile', async () => {
    const wrapper = await open()
    await check()
    await wrapper.setProps({ base: { id: 'b', name: 'Plan' } })
    await flushPromises()
    expect(button('Send 2 rows to Notion')).toBeDefined()
    expect(notionSend.status).toHaveBeenCalledTimes(1)
  })

  test('says what to do about a token that Notion refuses', async () => {
    notionSend.preview.mockRejectedValue(new ApiClientError('x', 'validation', 422, 'x', 'notion-unauthorized'))
    await open()
    await check()
    expect(dialog().querySelector('[role=alert]')?.textContent).toBe('Notion did not accept the token.')
  })

  test('shows the report of a run that ended while the dialog was closed', async () => {
    notionSend.status.mockResolvedValue({
      state: 'done',
      report: {
        url: 'https://www.notion.so/abc', rows: 2, added: 2, alreadyThere: 0, matching: 1, differing: [{ title: 'Second', columns: ['Due'], url: 'https://www.notion.so/def' }],
        differingCount: 1, missing: [], missingCount: 0, extra: 0, textNotSent: [], textNotSentCount: 0, unlinked: 0, columnsNotSent: [],
      },
    })
    await open()
    expect(dialog().textContent).toContain('1 of 2 rows read back from Notion as they are here.')
    expect(dialog().textContent).toContain('Second: Due')
    expect([...dialog().querySelectorAll('a')].map((link) => link.getAttribute('href'))).toEqual(['https://www.notion.so/def', 'https://www.notion.so/abc'])
  })
})
