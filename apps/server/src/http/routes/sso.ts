/** Sign-in with SAML and LDAP, and which of them an email address belongs to. */
import { t } from 'elysia'
import { type AppError, notFound } from '@kawaii-wiki/core'
import { audit, type StructuredLogger } from '../../observability/logging.ts'
import type { AuthProviderLoginStart } from '../../services/auth-providers.ts'
import { SAML_REQUEST_TTL_MS, type SamlServiceProvider } from '../../services/identity/saml.ts'
import type { Services } from '../../services/index.ts'
import type { AutomationEvent } from '../../services/webhooks.ts'
import type { BaseApp } from '../base.ts'
import { HttpError } from '../errors.ts'
import type { RateLimiterFactory, RequestIpServer } from '../rate-limit.ts'
import { publicUser } from '../representations.ts'
import { createSessions, type SessionPolicy } from '../sessions.ts'
import { handOverCookie, handOverKind, rememberState, secureOrigin, signInCookie, signInCookieValue } from '../sign-in-cookies.ts'

const MAX_ACS_BYTES = 512 * 1024
/**
 * Refused responses from one address in a minute, before only small ones are
 * read from it. Checking one costs processor time and needs no sign-in.
 */
const MAX_FAILED_RESPONSES = 10
const HOLD_BACK_MS = 60_000
/**
 * An ordinary response, which is checked in about a tenth of a second. Those
 * still get in, so that nobody can shut out everybody behind the same proxy.
 */
const HELD_BACK_NODES = 1000

export const redirectResponse = (location: string, status: 302 | 303, ...cookies: string[]): Response => {
  const headers = new Headers({ location, 'cache-control': 'no-store' })
  for (const cookie of cookies) headers.append('set-cookie', cookie)
  return new Response(null, { status, headers })
}

/**
 * Sends the browser to the identity provider, and remembers that it was this one
 * that asked. `oidcRedirectUri` is where an OpenID provider sends it back to.
 */
export const providerRedirect = (
  started: AuthProviderLoginStart,
  { request, publicOrigin, oidcRedirectUri }: { request: Request; publicOrigin: string; oidcRedirectUri?: string },
): Response => {
  if (started.browserBinding) {
    return redirectResponse(started.url, 302,
      signInCookie(secureOrigin(publicOrigin), 'sso', started.browserBinding, SAML_REQUEST_TTL_MS / 1000))
  }
  return redirectResponse(started.url, 302, ...(oidcRedirectUri && started.state
    ? [rememberState(request, secureOrigin(oidcRedirectUri), started.state)]
    : []))
}

/** What the sign-in page is told. Codes, so that nothing from a request is shown there. */
const ssoErrorCode = (error: AppError): string => {
  if (error.message === 'An administrator has to link this sign-in to your existing account') return 'link'
  if (error.message === 'Account is deactivated') return 'deactivated'
  if (error.message === 'Your email domain is not allowed for this sign-in method') return 'domain'
  if (error.message === 'External self-registration is disabled') return 'registration'
  return 'failed'
}

const readLimited = async (request: Request, maxBytes: number): Promise<string | null> => {
  const chunks: Uint8Array[] = []
  let size = 0
  for await (const chunk of request.body ?? []) {
    size += chunk.byteLength
    if (size > maxBytes) return null
    chunks.push(chunk)
  }
  return Buffer.concat(chunks).toString('utf8')
}

export interface SsoRoutesContext {
  readonly authPolicy: () => SessionPolicy
  readonly logger: StructuredLogger
  readonly publicOrigin: string
  /** Where OpenID providers send browsers back to. */
  readonly oidcRedirectUris: readonly string[]
  readonly samlEnabled: boolean
  readonly publishAutomation: (event: AutomationEvent) => Promise<void>
  readonly enforceAuthLimit: (request: Request, server: RequestIpServer | null | undefined, scope: string) => void
  /** Looser than the password limit: a whole office can arrive from one address. */
  readonly enforceSsoLimit: (request: Request, server: RequestIpServer | null | undefined, scope: string) => void
  readonly createRateLimiter: RateLimiterFactory
  readonly clientIp: (request: Request, server: RequestIpServer | null | undefined) => string
}

export const createSsoRoutes = ({
  authPolicy,
  logger,
  publicOrigin,
  oidcRedirectUris,
  samlEnabled,
  publishAutomation,
  enforceAuthLimit,
  enforceSsoLimit,
  createRateLimiter,
  clientIp,
}: SsoRoutesContext) => {
  const { signAuthToken, completePasswordSignIn } = createSessions(authPolicy, logger)

  // Only failures are counted, so that a whole office can still sign in from one address.
  const failedResponses = createRateLimiter(MAX_FAILED_RESPONSES)
  const heldBack = new Map<string, number>()
  // Checks under way, any of which may turn out to be a failure.
  const checking = new Map<string, number>()
  const isHeldBack = (address: string): boolean =>
    (heldBack.get(address) ?? 0) > Date.now() || (checking.get(address) ?? 0) >= MAX_FAILED_RESPONSES
  const countFailure = (address: string): void => {
    if (failedResponses.check(`saml:failed:${address}`)) return
    const now = Date.now()
    for (const [held, until] of heldBack) if (until <= now) heldBack.delete(held)
    heldBack.set(address, now + HOLD_BACK_MS)
  }

  /** Checks what was posted, reading less of it from an address that has to be held back. */
  const checkPosted = async (provider: SamlServiceProvider, address: string, body: string | null) => {
    const samlResponse = body === null ? null : new URLSearchParams(body).get('SAMLResponse')
    if (!samlResponse) {
      countFailure(address)
      return { ok: false as const, reason: body === null ? 'too-large' : 'no-response' }
    }
    const slow = isHeldBack(address)
    checking.set(address, (checking.get(address) ?? 0) + 1)
    try {
      const consumed = await provider.consumeResponse(samlResponse, slow ? HELD_BACK_NODES : undefined)
      if (consumed.ok) return consumed
      // Not held against the address when only the holding back refused it, or it might never end.
      if (slow && consumed.reason === 'too-many-nodes') return { ...consumed, reason: 'too-many-failures' }
      countFailure(address)
      return consumed
    } finally {
      const others = checking.get(address)! - 1
      if (others) checking.set(address, others)
      else checking.delete(address)
    }
  }

  // Where a sign-in comes back over plain HTTP, the cookie cannot be a `__Host-`
  // one. A kind that no provider here hands out is not taken, because without
  // the prefix a sibling subdomain can set it.
  const handOverKinds = [...new Set([...(samlEnabled ? [publicOrigin] : []), ...oidcRedirectUris].map(secureOrigin))]
  const secure = secureOrigin(publicOrigin)

  const samlProvider = (services: Services, id: string): SamlServiceProvider => {
    const provider = services.identity.saml.get(id)
    if (!provider) throw new HttpError(notFound('Unknown auth provider'))
    return provider
  }

  const announce = async (isNewUser: boolean, user: Parameters<typeof publicUser>[0]): Promise<void> => {
    if (isNewUser) await publishAutomation({ type: 'user.created', actorId: user.id, data: { user: publicUser(user) } })
  }

  return (app: BaseApp) =>
    app
      .get('/api/auth/discovery', ({ query, services, request, server }) => {
        enforceSsoLimit(request, server, 'discovery')
        return { providers: services.identity.discover(query.email ?? '') }
      }, { query: t.Object({ email: t.Optional(t.String()) }) })
      .get('/api/auth/saml/:provider/metadata', ({ params, services, request, server }) => {
        enforceSsoLimit(request, server, 'saml-metadata')
        return new Response(samlProvider(services, params.provider).metadata(), {
          headers: { 'content-type': 'application/samlmetadata+xml; charset=utf-8' },
        })
      }, { params: t.Object({ provider: t.String() }) })
      .post('/api/auth/saml/:provider/acs', async ({ params, services, request, server }) => {
        enforceSsoLimit(request, server, 'saml-acs')
        const provider = samlProvider(services, params.provider)
        const address = clientIp(request, server)
        // Whether to hold back is decided only once this has arrived: a request can be kept open before that.
        const body = await readLimited(request, MAX_ACS_BYTES)
        const result = await checkPosted(provider, address, body)
        if (!result.ok) {
          audit(logger, 'auth.saml.failed', { userId: null, provider: provider.id, reason: result.reason })
          return redirectResponse('/_login?ssoError=failed', 303)
        }
        // The browser does not send its cookie with a post from another site; the next request brings it.
        return redirectResponse(`/api/auth/saml/${provider.id}/finish?ticket=${encodeURIComponent(result.ticket)}`, 303)
      }, { params: t.Object({ provider: t.String() }), parse: 'none' })
      .get('/api/auth/saml/:provider/finish', async ({ params, query, services, jwt, request, server }) => {
        enforceSsoLimit(request, server, 'saml-finish')
        const provider = samlProvider(services, params.provider)
        const clear = signInCookie(secure, 'sso', '', 0)
        const result = await services.authProviders.callback(
          provider.id,
          { ticket: query.ticket, binding: signInCookieValue(request, secure, 'sso') },
          'saml',
        )
        if (!result.ok) {
          audit(logger, 'auth.saml.failed', { userId: null, provider: provider.id, reason: result.error.message })
          return redirectResponse(`/_login?ssoError=${ssoErrorCode(result.error)}`, 302, clear)
        }
        const { user, identity, isNewUser } = result.value
        const token = await signAuthToken(jwt, user)
        audit(logger, 'auth.saml.login', { userId: user.id, provider: provider.id, isNewUser })
        await announce(isNewUser, user)
        const after = identity.redirectAfter ? `?redirect=${encodeURIComponent(identity.redirectAfter)}` : ''
        return redirectResponse(`/_login${after}#token=${encodeURIComponent(token)}`, 302, clear, handOverCookie(secure, token))
      }, { params: t.Object({ provider: t.String() }), query: t.Object({ ticket: t.Optional(t.String()) }) })
      // Anybody can write a link to `/_login#token=…`, so the sign-in page asks
      // whether this is the browser that the token was given to.
      .post('/api/auth/handover', ({ body, request, server, set }) => {
        enforceSsoLimit(request, server, 'handover')
        const kind = handOverKind(request, handOverKinds, body.token)
        set.status = kind === undefined ? 401 : 204
        return new Response(null, {
          status: set.status,
          headers: {
            'cache-control': 'no-store',
            // Once is enough.
            ...(kind === undefined ? {} : { 'set-cookie': signInCookie(kind, 'handover', '', 0) }),
          },
        })
      }, { body: t.Object({ token: t.String({ maxLength: 8192 }) }) })
      .post('/api/auth/ldap/:provider/login', async ({ params, body, services, jwt, request, server, set }) => {
        // One bucket, whatever name the request gives the directory: names are the caller's to make up.
        enforceAuthLimit(request, server, 'ldap-login')
        const result = await services.authProviders.callback(
          params.provider,
          { username: body.username, password: body.password },
          'ldap',
        )
        if (!result.ok) {
          audit(logger, 'auth.ldap.failed', { userId: null, provider: params.provider, reason: result.error.kind })
          throw new HttpError(result.error)
        }
        const { user, isNewUser } = result.value
        await announce(isNewUser, user)
        return completePasswordSignIn(user, body.totpCode, { services, jwt, set }, () => {
          audit(logger, 'auth.ldap.login', { userId: user.id, provider: params.provider, isNewUser })
        })
      }, {
        params: t.Object({ provider: t.String() }),
        body: t.Object({ username: t.String(), password: t.String(), totpCode: t.Optional(t.String()) }),
      })
}
