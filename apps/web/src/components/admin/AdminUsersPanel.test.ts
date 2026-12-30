import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { beforeEach, describe, expect, test, vi } from 'vitest'
import type { AdminUserView } from '@/lib/api'
import { useDialogs } from '@/composables/useDialogs'
import AdminUsersPanel from './AdminUsersPanel.vue'

const api = vi.hoisted(() => ({ adminUsers: vi.fn(), adminStats: vi.fn(), adminDeactivateUser: vi.fn() }))

vi.mock('@/lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/api')>()
  return { ...actual, Api: { ...actual.Api, ...api } }
})

const user = (name: string, more: Partial<AdminUserView> = {}): AdminUserView => ({
  id: name, email: `${name}@example.com`, name, role: 'viewer', groups: ['viewers'], disabledAt: null,
  deactivatedBy: null, tokenInvalidBefore: 0, createdAt: 1, ...more,
})

describe('AdminUsersPanel', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    api.adminStats.mockResolvedValue({ users: 3, pages: 0, revisions: 0 })
    api.adminUsers.mockResolvedValue([
      user('ann'),
      user('bea', { disabledAt: 2 }),
      user('cam', { disabledAt: 2, deactivatedBy: 'scim' }),
    ])
  })

  test('can keep off an account that an identity provider switched off', async () => {
    const wrapper = mount(AdminUsersPanel)
    await flushPromises()
    const [ann, bea, cam] = wrapper.findAll('tbody tr').map((row) => row.findAll('button').at(-1)!)
    expect([ann!.text(), ann!.attributes('disabled')]).toEqual(['Deactivate', undefined])
    expect([bea!.text(), bea!.attributes('disabled')]).toEqual(['Deactivate', ''])
    expect([cam!.text(), cam!.attributes('disabled')]).toEqual(['Keep deactivated', undefined])

    api.adminDeactivateUser.mockResolvedValue(user('cam', { disabledAt: 2 }))
    await cam!.trigger('click')
    useDialogs().settle(true)
    await flushPromises()
    expect(api.adminDeactivateUser).toHaveBeenCalledWith('cam')
    expect([cam!.text(), cam!.attributes('disabled')]).toEqual(['Deactivate', ''])
  })
})
