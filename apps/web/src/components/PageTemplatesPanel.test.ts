import { beforeEach, describe, expect, test, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import PageTemplatesPanel from './PageTemplatesPanel.vue'
import { Api, type PageTemplate } from '@/lib/api'

vi.mock('@/lib/api', () => ({ Api: { templates: vi.fn(), updateTemplate: vi.fn(), createTemplate: vi.fn(), deleteTemplate: vi.fn() } }))
vi.mock('@/composables/useDialogs', () => ({ useDialogs: () => ({ confirm: vi.fn() }) }))

const api = vi.mocked(Api)

describe('PageTemplatesPanel', () => {
  beforeEach(() => vi.resetAllMocks())

  test.each(['Asia/Tokyo', 'America/New_York', 'UTC'])('keeps the review day of a template that is saved again in %s', async (zone) => {
    const before = process.env.TZ
    process.env.TZ = zone
    try {
      const reviewAt = new Date('2027-03-10T00:00:00').getTime()
      api.templates.mockResolvedValue([{ id: 't', name: 'Weekly', description: '', icon: '', content: '# Week', metadata: { reviewAt } } as unknown as PageTemplate])
      api.updateTemplate.mockResolvedValue({} as never)
      const wrapper = mount(PageTemplatesPanel)
      await flushPromises()
      await wrapper.findAll('button').find((button) => button.text() === 'Edit')!.trigger('click')
      expect((wrapper.get('input[type="date"]').element as HTMLInputElement).value).toBe('2027-03-10')
      await wrapper.get('form').trigger('submit')
      await flushPromises()
      expect(api.updateTemplate).toHaveBeenCalledWith('t', expect.objectContaining({ metadata: expect.objectContaining({ reviewAt }) }))
    } finally {
      if (before === undefined) delete process.env.TZ
      else process.env.TZ = before
    }
  })
})
