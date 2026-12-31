import { t } from 'elysia'
import type { AuthenticationResponseJSON, RegistrationResponseJSON } from '@simplewebauthn/server'
import {
  forbidden,
  type Principal,
  type Role,
  unauthorized,
} from '@kawaii-wiki/core'
import type { Services } from '../../services/index.ts'
import type { User } from '../../db/schema.ts'
import { verifyPassword } from '../../services/auth.ts'
import type { AuthProviderCallbackParams } from '../../services/auth-providers.ts'
import { isUserActive } from '../../services/users.ts'
import type { AutomationEvent } from '../../services/webhooks.ts'
import { audit, type StructuredLogger } from '../../observability/logging.ts'
import { HttpError, unwrap } from '../errors.ts'
import type { RequestIpServer } from '../rate-limit.ts'
import { publicUser } from '../representations.ts'
import { bearerToken, type BaseApp, type JwtVerifier } from '../base.ts'
import type { AssetSession, AssetSessions } from '../asset-session.ts'
import { createSessions, type JwtSigner } from '../sessions.ts'
import { handOverCookie, secureOrigin, startedState } from '../sign-in-cookies.ts'
import { providerRedirect, redirectResponse } from './sso.ts'

const DUMMY_PASSWORD_HASH = '$2b$10$PSYytLzRuphaANMsomVtoeDEA6h2rM8oAmCeA8xKwnAbmbEE6OkXO'

const base64UrlString = t.String({ minLength: 1 })
const credentialType = t.Literal('public-key')
const authenticatorAttachment = t.Union([t.Literal('platform'), t.Literal('cross-platform')])
const clientExtensionResults = t.Object({}, { additionalProperties: true })
const providerCallbackQuery = t.Object({}, { additionalProperties: true })

const credentialBase = {
  id: base64UrlString,
  rawId: base64UrlString,
  type: credentialType,
  authenticatorAttachment: t.Optional(authenticatorAttachment),
  clientExtensionResults,
}

const registrationResponse = t.Object({
  ...credentialBase,
  response: t.Object({
    clientDataJSON: base64UrlString,
    attestationObject: base64UrlString,
    authenticatorData: t.Optional(base64UrlString),
    transports: t.Optional(t.Array(t.String())),
    publicKeyAlgorithm: t.Optional(t.Number()),
    publicKey: t.Optional(base64UrlString),
  }),
})

const authenticationResponse = t.Object({
  ...credentialBase,
  response: t.Object({
    clientDataJSON: base64UrlString,
    authenticatorData: base64UrlString,
    signature: base64UrlString,
    userHandle: t.Optional(base64UrlString),
  }),
})

export interface AuthRoutesContext {
  readonly authPolicy: () => {
    readonly registration: 'open' | 'off'
    readonly requireEmailVerification: boolean
    readonly requireTwoFactor: boolean
    readonly tokenTtlSeconds: number
  }
  readonly logger: StructuredLogger
  readonly enforceAuthLimit: (
    request: Request,
    server: RequestIpServer | null | undefined,
    scope: string,
  ) => void
  readonly enforceCredentialLimit: (
    request: Request,
    server: RequestIpServer | null | undefined,
    scope: string,
    principal?: Principal | null,
  ) => void
  readonly publishAutomation: (event: AutomationEvent) => Promise<void>
  /** Cookies are marked secure when this address uses HTTPS. */
  readonly publicOrigin: string
  /** Where this OpenID provider sends browsers back to, or undefined for another kind. */
  readonly oidcRedirectUri: (providerId: string) => string | undefined
  readonly assetSessions: AssetSessions
  readonly assetSessionForToken: (jwt: JwtVerifier, token: string | null) => Promise<AssetSession | null>
}

export const createAuthRoutes = ({
  authPolicy,
  logger,
  enforceAuthLimit,
  enforceCredentialLimit,
  publishAutomation,
  publicOrigin,
  oidcRedirectUri,
  assetSessions,
  assetSessionForToken,
}: AuthRoutesContext) => {
  const { signAuthToken, completePasswordSignIn } = createSessions(authPolicy, logger)

  /** Whether the page that asks is on HTTPS. Browsers send its origin with a `POST` or a `DELETE`. */
  const overHttps = (request: Request): boolean => secureOrigin(request.headers.get('origin') ?? publicOrigin)

  const cookieResponse = (cookies: readonly string[]): Response => {
    const headers = new Headers({ 'cache-control': 'no-store' })
    for (const cookie of cookies) headers.append('set-cookie', cookie)
    return new Response(null, { status: 204, headers })
  }

  const userForMfaSetupToken = async (
    jwt: JwtSigner,
    token: string | null | undefined,
    services: Services,
  ): Promise<User | null> => {
    if (!token) return null
    try {
      const payload = await jwt.verify(token)
      const data = payload && typeof payload === 'object' ? payload as Record<string, unknown> : null
      if (!data || data.mfaSetup !== true || typeof data.sub !== 'string') return null
      const user = await services.users.findById(data.sub)
      return isUserActive(user) ? user : null
    } catch {
      return null
    }
  }

  const userForTotpEnrollment = async (
    jwt: JwtSigner,
    principal: Principal | null,
    services: Services,
    setupToken?: string,
  ): Promise<User | null> => {
    if (principal) {
      const user = await services.users.findById(principal.id)
      return isUserActive(user) ? user : null
    }
    return userForMfaSetupToken(jwt, setupToken, services)
  }

  const authProviderCallbackParams = (query: Record<string, unknown>): AuthProviderCallbackParams => {
    const params: Record<string, string | undefined> = {}
    for (const [key, value] of Object.entries(query)) {
      if (typeof value === 'string') params[key] = value
    }
    return params
  }

  const completeAuthProviderLogin = async (
    providerId: string,
    params: AuthProviderCallbackParams,
    services: Services,
    jwt: JwtSigner,
    request: Request,
  ): Promise<Response> => {
    const redirectUri = oidcRedirectUri(providerId)
    const secure = secureOrigin(redirectUri ?? publicOrigin)
    // Only the browser that began may finish. Otherwise somebody could begin,
    // and have another person open the way back to be signed in to their account.
    if (redirectUri && params.state && !startedState(request, secure, params.state)) {
      audit(logger, 'auth.oidc.failed', { userId: null, provider: providerId, reason: 'other-browser' })
      return redirectResponse('/_login?ssoError=failed', 302)
    }
    // These callbacks carry a code in the address; the other protocols have their own.
    const result = unwrap(await services.authProviders.callback(providerId, params, 'oidc'))
    const token = await signAuthToken(jwt, result.user)
    audit(logger, `auth.${result.identity.providerKind}.login`, {
      userId: result.user.id,
      provider: result.identity.providerId,
      isNewUser: result.isNewUser,
    })
    if (result.isNewUser) {
      await publishAutomation({
        type: 'user.created',
        actorId: result.user.id,
        data: { user: publicUser(result.user) },
      })
    }
    return redirectResponse(`/_login#token=${encodeURIComponent(token)}`, 302, handOverCookie(secure, token))
  }

  return (app: BaseApp) =>
	    app
	      .post(
	        '/api/auth/register',
	        async ({ body, services, jwt, request, server, set }) => {
	          enforceAuthLimit(request, server, 'register')
	          const role: Role = await services.users.count() === 0 ? 'admin' : 'viewer'
	          const policy = authPolicy()
	          if (role !== 'admin' && policy.registration === 'off') {
	            throw new HttpError(forbidden('Registration is disabled'))
	          }
	          const verificationRequired = policy.requireEmailVerification
	          if (verificationRequired && !services.recovery.mailConfigured()) {
	            throw new HttpError(forbidden('Email verification is not configured'))
	          }
	          const user = unwrap(await services.users.create({
	            ...body,
	            role,
	            emailVerifiedAt: verificationRequired ? null : undefined,
	          }))
	          await services.authz.syncRoleGroup(user.id, user.role)
	          audit(logger, 'auth.register', { userId: user.id, role: user.role })
	          await publishAutomation({ type: 'user.created', actorId: user.id, data: { user: publicUser(user) } })
	          if (verificationRequired) {
	            await services.recovery.sendEmailVerification(user)
	            set.status = 202
	            return { verificationRequired: true as const }
	          }
	          const token = await signAuthToken(jwt, user)
	          return { token, user: publicUser(user) }
	        },
        {
          body: t.Object({
            email: t.String({ minLength: 3 }),
            name: t.String({ minLength: 1 }),
            password: t.String({ minLength: 6 }),
          }),
        },
      )
      .post(
        '/api/auth/login',
	        async ({ body, services, jwt, request, server, set }) => {
	          enforceAuthLimit(request, server, 'login')
	          const user = await services.users.findByEmail(body.email)
              const passwordMatches = await verifyPassword(body.password, user?.passwordHash ?? DUMMY_PASSWORD_HASH)
	          if (!user || !passwordMatches) {
	            throw new HttpError(unauthorized('Invalid email or password'))
	          }
          return completePasswordSignIn(user, body.totpCode, { services, jwt, set }, () => {
            audit(logger, 'auth.login', { userId: user.id, role: user.role })
          })
        },
        { body: t.Object({ email: t.String(), password: t.String(), totpCode: t.Optional(t.String()) }) },
      )
      // The web app asks for this after each way of signing in, and when it starts.
      .post('/api/auth/asset-session', async ({ headers, jwt, request }) => {
        const session = await assetSessionForToken(jwt, bearerToken(headers.authorization))
        if (!session) throw new HttpError(unauthorized())
        return cookieResponse(assetSessions.cookies(session, overHttps(request)))
      })
      // Taking the cookie away needs no sign-in: there is none left when this is asked.
      .delete('/api/auth/asset-session', ({ request }) => cookieResponse(assetSessions.clearedCookies(overHttps(request))))
      .get('/api/auth/me', async ({ principal, services }) => {
        if (!principal) throw new HttpError(unauthorized())
        const user = await services.users.findById(principal.id)
        if (!user) throw new HttpError(unauthorized())
        return { user: publicUser(user) }
      })
      .put(
        '/api/auth/profile',
        async ({ body, principal, services }) => {
          const user = unwrap(await services.users.updateProfile(principal, body))
          audit(logger, 'auth.profile.update', { userId: user.id })
          return { user: publicUser(user) }
        },
        {
          body: t.Object({
            name: t.Optional(t.String({ minLength: 1 })),
            bio: t.Optional(t.String()),
            coverUrl: t.Optional(t.String()),
            links: t.Optional(t.Array(t.Object({
              label: t.String(),
              url: t.String(),
            }))),
            favoritePages: t.Optional(t.Array(t.String())),
          }),
        },
      )
	      .put(
	        '/api/auth/password',
        async ({ body, principal, services, request, server }) => {
          enforceCredentialLimit(request, server, 'password-change', principal)
          const user = unwrap(await services.users.changePassword(principal, body))
          audit(logger, 'auth.password.change', { userId: user.id })
          return { user: publicUser(user) }
        },
	        { body: t.Object({ currentPassword: t.String(), newPassword: t.String({ minLength: 6 }) }) },
	      )
	      .post(
	        '/api/auth/forgot',
	        async ({ body, services, request, server }) => {
	          enforceCredentialLimit(request, server, 'password-forgot')
	          return unwrap(await services.recovery.requestPasswordReset(body.email))
	        },
	        { body: t.Object({ email: t.String({ minLength: 3 }) }) },
	      )
	      .post(
	        '/api/auth/reset',
	        async ({ body, services, request, server }) => {
	          enforceCredentialLimit(request, server, 'password-reset')
	          return unwrap(await services.recovery.resetPassword(body.token, body.password))
	        },
	        { body: t.Object({ token: t.String({ minLength: 20 }), password: t.String({ minLength: 6 }) }) },
	      )
	      .post(
	        '/api/auth/email/verify',
	        async ({ body, services }) => unwrap(await services.recovery.verifyEmail(body.token)),
	        { body: t.Object({ token: t.String({ minLength: 20 }) }) },
	      )
	      .post('/api/auth/email/verification', async ({ principal, services, request, server }) => {
	        enforceCredentialLimit(request, server, 'email-verification', principal)
	        if (!principal) throw new HttpError(unauthorized())
	        const user = await services.users.findById(principal.id)
	        if (!user || !isUserActive(user)) throw new HttpError(unauthorized())
	        return unwrap(await services.recovery.sendEmailVerification(user))
	      })
	      .get('/api/auth/providers', ({ services }) => ({ providers: services.authProviders.publicProviders() }))
	      .post('/api/auth/totp/setup', async ({ body, principal, services, jwt, request, server }) => {
	        enforceCredentialLimit(request, server, 'totp-setup', principal)
	        const user = await userForTotpEnrollment(jwt, principal, services, body?.setupToken)
	        if (!user) throw new HttpError(unauthorized())
	        return unwrap(await services.totp.setup(user))
	      }, { body: t.Optional(t.Object({ setupToken: t.Optional(t.String()) })) })
	      .post(
	        '/api/auth/totp/enable',
	        async ({ body, principal, services, jwt, request, server }) => {
	          enforceCredentialLimit(request, server, 'totp-enable', principal)
	          const user = await userForTotpEnrollment(jwt, principal, services, body.setupToken)
	          if (!user) throw new HttpError(unauthorized())
	          const enabled = unwrap(await services.totp.enable(user, body.code))
	          const recoveryCodes = enabled.recoveryCodes
	          audit(logger, 'auth.totp.enable', { userId: user.id, recoveryCodes: recoveryCodes.length })
	          const publicUpdated = publicUser(enabled.user)
	          if (!principal) {
	            return { token: await signAuthToken(jwt, user), user: publicUpdated, recoveryCodes }
	          }
	          return { user: publicUpdated, recoveryCodes }
	        },
	        { body: t.Object({ code: t.String(), setupToken: t.Optional(t.String()) }) },
	      )
      .post(
        '/api/auth/totp/recovery-codes',
        async ({ body, principal, services, request, server }) => {
          enforceCredentialLimit(request, server, 'totp-recovery-codes', principal)
          if (!principal) throw new HttpError(unauthorized())
          const user = await services.users.findById(principal.id)
          if (!user || !isUserActive(user) || !user.totpEnabled || !user.totpSecret) {
            throw new HttpError(unauthorized())
          }
          const recoveryCodes = unwrap(await services.totp.regenerate(user, body.code))
          audit(logger, 'auth.totp.recovery_codes.regenerate', { userId: user.id, recoveryCodes: recoveryCodes.length })
          return { recoveryCodes }
        },
        { body: t.Object({ code: t.String() }) },
      )
      .post(
        '/api/auth/totp/disable',
        async ({ body, principal, services, request, server }) => {
          enforceCredentialLimit(request, server, 'totp-disable', principal)
          if (!principal) throw new HttpError(unauthorized())
          const user = await services.users.findById(principal.id)
          if (!user) throw new HttpError(unauthorized())
          const updated = unwrap(await services.totp.disable(user, body.code))
          audit(logger, 'auth.totp.disable', { userId: user.id })
          return { user: publicUser(updated) }
        },
        { body: t.Object({ code: t.Optional(t.String()) }) },
      )
      .get('/api/auth/passkeys', async ({ principal, services }) => ({
        passkeys: unwrap(await services.passkeys.list(principal)),
      }))
      .post('/api/auth/passkeys/register/options', async ({ principal, services, request, server }) => {
        enforceCredentialLimit(request, server, 'passkey-register-options', principal)
        return unwrap(await services.passkeys.registrationOptions(principal))
      })
      .post(
        '/api/auth/passkeys/register/verify',
        async ({ body, principal, services, request, server }) => {
          enforceCredentialLimit(request, server, 'passkey-register-verify', principal)
          return {
            passkey: unwrap(await services.passkeys.verifyRegistration(principal, body as {
              response: RegistrationResponseJSON
              name?: string
            })),
          }
        },
        {
          body: t.Object({
            name: t.Optional(t.String()),
            response: registrationResponse,
          }),
        },
      )
      .delete(
        '/api/auth/passkeys/:id',
        async ({ params, principal, services, request, server }) => {
          enforceCredentialLimit(request, server, 'passkey-delete', principal)
          return unwrap(await services.passkeys.delete(principal, params.id))
        },
        { params: t.Object({ id: t.String() }) },
      )
      .post(
        '/api/auth/passkeys/login/options',
        async ({ body, services, request, server }) => {
          enforceCredentialLimit(request, server, 'passkey-login-options')
          return unwrap(await services.passkeys.authenticationOptions(body))
        },
        { body: t.Object({ email: t.Optional(t.String()) }) },
      )
      .post(
        '/api/auth/passkeys/login/verify',
        async ({ body, services, jwt, request, server }) => {
          enforceCredentialLimit(request, server, 'passkey-login-verify')
	          const result = unwrap(await services.passkeys.verifyAuthentication(body as {
	            response: AuthenticationResponseJSON
	          }))
	          if (authPolicy().requireEmailVerification && result.user.emailVerifiedAt === null) {
	            throw new HttpError(unauthorized('Email verification required'))
	          }
	          const token = await signAuthToken(jwt, result.user)
          audit(logger, 'auth.passkey.login', {
            userId: result.user.id,
            passkeyId: result.passkey.id,
          })
          return { token, user: publicUser(result.user), passkey: result.passkey }
        },
        { body: t.Object({ response: authenticationResponse }) },
      )
      .get(
        '/api/auth/:provider/start',
        async ({ params, query, services, request, server }) => {
          enforceCredentialLimit(request, server, `auth-provider-start:${params.provider}`)
          const started = unwrap(await services.authProviders.start(params.provider, query.redirect))
          return providerRedirect(started, { request, publicOrigin, oidcRedirectUri: oidcRedirectUri(params.provider) })
        },
        { params: t.Object({ provider: t.String() }), query: t.Object({ redirect: t.Optional(t.String()) }) },
      )
      .get(
        '/api/auth/:provider/callback',
        async ({ params, query, services, jwt, request, server }) => {
          enforceCredentialLimit(request, server, `auth-provider-callback:${params.provider}`)
          return completeAuthProviderLogin(params.provider, authProviderCallbackParams(query), services, jwt, request)
        },
        { params: t.Object({ provider: t.String() }), query: providerCallbackQuery },
      )
      .get(
        '/api/auth/oidc/:provider/start',
        async ({ params, query, services, request, server }) => {
          enforceCredentialLimit(request, server, `oidc-start:${params.provider}`)
          const started = unwrap(await services.authProviders.start(params.provider, query.redirect))
          return providerRedirect(started, { request, publicOrigin, oidcRedirectUri: oidcRedirectUri(params.provider) })
        },
        { params: t.Object({ provider: t.String() }), query: t.Object({ redirect: t.Optional(t.String()) }) },
      )
      .get(
        '/api/auth/oidc/:provider/callback',
        async ({ params, query, services, jwt, request, server }) => {
          enforceCredentialLimit(request, server, `oidc-callback:${params.provider}`)
          return completeAuthProviderLogin(params.provider, query, services, jwt, request)
        },
        {
          params: t.Object({ provider: t.String() }),
          query: t.Object({ code: t.String(), state: t.String() }),
        },
      )
}
