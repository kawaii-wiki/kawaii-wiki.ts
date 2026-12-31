/** The list, the calendar, the timeline, the chart and the buttons of rows. */
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { computed, ref, shallowRef } from 'vue'
import { addDays, type BaseProperty, type ViewConfig } from '@kawaii-wiki/core'
import type { BaseQueryAnswer, BaseRowView } from '@/lib/api'
import type { BaseState } from '@/composables/useBase'
import { useDateMoves } from '@/composables/useDateMoves'
import { calendarRange, glanceProperties, isFinished, isLate, monthWeeks, nestRows, rowDays, shortDays, timelineRange, weekBars } from '@/lib/baseLayouts'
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
    // Five weeks from the Monday of the week before: what is past and what comes next are both there.
    expect(timelineRange('2026-12-15', 'month')).toEqual({ from: '2026-12-07', to: '2027-01-10' })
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

  test('a calendar draws one bar over the days of a row, tells its state, and moves by month', async () => {
    const state = stateWith('calendar')
    const wrapper = mount(BaseCalendar, { attachTo: document.body, props: { state } })
    const bars = wrapper.findAll('[data-week] a[href="/plan/design"]')
    expect(bars).toHaveLength(1)
    // Tuesday the 8th to Friday the 11th, on the first line; what begins on the 10th goes on the next.
    expect(bars[0]!.attributes('style')).toContain('grid-column: 2 / span 4; grid-row: 2')
    expect(bars[0]!.text()).toContain('Open')
    expect(bars[0]!.text()).toContain('Dec 8, 2026 – Dec 11, 2026')
    expect(wrapper.get('[data-week] a[href="/plan/child"]').attributes('style')).toContain('grid-column: 4 / span 1; grid-row: 3')
    expect(wrapper.find('a[href="/plan/later"]').exists()).toBe(false)
    await wrapper.findAll('button').find((button) => button.text() === 'Next month')!.trigger('click')
    expect(state.showDates).toHaveBeenCalledWith('2027-01-01')
    await wrapper.get('a[href="/plan/child"]').trigger('click')
    expect(wrapper.emitted('open')).toHaveLength(1)
  })

  test('a row is overdue past its last day unless its status finishes it', () => {
    const status = { id: 'state', name: 'State', type: 'status', config: { options: [{ id: 'open', name: 'Open', color: 'gray', group: 'todo' }, { id: 'done', name: 'Done', color: 'green', group: 'done' }] } } as unknown as BaseProperty
    const past = { from: '2026-12-01', to: '2026-12-15' }
    const of = (values: Record<string, unknown>) => ({ id: 'r', values }) as never
    expect([of({ state: 'open' }), of({}), of({ state: 'done' })].map((item) => isLate(item, past, status, '2026-12-16'))).toEqual([true, true, false])
    expect(isFinished(of({ state: 'done' }), status)).toBe(true)
    // Not on its last day, and not where nothing tells what is finished.
    expect(isLate(of({ state: 'open' }), past, status, '2026-12-15')).toBe(false)
    expect(isLate(of({}), past, undefined, '2026-12-16')).toBe(false)
    expect(isLate(of({}), past, { ...status, type: 'select' } as BaseProperty, '2026-12-16')).toBe(false)
    expect(shortDays({ from: '2026-12-28', to: '2027-01-04' }, '2026-12-31')).toBe('12/28 – 1/4')
    expect(shortDays({ from: '2024-12-28', to: '2024-12-28' }, '2026-12-31')).toBe('12/28/2024')
  })

  test('a timeline marks today and tells the state and the person of a row', () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-12-16T12:00:00Z'))
    try {
      const state = stateWith('timeline')
      state.base.value = { ...state.base.value, properties: [...properties, property('who', 'person')] } as never
      state.references.value = { ...references, users: { u1: { name: 'Aki' }, u2: { name: 'Sora' } } }
      state.answer.value = { ...state.answer.value!, rows: [row('design', { due: { start: '2026-12-08' }, state: 'done', who: ['u1', 'u2'] }), rows[0]!] }
      const wrapper = mount(BaseTimeline, { attachTo: document.body, props: { state } })
      const design = wrapper.findAll('li').find((item) => item.find('a[href="/plan/design"]').exists())!
      expect(design.text()).toContain('Done')
      expect(design.text()).toContain('Aki, Sora')
      // The middle of the 16th, the tenth of the 35 days from the 7th.
      const middle = `left: ${9.5 / 35 * 100}%;`
      expect(wrapper.findAll('[data-today]').map((line) => line.attributes('style'))).toEqual([middle, middle])
      expect(wrapper.get('[data-today-label]').text()).toBe('Today')
    } finally {
      vi.useRealTimers()
    }
  })

  test('a timeline of another month has no line for today', () => {
    const state = stateWith('timeline')
    state.focus.value = '2000-01-01'
    const wrapper = mount(BaseTimeline, { attachTo: document.body, props: { state } })
    expect(wrapper.find('[data-today]').exists()).toBe(false)
    expect(wrapper.find('[data-today-label]').exists()).toBe(false)
  })

  test('lays bars into lines that never share a day, whatever the rows', () => {
    const week = monthWeeks('2026-12-15')[1]!
    let seed = 20261231
    const random = (below: number): number => { seed = (seed * 48271) % 2147483647; return seed % below }
    for (let round = 0; round < 500; round += 1) {
      const items = Array.from({ length: random(40) }, (_, index) => {
        const from = addDays(week[0]!, random(20) - 10)
        return { item: index, days: { from, to: addDays(from, random(12)) } }
      })
      const bars = weekBars(items, week)
      const touching = items.filter(({ days }) => days.to >= week[0]! && days.from <= week[6]!)
      expect(bars.map(({ item }) => item).sort((a, b) => a - b), `round ${round}`).toEqual(touching.map(({ item }) => item))
      const taken = new Set<string>()
      let most = 0
      for (const bar of bars) {
        expect(bar.column >= 0 && bar.length >= 1 && bar.column + bar.length <= 7, `round ${round}`).toBe(true)
        for (let column = bar.column; column < bar.column + bar.length; column += 1) {
          expect(taken.has(`${bar.lane}/${column}`), `round ${round}`).toBe(false)
          taken.add(`${bar.lane}/${column}`)
        }
        most = Math.max(most, bar.lane + 1)
      }
      // No more lines than the fullest day needs.
      const fullest = Math.max(0, ...week.map((_, column) => bars.filter((bar) => bar.column <= column && bar.column + bar.length > column).length))
      expect(most, `round ${round}`).toBe(fullest)
    }
  })

  test('tells a row by its status and person, or else by a choice that is called a status', () => {
    const [status, select, state, person, other] = [property('Stage', 'status'), property('Priority', 'select'), property('Status', 'select'), property('Owner', 'person'), property('Reviewer', 'person')]
    expect(glanceProperties([select, state, status, person, other])).toEqual({ status, person })
    expect(glanceProperties([select, state, other])).toEqual({ status: state, person: other })
    expect(glanceProperties([select])).toEqual({ status: undefined, person: undefined })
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
