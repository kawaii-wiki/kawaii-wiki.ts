/** Changing a property while somebody else changes the properties of the same Base. */
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import type { BaseProperty } from '@kawaii-wiki/core'
import type { BaseDetail } from '@/lib/api'
import BasePropertyDialog from './BasePropertyDialog.vue'

const bases = vi.hoisted(() => ({ updateProperty: vi.fn() }))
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
