import { defineStore } from 'pinia'
import { ref, computed } from 'vue'
import {
  Api, ApiClientError, dropOrphanedAssetSession, forgetToken, getToken, renewAssetSession, setToken, type PublicUser,
} from '@/lib/api'
import { assetSessionSettled } from '@/lib/assetSession'

const FIRST_RETRY_MS = 1_000
const LAST_RETRY_MS = 60_000

export const useAuth = defineStore('auth', () => {
  const user = ref<PublicUser | null>(null)
  const ready = ref(false)

  const isAuthed = computed(() => user.value !== null)
  const canEdit = computed(() => user.value?.role === 'admin' || user.value?.role === 'editor')
  const isAdmin = computed(() => user.value?.role === 'admin')

  let asking: Promise<void> | null = null
  let retryIn = FIRST_RETRY_MS

  /**
   * Only the server's refusal ends a session. A request that was cut off, by leaving the page or
   * while the server restarts, says nothing about it, so the question is asked again later.
   */
  const ask = async (): Promise<void> => {
    const token = getToken()
    // The stored token can be lost while cookies stay, when site storage is cleared.
    if (!token) return dropOrphanedAssetSession()
    try {
      // A session from before the cookie for files, or one whose cookie is gone, gets it here.
      const cookie = renewAssetSession()
      const found = await Api.me()
      await cookie
      retryIn = FIRST_RETRY_MS
      if (getToken() === token) user.value = found
    } catch (cause) {
      if (getToken() !== token) return
      if (cause instanceof ApiClientError && cause.status === 401) {
        forgetToken(token)
        user.value = null
        return
      }
      setTimeout(() => void fetchMe(), retryIn)
      retryIn = Math.min(retryIn * 2, LAST_RETRY_MS)
    }
  }

  async function fetchMe(): Promise<void> {
    asking ??= ask().finally(() => { asking = null })
    await asking
    ready.value = true
  }

  type SignInOutcome = 'signed-in' | { status: 'two-factor-setup-required'; setupToken: string }

  const accept = async (res: Awaited<ReturnType<typeof Api.login>>): Promise<SignInOutcome> => {
    if ('twoFactorSetupRequired' in res) {
      setToken(null)
      user.value = null
      return { status: 'two-factor-setup-required', setupToken: res.setupToken }
    }
    setToken(res.token)
    // Whatever shows the reader as signed in may ask for pictures at once.
    await assetSessionSettled()
    user.value = res.user
    return 'signed-in'
  }

  async function login(email: string, password: string, totpCode?: string): Promise<SignInOutcome> {
    return accept(await Api.login({ email, password, totpCode }))
  }

  /** Signs in with the username and password of a directory. */
  async function loginDirectory(provider: string, username: string, password: string, totpCode?: string): Promise<SignInOutcome> {
    return accept(await Api.ldapLogin(provider, { username, password, totpCode }))
  }

  async function register(email: string, name: string, password: string): Promise<'signed-in' | 'verification-required'> {
    const res = await Api.register({ email, name, password })
    if ('verificationRequired' in res) {
      setToken(null)
      user.value = null
      return 'verification-required'
    }
    setToken(res.token)
    await assetSessionSettled()
    user.value = res.user
    return 'signed-in'
  }

  function logout(): void {
    setToken(null)
    user.value = null
  }

  return { user, ready, isAuthed, canEdit, isAdmin, fetchMe, login, loginDirectory, register, logout }
})
