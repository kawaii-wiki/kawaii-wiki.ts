/** Changing a property while somebody else changes the properties of the same Base. */
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import type { BaseProperty } from '@kawaii-wiki/core'
import type { BaseDetail } from '@/lib/api'
import BasePropertyDialog from './BasePropertyDialog.vue'

const bases = vi.hoisted(() => ({ updateProperty: vi.fn(), accessCandidates: vi.fn() }))
vi.mock('@/lib/api', async (original) => ({ ...await original<typeof import('@/lib/api')>(), Api: { bases } }))
enableAutoUnmount(afterEach)
const { ApiClientError } = await import('@/lib/api')

const property = { id: 'p', name: 'State', type: 'select', config: { options: [{ id: 'a', name: 'Open', color: 'blue' }] } } as unknown as BaseProperty
const base = (schemaVersion: number): BaseDetail => ({ id: 'b', name: 'Plan', schemaVersion, properties: [property] } as unknown as BaseDetail)

beforeEach(() => { vi.resetAllMocks() })

test('saves against the properties it was opened on, and keeps what was typed when that is refused', async () => {
  bases.updateProperty.mockRejectedValue(new ApiClientError('Somebody changed the properties', 'conflict', 409))
  const wrapper = mount(BasePropertyDialog, { attachTo: document.body, props: { open: false, base: base(1), property } })
  await wrapper.setProps({ open: true })
  await flushPromises()
  await wrapper.setProps({ base: base(2) })
  const input = document.querySelector<HTMLInputElement>('#base-property-name')!
  input.value = 'Phase'
  input.dispatchEvent(new Event('input'))
  input.form!.dispatchEvent(new Event('submit', { cancelable: true }))
  await flushPromises()
  expect(bases.updateProperty).toHaveBeenCalledWith('b', 'p', expect.objectContaining({ expectedVersion: 1, dryRun: true }))
  expect(document.querySelector('[role=dialog] [role=alert]')!.textContent).toBe('Somebody changed the properties')
  expect(input.value).toBe('Phase')
  expect(wrapper.emitted('stale')).toHaveLength(1)

  // Opened again, it is filled from what is there now.
  await wrapper.setProps({ open: false })
  await wrapper.setProps({ open: true })
  await flushPromises()
  document.querySelector<HTMLInputElement>('#base-property-name')!.form!.dispatchEvent(new Event('submit', { cancelable: true }))
  await flushPromises()
  expect(bases.updateProperty).toHaveBeenLastCalledWith('b', 'p', expect.objectContaining({ expectedVersion: 2 }))
})

test('says who may see a column only when that is to change', async () => {
  bases.updateProperty.mockResolvedValue({ base: base(2), property, lost: 0 })
  bases.accessCandidates.mockResolvedValue([{ type: 'group', id: 'payroll', name: 'Payroll' }, { type: 'user', id: 'u1', name: 'Hanna' }])
  const limited = { ...property, config: { ...property.config, access: { users: ['u1', 'gone'], groups: [] } } } as unknown as BaseProperty
  const wrapper = mount(BasePropertyDialog, { attachTo: document.body, props: { open: false, base: base(1), property: limited } })
  await wrapper.setProps({ open: true })
  await flushPromises()
  const submit = async (): Promise<Record<string, unknown>> => {
    document.querySelector<HTMLInputElement>('#base-property-name')!.form!.dispatchEvent(new Event('submit', { cancelable: true }))
    await flushPromises()
    return bases.updateProperty.mock.lastCall![2] as Record<string, unknown>
  }
  const box = (name: string): HTMLInputElement => [...document.querySelectorAll('label')].find((label) => label.textContent!.includes(name))!.querySelector('input')!

  // Groups come first, and an account that is gone is listed so that it can be taken out.
  expect([...document.querySelectorAll('li label')].map((label) => label.textContent!.trim())).toEqual(['PayrollGroup', 'Hanna', 'An account that is gone'])
  expect(await submit()).not.toHaveProperty('access')

  box('Payroll').click()
  await flushPromises()
  box('An account that is gone').click()
  await flushPromises()
  expect(await submit()).toMatchObject({ access: { users: ['u1'], groups: ['payroll'] } })

  box('Everyone who can see the row').click()
  await flushPromises()
  expect(await submit()).toMatchObject({ access: null })
})
