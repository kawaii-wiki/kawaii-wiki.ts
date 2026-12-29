import { enableAutoUnmount, flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { createPinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import type { OwnedPersonalApiKeyView, PersonalApiKeyView } from '@/lib/api'
import { useDialogs } from '@/composables/useDialogs'
import AdminPersonalApiKeysPanel from './admin/AdminPersonalApiKeysPanel.vue'
import PersonalApiKeys from './PersonalApiKeys.vue'

const api = vi.hoisted(() => ({
  personalApiKeys: vi.fn(),
  createPersonalApiKey: vi.fn(),
  rotatePersonalApiKey: vi.fn(),
  revokePersonalApiKey: vi.fn(),
  adminPersonalApiKeys: vi.fn(),
  adminRevokePersonalApiKey: vi.fn(),
}))
vi.mock('@/lib/api', () => ({ Api: api }))

const apiKey = (change: Partial<PersonalApiKeyView> = {}): PersonalApiKeyView => ({
  id: 'key-1', name: 'Notebook', scopes: ['page:read', 'comment:write'], status: 'active',
  expiresAt: null, lastUsedAt: null, revokedAt: null, issuedAt: 1, createdAt: 1, ...change,
})
const mounted = async (component: typeof PersonalApiKeys | typeof AdminPersonalApiKeysPanel): Promise<VueWrapper> => {
  const wrapper = mount(component, { attachTo: document.body, global: { plugins: [createPinia()], stubs: { teleport: true } } })
  await flushPromises()
  return wrapper
}
const press = async (wrapper: VueWrapper, label: string): Promise<void> => {
  await wrapper.findAll('button').find((button) => button.text() === label)!.trigger('click')
  await flushPromises()
}
const answer = async (value: boolean): Promise<void> => {
  useDialogs().settle(value)
  await flushPromises()
}

enableAutoUnmount(afterEach)

describe('PersonalApiKeys', () => {
  beforeEach(() => {
    vi.resetAllMocks()
    api.personalApiKeys.mockResolvedValue([apiKey()])
  })

  test('says what a key allows and where programs connect', async () => {
    const wrapper = await mounted(PersonalApiKeys)
    expect(wrapper.get<HTMLInputElement>('#mcp-address').element.value).toBe(`${window.location.origin}/api/mcp`)
    expect(wrapper.get('li').text()).toContain('Active')
    expect(wrapper.get('li').text()).toContain('Read pages · Write comments')
  })

  test('offers reading only until more is chosen, and shows the secret once', async () => {
    api.createPersonalApiKey.mockResolvedValue({ apiKey: apiKey({ id: 'key-2', name: 'Editor' }), secret: 'tswp_secret' })
    const wrapper = await mounted(PersonalApiKeys)
    await press(wrapper, 'Create key')
    const checked = () => wrapper.findAll<HTMLInputElement>('input[type="checkbox"]').filter(({ element }) => element.checked).map(({ element }) => element.value)
    expect(checked()).toEqual(['page:read', 'search:read'])
    expect(wrapper.get('input[value="page:read"]').attributes('disabled')).toBeDefined()

    await wrapper.get('#api-key-name').setValue('Editor')
    await wrapper.get('input[value="page:write"]').setValue(true)
    const before = Date.now()
    await wrapper.get('form').trigger('submit')
    await flushPromises()

    const request = api.createPersonalApiKey.mock.calls[0]![0] as { name: string; scopes: string[]; expiresAt: number }
    expect(request).toMatchObject({ name: 'Editor', scopes: ['page:read', 'search:read', 'page:write'] })
    expect(Math.round((request.expiresAt - before) / (24 * 60 * 60 * 1000))).toBe(90)
    expect(wrapper.find('form').exists()).toBe(false)
    expect(wrapper.get<HTMLInputElement>('input[aria-label="Issued API key secret"]').element.value).toBe('tswp_secret')
    expect(document.activeElement).toBe(wrapper.get('input[aria-label="Issued API key secret"]').element)
    expect(wrapper.findAll('li')).toHaveLength(2)
  })

  test('keeps the form open when the key is refused', async () => {
    api.createPersonalApiKey.mockRejectedValue(new Error('Too many attempts'))
    const wrapper = await mounted(PersonalApiKeys)
    await press(wrapper, 'Create key')
    await wrapper.get('#api-key-name').setValue('Editor')
    await wrapper.get('form').trigger('submit')
    await flushPromises()
    expect(wrapper.get('form [role="alert"]').text()).toContain('Too many attempts')
  })

  test('replaces a secret and revokes a key only after a confirmation', async () => {
    api.rotatePersonalApiKey.mockResolvedValue({ apiKey: apiKey(), secret: 'tswp_next' })
    api.revokePersonalApiKey.mockResolvedValue(apiKey({ status: 'revoked', revokedAt: 2 }))
    const wrapper = await mounted(PersonalApiKeys)

    await press(wrapper, 'Replace secret')
    await answer(false)
    expect(api.rotatePersonalApiKey).not.toHaveBeenCalled()
    await press(wrapper, 'Replace secret')
    await answer(true)
    expect(wrapper.get<HTMLInputElement>('input[aria-label="Issued API key secret"]').element.value).toBe('tswp_next')

    await press(wrapper, 'Revoke')
    await answer(true)
    expect(api.revokePersonalApiKey).toHaveBeenCalledWith('key-1')
    expect(wrapper.get('li').text()).toContain('Revoked')
    expect(wrapper.get('li').find('button').exists()).toBe(false)
  })
})

test('administrators see whose key it is and can revoke it', async () => {
  const owned: OwnedPersonalApiKeyView = { ...apiKey(), userId: 'user-1', userName: 'Mika' }
  api.adminPersonalApiKeys.mockResolvedValue([owned, { ...owned, id: 'key-2', userName: null }])
  api.adminRevokePersonalApiKey.mockResolvedValue({ ...owned, status: 'revoked', revokedAt: 2 })
  const wrapper = await mounted(AdminPersonalApiKeysPanel)
  expect(wrapper.findAll('li').map((item) => item.get('p').text())).toEqual(['Notebook · Mika · Active', 'Notebook · Unknown · Active'])
  await press(wrapper, 'Revoke')
  await answer(true)
  expect(api.adminRevokePersonalApiKey).toHaveBeenCalledWith('key-1')
  expect(wrapper.get('li').text()).toContain('Revoked')
})
