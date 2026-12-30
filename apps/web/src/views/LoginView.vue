<script setup lang="ts">
import { friendlyError } from '@/lib/friendlyErrors'
import { computed, nextTick, onMounted, ref } from 'vue'
import { startAuthentication, type PublicKeyCredentialRequestOptionsJSON } from '@simplewebauthn/browser'
import { useRoute, useRouter } from 'vue-router'
import { Api, ApiClientError, setToken, type PublicAuthProvider } from '@/lib/api'
import { useAuth } from '@/stores/auth'
import { useI18n } from '@/lib/i18n'

const auth = useAuth()
const router = useRouter()
const route = useRoute()
const { t } = useI18n()

type LoginMode = 'login' | 'register' | 'forgot' | 'reset' | 'mfa-setup'

const mode = ref<LoginMode>('login')
const email = ref('')
const name = ref('')
const password = ref('')
const totpCode = ref('')
const requiresTotp = ref(false)
const error = ref<string | null>(null)
const notice = ref<string | null>(null)
const busy = ref(false)
const providers = ref<PublicAuthProvider[]>([])
const registration = ref<'open' | 'off'>('open')
const mailConfigured = ref(false)
const resetToken = ref('')
const mfaSetupToken = ref('')
const mfaSecret = ref('')
const mfaUrl = ref('')
const mfaCode = ref('')
const mfaRecoveryCodes = ref<string[]>([])
/** The directory whose username and password the form asks for, instead of an account of this wiki. */
const directory = ref<PublicAuthProvider | null>(null)
const username = ref('')
const usernameInput = ref<HTMLInputElement | null>(null)
/** Providers that sign in addresses of the domain that was typed. */
const suggested = ref<PublicAuthProvider[]>([])

const SSO_ERRORS = {
  link: 'ssoErrorLink',
  deactivated: 'ssoErrorDeactivated',
  domain: 'ssoErrorDomain',
  registration: 'ssoErrorRegistration',
  failed: 'ssoErrorFailed',
} as const

const redirectTarget = (): string => {
  const target = typeof route.query.redirect === 'string' ? route.query.redirect : ''
  return target.startsWith('/') && !target.startsWith('//') ? target : '/'
}

const finishLogin = (): void => {
  void router.push(redirectTarget())
}

const heading = computed(() => {
  if (mode.value === 'register') return t('createAccount')
  if (mode.value === 'forgot') return t('forgotPassword')
  if (mode.value === 'reset') return t('resetPassword')
  if (mode.value === 'mfa-setup') return t('twoFactorSetup')
  if (directory.value) return t('signInWith', { provider: directory.value.label })
  return t('signIn')
})

const helperText = computed(() => {
  if (mode.value === 'register') return t('firstAccountAdmin')
  if (mode.value === 'forgot') return t('passwordResetPrompt')
  if (mode.value === 'reset') return t('chooseNewPassword')
  if (mode.value === 'mfa-setup') return t('twoFactorSetupRequired')
  if (mode.value === 'login' && requiresTotp.value) return t('twoFactorSignInPrompt')
  if (directory.value) return t('directorySignInHint', { provider: directory.value.label })
  return t('welcomeBack')
})

const submitLabel = computed(() => {
  if (busy.value) return '...'
  if (mode.value === 'register') return t('createAccount')
  if (mode.value === 'forgot') return t('sendResetLink')
  if (mode.value === 'reset') return t('resetPassword')
  if (mode.value === 'mfa-setup') return mfaRecoveryCodes.value.length ? t('continueToWiki') : t('enableTwoFactor')
  return t('signIn')
})

const submitDisabled = computed(() => {
  if (busy.value) return true
  if (mode.value === 'forgot') return !email.value
  if (mode.value === 'reset') return !resetToken.value || !password.value
  if (mode.value === 'mfa-setup' && mfaRecoveryCodes.value.length) return false
  if (mode.value === 'mfa-setup') return !mfaSetupToken.value || !mfaSecret.value || !mfaCode.value
  if (mode.value === 'login' && requiresTotp.value) return !totpCode.value.trim()
  if (directory.value) return !username.value || !password.value
  return !email.value || !password.value
})

function switchMode(next: LoginMode): void {
  mode.value = next
  error.value = null
  notice.value = null
  mfaRecoveryCodes.value = []
  requiresTotp.value = false
  totpCode.value = ''
  busy.value = false
}

function useDirectory(provider: PublicAuthProvider | null): void {
  switchMode('login')
  directory.value = provider
  password.value = ''
  suggested.value = []
  if (provider) void nextTick(() => usernameInput.value?.focus())
}

async function suggestProviders(): Promise<void> {
  const address = email.value.trim()
  const external = providers.value.filter(({ kind }) => kind !== 'oidc')
  if (mode.value !== 'login' || !external.length || !address.includes('@')) {
    suggested.value = []
    return
  }
  const ids = await Api.authDiscovery(address).catch((): string[] => [])
  if (email.value.trim() === address) suggested.value = external.filter(({ id }) => ids.includes(id))
}

function returnToPassword(): void {
  requiresTotp.value = false
  totpCode.value = ''
  error.value = null
}

async function copyMfaRecoveryCodes(): Promise<void> {
  if (!mfaRecoveryCodes.value.length) return
  await navigator.clipboard?.writeText(mfaRecoveryCodes.value.join('\n'))
  notice.value = t('copied')
}

async function submit(): Promise<void> {
  busy.value = true
  error.value = null
  notice.value = null
  try {
    if (mode.value === 'forgot') {
      await Api.forgotPassword(email.value)
      notice.value = t('passwordResetIfExists')
      busy.value = false
      return
    }
    if (mode.value === 'reset') {
      await Api.resetPassword(resetToken.value, password.value)
      password.value = ''
      mode.value = 'login'
      notice.value = t('passwordResetComplete')
      busy.value = false
      return
    }
    if (mode.value === 'mfa-setup') {
      if (mfaRecoveryCodes.value.length) {
        finishLogin()
        return
      }
      const result = await Api.totpEnable(mfaCode.value, mfaSetupToken.value)
      if ('token' in result) setToken(result.token)
      auth.user = result.user
      mfaRecoveryCodes.value = result.recoveryCodes
      mfaCode.value = ''
      busy.value = false
      return
    }
    if (mode.value === 'login') {
      const result = directory.value
        ? await auth.loginDirectory(directory.value.id, username.value, password.value, totpCode.value || undefined)
        : await auth.login(email.value, password.value, totpCode.value || undefined)
      if (typeof result === 'object' && result.status === 'two-factor-setup-required') {
        mfaSetupToken.value = result.setupToken
        const setup = await Api.totpSetup(result.setupToken)
        mfaSecret.value = setup.secret
        mfaUrl.value = setup.otpauthUrl
        mfaRecoveryCodes.value = []
        mode.value = 'mfa-setup'
        password.value = ''
        busy.value = false
        return
      }
    } else {
      const result = await auth.register(email.value, name.value, password.value)
      if (result === 'verification-required') {
        mode.value = 'login'
        password.value = ''
        notice.value = t('verificationEmailSent')
        busy.value = false
        return
      }
    }
    finishLogin()
  } catch (e) {
    if (
      mode.value === 'login'
      && !requiresTotp.value
      && e instanceof ApiClientError
      && e.rawMessage === 'Two-factor code required or invalid'
    ) {
      requiresTotp.value = true
      error.value = null
      busy.value = false
      return
    }
    error.value = friendlyError(e)
    busy.value = false
  }
}

async function signInWithPasskey(): Promise<void> {
  busy.value = true
  error.value = null
  try {
    const options = await Api.passkeyLoginOptions(email.value || undefined)
    const response = await startAuthentication({ optionsJSON: options as PublicKeyCredentialRequestOptionsJSON })
    const result = await Api.passkeyLoginVerify(response)
    setToken(result.token)
    auth.user = result.user
    finishLogin()
  } catch (e) {
    error.value = friendlyError(e)
    busy.value = false
  }
}

async function loadProviders(): Promise<void> {
  providers.value = await Api.authProviders().catch(() => [])
}

async function loadPublicSettings(): Promise<void> {
  const settings = await Api.publicSettings().catch(() => null)
  registration.value = settings?.registration ?? 'open'
  mailConfigured.value = settings?.mailConfigured ?? false
  if (registration.value === 'off' && mode.value === 'register') mode.value = 'login'
}

function startProvider(provider: PublicAuthProvider): void {
  if (provider.kind === 'ldap') useDirectory(provider)
  else window.location.href = provider.loginUrl
}

onMounted(async () => {
  const hash = new URLSearchParams(window.location.hash.replace(/^#/, ''))
  const token = hash.get('token')
  if (token) {
    window.history.replaceState(null, '', `${window.location.pathname}${window.location.search}`)
    // Anybody can write such a link, with a token of their own in it.
    if (await Api.acceptHandover(token).catch(() => false)) {
      setToken(token)
      await auth.fetchMe()
      finishLogin()
      return
    }
    error.value = t('ssoErrorFailed')
  }
  await Promise.all([loadProviders(), loadPublicSettings()])
  const refusal = route.query.ssoError
  if (typeof refusal === 'string') {
    error.value = t(SSO_ERRORS[refusal as keyof typeof SSO_ERRORS] ?? SSO_ERRORS.failed)
  }
  if (route.name === 'reset-password') {
    resetToken.value = String(route.query.token ?? '')
    mode.value = 'reset'
    return
  }
  if (route.name === 'verify-email') {
    const verifyToken = String(route.query.token ?? '')
    if (!verifyToken) {
      error.value = t('emailVerificationFailed')
      return
    }
    busy.value = true
    try {
      await Api.verifyEmail(verifyToken)
      notice.value = t('emailVerified')
      mode.value = 'login'
    } catch (e) {
      error.value = friendlyError(e) || t('emailVerificationFailed')
    } finally {
      busy.value = false
    }
  }
})
</script>

<template>
  <div class="max-w-sm mx-auto card p-6 mt-8">
    <h1 class="page-title mb-1">{{ heading }}</h1>
    <p class="text-sm text-[var(--c-text-muted)] mb-5">
      {{ helperText }}
    </p>

    <form class="space-y-3" @submit.prevent="submit">
      <input v-if="directory && !requiresTotp && mode === 'login'" ref="usernameInput" v-model="username" class="input" :placeholder="t('username')" :aria-label="t('username')" autocomplete="username" autocapitalize="none" />
      <input v-else-if="mode !== 'reset' && mode !== 'mfa-setup' && !(mode === 'login' && requiresTotp)" v-model="email" class="input" :placeholder="t('email')" :aria-label="t('email')" autocomplete="username" @change="suggestProviders" />
      <div v-if="mode === 'login' && !directory && !requiresTotp" aria-live="polite">
        <button v-for="provider in suggested" :key="provider.id" class="quiet-link block text-left text-sm" type="button" @click="startProvider(provider)">
          {{ t('signInWithForAddress', { provider: provider.label }) }}
        </button>
      </div>
      <input v-if="mode === 'register'" v-model="name" class="input" :placeholder="t('displayName')" :aria-label="t('displayName')" />
      <input
        v-if="mode !== 'forgot' && mode !== 'mfa-setup' && !(mode === 'login' && requiresTotp)"
        v-model="password"
        type="password"
        class="input"
        :placeholder="mode === 'reset' ? t('newPassword') : t('password')"
        :aria-label="mode === 'reset' ? t('newPassword') : t('password')"
        :autocomplete="mode === 'reset' || mode === 'register' ? 'new-password' : 'current-password'"
      />
      <input
        v-if="mode === 'login' && requiresTotp"
        v-model="totpCode"
        class="input"
        inputmode="numeric"
        :placeholder="t('twoFactorCodeOrRecoveryCode')"
        :aria-label="t('twoFactorCodeOrRecoveryCode')"
        autocomplete="one-time-code"
      />
      <div v-if="mode === 'mfa-setup' && !mfaRecoveryCodes.length" class="space-y-2">
        <input class="input font-mono text-sm" :value="mfaSecret" :aria-label="t('twoFactorSecret')" readonly />
        <input class="input font-mono text-xs" :value="mfaUrl" :aria-label="t('twoFactorSetupUrl')" readonly />
        <input v-model="mfaCode" class="input" inputmode="numeric" :placeholder="t('twoFactorCodeIfEnabled')" :aria-label="t('twoFactorCodeIfEnabled')" autocomplete="one-time-code" />
      </div>
      <div v-if="mode === 'mfa-setup' && mfaRecoveryCodes.length" class="rounded-md border border-[var(--c-border)] bg-[var(--c-surface-muted)] p-3">
        <div class="mb-2 flex flex-wrap items-center justify-between gap-2">
          <div class="font-medium">{{ t('backupCodes') }}</div>
          <button class="btn-ghost py-1 text-xs" type="button" @click="copyMfaRecoveryCodes">{{ t('copyBackupCodes') }}</button>
        </div>
        <p class="mb-2 text-xs text-[var(--c-text-muted)]">{{ t('saveRecoveryCodes') }}</p>
        <div class="grid grid-cols-1 gap-1">
          <code v-for="recoveryCode in mfaRecoveryCodes" :key="recoveryCode" class="rounded bg-[var(--c-surface)] px-2 py-1 font-mono text-sm">
            {{ recoveryCode }}
          </code>
        </div>
      </div>
      <p v-if="notice" class="text-sm text-emerald-700 dark:text-emerald-400">{{ notice }}</p>
      <p v-if="error" class="text-sm text-red-700 dark:text-red-400">{{ error }}</p>
      <button class="btn-primary w-full justify-center" :disabled="submitDisabled">
        {{ submitLabel }}
      </button>
      <button v-if="mode === 'login' && requiresTotp" class="btn-ghost w-full justify-center" type="button" @click="returnToPassword">
        {{ t('backToPassword') }}
      </button>
    </form>

    <button v-if="directory && mode === 'login' && !requiresTotp" class="quiet-link mt-4 block text-sm" type="button" @click="useDirectory(null)">
      {{ t('useLocalSignIn') }}
    </button>

    <div v-if="!directory && mode === 'login' && !requiresTotp" class="mt-4 space-y-2">
      <button class="btn-ghost w-full justify-center" type="button" :disabled="busy" @click="signInWithPasskey">
        {{ t('signInWithPasskey') }}
      </button>
      <button
        v-for="provider in providers"
        :key="provider.id"
        class="btn-ghost w-full justify-center"
        type="button"
        @click="startProvider(provider)"
      >
        {{ t('signInWith', { provider: provider.label }) }}
      </button>
    </div>

    <button
      v-if="!directory && mode === 'login' && mailConfigured"
      class="text-sm quiet-link mt-4 block"
      type="button"
      @click="switchMode('forgot')"
    >
      {{ t('forgotPassword') }}
    </button>

    <button
      v-if="!directory && mode !== 'forgot' && mode !== 'reset' && mode !== 'mfa-setup' && (registration === 'open' || mode === 'register')"
      class="text-sm quiet-link mt-4"
      type="button"
      @click="switchMode(mode === 'login' ? 'register' : 'login')"
    >
      {{ mode === 'login' ? t('needAccount') : t('haveAccount') }}
    </button>

    <button
      v-if="mode === 'forgot' || mode === 'reset'"
      class="text-sm quiet-link mt-4"
      type="button"
      @click="switchMode('login')"
    >
      {{ t('haveAccount') }}
    </button>

  </div>
</template>
