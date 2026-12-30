import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { createMemoryHistory, createRouter } from 'vue-router'
import { beforeEach, describe, expect, test, vi } from 'vitest'
import LoginView from './LoginView.vue'
import { ApiClientError, setToken } from '@/lib/api'

const api = vi.hoisted(() => ({
  login: vi.fn(),
  ldapLogin: vi.fn(),
  authDiscovery: vi.fn(),
  authProviders: vi.fn(),
  publicSettings: vi.fn(),
  acceptHandover: vi.fn(),
  me: vi.fn(),
}))

vi.mock('@/lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/api')>()
  return { ...actual, Api: { ...actual.Api, ...api } }
})

const open = async (path = '/_login') => {
  const pinia = createPinia()
  setActivePinia(pinia)
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [{ path: '/_login', name: 'login', component: LoginView }, { path: '/', component: { template: '<p />' } }],
  })
  await router.push(path)
  await router.isReady()
  const wrapper = mount(LoginView, { global: { plugins: [pinia, router] } })
  await flushPromises()
  return wrapper
}

const directory = { id: 'corp', label: 'Company directory', kind: 'ldap', type: 'ldap', loginUrl: '/api/auth/ldap/corp/login' }

describe('LoginView', () => {
  beforeEach(() => {
    api.ldapLogin.mockReset()
    api.authDiscovery.mockReset()
    api.login.mockReset()
    api.authProviders.mockResolvedValue([])
    api.publicSettings.mockResolvedValue({ registration: 'off', mailConfigured: false })
  })

  test('asks for a 2FA code only after the password is accepted', async () => {
    api.login.mockRejectedValue(new ApiClientError(
      'Sign-in failed.',
      'unauthorized',
      401,
      'Two-factor code required or invalid',
    ))
    const pinia = createPinia()
    setActivePinia(pinia)
    const router = createRouter({
      history: createMemoryHistory(),
      routes: [{ path: '/_login', name: 'login', component: LoginView }],
    })
    await router.push('/_login')
    await router.isReady()
    const wrapper = mount(LoginView, { global: { plugins: [pinia, router] } })
    await flushPromises()

    expect(wrapper.find('[aria-label="6-digit authentication code or backup code"]').exists()).toBe(false)
    await wrapper.find('[aria-label="Email"]').setValue('owner@example.com')
    await wrapper.find('[aria-label="Password"]').setValue('password')
    await wrapper.find('form').trigger('submit')
    await flushPromises()

    expect(wrapper.find('[aria-label="Email"]').exists()).toBe(false)
    expect(wrapper.find('[aria-label="Password"]').exists()).toBe(false)
    expect(wrapper.find('[aria-label="6-digit authentication code or backup code"]').exists()).toBe(true)
    expect(wrapper.text()).toContain('authentication app')
  })

  test('asks for the username of a directory, and signs in with it', async () => {
    api.authProviders.mockResolvedValue([directory])
    api.ldapLogin.mockResolvedValue({ token: 'session', user: { id: '1', name: 'Ann', email: 'ann@example.com', role: 'viewer' } })
    const wrapper = await open()

    await wrapper.findAll('button').find((button) => button.text() === 'Sign in with Company directory')!.trigger('click')
    expect(wrapper.find('h1').text()).toBe('Sign in with Company directory')
    expect(wrapper.find('[aria-label="Email"]').exists()).toBe(false)
    await wrapper.find('[aria-label="Username"]').setValue('ann')
    await wrapper.find('[aria-label="Password"]').setValue('secret')
    await wrapper.find('form').trigger('submit')
    await flushPromises()

    expect(api.ldapLogin).toHaveBeenCalledWith('corp', { username: 'ann', password: 'secret', totpCode: undefined })
    expect(api.login).not.toHaveBeenCalled()
    setToken(null)
  })

  test('offers the provider that signs in the domain of the address', async () => {
    api.authProviders.mockResolvedValue([directory])
    api.authDiscovery.mockResolvedValue(['corp'])
    const wrapper = await open()

    await wrapper.find('[aria-label="Email"]').setValue('ann@example.com')
    await wrapper.find('[aria-label="Email"]').trigger('change')
    await flushPromises()

    expect(api.authDiscovery).toHaveBeenCalledWith('ann@example.com')
    expect(wrapper.text()).toContain('Sign in with Company directory for this address')
  })

  test('uses the token in the address only when this browser was given it', async () => {
    const stored = () => localStorage.getItem('token')
    api.me.mockResolvedValue({ id: '1', name: 'Ann', email: 'ann@example.com', role: 'viewer' })

    // A link from somebody else, with their token in it.
    api.acceptHandover.mockResolvedValue(false)
    window.location.hash = '#token=somebody-else'
    const refused = await open()
    expect(api.acceptHandover).toHaveBeenCalledWith('somebody-else')
    expect(refused.text()).toContain('Single sign-on failed.')
    expect([stored(), window.location.hash]).toEqual([null, ''])

    api.acceptHandover.mockResolvedValue(true)
    window.location.hash = '#token=mine'
    await open()
    expect([stored(), window.location.hash]).toEqual(['mine', ''])
    setToken(null)
  })

  test('says why single sign-on was refused, from a code alone', async () => {
    expect((await open('/_login?ssoError=link')).text()).toContain('An administrator has to link this sign-in to it.')
    const other = await open('/_login?ssoError=%3Cb%3Ehello')
    expect(other.text()).toContain('Single sign-on failed.')
    expect(other.text()).not.toContain('hello')
  })
})
