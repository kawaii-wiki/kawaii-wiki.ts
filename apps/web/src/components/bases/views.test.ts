/** The table and the board: moving with the keyboard, moving rows and cards, and what a reader gets. */
import { enableAutoUnmount, flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { computed, ref, shallowRef } from 'vue'
import type { BaseProperty, ViewConfig } from '@kawaii-wiki/core'
import type { BaseQueryAnswer, BaseRowView } from '@/lib/api'
import type { BaseState } from '@/composables/useBase'
import BaseBoard from './BaseBoard.vue'
import BaseEmbeds from './BaseEmbeds.vue'
import BaseTable from './BaseTable.vue'

vi.mock('@/lib/api', () => ({ Api: { bases: {} } }))
enableAutoUnmount(afterEach)

const property = (id: string, type: string, config: BaseProperty['config'] = {}): BaseProperty => ({ id, name: id, type, config, position: id, version: 1 } as unknown as BaseProperty)
const properties = [
  property('count', 'number'), property('changed', 'updated_at'),
  property('state', 'select', { options: [{ id: 'open', name: 'Open', color: 'blue' }, { id: 'done', name: 'Done', color: 'green' }] }),
]
const row = (id: string, values: BaseRowView['values'] = {}, canEdit = true): BaseRowView => ({ id, path: `plan/${id}`, title: id, icon: '', values, version: 1, canEdit, updatedAt: 0 } as unknown as BaseRowView)
const rows = [row('one', { count: 1, state: 'open' }), row('two', { count: 2, state: 'open' }), row('three', { state: 'done' })]
const group = (key: string | null): object => ({ key, total: rows.filter(({ values }) => values.state === key).length, rows: rows.filter(({ values }) => values.state === key), cursor: null, aggregates: [] })

const stateWith = (config: ViewConfig = {}, { canEdit = true, groups = false, shown = rows } = {}) => {
  const settings = ref(config)
  const answer = shallowRef({ rows: groups ? [] : shown, cursor: null, total: shown.length, references: {}, aggregates: [], ...(groups ? { groups: ['open', 'done'].map(group) } : {}) } as unknown as BaseQueryAnswer)
  const state = {
    base: ref({ id: 'b', properties, canEdit }), view: ref({ id: 'v', name: 'View' }), config: settings, answer, search: ref(''), loading: ref(false),
    references: ref({ users: {}, pages: {}, files: {} }), rows: computed(() => shown), canEditView: ref(canEdit),
    findRow: (id: string) => shown.find((item) => item.id === id),
    setValues: vi.fn(async () => true), saveValue: vi.fn(async () => null), moveRow: vi.fn(async () => true), addRow: vi.fn(async () => row('new')), loadMore: vi.fn(),
    changeConfig: vi.fn((patch: ViewConfig) => { settings.value = { ...settings.value, ...patch } }),
  }
  return state as typeof state & BaseState
}
const table = (state: BaseState): VueWrapper => mount(BaseTable, { attachTo: document.body, props: { state, selected: new Set<string>() } })
const place = (): string => {
  const cell = document.activeElement?.closest<HTMLElement>('[data-column]')
  return `${cell?.closest<HTMLElement>('[data-row]')?.dataset.row}:${cell?.dataset.column}`
}
const press = async (key: string): Promise<void> => {
  document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }))
  await flushPromises()
}

beforeEach(() => { document.body.innerHTML = '' })

describe('BaseTable', () => {
  test('is one stop for Tab, and the arrow keys go to every cell', async () => {
    const wrapper = table(stateWith())
    const stops = () => wrapper.findAll('[data-row] :is([data-cell], td)').filter((cell) => cell.attributes('tabindex') === '0')
    expect(stops()).toHaveLength(1)
    ;(stops()[0]!.element as HTMLElement).focus()
    expect(place()).toBe('one:0')
    const walk: [string, string][] = [['ArrowRight', 'one:1'], ['ArrowRight', 'one:2'], ['ArrowDown', 'two:2'], ['End', 'two:3'], ['ArrowRight', 'two:3'], ['Home', 'two:0'], ['ArrowUp', 'one:0'], ['ArrowUp', 'one:0']]
    for (const [key, expected] of walk) {
      await press(key)
      expect([key, place(), stops().length]).toEqual([key, expected, 1])
    }
  })

  test('hides, orders and sorts columns without losing the settings of the others', async () => {
    const state = stateWith({ columns: [{ property: 'changed', hidden: true }, { property: 'count', width: 90 }] })
    const wrapper = table(state)
    expect(wrapper.findAll('thead th[data-column]').map((head) => head.text())).toEqual(['Title', 'count', 'state'])
    await wrapper.findAll('thead button').find((button) => button.text() === 'count')!.trigger('click')
    await flushPromises()
    const choose = (label: RegExp): void => [...document.querySelectorAll<HTMLButtonElement>('[role=dialog] button')].find((button) => label.test(button.textContent ?? ''))!.click()
    choose(/right/i)
    expect(state.changeConfig).toHaveBeenLastCalledWith({ columns: [{ property: 'changed', hidden: true }, { property: 'state' }, { property: 'count', width: 90 }] })
  })

  test('a row dropped further down goes behind the row there, one dropped further up in front of it', async () => {
    const state = stateWith()
    const wrapper = table(state)
    const drag = async (from: string, to: string): Promise<void> => {
      await wrapper.get(`[data-row="${from}"] [draggable]`).trigger('dragstart')
      await wrapper.get(`[data-row="${to}"]`).trigger('drop')
    }
    await drag('one', 'two')
    expect(state.moveRow).toHaveBeenLastCalledWith('one', 'two')
    await drag('three', 'two')
    expect(state.moveRow).toHaveBeenLastCalledWith('three', { before: 'two' })
    await drag('two', 'one')
    expect(state.moveRow).toHaveBeenLastCalledWith('two', { before: 'one' })
  })

  test('rows cannot be moved by hand while something else orders them', () => {
    expect(table(stateWith({ sorts: [{ property: 'count', direction: 'asc' }] })).get('[data-row] [draggable]').attributes('draggable')).toBe('false')
  })

  test('a new row in a group belongs to it, and the next one can be typed right away', async () => {
    const state = stateWith({ groupBy: ['state'] }, { groups: true })
    const wrapper = table(state)
    const [, done] = wrapper.findAll<HTMLInputElement>('input[data-new]')
    await done!.setValue(' Later ')
    await done!.element.form!.dispatchEvent(new Event('submit', { cancelable: true }))
    await flushPromises()
    expect(state.addRow).toHaveBeenCalledWith('Later', { state: 'done' })
    expect(done!.element.value).toBe('')
    expect(document.activeElement).toBe(done!.element)
  })

  test('a reader can look and sort, but finds nothing to change', () => {
    const wrapper = table(stateWith({}, { canEdit: false, shown: rows.map((item) => ({ ...item, canEdit: false })) }))
    expect(wrapper.findAll('input')).toHaveLength(0)
    expect(wrapper.findAll('[data-row] button[aria-expanded]')).toHaveLength(0)
    expect(wrapper.text()).toContain('one')
  })
})

describe('BaseBoard', () => {
  const board = (state: BaseState): VueWrapper => mount(BaseBoard, { attachTo: document.body, props: { state } })

  test('a card takes the value of the column it is dropped in', async () => {
    const state = stateWith({ groupBy: ['state'] }, { groups: true })
    const wrapper = board(state)
    const [open, done] = wrapper.findAll('section')
    expect(open!.attributes('aria-label')).toBe('Open')
    await open!.findAll('li')[1]!.trigger('dragstart')
    await done!.trigger('drop')
    await flushPromises()
    expect(state.setValues).toHaveBeenCalledWith('two', { state: 'done' }, undefined, { expected: { state: 'open' } })
    expect(state.moveRow).not.toHaveBeenCalled()

    await open!.findAll('li')[1]!.trigger('dragstart')
    await open!.findAll('li')[0]!.trigger('drop')
    await flushPromises()
    expect(state.setValues).toHaveBeenCalledOnce()
    expect(state.moveRow).toHaveBeenCalledWith('two', { before: 'one' })
  })

  const drag = async (wrapper: VueWrapper, [from, card]: [number, number], [to, target]: [number, number]): Promise<void> => {
    const columns = wrapper.findAll('section')
    await columns[from]!.findAll('li')[card]!.trigger('dragstart')
    await columns[to]!.findAll('li')[target]!.trigger('drop')
    await flushPromises()
  }
  const columnsOf = (state: ReturnType<typeof stateWith>, columns: Record<string, BaseRowView[]>): void => {
    state.answer.value = { ...state.answer.value, groups: Object.entries(columns).map(([key, items]) => ({ key, total: items.length, rows: items, cursor: null, aggregates: [] })) }
  }

  test('a card dropped on a card of another column comes in front of it', async () => {
    const state = stateWith({ groupBy: ['state'] }, { groups: true })
    const [one, two, three, four] = ['one', 'two', 'three', 'four'].map((id, index) => row(id, { state: index < 2 ? 'open' : 'done' }))
    columnsOf(state, { open: [one!, two!], done: [three!, four!] })
    const wrapper = board(state)
    await drag(wrapper, [0, 0], [1, 0])
    expect(state.moveRow).toHaveBeenLastCalledWith('one', { before: 'three' })
    await drag(wrapper, [0, 0], [1, 1])
    expect(state.moveRow).toHaveBeenLastCalledWith('one', { before: 'four' })
  })

  test('on a person board, a row that is in several columns is placed by the column it is dropped in', async () => {
    const state = stateWith({ groupBy: ['who'] }, { groups: true })
    state.base.value = { ...state.base.value, properties: [property('who', 'person')] }
    const [first, both, last] = [row('first', { who: ['bob'] }), row('both', { who: ['ann', 'bob'] }), row('last', { who: ['bob'] })]
    columnsOf(state, { ann: [both], bob: [first, both, last] })
    const wrapper = board(state)

    // In front of the last card of the column that has the dragged card already.
    await drag(wrapper, [0, 0], [1, 2])
    expect(state.setValues).toHaveBeenLastCalledWith('both', { who: ['bob'] }, undefined, { expected: { who: ['ann', 'bob'] } })
    expect(state.moveRow).toHaveBeenLastCalledWith('both', { before: 'last' })

    // Onto its own card: it leaves the column it came from, and keeps its place.
    state.setValues.mockClear()
    state.moveRow.mockClear()
    await drag(wrapper, [0, 0], [1, 1])
    expect(state.setValues).toHaveBeenCalledWith('both', { who: ['bob'] }, undefined, { expected: { who: ['ann', 'bob'] } })
    expect(state.moveRow).not.toHaveBeenCalled()
  })

  test('cards that a person may not change cannot be dragged', () => {
    const wrapper = board(stateWith({ groupBy: ['state'] }, { groups: true, canEdit: false }))
    expect(wrapper.findAll('li').map((card) => card.attributes('draggable'))).toEqual(['false', 'false', 'false'])
  })

  test('says what is missing when nothing makes the columns', () => {
    expect(board(stateWith()).text()).toMatch(/./)
    expect(board(stateWith()).findAll('section')).toHaveLength(0)
  })
})

test('a text can show the same view twice, and new text brings its own', async () => {
  const container = document.createElement('div')
  document.body.append(container)
  const place = (view: string): string => `<div class="wiki-base" data-wiki-base="${view}"><p class="wiki-media-note">This table is shown in the wiki.</p></div>`
  const show = (...views: string[]): string => { container.innerHTML = views.map(place).join(''); return container.innerHTML }
  const wrapper = mount(BaseEmbeds, {
    props: { container, html: show('a', 'a', 'b'), page: 'plan', linkedView: 'b' },
    global: { stubs: { BaseBlock: { props: ['view', 'linked'], template: '<p class="shown">{{ view }} {{ linked }}</p>' } } },
  })
  await flushPromises()
  const shown = () => [...container.querySelectorAll('.wiki-base')].map((element) => element.textContent)
  expect(shown()).toEqual(['a false', 'a false', 'b true'])
  await wrapper.setProps({ html: show('c') })
  await flushPromises()
  expect(shown()).toEqual(['c false'])
})
