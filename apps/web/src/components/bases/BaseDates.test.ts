/** Moving rows in a calendar and a timeline: with a mouse, a finger, the keyboard and the dialog. */
import { type DOMWrapper, type VueWrapper, enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { defineComponent, h, ref } from 'vue'
import { type Json, addDays } from '@kawaii-wiki/core'
import type { BaseDetail, BaseQueryAnswer, BaseRowView, BaseView } from '@/lib/api'
import { type BaseState, useBase } from '@/composables/useBase'
import BaseCalendar from './BaseCalendar.vue'
import BaseTimeline from './BaseTimeline.vue'

const bases = vi.hoisted(() => ({ get: vi.fn(), view: vi.fn(), query: vi.fn(), updateRow: vi.fn(), addRow: vi.fn() }))
const toast = vi.hoisted(() => ({ error: vi.fn(), show: vi.fn() }))
vi.mock('@/lib/api', async (original) => ({ ...await original<typeof import('@/lib/api')>(), Api: { bases } }))
vi.mock('@/lib/realtime', () => ({ onAccessChange: () => () => {}, onBaseEvent: () => () => {}, onWikiEvent: () => () => {} }))
vi.mock('@/composables/useToast', () => ({ useToast: () => toast }))
const { ApiClientError } = await import('@/lib/api')

const none = { users: {}, pages: {}, files: {} }
type Values = Record<string, Json>

/** A server that holds the values of rows and refuses a write over values that the writer has not seen. */
const server = {
  rows: new Map<string, { values: Values; canEdit: boolean }>(),
  /** Answers that wait to be let go. `null`: answers come at once. */
  held: null as (() => void)[] | null,
  failNext: false,
  row(id: string): BaseRowView {
    const { values, canEdit } = this.rows.get(id)!
    return { id, path: `plan/${id}`, title: id.toUpperCase(), icon: '', values: { ...values }, version: 1, canEdit, createdAt: 0, updatedAt: 0 } as unknown as BaseRowView
  },
  async write(id: string, { values, expected }: { values: Values; expected: Values }) {
    if (this.held) await new Promise<void>((resolve) => this.held!.push(resolve))
    if (this.failNext) {
      this.failNext = false
      throw new ApiClientError('No connection', 'network', 0)
    }
    const current = this.rows.get(id)!.values
    for (const [key, value] of Object.entries(expected)) {
      if (JSON.stringify(current[key] ?? null) !== JSON.stringify(value)) throw new ApiClientError('Somebody changed this cell', 'conflict', 409)
    }
    for (const [key, value] of Object.entries(values)) {
      if (value === null) delete current[key]
      else current[key] = value
    }
    return { row: this.row(id), references: none }
  },
}

/** Lets everything that waits arrive, also what is sent because of an answer. */
const settle = async (): Promise<void> => {
  for (let round = 0; round < 50; round += 1) {
    server.held?.splice(0).forEach((resolve) => resolve())
    await vi.advanceTimersByTimeAsync(10)
    await flushPromises()
  }
}
const later = async (ms: number): Promise<void> => { await vi.advanceTimersByTimeAsync(ms); await flushPromises() }

enableAutoUnmount(afterEach)

const open = async (type: 'calendar' | 'timeline', config: BaseView['config'] = {}) => {
  const properties = [{ id: 'when', name: 'When', type: 'date', config: {} }, { id: 'until', name: 'Until', type: 'date', config: {} }]
  const view = { id: 'v', name: 'V', type, config: { date: 'when', ...config }, version: 1, embedded: false } as unknown as BaseView
  const base = { id: 'b', name: 'Plan', version: 1, canEdit: false, page: { path: 'plan' }, properties, views: [view] } as unknown as BaseDetail
  bases.get.mockResolvedValue(base)
  bases.view.mockResolvedValue({ base, view })
  const opened: string[] = []
  /** Off while another view of the Base is looked at. */
  const shown = ref(true)
  let state!: BaseState
  const wrapper = mount(defineComponent({
    setup() {
      state = useBase(() => ({ base: 'b' }))
      const component = type === 'calendar' ? BaseCalendar : BaseTimeline
      return () => shown.value && state.view.value && state.answer.value ? h(component, { state, onOpen: (row: BaseRowView) => opened.push(row.id) }) : h('div')
    },
  }), { attachTo: document.body, global: { stubs: { RouterLink: true } } })
  await flushPromises()
  return { wrapper, opened, state, shown }
}

const chip = (wrapper: VueWrapper, id: string): DOMWrapper<HTMLElement> => wrapper.find<HTMLElement>(`[data-week] [data-row="${id}"]`)
const bar = (wrapper: VueWrapper, id: string): DOMWrapper<HTMLElement> => wrapper.find<HTMLElement>(`[data-bar="${id}"]`)
const press = async (target: DOMWrapper<Element>, key: string, more: object = { shiftKey: true }): Promise<void> => {
  await target.trigger('keydown', { key, ...more })
  await flushPromises()
}
const pointer = (target: EventTarget, type: string, at: { x?: number; y?: number; kind?: string } = {}): void => {
  target.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, button: 0, isPrimary: true, pointerId: 1, pointerType: at.kind ?? 'mouse', clientX: at.x ?? 0, clientY: at.y ?? 0 }))
}
const undoButton = (wrapper: VueWrapper) => wrapper.findAll('[role="status"] button').find((button) => button.text().startsWith('Undo'))
const sent = (): unknown[] => bases.updateRow.mock.calls.map(([, id, body]) => [id, body])
const value = (id: string): Json | undefined => server.rows.get(id)!.values.when
/** The calendar puts a dragged row on the cell below the pointer, which happy-dom cannot find. */
const under = (wrapper: VueWrapper, day: () => string | null): void => {
  document.elementFromPoint = () => day() ? wrapper.element.querySelector(`[data-cell="${day()}"]`) : document.body
}

beforeEach(() => {
  vi.resetAllMocks()
  vi.useFakeTimers()
  vi.setSystemTime(new Date('2027-03-15T12:00:00Z'))
  server.held = null
  server.failNext = false
  server.rows = new Map<string, { values: Values; canEdit: boolean }>([
    ['a', { values: { when: { start: '2027-03-10' } }, canEdit: true }],
    ['b', { values: { when: { start: '2027-03-16', end: '2027-03-18' } }, canEdit: true }],
    ['locked', { values: { when: { start: '2027-03-20' } }, canEdit: false }],
  ])
  bases.query.mockImplementation(async () => ({ rows: [...server.rows.keys()].map((id) => server.row(id)), cursor: null, total: server.rows.size, references: none, aggregates: [] } as unknown as BaseQueryAnswer))
  bases.updateRow.mockImplementation((_base: string, id: string, body: { values: Values; expected: Values }) => server.write(id, body))
})
afterEach(() => vi.useRealTimers())

describe('a calendar', () => {
  test('moves a row with Shift and the arrows, keeps the focus on it, and takes it back', async () => {
    const { wrapper } = await open('calendar')
    chip(wrapper, 'a').element.focus()
    await press(chip(wrapper, 'a'), 'ArrowRight')
    await later(0)
    expect(value('a')).toEqual({ start: '2027-03-11' })
    expect(chip(wrapper, 'a').attributes('data-day')).toBe('2027-03-11')
    expect(document.activeElement).toBe(chip(wrapper, 'a').element)
    expect(wrapper.find('[role="status"]').text()).toContain('Moved “A” from Mar 10, 2027 to Mar 11, 2027.')

    await later(2_000)
    await press(chip(wrapper, 'a'), 'ArrowDown')
    expect(value('a')).toEqual({ start: '2027-03-18' })

    await undoButton(wrapper)!.trigger('click')
    await settle()
    expect(value('a')).toEqual({ start: '2027-03-11' })
    expect(wrapper.find('[role="status"]').text()).toContain('Put “A” back on Mar 11, 2027.')
    await press(chip(wrapper, 'a'), 'z', { ctrlKey: true })
    await settle()
    expect(value('a')).toEqual({ start: '2027-03-10' })
    expect(undoButton(wrapper)).toBeUndefined()
    expect(toast.error).not.toHaveBeenCalled()
  })

  test('sends presses that come faster than the answers after one another, and takes them back together', async () => {
    const { wrapper } = await open('calendar')
    server.held = []
    for (let step = 0; step < 5; step += 1) await press(chip(wrapper, 'a'), 'ArrowRight')
    expect(chip(wrapper, 'a').attributes('data-day')).toBe('2027-03-15')
    expect(bases.updateRow).toHaveBeenCalledTimes(1)
    await settle()
    expect(sent()).toEqual([
      ['a', { values: { when: { start: '2027-03-11' } }, expected: { when: { start: '2027-03-10' } } }],
      ['a', { values: { when: { start: '2027-03-15' } }, expected: { when: { start: '2027-03-11' } } }],
    ])
    expect(toast.error).not.toHaveBeenCalled()
    await undoButton(wrapper)!.trigger('click')
    await settle()
    expect(value('a')).toEqual({ start: '2027-03-10' })
  })

  test('does not write over what somebody else did, and shows it', async () => {
    const { wrapper } = await open('calendar')
    server.rows.get('a')!.values.when = { start: '2027-03-25' }
    await press(chip(wrapper, 'a'), 'ArrowRight')
    await settle()
    expect(value('a')).toEqual({ start: '2027-03-25' })
    expect(chip(wrapper, 'a').attributes('data-day')).toBe('2027-03-25')
    expect(undoButton(wrapper)).toBeUndefined()
    // One message, which says why: no second one covers it.
    expect(wrapper.find('[role="status"]').text()).toContain('The new dates of “A” were not saved. Somebody changed this cell')
    expect(toast.error).not.toHaveBeenCalled()
  })

  test('takes back only its own last move when somebody else came in between', async () => {
    const { wrapper, state } = await open('calendar')
    await press(chip(wrapper, 'a'), 'ArrowRight')
    await settle()
    server.rows.get('a')!.values.when = { start: '2027-03-23' }
    state.showDates('2027-03-02')
    await flushPromises()
    await press(chip(wrapper, 'a'), 'ArrowRight')
    await undoButton(wrapper)!.trigger('click')
    await settle()
    expect(value('a')).toEqual({ start: '2027-03-23' })
  })

  test('puts a row back when saving fails, also with a second press waiting', async () => {
    const { wrapper } = await open('calendar')
    server.held = []
    server.failNext = true
    await press(chip(wrapper, 'a'), 'ArrowRight')
    await press(chip(wrapper, 'a'), 'ArrowRight')
    await settle()
    expect(value('a')).toEqual({ start: '2027-03-10' })
    expect(chip(wrapper, 'a').attributes('data-day')).toBe('2027-03-10')
    expect(bases.updateRow).toHaveBeenCalledTimes(1)
    expect(wrapper.find('[role="status"]').text()).toContain('The new dates of “A” were not saved. Check the connection and move it again.')
    expect(toast.error).not.toHaveBeenCalled()
  })

  test('follows a row into the next month', async () => {
    server.rows.get('a')!.values.when = { start: '2027-03-31' }
    const { wrapper } = await open('calendar')
    chip(wrapper, 'a').element.focus()
    await press(chip(wrapper, 'a'), 'ArrowDown')
    await settle()
    expect(wrapper.find('h3').text()).toBe('April 2027')
    expect(chip(wrapper, 'a').attributes('data-day')).toBe('2027-04-07')
    expect(document.activeElement).toBe(chip(wrapper, 'a').element)
  })

  test('drags a row with a mouse, by the day it was taken on', async () => {
    const { wrapper, opened } = await open('calendar')
    under(wrapper, () => '2027-03-03')
    // The bar lies from Tuesday the 16th on: a week 700 pixels wide, taken on its Wednesday.
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({ left: 0, width: 700 } as DOMRect)
    const second = chip(wrapper, 'b').element
    pointer(second, 'pointerdown', { x: 250 })
    pointer(second, 'pointermove', { x: 40 })
    await flushPromises()
    expect(wrapper.find('[data-cell="2027-03-02"]').classes()).toContain('outline')
    expect(wrapper.find('[data-cell="2027-03-04"]').classes()).toContain('outline')
    expect(wrapper.find('[data-cell="2027-03-05"]').classes()).not.toContain('outline')
    pointer(second, 'pointerup', { x: 40 })
    second.click()
    await settle()
    expect(value('b')).toEqual({ start: '2027-03-02', end: '2027-03-04' })
    expect(opened).toEqual([])
    expect(wrapper.find('.outline').exists()).toBe(false)
  })

  test('opens a row on a click, and moves nothing on Escape, outside the month or without the right to', async () => {
    const { wrapper, opened } = await open('calendar')
    let day: string | null = '2027-03-25'
    under(wrapper, () => day)
    const a = chip(wrapper, 'a').element
    pointer(a, 'pointerdown')
    pointer(a, 'pointerup')
    a.click()
    expect(opened).toEqual(['a'])

    await later(0)
    pointer(a, 'pointerdown')
    pointer(a, 'pointermove', { x: 40 })
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
    pointer(a, 'pointerup', { x: 40 })

    day = null
    await later(0)
    pointer(a, 'pointerdown')
    pointer(a, 'pointermove', { x: 40 })
    pointer(a, 'pointerup', { x: 40 })

    day = '2027-03-25'
    const locked = chip(wrapper, 'locked').element
    pointer(locked, 'pointerdown')
    pointer(locked, 'pointermove', { x: 40 })
    pointer(locked, 'pointerup', { x: 40 })
    await press(chip(wrapper, 'locked'), 'ArrowRight')
    await settle()
    expect(bases.updateRow).not.toHaveBeenCalled()
  })

  test('lets a finger scroll, and drags it only after it has rested', async () => {
    const { wrapper, opened } = await open('calendar')
    under(wrapper, () => '2027-03-12')
    const a = chip(wrapper, 'a').element
    pointer(a, 'pointerdown', { kind: 'touch' })
    pointer(a, 'pointermove', { kind: 'touch', y: 30 })
    await later(600)
    pointer(a, 'pointermove', { kind: 'touch', y: 60 })
    pointer(a, 'pointerup', { kind: 'touch', y: 60 })
    expect(bases.updateRow).not.toHaveBeenCalled()

    pointer(a, 'pointerdown', { kind: 'touch' })
    await later(400)
    const scroll = new Event('touchmove', { bubbles: true, cancelable: true })
    a.dispatchEvent(scroll)
    expect(scroll.defaultPrevented).toBe(true)
    pointer(a, 'pointermove', { kind: 'touch', x: 60 })
    pointer(a, 'pointerup', { kind: 'touch', x: 60 })
    await settle()
    expect(value('a')).toEqual({ start: '2027-03-12' })
    expect(opened).toEqual([])
  })

  test('changes a date in a dialog, from the list that narrow screens show', async () => {
    const { wrapper } = await open('calendar')
    expect(wrapper.find('li [data-dates="locked"]').exists()).toBe(false)
    await wrapper.find('[data-dates="a"]').trigger('click')
    const dialog = document.querySelector('[role="dialog"]')!
    const first = dialog.querySelector<HTMLInputElement>('input[type="date"]')!
    first.value = '2027-03-24'
    first.dispatchEvent(new Event('input'))
    await flushPromises()
    dialog.querySelector('form')!.dispatchEvent(new Event('submit', { cancelable: true }))
    await settle()
    expect(value('a')).toEqual({ start: '2027-03-24' })
    expect(document.querySelector('[role="dialog"]')).toBeNull()
    expect(document.activeElement?.getAttribute('data-dates')).toBe('a')
  })

  test('keeps the last day where it is while the first is typed', async () => {
    const { wrapper } = await open('calendar')
    await wrapper.find('[data-dates="b"]').trigger('click')
    const [first, last] = document.querySelectorAll<HTMLInputElement>('[role="dialog"] input[type="date"]')
    // What a date field holds while "12/01" is typed into it, one digit after the other.
    for (const typed of ['2027-01-16', '2027-12-16', '2027-03-01']) {
      first!.value = typed
      first!.dispatchEvent(new Event('input'))
      await flushPromises()
      expect(last!.value).toBe('2027-03-18')
    }
    document.querySelector('[role="dialog"] form')!.dispatchEvent(new Event('submit', { cancelable: true }))
    await settle()
    expect(value('b')).toEqual({ start: '2027-03-01', end: '2027-03-18' })
  })

  test('takes a drag back with Ctrl+Z right after it', async () => {
    const { wrapper } = await open('calendar')
    under(wrapper, () => '2027-03-12')
    const a = chip(wrapper, 'a').element
    pointer(a, 'pointerdown')
    pointer(a, 'pointermove', { x: 40 })
    pointer(a, 'pointerup', { x: 40 })
    await settle()
    expect(document.activeElement).toBe(chip(wrapper, 'a').element)
    document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key: 'z', ctrlKey: true, bubbles: true }))
    await settle()
    expect(value('a')).toEqual({ start: '2027-03-10' })
  })

  test('says whose move the button takes back after the first, and can be closed', async () => {
    const { wrapper } = await open('calendar')
    await press(chip(wrapper, 'a'), 'ArrowRight')
    await later(2_000)
    await press(chip(wrapper, 'b'), 'ArrowRight')
    await settle()
    expect(undoButton(wrapper)!.text()).toBe('Undo move')
    await undoButton(wrapper)!.trigger('click')
    await settle()
    expect(undoButton(wrapper)!.text()).toBe('Undo the move of “A”')
    await wrapper.find('[role="status"] button[aria-label="Close"]').trigger('click')
    expect(wrapper.find('[role="status"]').text()).toBe('')
  })

  test('names a row of several days once in the list and draws one bar for it, and goes to today in the list', async () => {
    const { wrapper } = await open('calendar')
    expect(wrapper.findAll('[data-dates="b"]')).toHaveLength(1)
    expect(wrapper.findAll('[data-list-day] [data-row="b"]')).toHaveLength(1)
    expect(wrapper.findAll('[data-week] [data-row="b"]')).toHaveLength(1)
    expect(chip(wrapper, 'b').attributes('style')).toContain('grid-column: 2 / span 3')
    const scrolled: string[] = []
    Object.defineProperty(HTMLElement.prototype, 'offsetParent', { configurable: true, get: () => document.body })
    HTMLElement.prototype.scrollIntoView = function (this: HTMLElement) { scrolled.push((this.dataset.listDay ?? this.dataset.week)!) }
    await wrapper.findAll('button').find((button) => button.text() === 'Today')!.trigger('click')
    await settle()
    // Nothing is on the 15th, which is today: it is named all the same, and its week, a Monday's, is gone to.
    expect(wrapper.get('[data-list-day="2027-03-15"]').text()).toContain('Nothing on this day')
    expect(scrolled).toEqual(['2027-03-15'])
    delete (HTMLElement.prototype as { offsetParent?: unknown }).offsetParent
  })

  test('turns the month while a row is held over "next month", and drops it on a day there', async () => {
    const { wrapper } = await open('calendar')
    const a = chip(wrapper, 'a').element
    let over: string = '[data-turn="1"]'
    document.elementFromPoint = () => wrapper.element.querySelector(over)
    pointer(a, 'pointerdown')
    pointer(a, 'pointermove', { x: 40 })
    await later(600)
    expect(wrapper.find('h3').text()).toBe('March 2027')
    await later(200)
    expect(wrapper.find('h3').text()).toBe('April 2027')
    // The chip that was taken has left the page with its month: the browser tells of the pointer elsewhere.
    over = '[data-cell="2027-04-05"]'
    pointer(document.body, 'pointermove', { x: 80 })
    await later(3000)
    expect(wrapper.find('h3').text()).toBe('April 2027')
    pointer(document.body, 'pointerup', { x: 80 })
    await settle()
    expect(value('a')).toEqual({ start: '2027-04-05' })
    expect(chip(wrapper, 'a').attributes('data-day')).toBe('2027-04-05')
  })

  test('goes back to the month a drag began in when it is given up', async () => {
    const { wrapper } = await open('calendar')
    const a = chip(wrapper, 'a').element
    document.elementFromPoint = () => wrapper.element.querySelector('[data-turn="1"]')
    pointer(a, 'pointerdown')
    pointer(a, 'pointermove', { x: 40 })
    await later(800)
    expect(wrapper.find('h3').text()).toBe('April 2027')
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
    await settle()
    expect(wrapper.find('h3').text()).toBe('March 2027')
    expect(bases.updateRow).not.toHaveBeenCalled()
  })

  test('turns no more once the row is let go', async () => {
    const { wrapper } = await open('calendar')
    const a = chip(wrapper, 'a').element
    document.elementFromPoint = () => wrapper.element.querySelector('[data-turn="-1"]')
    pointer(a, 'pointerdown')
    pointer(a, 'pointermove', { x: 40 })
    await flushPromises()
    pointer(a, 'pointerup', { x: 40 })
    await later(3000)
    expect(wrapper.find('h3').text()).toBe('March 2027')
    expect(bases.updateRow).not.toHaveBeenCalled()
  })

  test('can still take a move back after another view was looked at', async () => {
    const { wrapper, shown } = await open('calendar')
    await press(chip(wrapper, 'a'), 'ArrowRight')
    await settle()
    shown.value = false
    await flushPromises()
    shown.value = true
    await flushPromises()
    await undoButton(wrapper)!.trigger('click')
    await settle()
    expect(value('a')).toEqual({ start: '2027-03-10' })
  })

  test('scrolls the page under a drag towards its bottom, not under one to the side', async () => {
    const { wrapper } = await open('calendar')
    const scrolled = vi.fn()
    const scroller = (document.scrollingElement ?? document.documentElement) as HTMLElement
    scroller.scrollBy = scrolled
    under(wrapper, () => '2027-03-12')
    const a = chip(wrapper, 'a').element
    pointer(a, 'pointerdown', { y: window.innerHeight - 40 })
    pointer(a, 'pointermove', { x: 40, y: window.innerHeight - 40 })
    await later(200)
    expect(scrolled).not.toHaveBeenCalled()
    pointer(a, 'pointermove', { x: 40, y: window.innerHeight - 10 })
    await later(200)
    expect(scrolled).toHaveBeenCalledWith(0, expect.any(Number))
    expect(scrolled.mock.calls[0]![1]).toBeGreaterThan(0)
    pointer(a, 'pointerup', { x: 40, y: window.innerHeight - 10 })
    await settle()
    const calls = scrolled.mock.calls.length
    await later(500)
    expect(scrolled.mock.calls.length).toBe(calls)
  })

  test('says that a move is being saved until the server has it', async () => {
    const { wrapper } = await open('calendar')
    server.held = []
    await press(chip(wrapper, 'a'), 'ArrowRight')
    expect(wrapper.find('[role="status"]').text()).toContain('(Saving…)')
    await settle()
    expect(wrapper.find('[role="status"]').text()).not.toContain('(Saving…)')
  })

  test('says nothing about dragging where no row can be moved', async () => {
    for (const row of server.rows.values()) row.canEdit = false
    const { wrapper } = await open('calendar')
    expect(wrapper.text()).not.toContain('Drag a row')
  })
})

describe('a timeline', () => {
  /** A track of ten pixels a day. */
  const tenPixelsADay = (): void => {
    // Five weeks are shown.
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({ width: 350 } as DOMRect)
  }
  const drag = (target: Element, days: number): void => {
    pointer(target, 'pointerdown', { x: 100 })
    pointer(target, 'pointermove', { x: 100 + days * 10 })
    pointer(target, 'pointerup', { x: 100 + days * 10 })
  }
  const edge = (wrapper: VueWrapper, id: string, side: 'start' | 'end'): Element =>
    bar(wrapper, id).element.parentElement!.querySelector(`[data-edge="${side}"]`)!

  test('moves a bar, and each of its ends', async () => {
    tenPixelsADay()
    const { wrapper, opened } = await open('timeline')
    drag(bar(wrapper, 'b').element, 3)
    await settle()
    expect(value('b')).toEqual({ start: '2027-03-19', end: '2027-03-21' })
    drag(edge(wrapper, 'b', 'start'), -2)
    await settle()
    expect(value('b')).toEqual({ start: '2027-03-17', end: '2027-03-21' })
    drag(edge(wrapper, 'b', 'end'), -20)
    await settle()
    expect(value('b')).toEqual({ start: '2027-03-17' })
    expect(opened).toEqual([])
    expect(bar(wrapper, 'locked').element.parentElement!.querySelector('[data-edge]')).toBeNull()
  })

  test('moves by whole weeks in a year, where a day is too narrow to hit', async () => {
    // A track of one pixel a day.
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({ width: 365 } as DOMRect)
    const { wrapper, state } = await open('timeline')
    state.showDates('2027-03-15', 'year')
    await flushPromises()
    const a = bar(wrapper, 'a').element
    pointer(a, 'pointerdown', { x: 100 })
    pointer(a, 'pointermove', { x: 110 })
    await flushPromises()
    expect(wrapper.find('[data-landing]').text()).toBe('Mar 17, 2027')
    pointer(a, 'pointerup', { x: 110 })
    await settle()
    expect(value('a')).toEqual({ start: '2027-03-17' })
    expect(wrapper.find('[data-landing]').exists()).toBe(false)
  })

  test('writes the second date property of the view', async () => {
    tenPixelsADay()
    const { wrapper } = await open('timeline', { endDate: 'until' })
    drag(edge(wrapper, 'a', 'end'), 4)
    await settle()
    expect(server.rows.get('a')!.values).toEqual({ when: { start: '2027-03-10' }, until: { start: '2027-03-14' } })
    expect(wrapper.find('[data-dates="a"]').text()).toContain('3/10 – 3/14')
    expect(wrapper.find('[data-dates="a"]').attributes('title')).toBe('Mar 10, 2027 – Mar 14, 2027')
    await undoButton(wrapper)!.trigger('click')
    await settle()
    expect(server.rows.get('a')!.values).toEqual({ when: { start: '2027-03-10' } })
  })

  test('moves a bar with the keyboard out of the period and follows it', async () => {
    // The last day of the five weeks that begin a week before today.
    server.rows.get('a')!.values.when = { start: '2027-04-11' }
    const { wrapper } = await open('timeline')
    bar(wrapper, 'a').element.focus()
    await press(bar(wrapper, 'a'), 'ArrowRight')
    await settle()
    expect(wrapper.find('h3').text()).toBe('Apr 5, 2027 – May 9, 2027')
    expect(value('a')).toEqual({ start: '2027-04-12' })
    expect(document.activeElement).toBe(bar(wrapper, 'a').element)
  })
})

const generator = (seed: number) => {
  let state = seed
  return (limit: number): number => {
    state = (state * 48_271 + 11) % 2_147_483_647
    return state % limit
  }
}
const seeds = (): number[] => {
  const chosen = process.env.KAWAII_WIKI_TEST_SEED
  return chosen ? [Number(chosen)] : Array.from({ length: 15 }, () => Math.floor(Math.random() * 100_000) + 1)
}
const ARROWS = [['ArrowLeft', -1], ['ArrowRight', 1], ['ArrowUp', -7], ['ArrowDown', 7]] as const
const start = (): string => (value('a') as { start: string }).start

/** Presses a key on the row, turning to its month first where it is not on screen. */
const nudge = async (wrapper: VueWrapper, state: BaseState, key: string): Promise<void> => {
  if (!chip(wrapper, 'a').exists()) {
    state.showDates(state.findRow('a') ? (state.findRow('a')!.values.when as { start: string }).start : start())
    await flushPromises()
  }
  // Somebody else may have taken it further than this page knows: it is then where the server has it.
  if (!chip(wrapper, 'a').exists()) {
    await settle()
    state.showDates(start())
    await flushPromises()
  }
  expect(chip(wrapper, 'a').exists(), `the row is not on the ${wrapper.find('h3').text()} calendar, the server has ${start()}`).toBe(true)
  await press(chip(wrapper, 'a'), key)
}

/** Whatever goes wrong under a seed names it, so that the same order can be run again. */
const underSeed = async (seed: number, run: () => Promise<void>): Promise<void> => {
  try {
    await run()
  } catch (cause) {
    throw new Error(`KAWAII_WIKI_TEST_SEED=${seed}: ${cause instanceof Error ? cause.message : String(cause)}`, { cause })
  }
}

test('adds up every press and undo in any order, however late the answers come', async () => {
  for (const seed of seeds()) {
    await underSeed(seed, async () => {
      const below = generator(seed)
      server.rows.get('a')!.values.when = { start: '2027-03-15' }
      server.held = []
      const { wrapper, state } = await open('calendar')
      // What should be: the day of the row, and the steps that can be taken back.
      let day = '2027-03-15'
      let steps: { before: string; after: string; at: number }[] = []
      const log: string[] = []
      for (let step = 0; step < 30; step += 1) {
        const kind = below(9)
        if (kind <= 3) {
          const [key, by] = ARROWS[kind]!
          const before = day
          day = addDays(day, by)
          const previous = steps.at(-1)
          const at = Date.now()
          if (previous && at - previous.at < 1_500 && previous.after === before) steps[steps.length - 1] = { before: previous.before, after: day, at }
          else steps = [...steps.slice(-29), { before, after: day, at }]
          await nudge(wrapper, state, key)
        } else if (kind <= 5) {
          const taken = steps.pop()
          if (taken) day = taken.before
          await undoButton(wrapper)?.trigger('click')
          await flushPromises()
        } else if (kind === 6) {
          server.held!.shift()?.()
          await later(5)
        } else {
          await later(kind === 7 ? 2_000 : 100)
        }
        log.push(String(kind))
      }
      await settle()
      const context = `seed ${seed}: ${log.join(' ')}`
      expect(toast.error, context).not.toHaveBeenCalled()
      expect(start(), context).toBe(day)
      expect((state.findRow('a')!.values.when as { start: string }).start, context).toBe(day)
      wrapper.unmount()
    })
  }
}, 120_000)

test('shows what the server has after any order of presses, undos, failures and other people', async () => {
  for (const seed of seeds()) {
    await underSeed(seed, async () => {
      const below = generator(seed)
      server.rows.get('a')!.values.when = { start: '2027-03-15' }
      server.held = []
      server.failNext = false
      const { wrapper, state } = await open('calendar')
      const log: string[] = []
      for (let step = 0; step < 30; step += 1) {
        const kind = below(9)
        if (kind <= 3) {
          await nudge(wrapper, state, ARROWS[kind]![0])
        } else if (kind === 4) {
          await undoButton(wrapper)?.trigger('click')
        } else if (kind === 5) {
          server.held!.shift()?.()
          await later(5)
        } else if (kind === 6) {
          server.failNext = true
        } else if (kind === 7) {
          server.rows.get('a')!.values.when = { start: addDays('2027-03-01', below(31)) }
        } else {
          await later(2_000)
        }
        log.push(String(kind))
      }
      await settle()
      server.held = null
      server.failNext = false
      const context = `seed ${seed}: ${log.join(' ')}`
      // Two more presses: the first may find that somebody else was there, and reads what they did.
      await nudge(wrapper, state, 'ArrowRight')
      await settle()
      const before = start()
      await nudge(wrapper, state, 'ArrowRight')
      await settle()
      expect(start(), context).toBe(addDays(before, 1))
      expect((state.findRow('a')!.values.when as { start: string }).start, context).toBe(start())
      wrapper.unmount()
    })
  }
}, 120_000)

test('follows a row back to where an undo puts it', async () => {
  const { wrapper, state } = await open('calendar')
  state.showDates('2027-03-15')
  await press(chip(wrapper, 'a'), 'ArrowRight')
  await settle()
  state.showDates('2027-06-01')
  await flushPromises()
  expect(chip(wrapper, 'a').exists()).toBe(false)
  await undoButton(wrapper)!.trigger('click')
  await settle()
  expect(wrapper.find('h3').text()).toBe('March 2027')
  expect(document.activeElement).toBe(chip(wrapper, 'a').element)
})
