import { describe, expect, test } from 'vitest'
import { type BaseProperty, type Json, addDays } from '@kawaii-wiki/core'
import type { BaseRowView } from './api'
import { canMoveDates, datesOnDays, movedDates, resizedDates } from './baseDates'
import { daysBetween, rowDays } from './baseLayouts'

const property = (id: string, type: BaseProperty['type'] = 'date'): BaseProperty => ({ id, name: id, type, config: {} })
const date = property('when')
const until = property('until')
const row = (values: Record<string, Json>, canEdit = true): BaseRowView => ({ id: 'r', title: 'R', values, canEdit, createdAt: 0, updatedAt: 0 } as unknown as BaseRowView)
const after = (before: BaseRowView, values: Record<string, Json> | null): BaseRowView => row({ ...before.values, ...values })
const days = (of: BaseRowView, end?: BaseProperty, zone = 'UTC') => rowDays(of, date, end, zone)

describe('moving a row by days', () => {
  test('keeps its length, its time of day and its time zone', () => {
    const timed = row({ when: { start: '2027-03-30T09:30', end: '2027-04-01T17:00', timeZone: 'Asia/Tokyo' } })
    expect(movedDates(timed, date, undefined, 2)).toEqual({ when: { start: '2027-04-01T09:30', end: '2027-04-03T17:00', timeZone: 'Asia/Tokyo' } })
    expect(movedDates(row({ when: { start: '2027-01-01' } }), date, undefined, -1)).toEqual({ when: { start: '2026-12-31' } })
  })

  test('takes a second date property along', () => {
    expect(movedDates(row({ when: { start: '2027-03-01' }, until: { start: '2027-03-05' } }), date, until, 7))
      .toEqual({ when: { start: '2027-03-08' }, until: { start: '2027-03-12' } })
    // An empty one stays empty, and a date that is filled in by itself is not written.
    expect(movedDates(row({ when: { start: '2027-03-01' } }), date, until, 1)).toEqual({ when: { start: '2027-03-02' } })
    expect(movedDates(row({ when: { start: '2027-03-01' } }), date, property('made', 'created_time'), 1)).toEqual({ when: { start: '2027-03-02' } })
  })

  test('changes nothing without days, a date, the right to edit, or with a date nobody writes', () => {
    const dated = row({ when: { start: '2027-03-01' } })
    expect(movedDates(dated, date, undefined, 0)).toBeNull()
    expect(movedDates(row({}), date, undefined, 1)).toBeNull()
    expect(movedDates(row({ when: { start: '2027-03-01' } }, false), date, undefined, 1)).toBeNull()
    expect(canMoveDates(dated, property('made', 'created_time'))).toBe(false)
  })
})

describe('moving one end of a row', () => {
  test('draws a single day out to either side', () => {
    const one = row({ when: { start: '2027-03-10' } })
    expect(resizedDates(one, date, undefined, 'end', 3, 'UTC')).toEqual({ when: { start: '2027-03-10', end: '2027-03-13' } })
    expect(resizedDates(one, date, undefined, 'start', -3, 'UTC')).toEqual({ when: { start: '2027-03-07', end: '2027-03-10' } })
  })

  test('never passes the other end', () => {
    const run = row({ when: { start: '2027-03-10', end: '2027-03-12' } })
    expect(resizedDates(run, date, undefined, 'end', -9, 'UTC')).toEqual({ when: { start: '2027-03-10' } })
    expect(resizedDates(run, date, undefined, 'start', 9, 'UTC')).toEqual({ when: { start: '2027-03-12' } })
    expect(resizedDates(row({ when: { start: '2027-03-10' } }), date, undefined, 'end', -1, 'UTC')).toBeNull()
    expect(resizedDates(row({ when: { start: '2027-03-10' } }), date, undefined, 'start', 1, 'UTC')).toBeNull()
  })

  test('does not leave an end before the start within a day', () => {
    const timed = row({ when: { start: '2027-03-10T15:00', end: '2027-03-12T09:00', timeZone: 'UTC' } })
    expect(resizedDates(timed, date, undefined, 'end', -2, 'UTC')).toEqual({ when: { start: '2027-03-10T15:00', timeZone: 'UTC' } })
  })

  test('writes a second property, and keeps the last day when the first day is drawn out', () => {
    const both = row({ when: { start: '2027-03-10' }, until: { start: '2027-03-12' } })
    expect(resizedDates(both, date, until, 'end', 2, 'UTC')).toEqual({ until: { start: '2027-03-14' } })
    expect(resizedDates(both, date, until, 'start', -2, 'UTC')).toEqual({ when: { start: '2027-03-08' } })
    const open = row({ when: { start: '2027-03-10' } })
    expect(resizedDates(open, date, until, 'start', -2, 'UTC')).toEqual({ when: { start: '2027-03-08' }, until: { start: '2027-03-10' } })
    expect(resizedDates(open, date, until, 'end', 4, 'UTC')).toEqual({ until: { start: '2027-03-14' } })
    expect(resizedDates(open, date, property('made', 'created_time'), 'end', 4, 'UTC')).toBeNull()
  })
})

test('puts a row on chosen days, longer or shorter than before', () => {
  const run = row({ when: { start: '2027-03-10', end: '2027-03-12' } })
  expect(datesOnDays(run, date, undefined, '2027-04-01', '2027-04-01', 'UTC')).toEqual({ when: { start: '2027-04-01' } })
  expect(datesOnDays(run, date, undefined, '2027-03-09', '2027-03-20', 'UTC')).toEqual({ when: { start: '2027-03-09', end: '2027-03-20' } })
  expect(datesOnDays(run, date, undefined, '2027-03-10', '2027-03-12', 'UTC')).toBeNull()
  expect(datesOnDays(run, date, undefined, '2027-03-10', '2027-03-09', 'UTC')).toBeNull()
})

test('covers the same days in every order of moves, whatever the row holds', () => {
  let seed = Number(process.env.KAWAII_WIKI_TEST_SEED ?? Date.now() % 100_000)
  const first = seed
  const below = (limit: number): number => {
    seed = (seed * 48_271 + 11) % 2_147_483_647
    return seed % limit
  }
  const day = (): string => addDays('2027-03-01', below(20) - 10)
  const value = (zone: string | null): Json => {
    const start = day()
    const end = below(2) ? addDays(start, below(5)) : null
    if (!zone) return { start, ...(end && end !== start ? { end } : {}) }
    const at = `T${String(below(12)).padStart(2, '0')}:00`
    return { start: `${start}${at}`, ...(end && end !== start ? { end: `${end}${at}` } : {}), timeZone: zone }
  }

  for (let round = 0; round < 400; round += 1) {
    const zone = below(2) ? 'Asia/Tokyo' : null
    const end = below(2) ? until : undefined
    let current = row({ when: value(zone), ...(end && below(3) ? { until: value(zone) } : {}) })
    let expected = days(current, end, 'Asia/Tokyo')!
    for (let step = 0; step < 8; step += 1) {
      const by = below(15) - 7
      const kind = ['move', 'start', 'end', 'on'][below(4)]!
      let values: Record<string, Json> | null
      if (kind === 'move') {
        values = movedDates(current, date, end, by)
        expected = { from: addDays(expected.from, by), to: addDays(expected.to, by) }
      } else if (kind === 'start') {
        values = resizedDates(current, date, end, 'start', by, 'Asia/Tokyo')
        const from = addDays(expected.from, by)
        expected = { from: from > expected.to ? expected.to : from, to: expected.to }
      } else if (kind === 'end') {
        values = resizedDates(current, date, end, 'end', by, 'Asia/Tokyo')
        const to = addDays(expected.to, by)
        expected = { from: expected.from, to: to < expected.from ? expected.from : to }
      } else {
        const from = day()
        const to = addDays(from, below(6))
        values = datesOnDays(current, date, end, from, to, 'Asia/Tokyo')
        expected = { from, to }
      }
      current = after(current, values)
      const context = `seed ${first}, round ${round}, step ${step}: ${kind} ${by} -> ${JSON.stringify(current.values)}`
      expect(days(current, end, 'Asia/Tokyo'), context).toEqual(expected)
      expect(daysBetween(expected.from, expected.to), context).toBeGreaterThanOrEqual(0)
      // Nothing is stored that the server would refuse or write differently.
      for (const stored of Object.values(current.values) as { start: string; end?: string }[]) {
        if (stored.end !== undefined) expect(stored.end > stored.start, context).toBe(true)
      }
    }
  }
})
