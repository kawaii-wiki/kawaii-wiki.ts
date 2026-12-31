/** The list, the calendar, the timeline, the chart and the buttons of rows. */
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { computed, ref, shallowRef } from 'vue'
import type { BaseProperty, ViewConfig } from '@kawaii-wiki/core'
import type { BaseQueryAnswer, BaseRowView } from '@/lib/api'
import type { BaseState } from '@/composables/useBase'
import { useDateMoves } from '@/composables/useDateMoves'
import { calendarRange, monthWeeks, nestRows, rowDays, timelineRange } from '@/lib/baseLayouts'
import BaseButton from './BaseButton.vue'
import BaseCalendar from './BaseCalendar.vue'
import BaseCards from './BaseCards.vue'
import BaseChart from './BaseChart.vue'
import BaseTimeline from './BaseTimeline.vue'

vi.mock('@/lib/api', () => ({ Api: { bases: {} } }))
enableAutoUnmount(afterEach)

const property = (id: string, type: string, config: BaseProperty['config'] = {}): BaseProperty => ({ id, name: id, type, config, position: id, version: 1 } as unknown as BaseProperty)
const properties = [
  property('due', 'date'), property('points', 'number'),
  property('state', 'select', { options: [{ id: 'open', name: 'Open', color: 'blue' }, { id: 'done', name: 'Done', color: 'green' }] }),
  property('parent', 'relation', { relation: { base: 'b', inverse: 'children', role: 'subitems' }, multiple: false }),
  property('after', 'relation', { relation: { base: 'b', inverse: 'before', role: 'dependencies' } }),
  property('close', 'button', { button: { actions: [{ type: 'set', property: 'state', value: 'done' }] } }),
]
const row = (id: string, values: BaseRowView['values'] = {}, canEdit = true): BaseRowView => ({ id, path: `plan/${id}`, title: id, icon: '', values, version: 1, canEdit, updatedAt: 0 } as unknown as BaseRowView)
const rows = [
  row('child', { parent: ['design'], after: ['design'], due: { start: '2026-12-10' } }),
  row('design', { due: { start: '2026-12-08', end: '2026-12-11' }, state: 'open' }),
  row('later', { due: { start: '2027-03-01' } }),
]
const references = { users: {}, files: {}, pages: { design: { title: 'design', path: 'plan/design', icon: '' } } }

const stateWith = (type: string, config: ViewConfig = {}, answer: Partial<BaseQueryAnswer> = {}) => {
  const found = shallowRef({ rows, cursor: null, total: rows.length, references, aggregates: [], ...answer } as unknown as BaseQueryAnswer)
  const state = {
    base: ref({ id: 'b', properties, canEdit: true, page: { path: 'plan' } }), view: ref({ id: 'v', name: 'View', type }), config: ref(config), answer: found,
    search: ref(''), loading: ref(false), references: ref(references), rows: computed(() => found.value.rows), canEditView: ref(true),
    focus: ref('2026-12-15'), span: ref('month'), showDates: vi.fn(), addRow: vi.fn(async () => row('new')), loadMore: vi.fn(), pressButton: vi.fn(async () => undefined),
    dateMoves: useDateMoves({ showValues: vi.fn(), writeValues: vi.fn(async () => null) }),
  }
  return state as typeof state & BaseState
}

beforeEach(() => { document.body.innerHTML = '' })

describe('layouts', () => {
  test('a month is shown in whole weeks from Monday, and a quarter and a year from their first day', () => {
    const weeks = monthWeeks('2027-02-14')
    expect([weeks.length, weeks[0]![0], weeks.at(-1)![6]]).toEqual([4, '2027-02-01', '2027-02-28'])
    expect(calendarRange('2026-12-15')).toEqual({ from: '2026-11-30', to: '2027-01-03' })
    expect(timelineRange('2026-12-15', 'month')).toEqual({ from: '2026-12-01', to: '2026-12-31' })
    expect(timelineRange('2026-08-15', 'quarter')).toEqual({ from: '2026-07-01', to: '2026-09-30' })
    expect(timelineRange('2026-08-15', 'year')).toEqual({ from: '2026-01-01', to: '2026-12-31' })
  })

  test('a row lasts to its end date, but never ends before it starts', () => {
    const [start, end] = [property('from', 'date'), property('to', 'date')]
    const lasting = row('x', { from: { start: '2026-12-02' }, to: { start: '2026-12-05' } })
    expect(rowDays(lasting, start, end, 'UTC')).toEqual({ from: '2026-12-02', to: '2026-12-05' })
    expect(rowDays(row('y', { from: { start: '2026-12-09' }, to: { start: '2026-12-05' } }), start, end, 'UTC')).toEqual({ from: '2026-12-09', to: '2026-12-09' })
    expect(rowDays(row('z'), start, end, 'UTC')).toBeNull()
  })

  test('sub-items stand below their parent; rows in a ring and without a shown parent stay', () => {
    const list = [row('b', { parent: ['a'] }), row('a'), row('c', { parent: ['b'] }), row('d', { parent: ['gone'] }), row('e', { parent: ['f'] }), row('f', { parent: ['e'] })]
    expect(nestRows(list, 'parent').map(({ row: item, depth }) => `${item.id}${depth}`)).toEqual(['a0', 'b1', 'c2', 'd0', 'e0', 'f1'])
    expect(nestRows(list, undefined).map(({ row: item }) => item.id)).toEqual(['b', 'a', 'c', 'd', 'e', 'f'])
  })

  test('a list indents sub-items, has the buttons of the rows, and adds a row', async () => {
    const state = stateWith('list')
    const wrapper = mount(BaseCards, { attachTo: document.body, props: { state, layout: 'list' } })
    const items = wrapper.findAll('li')
    expect(items.map((item) => item.find('a').text().replace('Sub-item, level 1.', ''))).toEqual(['design', 'child', 'later'])
    expect(items[1]!.text()).toContain('Sub-item, level 1.')
    await items[0]!.get('button[aria-label="close: design"]').trigger('click')
    expect(state.pressButton).toHaveBeenCalledWith('design', expect.objectContaining({ id: 'close' }))
    await wrapper.get('form input').setValue('Next')
    await wrapper.get('form').trigger('submit')
    await flushPromises()
    expect(state.addRow).toHaveBeenCalledWith('Next', {})
  })

  test('a button that writes into a row is off for someone who may not edit it', () => {
    const press = vi.fn(async () => undefined)
    const off = mount(BaseButton, { props: { property: properties[5]!, rowTitle: 'design', editable: false, press } })
    expect(off.get('button').attributes('disabled')).toBeDefined()
    const adds = property('copy', 'button', { button: { actions: [{ type: 'add_row', base: 'b' }] } })
    const on = mount(BaseButton, { props: { property: adds, rowTitle: 'design', editable: false, press } })
    expect(on.get('button').attributes('disabled')).toBeUndefined()
  })

  test('a calendar puts a row on each of its days and moves by month', async () => {
    const state = stateWith('calendar')
    const wrapper = mount(BaseCalendar, { attachTo: document.body, props: { state } })
    const days = wrapper.findAll('td').filter((cell) => cell.find('a[href="/plan/design"]').exists())
    expect(days.map((cell) => cell.get('span').text())).toEqual(['8', '9', '10', '11'])
    expect(wrapper.find('a[href="/plan/later"]').exists()).toBe(false)
    await wrapper.findAll('button').find((button) => button.text() === 'Next month')!.trigger('click')
    expect(state.showDates).toHaveBeenCalledWith('2027-01-01')
    await wrapper.get('a[href="/plan/child"]').trigger('click')
    expect(wrapper.emitted('open')).toHaveLength(1)
  })

  test('a timeline says what a row waits for and when it starts too early', () => {
    const wrapper = mount(BaseTimeline, { attachTo: document.body, props: { state: stateWith('timeline') } })
    const child = wrapper.findAll('li').find((item) => item.find('a[href="/plan/child"]').exists())!
    expect(child.text()).toContain('Blocked by: design')
    expect(child.text()).toContain('Starts before this ends: design')
    expect(child.get('[data-bar]').attributes('aria-label')).toContain('child')
    expect(wrapper.find('a[href="/plan/later"]').exists()).toBe(false)
  })

  test('a chart writes out the number of every group, also below zero', () => {
    const groups = [{ key: 'open', total: 3, rows: [], cursor: null, aggregates: [{ property: 'points', function: 'sum', value: 8 }] },
      { key: 'done', total: 1, rows: [], cursor: null, aggregates: [{ property: 'points', function: 'sum', value: -2 }] }]
    const state = stateWith('chart', { groupBy: ['state'], aggregates: [{ property: 'points', function: 'sum' }] }, { groups } as unknown as Partial<BaseQueryAnswer>)
    const wrapper = mount(BaseChart, { props: { state } })
    expect(wrapper.findAll('tbody tr').map((line) => [line.get('th').text(), line.get('td').text()])).toEqual([['Open', '8'], ['Done', '-2']])
    const bars = wrapper.findAll('tbody span').map((bar) => bar.attributes('style'))
    expect(bars).toEqual(['left: 20%; width: 80%;', 'left: 0%; width: 20%;'])
    const counted = mount(BaseChart, { props: { state: stateWith('chart', { groupBy: ['state'], chart: 'column' }, { groups } as unknown as Partial<BaseQueryAnswer>) } })
    expect(counted.findAll('tbody td').map((cell) => cell.text())).toEqual(['3', '1'])
    expect(counted.find('[role="img"]').exists()).toBe(true)
  })

  test('a chart and a list name a group of dates by how long it is', () => {
    const groups = [{ key: '2026-12-01', total: 1, rows: [rows[0]!], cursor: null, aggregates: [] }]
    const state = stateWith('chart', { groupBy: ['due'], groupDates: 'month' }, { groups } as unknown as Partial<BaseQueryAnswer>)
    expect(mount(BaseChart, { props: { state } }).get('tbody th').text()).toBe('December 2026')
    const list = mount(BaseCards, { props: { state: stateWith('list', { groupBy: ['due'], groupDates: 'year' }, { groups } as unknown as Partial<BaseQueryAnswer>), layout: 'list' } })
    expect(list.text()).toContain('2026')
    expect(list.text()).not.toContain('Dec 1, 2026')
  })
})
