import { flushPromises, mount } from '@vue/test-utils'
import { createPinia } from 'pinia'
import { expect, test, vi } from 'vitest'
import AdminImportPanel from './AdminImportPanel.vue'

const api = vi.hoisted(() => ({ importBulk: vi.fn(), listPages: vi.fn() }))
vi.mock('@/lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/api')>()
  return { ...actual, Api: { ...actual.Api, ...api } }
})

test('says that nothing was imported when the chosen files hold no Markdown, and where to go', async () => {
  api.importBulk.mockResolvedValue({ results: [] })
  api.listPages.mockResolvedValue([])
  const panel = mount(AdminImportPanel, { global: { plugins: [createPinia()] } })
  const input = panel.get('input[type="file"][multiple]')
  Object.defineProperty(input.element, 'files', { value: [new File(['x'], 'export.zip')], configurable: true })
  await input.trigger('change')
  await flushPromises()
  const alert = panel.get('[role="alert"]')
  expect(alert.text()).toContain('Nothing was imported')
  expect(alert.get('a').attributes('href')).toBe('#migrations')
  expect(panel.text()).not.toContain('Imported 0/0')

  api.importBulk.mockResolvedValue({ results: [{ ok: true }] })
  await input.trigger('change')
  await flushPromises()
  expect(panel.find('[role="alert"]').exists()).toBe(false)
  expect(panel.text()).toContain('Imported 1/1 Markdown files.')
})
