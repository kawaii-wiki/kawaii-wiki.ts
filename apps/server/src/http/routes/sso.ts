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
import type { RequestIpServer } from '../rate-limit.ts'
import { publicUser } from '../representations.ts'
import { createSessions, type SessionPolicy } from '../sessions.ts'

const MAX_ACS_BYTES = 512 * 1024

const secure = (publicOrigin: string): boolean => publicOrigin.startsWith('https:')
/** `__Host-` keeps a sibling subdomain from setting it, which browsers only allow over HTTPS. */
const cookieName = (publicOrigin: string): string => secure(publicOrigin) ? '__Host-kawaii_sso' : 'kawaii_sso'

const ssoCookie = (publicOrigin: string, value: string, maxAge: number): string =>
  `${cookieName(publicOrigin)}=${value}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${maxAge}${secure(publicOrigin) ? '; Secure' : ''}`

const cookieValue = (request: Request, name: string): string | undefined =>
  request.headers.get('cookie')?.split(';').map((part) => part.trim())
    .find((part) => part.startsWith(`${name}=`))?.slice(name.length + 1)

const redirectResponse = (location: string, status: 302 | 303, cookie?: string): Response =>
  new Response(null, {
    status,
    headers: { location, 'cache-control': 'no-store', ...(cookie ? { 'set-cookie': cookie } : {}) },
  })

/** Sends the browser to the identity provider, and remembers that it was this one that asked. */
export const providerRedirect = (started: AuthProviderLoginStart, publicOrigin: string): Response =>
  redirectResponse(started.url, 302, started.browserBinding
    ? ssoCookie(publicOrigin, started.browserBinding, SAML_REQUEST_TTL_MS / 1000)
    : undefined)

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
  readonly publishAutomation: (event: AutomationEvent) => Promise<void>
  readonly enforceAuthLimit: (request: Request, server: RequestIpServer | null | undefined, scope: string) => void
  /** Looser than the password limit: a whole office can arrive from one address. */
  readonly enforceSsoLimit: (request: Request, server: RequestIpServer | null | undefined, scope: string) => void
}

export const createSsoRoutes = ({
  authPolicy,
  logger,
  publicOrigin,
  publishAutomation,
  enforceAuthLimit,
  enforceSsoLimit,
}: SsoRoutesContext) => {
  const { signAuthToken, completePasswordSignIn } = createSessions(authPolicy, logger)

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
        const body = await readLimited(request, MAX_ACS_BYTES)
        const samlResponse = body === null ? null : new URLSearchParams(body).get('SAMLResponse')
        const result = samlResponse
          ? await provider.consumeResponse(samlResponse)
          : { ok: false as const, reason: body === null ? 'too-large' : 'no-response' }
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
        const clear = ssoCookie(publicOrigin, '', 0)
        const result = await services.authProviders.callback(
          provider.id,
          { ticket: query.ticket, binding: cookieValue(request, cookieName(publicOrigin)) },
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
        return redirectResponse(`/_login${after}#token=${encodeURIComponent(token)}`, 302, clear)
      }, { params: t.Object({ provider: t.String() }), query: t.Object({ ticket: t.Optional(t.String()) }) })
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
