import { flushPromises, mount } from '@vue/test-utils'
import { beforeEach, describe, expect, test, vi } from 'vitest'
import type { IdentityOverview } from '@/lib/api'
import { useDialogs } from '@/composables/useDialogs'
import AdminSsoPanel from './AdminSsoPanel.vue'

const api = vi.hoisted(() => ({
  adminIdentity: vi.fn(),
  adminSyncDirectory: vi.fn(),
  adminApproveLinkRequest: vi.fn(),
  adminEndProviderSessions: vi.fn(),
}))

vi.mock('@/lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/api')>()
  return { ...actual, Api: { ...actual.Api, ...api } }
})

const overview = (more: Partial<IdentityOverview> = {}): IdentityOverview => ({
  providers: [{ id: 'corp', label: 'Directory', kind: 'ldap', warnings: ['ldap-plaintext'], acsUrl: null, metadataUrl: null }],
  scim: null,
  hasLocalAdmin: true,
  linkRequests: [{
    id: 'r1', provider: 'ldap:corp', email: 'bea@example.com', name: 'Bea', userId: 'u1', userName: 'Bea Tanaka',
    userEmail: 'bea@example.com', reason: 'linking-off', createdAt: 1, updatedAt: 1,
  }],
  ...more,
})

const mountPanel = async () => {
  const wrapper = mount(AdminSsoPanel)
  await flushPromises()
  const press = async (label: string) => {
    await wrapper.findAll('button').find((button) => button.text() === label)!.trigger('click')
    await flushPromises()
  }
  return { wrapper, press }
}

describe('AdminSsoPanel', () => {
  beforeEach(() => {
    for (const mock of Object.values(api)) mock.mockReset()
    api.adminIdentity.mockResolvedValue(overview())
  })

  test('says what is weak, and when no administrator could get in without the provider', async () => {
    const { wrapper } = await mountPanel()
    expect(wrapper.text()).toContain('Passwords travel to the directory unencrypted.')
    expect(wrapper.text()).not.toContain('No administrator can sign in')

    api.adminIdentity.mockResolvedValue(overview({ hasLocalAdmin: false }))
    expect((await mountPanel()).wrapper.text()).toContain('No administrator can sign in')
  })

  test('reports what a sync did', async () => {
    api.adminSyncDirectory.mockResolvedValue({ checked: 3, updated: 2, deactivated: 1, reactivated: 0, kept: 0 })
    const { wrapper, press } = await mountPanel()
    await press('Sync now')
    expect(api.adminSyncDirectory).toHaveBeenCalledWith('corp')
    expect(wrapper.text()).toContain('Checked 3, updated 2, deactivated 1')
  })

  test('links an account or ends sessions only after the administrator confirms', async () => {
    api.adminApproveLinkRequest.mockResolvedValue({})
    api.adminEndProviderSessions.mockResolvedValue({ users: 4 })
    const dialogs = useDialogs()
    const { wrapper, press } = await mountPanel()
    expect(wrapper.text()).toContain('Bea · bea@example.com · Directory')

    await press('Approve link')
    expect(api.adminApproveLinkRequest).not.toHaveBeenCalled()
    dialogs.settle(false)
    await flushPromises()
    expect(api.adminApproveLinkRequest).not.toHaveBeenCalled()

    await press('Approve link')
    dialogs.settle(true)
    await flushPromises()
    expect(api.adminApproveLinkRequest).toHaveBeenCalledWith('r1')

    await press('End sessions')
    dialogs.settle(true)
    await flushPromises()
    expect(api.adminEndProviderSessions).toHaveBeenCalledWith('corp')
    expect(wrapper.text()).toContain('Ended the sessions of 4 accounts.')
  })
})
