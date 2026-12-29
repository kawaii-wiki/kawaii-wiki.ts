import { flushPromises, mount } from '@vue/test-utils'
import { beforeEach, describe, expect, test, vi } from 'vitest'
import type { AttachmentTextList, AttachmentTextView } from '@/lib/api'
import AdminAttachmentTextPanel from './AdminAttachmentTextPanel.vue'

const api = vi.hoisted(() => ({ adminAttachmentTexts: vi.fn(), adminRetryAttachmentTexts: vi.fn() }))

vi.mock('@/lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/api')>()
  return { ...actual, Api: { ...actual.Api, ...api } }
})

const attachment = (assetId: string, more: Partial<AttachmentTextView>): AttachmentTextView => ({
  assetId, filename: `${assetId}.pdf`, mime: 'application/pdf', size: 2048, state: 'done', reason: null,
  hash: 'abcdef0123456789'.repeat(4), characters: 10, truncated: false, attempts: 1, updatedAt: 1, ...more,
})
const list = (attachments: AttachmentTextView[], more: Partial<AttachmentTextList> = {}): AttachmentTextList => ({
  enabled: true, counts: { done: 2, failed: 1, encrypted: 1 }, attachments, total: attachments.length, limit: 50, offset: 0, ...more,
})

const mountPanel = async () => {
  const wrapper = mount(AdminAttachmentTextPanel)
  await flushPromises()
  return wrapper
}

describe('AdminAttachmentTextPanel', () => {
  beforeEach(() => {
    api.adminAttachmentTexts.mockReset()
    api.adminRetryAttachmentTexts.mockReset().mockResolvedValue({ queued: 1 })
  })

  test('explains every state in words', async () => {
    api.adminAttachmentTexts.mockResolvedValue(list([
      attachment('good', {}),
      attachment('long', { truncated: true }),
      attachment('scan', { state: 'no-text' }),
      attachment('locked', { state: 'encrypted' }),
      attachment('slow', { state: 'failed', reason: 'timeout', attempts: 3, hash: null }),
      attachment('bomb', { state: 'too-large', reason: 'expansion-ratio' }),
    ]))
    const wrapper = await mountPanel()
    const rows = wrapper.findAll('tbody tr').map((row) => row.text())
    expect(rows[0]).toContain('good.pdf')
    expect(rows[0]).toContain('2 KB · abcdef012345')
    expect(rows[0]).toContain('Searchable')
    expect(rows[1]).toContain('Only the beginning is searchable.')
    expect(rows[2]).toContain('No textProbably a scan.')
    expect(rows[3]).toContain('A version without a password can be searched.')
    expect(rows[4]).toContain('Failed · 3 attemptsReading it takes too long.')
    expect(rows[5]).toContain('It unpacks to too much data.')
    expect(wrapper.find('[role="status"]').exists()).toBe(false)
    expect(wrapper.findAll('option').map((option) => option.text())).toContain('Failed (1)')
  })

  test('filters by state and reads one file or all files of the state again', async () => {
    api.adminAttachmentTexts.mockResolvedValue(list([attachment('slow', { state: 'failed', reason: 'crash' })]))
    const wrapper = await mountPanel()
    const buttons = () => wrapper.findAll('button').map((button) => button.text())
    expect(buttons()).toEqual(['Refresh', 'Read again'])

    await wrapper.find('select').setValue('failed')
    await flushPromises()
    expect(api.adminAttachmentTexts).toHaveBeenLastCalledWith({ limit: 50, offset: 0, state: 'failed' })
    expect(buttons()).toEqual(['Refresh', 'Read 1 file again', 'Read again'])

    await wrapper.find('button[aria-label="Read slow.pdf again"]').trigger('click')
    await flushPromises()
    expect(api.adminRetryAttachmentTexts).toHaveBeenLastCalledWith({ assetIds: ['slow'] })
    await wrapper.findAll('button')[1]!.trigger('click')
    await flushPromises()
    expect(api.adminRetryAttachmentTexts).toHaveBeenLastCalledWith({ states: ['failed'] })
    expect(api.adminAttachmentTexts).toHaveBeenCalledTimes(4)
  })

  test('says when the server does not read attachments, and pages through many', async () => {
    api.adminAttachmentTexts.mockResolvedValue(list([attachment('a', {})], { enabled: false, total: 120 }))
    const wrapper = await mountPanel()
    expect(wrapper.find('[role="status"]').text()).toContain('KAWAII_WIKI_ATTACHMENT_TEXT')
    await wrapper.findAll('button').find((button) => button.text() === 'Next')!.trigger('click')
    await flushPromises()
    expect(api.adminAttachmentTexts).toHaveBeenLastCalledWith({ limit: 50, offset: 50 })
  })
})
