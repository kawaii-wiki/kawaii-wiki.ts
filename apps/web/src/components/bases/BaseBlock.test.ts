/** Changing several rows at once, and moving a card with its menu. */
import { enableAutoUnmount, flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { createPinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import type { BaseDetail, BaseQueryAnswer, BaseRowView, BaseView } from '@/lib/api'
import BaseBlock from './BaseBlock.vue'

const bases = vi.hoisted(() => ({ get: vi.fn(), view: vi.fn(), query: vi.fn(), updateRow: vi.fn() }))
const news = vi.hoisted(() => ({ base: null as ((event: object) => void) | null }))
const toast = vi.hoisted(() => ({ error: vi.fn(), success: vi.fn(), show: vi.fn() }))
vi.mock('@/lib/api', async (original) => ({ ...await original<typeof import('@/lib/api')>(), Api: { bases } }))
vi.mock('@/lib/realtime', () => ({ onAccessChange: () => () => {}, onBaseEvent: (listener: (event: object) => void) => { news.base = listener; return () => {} }, onWikiEvent: () => () => {} }))
vi.mock('@/composables/useToast', () => ({ useToast: () => toast }))
vi.mock('vue-router', () => ({ useRouter: () => ({ push: vi.fn() }) }))
enableAutoUnmount(afterEach)
const { ApiClientError } = await import('@/lib/api')

const none = { users: {}, pages: {}, files: {} }
const options = [{ id: 'a', name: 'Alpha', color: 'blue' }, { id: 'b', name: 'Beta', color: 'green' }]
const view = { id: 'v', name: 'All', type: 'table', config: {}, version: 1, embedded: false } as unknown as BaseView
const base = (more: Partial<BaseView> = {}): BaseDetail => ({
  id: 'b', name: 'Plan', version: 1, schemaVersion: 1, lifecycle: 'active', canEdit: true, page: { path: 'plan' },
  properties: [{ id: 'note', name: 'Note', type: 'text', config: {} }, { id: 'tags', name: 'Tags', type: 'multi_select', config: { options } }],
  views: [{ ...view, ...more }],
} as unknown as BaseDetail)
const row = (id: string, values: BaseRowView['values'] = {}): BaseRowView =>
  ({ id, path: `plan/${id}`, title: id, icon: '', values, version: 1, canEdit: true, createdAt: 0, updatedAt: 0, createdBy: null, updatedBy: null } as unknown as BaseRowView)
let rows: BaseRowView[] = []

const open = async (): Promise<VueWrapper> => {
  const wrapper = mount(BaseBlock, { attachTo: document.body, props: { base: 'b', page: 'plan' }, global: { plugins: [createPinia()], stubs: { RouterLink: { template: '<a><slot /></a>' } } } })
  await flushPromises()
  return wrapper
}
const panel = (): HTMLElement | null => document.querySelector<HTMLElement>('[role=dialog]')
const buttonIn = (element: ParentNode, label: string): HTMLButtonElement =>
  [...element.querySelectorAll('button')].find((button) => button.textContent?.trim() === label)!
const bulk = async (wrapper: VueWrapper, property = 'note'): Promise<HTMLElement> => {
  await wrapper.get('thead input').trigger('change')
  buttonIn(wrapper.element as HTMLElement, 'Set a property').click()
  await flushPromises()
  const choose = panel()!.querySelector('select')!
  choose.value = property
  choose.dispatchEvent(new Event('change'))
  await flushPromises()
  return panel()!
}
const enter = async (value: string): Promise<HTMLInputElement> => {
  const input = panel()!.querySelector<HTMLInputElement>('input')!
  input.value = value
  input.dispatchEvent(new Event('input'))
  await flushPromises()
  return input
}
const outside = async (): Promise<void> => {
  document.body.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true }))
  await flushPromises()
}
const sent = (): [string, unknown][] => bases.updateRow.mock.calls.map(([, id, body]) => [id as string, (body as { values: object }).values])

describe('BaseBlock', () => {
  beforeEach(() => {
    vi.resetAllMocks()
    document.body.innerHTML = ''
    rows = [row('one', { note: 'first', tags: ['b'] }), row('two', { note: 'second' })]
    bases.get.mockResolvedValue(base())
    bases.view.mockResolvedValue({ base: base(), view })
    bases.query.mockImplementation(async () => ({ rows, cursor: null, total: rows.length, references: none, aggregates: [] } as unknown as BaseQueryAnswer))
    bases.updateRow.mockImplementation(async (_: string, id: string, { values }: { values: object }) => ({ row: { ...row(id), values: { ...rows.find((item) => item.id === id)!.values, ...values } }, references: none }))
  })

  test('leaving the panel without having entered anything changes no row', async () => {
    const wrapper = await open()
    await bulk(wrapper)
    await outside()
    expect(panel()).toBeNull()

    buttonIn(wrapper.element as HTMLElement, 'Set a property').click()
    await flushPromises()
    await enter('typed')
    await enter('')
    await outside()
    expect(panel()).toBeNull()
    expect(bases.updateRow).not.toHaveBeenCalled()
  })

  test('what was entered is set on the selected rows, and clearing them has its own button', async () => {
    const wrapper = await open()
    await bulk(wrapper)
    await enter('new')
    await outside()
    expect(sent()).toEqual([['one', { note: 'new' }], ['two', { note: 'new' }]])

    bases.updateRow.mockClear()
    buttonIn(wrapper.element as HTMLElement, 'Set a property').click()
    await flushPromises()
    buttonIn(panel()!, 'Clear this property in 2 rows').click()
    await flushPromises()
    expect(sent()).toEqual([['one', { note: null }], ['two', { note: null }]])
    expect(panel()).toBeNull()
  })

  test('an option ticked while another is still being saved is saved as well', async () => {
    const answers: (() => void)[] = []
    bases.updateRow.mockImplementation((_: string, id: string, { values }: { values: object }) => new Promise((resolve) => {
      answers.push(() => resolve({ row: { ...row(id), values }, references: none }))
    }))
    const wrapper = await open()
    const [first, second] = (await bulk(wrapper, 'tags')).querySelectorAll<HTMLElement>('[role=option]')
    first!.click()
    await flushPromises()
    second!.click()
    await flushPromises()
    for (let at = 0; at < answers.length; at += 1) {
      answers[at]!()
      await flushPromises()
    }
    const last = new Map(sent())
    expect(last.get('one')).toEqual({ tags: ['a', 'b'] })
    expect(last.get('two')).toEqual({ tags: ['a', 'b'] })
    expect(second!.getAttribute('aria-selected')).toBe('true')
    expect(toast.success).toHaveBeenCalledOnce()
  })

  test('a refused entry stays in the panel with the reason', async () => {
    bases.updateRow.mockRejectedValue(new ApiClientError('No connection', 'internal', 500))
    const wrapper = await open()
    await bulk(wrapper)
    const input = await enter('keep me')
    await outside()
    expect(panel()).not.toBeNull()
    expect(input.value).toBe('keep me')
    expect(panel()!.querySelector('[role=alert]')!.textContent).toBe('No connection')
  })

  test('a card moved by its menu is refused when it changed after the menu was opened', async () => {
    const board = { type: 'board', config: { groupBy: ['state'] } } as Partial<BaseView>
    const stages = [...options, { id: 'c', name: 'Gamma', color: 'red' }]
    const stateful = { ...base(board), properties: [{ id: 'state', name: 'State', type: 'select', config: { options: stages } }] } as unknown as BaseDetail
    let current = row('one', { state: 'a' })
    bases.get.mockResolvedValue(stateful)
    bases.view.mockResolvedValue({ base: stateful, view: { ...view, ...board } })
    bases.query.mockImplementation(async () => ({
      rows: [], cursor: null, total: 1, references: none, aggregates: [],
      groups: ['a', 'b', 'c'].map((key) => ({ key, total: 0, rows: current.values.state === key ? [current] : [], cursor: null, aggregates: [] })),
    } as unknown as BaseQueryAnswer))
    bases.updateRow.mockRejectedValue(new ApiClientError('Somebody was faster', 'conflict', 409))
    vi.useFakeTimers()
    try {
      const wrapper = await open()
      await wrapper.get('li button').trigger('click')
      await flushPromises()
      const move = buttonIn(panel()!, 'Move to Beta')
      // Somebody else moves the card while the menu is open.
      current = row('one', { state: 'c' })
      news.base!({ type: 'base:changed', base: 'b' })
      await vi.advanceTimersByTimeAsync(600)
      move.click()
      await flushPromises()
      expect(bases.updateRow).toHaveBeenCalledWith('b', 'one', { values: { state: 'b' }, expected: { state: 'a' } })
    } finally {
      vi.useRealTimers()
    }
  })
})
