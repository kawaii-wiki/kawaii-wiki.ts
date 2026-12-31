import { Elysia } from 'elysia'
import { cors } from '@elysia/cors'
import { jwt } from '@elysia/jwt'
import type { Principal } from '@kawaii-wiki/core'
import type { Env } from '../env.ts'
import type { Services } from '../services/index.ts'
import { toErrorResponse } from './errors.ts'
import type { RequestIpServer } from './rate-limit.ts'

export interface JwtVerifier {
  verify(token: string): Promise<unknown>
}

export interface BaseAppDeps {
  readonly env: Env
  readonly services: Services
  readonly corsOrigin: true | string[]
  readonly principalForToken: (jwt: JwtVerifier, token: string | null | undefined) => Promise<Principal | null>
  /** Who the cookie for files says is asking. See `asset-session.ts`. */
  readonly principalForAssetCookie: (request: Request) => Promise<Principal | null>
  readonly enforcePrivateAnonymousReadLimit: (
    request: Request,
    server: RequestIpServer | null | undefined,
    principal: Principal | null,
  ) => void
  readonly requireAdminRoute: (request: Request, principal: Principal | null) => void
  readonly logRequest: (
    request: Request,
    server: RequestIpServer | null | undefined,
    status: number,
    principal?: Principal | null,
    error?: string,
    /** The pattern the request matched. Unlike its path, this names nothing in the wiki. */
    route?: string,
  ) => void
  readonly logUnhandledError: (error: unknown) => void
  readonly markRequestStarted: (request: Request) => void
  readonly waitUntilReady?: () => Promise<void>
}

export const bearerToken = (authorization: string | undefined): string | null =>
  authorization?.startsWith('Bearer ') ? authorization.slice(7) : null

export const createBaseApp = ({
  env,
  services,
  corsOrigin,
  principalForToken,
  principalForAssetCookie,
  enforcePrivateAnonymousReadLimit,
  requireAdminRoute,
  logRequest,
  logUnhandledError,
  markRequestStarted,
  waitUntilReady = async () => {},
}: BaseAppDeps) =>
  new Elysia()
    // Without credentials, and the cookie for files relies on that: a page of another origin can neither
    // have the browser keep a cookie that `/api/auth/asset-session` sets, nor take the reader's away.
    .use(cors({ origin: corsOrigin, credentials: false }))
    .use(jwt({ name: 'jwt', secret: env.jwtSecret }))
    .decorate('services', services)
    .onRequest(({ request }) => {
      markRequestStarted(request)
    })
    .resolve(async ({ jwt, headers, request, route }): Promise<{ principal: Principal | null }> => {
      const token = bearerToken(headers.authorization)
      // The only requests that a cookie signs in: reading a file, which `<img>` does without a header.
      const isFileRead = route === '/assets/*' && (request.method === 'GET' || request.method === 'HEAD')
      return {
        principal: token === null && isFileRead
          ? await principalForAssetCookie(request)
          : await principalForToken(jwt, token),
      }
    })
    .onBeforeHandle(async ({ request, server, principal }) => {
      await waitUntilReady()
      enforcePrivateAnonymousReadLimit(request, server, principal)
      requireAdminRoute(request, principal)
    })
    .onAfterHandle(({ request, server, set, principal, route, response }) => {
      const status = response instanceof Response ? response.status : typeof set.status === 'number' ? set.status : 200
      logRequest(request, server, status, principal, undefined, route)
    })
    .onError(({ error, set, request, server, route }) => {
      const { status, body } = toErrorResponse(error)
      set.status = status
      if (status >= 500) logUnhandledError(error)
      logRequest(request, server, status, null, body.error.kind, route)
      return body
    })

export type BaseApp = ReturnType<typeof createBaseApp>
