import { afterEach, describe, expect, test, vi } from 'vitest'
import type { BaseProperty, DateInterval, ViewConfig } from '@kawaii-wiki/core'
import {
  aggregateText, conditionsIn, dateValueText, groupText, itemsIn, newId, numberText, orderedColumns, settingsFromLink, starterProperties,
  valueAfterMove, valueForGroup, valueLabel, viewLink,
} from './bases'

const property = (type: string, config: BaseProperty['config'] = {}, id = 'p'): BaseProperty => ({ id, name: 'Name', type, config, position: 'a', version: 1 } as unknown as BaseProperty)
const none = { users: {}, pages: {}, files: {} }
const options = [{ id: 'a', name: 'Open', color: 'blue' as const }, { id: 'b', name: 'Done', color: 'green' as const }]

afterEach(() => vi.unstubAllGlobals())

describe('values as text', () => {
  test('numbers follow the format of their property', () => {
    expect(numberText(1234.5)).toBe('1234.5')
    expect(numberText(1234.5, { numberFormat: 'comma' })).toBe('1,234.5')
    expect(numberText(12, { numberFormat: 'percent', precision: 1 })).toBe('12.0%')
    expect(numberText(1200, { numberFormat: 'currency', currency: 'JPY' })).toBe('¥1,200')
  })

  test('a day is the same day everywhere', () => {
    expect(dateValueText({ start: '2027-02-03' })).toBe('Feb 3, 2027')
    expect(dateValueText({ start: '2027-02-03', end: '2027-02-05' })).toBe('Feb 3, 2027 – Feb 5, 2027')
  })

  test('what is gone or hidden is said, not left out', () => {
    const page = property('page')
    const references = { ...none, pages: { seen: { path: 'seen', title: 'Seen', icon: '' } } }
    expect(itemsIn(page, ['seen', 'hidden'], references)).toEqual([
      { id: 'seen', text: 'Seen', href: '/seen' }, { id: 'hidden', text: expect.stringMatching(/./), missing: true },
    ])
    expect(valueLabel(property('select', { options }), 'a', none)).toBe('Open')
    expect(valueLabel(property('select', { options }), 'deleted', none)).toBe('deleted')
    expect(valueLabel(property('text'), null, none)).toBe('')
    expect(valueLabel(property('from_the_future'), { x: 1 }, none)).toBe('{"x":1}')
    // A column that was just turned into dates can still show the text that it held.
    expect(valueLabel(property('date'), '2026-12-31', none)).toBe('2026-12-31')
  })

  test('totals are rounded for reading', () => {
    expect(aggregateText(property('number'), 'average', 1 / 3)).toBe('0.33')
    expect(aggregateText(property('number'), 'percent_empty', 0.256)).toBe('25.6%')
    expect(aggregateText(property('date'), 'earliest', '2027-02-03')).toBe('Feb 3, 2027')
    expect(aggregateText(property('number'), 'sum', null)).toBe('–')
  })
})

test('columns come in the order of the view, new properties at the end', () => {
  const [a, b, c] = ['a', 'b', 'c'].map((id) => property('text', {}, id)) as [BaseProperty, BaseProperty, BaseProperty]
  const config: ViewConfig = { columns: [{ property: 'c', width: 90 }, { property: 'gone' }, { property: 'a', hidden: true }] }
  expect(orderedColumns([a, b, c], config)).toEqual([{ property: c, hidden: false, width: 90 }, { property: a, hidden: true }, { property: b, hidden: false }])
})

describe('groups', () => {
  test('a new row gets the value of its group', () => {
    expect(valueForGroup(property('status'), 'a')).toBe('a')
    expect(valueForGroup(property('person'), 'ann')).toEqual(['ann'])
    expect(valueForGroup(property('person'), null)).toBeNull()
    expect(valueForGroup(property('checkbox'), 'true')).toBe(true)
    expect(valueForGroup(property('text'), 'x')).toBeUndefined()
  })

  test('moving a card replaces one of several people and keeps the others', () => {
    const people = property('person')
    expect(valueAfterMove(people, ['ann', 'bob'], 'ann', 'cid')).toEqual(['bob', 'cid'])
    expect(valueAfterMove(people, ['ann', 'bob'], 'ann', 'bob')).toEqual(['bob'])
    expect(valueAfterMove(people, ['ann'], 'ann', null)).toBeNull()
    expect(valueAfterMove(property('person', { multiple: false }), ['ann'], 'ann', 'bob')).toEqual(['bob'])
    expect(valueAfterMove(property('select', { options }), 'a', 'a', null)).toBeNull()
  })

  test('are named by their value', () => {
    expect(groupText(property('select', { options }), 'b', none)).toBe('Done')
    expect(groupText(property('select', { options }), null, none)).toContain('Name')
  })

  test('of dates are named by how long they are, not only by their first day', () => {
    const date = property('date')
    expect(['day', 'week', 'month', 'year'].map((interval) => groupText(date, '2026-09-28', none, interval as DateInterval)))
      .toEqual(['Sep 28, 2026', 'Week of Sep 28, 2026', 'September 2026', '2026'])
  })
})

test('counts the conditions of nested groups', () => {
  const one = { property: 'p', operator: 'empty' as const }
  expect(conditionsIn(undefined)).toBe(0)
  expect(conditionsIn({ and: [one, { or: [one, one] }] })).toBe(3)
})

describe('links to a view', () => {
  test('carry settings that are not saved, in any language', () => {
    const draft: ViewConfig = { filter: { property: 'p', operator: 'contains', value: '予定 🎉 a+b/c?' } }
    const link = new URL(viewLink('plan', { id: 'v1' }, draft), 'https://wiki.test')
    expect(link.pathname).toBe('/plan')
    expect(link.searchParams.get('view')).toBe('v1')
    expect(settingsFromLink(link.searchParams.get('settings'))).toEqual(draft)
    expect(viewLink('plan', { id: 'v1' }, null)).toBe('/plan?view=v1')
  })

  test('with broken settings show the view as it is saved', () => {
    for (const broken of [undefined, ['a'], '%%%', 'bm90IGpzb24', btoa('[1]'), btoa('null'), 'a'.repeat(20_001)]) expect(settingsFromLink(broken)).toBeNull()
  })
})

test('ids do not need a secure context', () => {
  vi.stubGlobal('crypto', { getRandomValues: crypto.getRandomValues.bind(crypto) })
  expect(newId()).toMatch(/^[0-9a-f]{24}$/)
  const [status] = starterProperties()
  const config = status!.config as { options: { id: string }[]; default: string }
  expect(new Set(config.options.map(({ id }) => id)).size).toBe(3)
  expect(config.default).toBe(config.options[0]!.id)
})
