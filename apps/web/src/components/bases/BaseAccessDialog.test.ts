/** Saying who sees a property: nobody is forgotten on the way, and opening it to all is asked twice. */
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import type { BaseProperty } from '@kawaii-wiki/core'
import type { PropertyAudience } from '@/lib/api'
import BaseAccessDialog from './BaseAccessDialog.vue'

const bases = vi.hoisted(() => ({ audience: vi.fn(), updateProperty: vi.fn() }))
vi.mock('@/lib/api', async (original) => ({ ...await original<typeof import('@/lib/api')>(), Api: { bases } }))
enableAutoUnmount(afterEach)

const property = { id: 'p', name: 'Salary', type: 'number', config: { access: { users: ['u1', 'gone'], groups: [] } }, limited: true } as unknown as BaseProperty
const audience: PropertyAudience = {
  canChange: true,
  choices: [{ type: 'group', id: 'hr', name: 'HR', members: 2 }, { type: 'user', id: 'u1', name: 'Hanna' }, { type: 'user', id: 'u2', name: 'Sam' }],
  always: ['Aki'], shows: [], shownIn: ['Monthly'],
}

beforeEach(() => { vi.resetAllMocks() })

const open = async (answer: PropertyAudience = audience) => {
  bases.audience.mockResolvedValue(answer)
  bases.updateProperty.mockResolvedValue({ base: { id: 'b' } })
  const wrapper = mount(BaseAccessDialog, { attachTo: document.body, props: { open: false, base: { id: 'b', schemaVersion: 3 }, property } })
  await wrapper.setProps({ open: true })
  await flushPromises()
  return wrapper
}
const submit = async (): Promise<void> => {
  document.querySelector('[role=dialog] form')!.dispatchEvent(new Event('submit', { cancelable: true }))
  await flushPromises()
}
const input = async (label: string): Promise<void> => {
  const found = [...document.querySelectorAll('label')].find((candidate) => candidate.textContent!.includes(label))!.querySelector('input')!
  found.click()
  await flushPromises()
}
const sent = (): unknown => (bases.updateProperty.mock.lastCall![2] as { access: unknown }).access

test('lists who is named first, and sends nothing when nothing is to change', async () => {
  const wrapper = await open()
  expect([...document.querySelectorAll('li label')].map((label) => label.textContent!.trim()))
    .toEqual(['Hanna', 'An account that is gone', 'HRGroup · 2', 'Sam'])
  expect(document.body.textContent).toContain('Aki')
  expect(document.body.textContent).toContain('Monthly')
  await submit()
  expect(bases.updateProperty).not.toHaveBeenCalled()
  expect(wrapper.emitted('close')).toHaveLength(1)
})

test('keeps who was ticked while everyone is picked, and asks again before opening to all', async () => {
  const wrapper = await open()
  await input('HR')
  await input('Everyone who can open the page')
  await input('Only the people and groups chosen here')
  await submit()
  expect(sent()).toEqual({ users: ['u1', 'gone'], groups: ['hr'] })

  await input('Everyone who can open the page')
  bases.updateProperty.mockClear()
  await submit()
  expect(bases.updateProperty).not.toHaveBeenCalled()
  expect(document.querySelector('[role=alert]')!.textContent).toContain('Salary')
  await submit()
  expect(sent()).toBeNull()
  expect(wrapper.emitted('changed')).toHaveLength(2)
})

test('only says who sees it to somebody who does not decide', async () => {
  await open({ ...audience, canChange: false, choices: [{ type: 'user', id: 'u1', name: 'Hanna' }] })
  expect(document.querySelector('input')).toBeNull()
  expect(document.body.textContent).toContain('Hanna')
  await submit()
  expect(bases.updateProperty).not.toHaveBeenCalled()
})
