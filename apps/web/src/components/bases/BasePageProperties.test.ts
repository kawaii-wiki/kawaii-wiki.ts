/** The properties on the page of a row, while others change the row. */
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import type { PageBases } from '@/lib/api'
import BasePageProperties from './BasePageProperties.vue'

const bases = vi.hoisted(() => ({ get: vi.fn(), row: vi.fn(), updateRow: vi.fn() }))
const news = vi.hoisted(() => ({ base: null as ((event: object) => void) | null }))
const toast = vi.hoisted(() => ({ error: vi.fn() }))
vi.mock('@/lib/api', () => ({ Api: { bases } }))
vi.mock('@/lib/realtime', () => ({ onBaseEvent: (listener: (event: object) => void) => { news.base = listener; return () => {} } }))
vi.mock('@/composables/useToast', () => ({ useToast: () => toast }))
enableAutoUnmount(afterEach)

const none = { users: {}, pages: {}, files: {} }
const base = { id: 'b', name: 'Plan', page: { path: 'plan' }, properties: [{ id: 'note', name: 'Note', type: 'text', config: {} }] }
const entry = (note: string) => ({ base, row: { id: 'r', path: 'plan/r', title: 'R', values: { note }, canEdit: true }, references: none }) as unknown as NonNullable<PageBases['row']>

beforeEach(() => { vi.resetAllMocks() })

test('a change by somebody else is not written over, and the own text is not lost', async () => {
  bases.get.mockResolvedValue(base)
  bases.row.mockResolvedValue({ row: entry('theirs').row, references: none })
  bases.updateRow.mockRejectedValue(new Error('Somebody was faster'))
  const wrapper = mount(BasePageProperties, { attachTo: document.body, props: { entry: entry('before') }, global: { stubs: { RouterLink: { template: '<a><slot /></a>' } } } })
  await wrapper.get('button').trigger('click')
  await flushPromises()
  const input = document.querySelector<HTMLInputElement>('[role=dialog] input')!
  news.base!({ type: 'base:changed', base: 'b', row: 'r' })
  await flushPromises()
  input.value = 'mine'
  input.dispatchEvent(new Event('input'))
  input.form!.dispatchEvent(new Event('submit', { cancelable: true }))
  await flushPromises()
  expect(bases.updateRow).toHaveBeenCalledWith('b', 'r', { values: { note: 'mine' }, expected: { note: 'before' } })
  expect(input.isConnected).toBe(true)
  expect(input.value).toBe('mine')
  expect(document.querySelector('[role=dialog] [role=alert]')!.textContent).toBe('Somebody was faster')
  expect(wrapper.text()).toContain('theirs')
})
