/** Carrying the unfinished rows of one sprint over to the next, and taking it back. */
import { DOMWrapper, enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { computed, defineComponent, h, ref, shallowRef } from 'vue'
import type { BaseProperty, Json, ViewConfig } from '@kawaii-wiki/core'
import { Api, ApiClientError, type BaseRowView } from '@/lib/api'
import type { BaseState } from '@/composables/useBase'
import { useCarryOver } from '@/composables/useCarryOver'
import { carriedValue, likelySprint, obviousSprint, shownSprint, sprintProperties, unfinishedIn } from '@/lib/carryOver'
import BaseCarryOverDialog from './BaseCarryOverDialog.vue'
import BaseCarryOverNotice from './BaseCarryOverNotice.vue'

vi.mock('@/lib/api', () => {
  class ApiClientError extends Error {
    constructor(message: string, readonly kind?: string, readonly status?: number) { super(message) }
  }
  return { ApiClientError, Api: { bases: { query: vi.fn(), updateRow: vi.fn() } } }
})
const bases = vi.mocked(Api.bases)
enableAutoUnmount(afterEach)

const property = (id: string, type: string, config: BaseProperty['config'] = {}, name = id): BaseProperty => ({ id, name, type, config } as unknown as BaseProperty)
const options = [{ id: 's1', name: 'Sprint 1' }, { id: 's2', name: 'Sprint 2' }, { id: 's3', name: 'Sprint 3' }]
const sprint = property('sprint', 'select', { options: options.map((option) => ({ ...option, color: 'gray' })) } as never, 'Sprint')
const state = property('state', 'status', { options: [{ id: 'todo', name: 'To do', group: 'todo' }, { id: 'doing', name: 'Doing', group: 'doing' }, { id: 'done', name: 'Done', group: 'done' }] } as never, 'State')

/** Rows by id, as the server holds them. */
let server: Map<string, { sprint: string; state: string | null; canEdit: boolean }>
/** Rows that the next write of which fails with this status, once. */
let refuse: Map<string, number>
const view = (id: string): BaseRowView => {
  const row = server.get(id)!
  return { id, title: `Task ${id}`, canEdit: row.canEdit, values: { sprint: row.sprint, ...(row.state ? { state: row.state } : {}) } } as unknown as BaseRowView
}

beforeEach(() => {
  vi.resetAllMocks()
  server = new Map()
  refuse = new Map()
  bases.query.mockImplementation(async (_base, body) => {
    const [inSprint] = (body!.filter as { and: { value: string }[] }).and
    const matching = [...server].filter(([, row]) => row.sprint === inSprint!.value && row.state !== 'done').map(([id]) => id)
    // A page at a time, as the server answers.
    const from = Number(body!.cursor ?? 0)
    return { rows: matching.slice(from, from + body!.limit!).map(view), cursor: from + body!.limit! < matching.length ? String(from + body!.limit!) : null } as never
  })
  bases.updateRow.mockImplementation(async (_base, id, body) => {
    const row = server.get(id)!
    const status = refuse.get(id)
    refuse.delete(id)
    if (status) throw new ApiClientError(status === 409 ? 'Changed meanwhile' : 'Unreachable', undefined, status)
    const expected = body.expected as Record<string, Json>
    if ('sprint' in expected && expected.sprint !== row.sprint) throw new ApiClientError('Changed meanwhile', 'conflict', 409)
    if ('state' in expected && expected.state !== row.state) throw new ApiClientError('Changed meanwhile', 'conflict', 409)
    row.sprint = (body.values as Record<string, string>).sprint!
    return { row: view(id), references: { users: {}, pages: {}, files: {} } } as never
  })
})

const stateOf = (config: ViewConfig = {}) => {
  const base = { id: 'b', name: 'Tasks', properties: [sprint, state], canEdit: true, rowLayout: [] }
  const held = { count: 0 }
  const carryOver = useCarryOver({ hold: () => { held.count += 1; return () => { held.count -= 1 } } })
  return {
    base: ref(base), config: shallowRef(config), carryOver, held, rows: computed(() => []), references: ref({ users: {}, pages: {}, files: {} }), keepReferences: () => {},
  } as unknown as BaseState & { held: { count: number } }
}

const open = async (found: BaseState) => {
  const shown = ref(true)
  const wrapper = mount(defineComponent({
    setup: () => () => h('div', [h(BaseCarryOverNotice, { state: found }), shown.value ? h(BaseCarryOverDialog, { state: found, onClose: () => { shown.value = false } }) : null]),
  }), { attachTo: document.body })
  await flushPromises()
  return { wrapper, body: new DOMWrapper(document.body), shown }
}
const choose = async (body: DOMWrapper<HTMLElement>, which: 'from' | 'to', value: string): Promise<void> => {
  await body.get(`[data-carry-${which}]`).setValue(value)
  await flushPromises()
}
const submit = async (body: DOMWrapper<HTMLElement>): Promise<void> => {
  await body.get('form').trigger('submit')
  await flushPromises()
}
const notice = (body: DOMWrapper<HTMLElement>) => body.find('[data-carry-notice]')
const button = (body: DOMWrapper<HTMLElement>, label: string) => body.findAll('button').find((item) => item.text() === label)!
const sprints = (): string[] => [...server].map(([id, row]) => `${id}:${row.sprint}`)

afterEach(() => { document.body.innerHTML = '' })

describe('carrying a sprint over', () => {
  test('names the rows that would move, moves all of them in one step, and takes that back', async () => {
    server = new Map([
      ['a', { sprint: 's1', state: 'todo', canEdit: true }],
      ['b', { sprint: 's1', state: 'done', canEdit: true }],
      ['c', { sprint: 's1', state: null, canEdit: true }],
      ['d', { sprint: 's1', state: 'doing', canEdit: false }],
      ['e', { sprint: 's2', state: 'todo', canEdit: true }],
    ])
    const found = stateOf()
    const { body } = await open(found)
    // There is only one property that can tell the sprint, so it is not asked for. Nothing moves before the sprints are chosen.
    expect(body.find('[data-carry-sprint]').exists()).toBe(false)
    expect(button(body, 'Move rows').attributes('disabled')).toBeDefined()
    expect(bases.query).not.toHaveBeenCalled()
    await choose(body, 'from', 's1')
    // The one that follows is chosen with it.
    expect((body.get('[data-carry-to]').element as HTMLSelectElement).value).toBe('s2')
    expect(body.text()).toContain('2 unfinished rows move:')
    expect(body.text()).toContain('Task a')
    expect(body.text()).not.toContain('Task b')
    expect(body.text()).toContain('1 unfinished row stays: you may not edit it.')

    await submit(body)
    expect(sprints()).toEqual(['a:s2', 'b:s1', 'c:s2', 'd:s1', 'e:s2'])
    expect(notice(body).text()).toContain('Moved 2 rows from "Sprint 1" to "Sprint 2".')
    expect(found.held.count).toBe(0)

    await button(body, 'Undo carry-over').trigger('click')
    await flushPromises()
    expect(sprints()).toEqual(['a:s1', 'b:s1', 'c:s1', 'd:s1', 'e:s2'])
    expect(notice(body).text()).toContain('Moved 2 rows back to "Sprint 1".')
    expect(button(body, 'Undo carry-over')).toBeUndefined()
  })

  test('takes every row along, however many pages they are', async () => {
    server = new Map(Array.from({ length: 450 }, (_, index) => [`r${index}`, { sprint: 's2', state: 'todo', canEdit: true }]))
    const { body } = await open(stateOf({ filter: { property: 'sprint', operator: 'is', value: 's2' } }))
    // The sprint that the view is narrowed to is the one that ends.
    expect((body.get('[data-carry-from]').element as HTMLSelectElement).value).toBe('s2')
    expect(body.text()).toContain('450 unfinished rows move:')
    expect(body.findAll('input[type="checkbox"]')).toHaveLength(450)
    await submit(body)
    expect([...server.values()].every((row) => row.sprint === 's3')).toBe(true)
    expect(bases.updateRow).toHaveBeenCalledTimes(450)
  })

  test('leaves the rows that are unchecked where they are', async () => {
    server = new Map(['a', 'b', 'c'].map((id) => [id, { sprint: 's1', state: 'todo', canEdit: true }]))
    const { body } = await open(stateOf())
    await choose(body, 'from', 's1')
    const boxes = body.findAll<HTMLInputElement>('input[type="checkbox"]')
    expect(boxes.map((box) => box.element.checked)).toEqual([true, true, true])
    for (const box of boxes) await box.setValue(false)
    expect(body.text()).toContain('No row is checked.')
    expect(button(body, 'Move rows').attributes('disabled')).toBeDefined()
    await boxes[0]!.setValue(true)
    await boxes[2]!.setValue(true)
    expect(body.text()).toContain('2 unfinished rows move:')
    await submit(body)
    expect(sprints()).toEqual(['a:s2', 'b:s1', 'c:s2'])
    expect(bases.updateRow).toHaveBeenCalledTimes(2)
  })

  test('says that nothing moved where every row changed meanwhile', async () => {
    server = new Map(['a', 'b'].map((id) => [id, { sprint: 's1', state: 'todo', canEdit: true }]))
    const { body } = await open(stateOf())
    await choose(body, 'from', 's1')
    for (const row of server.values()) row.state = 'done'
    await submit(body)
    expect(notice(body).text()).toContain('No row was moved.')
    expect(notice(body).text()).toContain('2 rows were left as they are.')
    expect(button(body, 'Undo carry-over')).toBeUndefined()
  })

  test('writes over nothing that changed after it was looked at', async () => {
    server = new Map(['a', 'b', 'c'].map((id) => [id, { sprint: 's1', state: 'todo', canEdit: true }]))
    const { body } = await open(stateOf())
    await choose(body, 'from', 's1')
    server.get('a')!.state = 'done'
    server.get('b')!.sprint = 's3'
    await submit(body)
    expect(sprints()).toEqual(['a:s1', 'b:s3', 'c:s2'])
    expect(notice(body).text()).toContain('Moved 1 row from')
    expect(notice(body).text()).toContain('2 rows were left as they are. Changed meanwhile')
    // Moved on by somebody since: taking back leaves it there.
    server.get('c')!.sprint = 's3'
    await button(body, 'Undo carry-over').trigger('click')
    await flushPromises()
    expect(sprints()).toEqual(['a:s1', 'b:s3', 'c:s3'])
    expect(notice(body).text()).toContain('1 row was left as it is.')
  })

  test('stops at a failure that would meet every row, and goes on when it is done again', async () => {
    server = new Map(['a', 'b', 'c', 'd'].map((id) => [id, { sprint: 's1', state: 'todo', canEdit: true }]))
    refuse.set('c', 503)
    const found = stateOf()
    const first = await open(found)
    await choose(first.body, 'from', 's1')
    await submit(first.body)
    expect(sprints()).toEqual(['a:s2', 'b:s2', 'c:s1', 'd:s1'])
    expect(notice(first.body).text()).toContain('2 rows were not moved yet.')

    // The others move with one press, and count with those that moved before.
    await button(first.body, 'Move the other 2 rows').trigger('click')
    await flushPromises()
    expect(sprints()).toEqual(['a:s2', 'b:s2', 'c:s2', 'd:s2'])
    expect(notice(first.body).text()).toContain('Moved 4 rows from')

    // An undo takes back all of them, and one that is interrupted can be asked for again.
    refuse.set('d', 500)
    await button(first.body, 'Undo carry-over').trigger('click')
    await flushPromises()
    expect(sprints()).toEqual(['a:s1', 'b:s1', 'c:s1', 'd:s2'])
    expect(notice(first.body).text()).toContain('1 row was not moved back yet.')
    await button(first.body, 'Undo carry-over').trigger('click')
    await flushPromises()
    expect(sprints()).toEqual(['a:s1', 'b:s1', 'c:s1', 'd:s1'])
  })

  test('can be stopped while it runs, and starts no second run meanwhile', async () => {
    server = new Map(['a', 'b', 'c'].map((id) => [id, { sprint: 's1', state: 'todo', canEdit: true }]))
    const found = stateOf()
    const write = bases.updateRow.getMockImplementation()!
    let release: () => void = () => {}
    bases.updateRow.mockImplementationOnce(async (...args) => {
      await new Promise<void>((resolve) => { release = resolve })
      return await write(...args)
    })
    const { body } = await open(found)
    await choose(body, 'from', 's1')
    await submit(body)
    expect(notice(body).text()).toContain('0 of 3')
    await found.carryOver.carry({ baseId: 'b', property: 'sprint', from: '', to: '', rows: [{ id: 'c', before: 's1', after: 's3', unfinished: {} }] })
    found.carryOver.dismiss()
    await button(body, 'Stop').trigger('click')
    release()
    await flushPromises()
    expect(sprints()).toEqual(['a:s2', 'b:s1', 'c:s1'])
    expect(notice(body).text()).toContain('2 rows were not moved yet.')
  })

  test('ends where the server has it after any mix of changes, failures and undos', async () => {
    let seed = 20261231
    const random = (below: number): number => { seed = (seed * 48271) % 2147483647; return seed % below }
    for (let round = 0; round < 200; round += 1) {
      server = new Map(Array.from({ length: 1 + random(8) }, (_, index) => [`r${index}`, { sprint: 's1', state: 'todo', canEdit: true }]))
      refuse = new Map()
      const carryOver = useCarryOver({ hold: () => () => {} })
      const rows = [...server.keys()].map((id) => ({ id, before: 's1', after: 's2', unfinished: { state: 'todo' } }))
      for (const id of server.keys()) if (random(5) === 0) server.get(id)!.sprint = 's3'
      for (const id of server.keys()) if (random(8) === 0) refuse.set(id, random(2) ? 409 : 503)
      const elsewhere = [...server].filter(([, row]) => row.sprint === 's3').map(([id]) => id)
      await carryOver.carry({ baseId: 'b', property: 'sprint', from: '1', to: '2', rows })
      const job = carryOver.current.value!
      // What it says it moved is what is now in the new sprint, and each row is accounted for.
      expect(job.moved.map(({ id }) => id), `round ${round}`).toEqual([...server].filter(([, row]) => row.sprint === 's2').map(([id]) => id))
      expect(job.written + job.left + job.untried, `round ${round}`).toBe(rows.length)
      while (carryOver.current.value!.untried) {
        refuse = new Map()
        for (const id of server.keys()) if (random(10) === 0) refuse.set(id, 503)
        await carryOver.resume()
        const after = carryOver.current.value!
        expect(after.moved.map(({ id }) => id), `round ${round}`).toEqual([...server].filter(([, row]) => row.sprint === 's2').map(([id]) => id))
        expect(after.written + after.left + after.untried, `round ${round}`).toBe(rows.length)
      }
      while (carryOver.current.value!.moved.length) {
        refuse = new Map()
        for (const id of server.keys()) if (random(10) === 0) refuse.set(id, 503)
        await carryOver.undo()
      }
      expect([...server].filter(([, row]) => row.sprint === 's2'), `round ${round}`).toEqual([])
      expect([...server].filter(([, row]) => row.sprint === 's3').map(([id]) => id), `round ${round}`).toEqual(elsewhere)
    }
  })

  test('keeps the other sprints of a row that is in several, and reads which one a view shows', () => {
    const many = property('m', 'multi_select')
    const link = property('l', 'relation', { relation: { base: 'x' } } as never)
    const one = property('o', 'relation', { relation: { base: 'x' }, multiple: false } as never)
    expect(carriedValue(many, ['old', 's1', 'other'], 's1', 's2')).toEqual(['old', 's2', 'other'])
    expect(carriedValue(many, ['s1', 's2'], 's1', 's2')).toEqual(['s2'])
    expect(carriedValue(link, ['s1'], 's1', 's2')).toEqual(['s2'])
    expect(carriedValue(one, ['s1'], 's1', 's2')).toEqual(['s2'])
    expect(unfinishedIn(many, 's1', property('done', 'checkbox'))).toEqual({ and: [{ property: 'm', operator: 'contains', value: 's1' }, { property: 'done', operator: 'is', value: false }] })
    expect(unfinishedIn(sprint, 's1', state)).toEqual({ and: [{ property: 'sprint', operator: 'is', value: 's1' }, { property: 'state', operator: 'none_of', value: ['done'] }] })
    expect(shownSprint({ and: [{ property: 'x', operator: 'is', value: 'y' }, { property: 'm', operator: 'contains', value: 's2' }] }, 'm')).toBe('s2')
    expect(shownSprint({ or: [{ property: 'm', operator: 'contains', value: 's2' }] }, 'm')).toBeUndefined()
    const subitems = property('p', 'relation', { relation: { base: 'x', role: 'subitems' } } as never)
    expect(sprintProperties([property('t', 'text'), many, subitems, link]).map(({ id }) => id)).toEqual(['m', 'l'])
    expect(likelySprint([property('a', 'select', {}, 'Priority'), property('b', 'select', {}, 'スプリント')])?.id).toBe('b')
    expect(likelySprint([property('a', 'select', {}, 'Priority'), property('b', 'select', {}, 'Area')])).toBeUndefined()
    expect(obviousSprint([property('a', 'select', {}, 'Priority'), property('b', 'select', {}, 'Sprint')])).toBe(true)
    expect(obviousSprint([property('a', 'select', {}, 'Sprint'), property('b', 'select', {}, 'Milestone')])).toBe(false)
    expect(obviousSprint([property('a', 'select', {}, 'Priority'), property('b', 'select', {}, 'Area')])).toBe(false)
  })
})
