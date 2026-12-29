import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { defineComponent, h } from 'vue'
import type { BaseDetail, BaseQueryAnswer, BaseRowView, BaseView } from '@/lib/api'
import { type BaseSource, type BaseState, useBase } from './useBase'

const bases = vi.hoisted(() => ({
  get: vi.fn(), view: vi.fn(), query: vi.fn(), updateRow: vi.fn(), addRow: vi.fn(), releaseRow: vi.fn(), updateView: vi.fn(), addView: vi.fn(), removeView: vi.fn(),
}))
const news = vi.hoisted(() => ({ access: null as (() => void) | null, base: null as ((event: object) => void) | null, page: null as ((event: object) => void) | null, stopped: 0 }))
const toast = vi.hoisted(() => ({ error: vi.fn(), show: vi.fn() }))
const pages = vi.hoisted(() => ({ getPage: vi.fn(), updatePage: vi.fn() }))
vi.mock('@/lib/api', async (original) => ({ ...await original<typeof import('@/lib/api')>(), Api: { bases, getPage: pages.getPage, updatePage: pages.updatePage, deletePage: vi.fn() } }))
vi.mock('@/lib/realtime', () => ({
  onAccessChange: (listener: () => void) => { news.access = listener; return () => { news.stopped += 1 } },
  onBaseEvent: (listener: (event: object) => void) => { news.base = listener; return () => { news.stopped += 1 } },
  onWikiEvent: (listener: (event: object) => void) => { news.page = listener; return () => { news.stopped += 1 } },
}))
vi.mock('@/composables/useToast', () => ({ useToast: () => toast }))
const { ApiClientError } = await import('@/lib/api')

const none = { users: {}, pages: {}, files: {} }
const row = (id: string, values: BaseRowView['values'] = {}): BaseRowView => ({ id, path: `plan/${id}`, title: id.toUpperCase(), icon: '', values, version: 1, canEdit: true } as unknown as BaseRowView)
const view = (id: string, config: BaseView['config'] = {}): BaseView => ({ id, name: id, type: 'table', config, version: 1, embedded: false } as unknown as BaseView)
const base = { id: 'b', name: 'Plan', version: 1, canEdit: true, page: { path: 'plan' }, properties: [{ id: 'n', name: 'N', type: 'number', config: {} }], views: [view('v1'), view('v2')] } as unknown as BaseDetail
const answer = (rows: BaseRowView[], more: Partial<BaseQueryAnswer> = {}): BaseQueryAnswer => ({ rows, cursor: null, total: rows.length, references: none, aggregates: [], ...more } as unknown as BaseQueryAnswer)

enableAutoUnmount(afterEach)
const open = async (source: BaseSource = { base: 'b' }) => {
  let state!: BaseState
  const wrapper = mount(defineComponent({ setup() { state = useBase(() => source); return () => h('div') } }))
  await flushPromises()
  return { state, wrapper }
}
const ids = (state: BaseState): string[] => state.rows.value.map(({ id }) => id)
const later = async (ms: number): Promise<void> => { await vi.advanceTimersByTimeAsync(ms); await flushPromises() }

describe('useBase', () => {
  beforeEach(() => {
    vi.resetAllMocks()
    vi.useFakeTimers()
    news.stopped = 0
    bases.get.mockResolvedValue(base)
    bases.view.mockImplementation(async (id: string) => ({ base, view: view(id) }))
    bases.query.mockResolvedValue(answer([row('a', { n: 1 }), row('b', { n: 2 })]))
  })
  afterEach(() => vi.useRealTimers())

  test('shows a change at once, and what the server made of it afterwards', async () => {
    const { state } = await open()
    let arrive!: (value: object) => void
    bases.updateRow.mockReturnValue(new Promise((resolve) => { arrive = resolve }))
    const saving = state.setValues('a', { n: 5 })
    expect(state.findRow('a')!.values).toEqual({ n: 5 })
    arrive({ row: { ...row('a', { n: 5 }), version: 2 }, references: none })
    expect(await saving).toBe(true)
    expect(bases.updateRow).toHaveBeenCalledWith('b', 'a', { values: { n: 5 }, expected: { n: 1 } })
    expect(state.findRow('a')!.version).toBe(2)
  })

  test('sends nothing when nothing changed', async () => {
    const { state } = await open()
    expect(await state.setValues('a', { n: 1 })).toBe(true)
    expect(bases.updateRow).not.toHaveBeenCalled()
  })

  test('takes a refused change back, says so, and reads what somebody else did', async () => {
    const { state } = await open()
    bases.updateRow.mockRejectedValue(new ApiClientError('Somebody changed this cell', 'conflict', 409))
    bases.query.mockResolvedValue(answer([row('a', { n: 9 }), row('b', { n: 2 })]))
    expect(await state.setValues('a', { n: 5 })).toBe(false)
    expect(state.findRow('a')!.values).toEqual({ n: 1 })
    expect(toast.error).toHaveBeenCalledOnce()
    await later(0)
    expect(state.findRow('a')!.values).toEqual({ n: 9 })
  })

  test('sends the value that was seen when the editing began, and answers why that failed', async () => {
    const { state } = await open()
    bases.query.mockResolvedValue(answer([row('a', { n: 9 }), row('b', { n: 2 })]))
    news.base!({ type: 'base:changed', base: 'b', row: 'a' })
    await later(600)
    bases.updateRow.mockRejectedValue(new ApiClientError('Somebody changed this cell', 'conflict', 409))
    expect(await state.saveValue('a', 'n', 5, 1)).toBe('Somebody changed this cell')
    expect(bases.updateRow).toHaveBeenCalledWith('b', 'a', { values: { n: 5 }, expected: { n: 1 } })
  })

  test('unsaved settings are saved against the version they were made on', async () => {
    const { state } = await open()
    state.changeConfig({ sorts: [{ property: 'n', direction: 'desc' }] })
    bases.view.mockResolvedValue({ base, view: { ...view('v1', { sorts: [{ property: 'n', direction: 'asc' }] }), version: 2 } })
    news.base!({ type: 'base:changed', base: 'b' })
    await later(600)
    bases.updateView.mockRejectedValue(new ApiClientError('Somebody changed this view', 'conflict', 409))
    expect(await state.saveView()).toBe(false)
    expect(bases.updateView).toHaveBeenLastCalledWith('v1', expect.objectContaining({ expectedVersion: 1 }))
    expect(state.dirty.value).toBe(true)
    await later(0)

    // Settings that are made after the newer view was read belong to it.
    state.discardConfig()
    state.changeConfig({ sorts: [{ property: 'n', direction: 'desc' }] })
    bases.updateView.mockResolvedValue({ ...view('v1'), version: 3 })
    await state.saveView()
    expect(bases.updateView).toHaveBeenLastCalledWith('v1', expect.objectContaining({ expectedVersion: 2 }))
  })

  test('renaming a view does not turn the own unsaved settings down', async () => {
    const { state } = await open()
    state.changeConfig({ sorts: [{ property: 'n', direction: 'desc' }] })
    bases.updateView.mockResolvedValue({ ...view('v1'), name: 'New', version: 2 })
    await state.renameView(state.view.value!, 'New')
    await state.saveView()
    expect(bases.updateView).toHaveBeenLastCalledWith('v1', expect.objectContaining({ expectedVersion: 2 }))
  })

  test('a view chosen while the Base is read again stays chosen', async () => {
    const { state } = await open()
    let arrive!: (value: object) => void
    bases.view.mockReturnValueOnce(new Promise((resolve) => { arrive = resolve }))
    news.base!({ type: 'base:changed', base: 'b' })
    await later(600)
    await state.showView(view('v2'))
    arrive({ base, view: view('v1') })
    await flushPromises()
    expect(state.view.value!.id).toBe('v2')
    expect(bases.query.mock.lastCall![1]).toMatchObject({ view: 'v2' })
  })

  test('reads once after many announcements, and not while a change is on its way', async () => {
    const { state } = await open()
    bases.query.mockClear()
    for (let index = 0; index < 5; index += 1) news.base!({ type: 'base:changed', base: 'b', row: 'a' })
    news.base!({ type: 'base:changed', base: 'other' })
    news.page!({ type: 'page:changed', path: 'elsewhere' })
    let arrive!: (value: object) => void
    bases.updateRow.mockReturnValue(new Promise((resolve) => { arrive = resolve }))
    void state.setValues('a', { n: 5 })
    await later(600)
    expect(bases.query).not.toHaveBeenCalled()
    arrive({ row: row('a', { n: 5 }), references: none })
    await later(600)
    expect(bases.query).toHaveBeenCalledOnce()
  })

  test('news about another Base or page cause no request', async () => {
    await open()
    bases.query.mockClear()
    news.base!({ type: 'base:changed', base: 'other' })
    news.page!({ type: 'page:changed', path: 'elsewhere' })
    await later(1_000)
    expect(bases.query).not.toHaveBeenCalled()
    news.page!({ type: 'page:changed', path: 'plan/a' })
    await later(1_000)
    expect(bases.query).toHaveBeenCalledOnce()
  })

  test('a change of who may see what reads the Base again', async () => {
    const { state } = await open()
    bases.view.mockRejectedValue(new ApiClientError('No Base', 'not_found', 404))
    bases.get.mockRejectedValue(new ApiClientError('No Base', 'not_found', 404))
    news.access!()
    await later(1_000)
    expect(state.missing.value).toBe(true)
  })

  test('an older answer does not replace a newer one', async () => {
    const { state } = await open()
    const answers: ((value: BaseQueryAnswer) => void)[] = []
    bases.query.mockImplementation(() => new Promise((resolve) => { answers.push(resolve) }))
    state.changeConfig({ sorts: [{ property: 'n', direction: 'asc' }] })
    state.changeConfig({ sorts: [{ property: 'n', direction: 'desc' }] })
    answers[1]!(answer([row('b'), row('a')]))
    answers[0]!(answer([row('a'), row('b')]))
    await flushPromises()
    expect(ids(state)).toEqual(['b', 'a'])
  })

  test('settings stay private until they are saved, and can be dropped', async () => {
    const { state } = await open()
    const sorts = [{ property: 'n', direction: 'desc' as const }]
    state.changeConfig({ sorts })
    expect(state.dirty.value).toBe(true)
    expect(bases.updateView).not.toHaveBeenCalled()
    expect(bases.query.mock.lastCall![1]).toMatchObject({ view: 'v1', sorts })
    state.discardConfig()
    expect(state.dirty.value).toBe(false)

    state.changeConfig({ sorts })
    bases.updateView.mockResolvedValue({ ...view('v1', { sorts }), version: 2 })
    expect(await state.saveView()).toBe(true)
    expect(bases.updateView).toHaveBeenCalledWith('v1', { config: { sorts }, expectedVersion: 1 })
    expect(state.dirty.value).toBe(false)
    expect(state.base.value!.views[0]!.version).toBe(2)
    state.changeConfig({ sorts: [] })
    expect(state.dirty.value).toBe(true)
  })

  test('a view that is gone gives way to the first one', async () => {
    bases.view.mockRejectedValue(new ApiClientError('Not found', 'not_found', 404))
    const { state } = await open({ base: 'b', view: 'gone' })
    expect(state.view.value!.id).toBe('v1')
    expect((await open({ view: 'gone' })).state.missing.value).toBe(true)
  })

  test('a moved row shows at its new place, and goes back when that fails', async () => {
    const { state } = await open()
    bases.updateRow.mockRejectedValue(new ApiClientError('No', 'forbidden', 403))
    const moving = state.moveRow('b', null)
    expect(ids(state)).toEqual(['b', 'a'])
    expect(await moving).toBe(false)
    expect(ids(state)).toEqual(['a', 'b'])
  })

  test('a row moved in front of another shows there, and is sent like that', async () => {
    const { state } = await open()
    bases.updateRow.mockResolvedValue({ row: row('b'), references: none })
    const moving = state.moveRow('b', { before: 'a' })
    expect(ids(state)).toEqual(['b', 'a'])
    expect(await moving).toBe(true)
    expect(bases.updateRow).toHaveBeenCalledWith('b', 'b', { before: 'a' })
  })

  test('a title that someone else changed meanwhile is not written over', async () => {
    const { state } = await open()
    pages.getPage.mockResolvedValue({ title: 'Theirs', updatedAt: 7 })
    expect(await state.setTitle('a', 'Mine', 'A')).toBe(false)
    expect(pages.updatePage).not.toHaveBeenCalled()
    expect(toast.error).toHaveBeenCalledOnce()

    pages.getPage.mockResolvedValue({ title: 'A', updatedAt: 8 })
    pages.updatePage.mockResolvedValue({ title: 'Mine' })
    expect(await state.setTitle('a', 'Mine', 'A')).toBe(true)
    expect(pages.updatePage).toHaveBeenCalledWith('plan/a', { title: 'Mine', expectedUpdatedAt: 8 })
  })

  test('more rows are added once, below the others', async () => {
    bases.query.mockResolvedValueOnce(answer([row('a')], { cursor: 'next', total: 2 }))
    const { state } = await open()
    bases.query.mockResolvedValueOnce(answer([row('b')]))
    await state.loadMore()
    expect(ids(state)).toEqual(['a', 'b'])
    bases.query.mockClear()
    await state.loadMore()
    expect(bases.query).not.toHaveBeenCalled()
  })

  test('stops listening when it is gone', async () => {
    const { wrapper } = await open()
    wrapper.unmount()
    expect(news.stopped).toBe(3)
  })
})
