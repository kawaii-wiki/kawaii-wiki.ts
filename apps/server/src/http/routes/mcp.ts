/**
 * The MCP endpoint: `POST /api/mcp` with a personal API key.
 *
 * It lives under `/api` because a wiki page can have the path `/mcp`, and
 * because proxies in front of the wiki already pass `/api` on.
 */
import type { Env } from '../../env.ts'
import { createMcpServer, type McpServerDeps } from '../../mcp/server.ts'
import { INTERNAL_ERROR, RpcError, errorBody, parseMessage } from '../../mcp/protocol.ts'
import type { ResolvedPersonalApiKey } from '../../services/personal-api-keys.ts'
import type { BaseApp } from '../base.ts'
import type { RateLimiterFactory, RequestIpServer } from '../rate-limit.ts'

const MAX_BODY_BYTES = 2 * 1024 * 1024
const CALLS_PER_MINUTE = 120
const CHANGES_PER_MINUTE = 30
const FAILED_SIGN_INS_PER_MINUTE = 30

export interface McpRoutesContext extends McpServerDeps {
  readonly env: Env
  readonly createRateLimiter: RateLimiterFactory
  readonly clientIp: (request: Request, server: RequestIpServer | null | undefined) => string
  readonly allowComment: (request: Request, server: RequestIpServer | null | undefined, key: ResolvedPersonalApiKey) => boolean
}

/** Browsers name the site a request comes from. Only the wiki itself and the sites it trusts may use this. */
const requireKnownOrigin = (request: Request, env: Env): void => {
  const origin = request.headers.get('origin')
  if (origin === null) return
  const known = [new URL(env.auth.publicOrigin).origin, ...(env.cors.origins ?? [])]
  if (!known.includes(origin)) throw new RpcError(403, 403, 'Requests from this origin are not allowed')
}

const requireJson = (request: Request): void => {
  const type = request.headers.get('content-type')?.split(';', 1)[0]?.trim().toLowerCase()
  if (type !== 'application/json') throw new RpcError(415, 415, 'The content type must be application/json')
}

/** Counts while it reads, because a client can leave out or misstate the length. */
const readBody = async (request: Request): Promise<string> => {
  const chunks: Uint8Array[] = []
  let size = 0
  for await (const chunk of request.body ?? []) {
    size += chunk.byteLength
    if (size > MAX_BODY_BYTES) throw new RpcError(413, 413, 'The request is larger than 2 MiB')
    chunks.push(chunk)
  }
  return Buffer.concat(chunks).toString('utf8')
}

const bearerToken = (request: Request): string | null =>
  request.headers.get('authorization')?.match(/^Bearer +(\S+)$/i)?.[1] ?? null

const tooMany = (): RpcError =>
  new RpcError(429, 429, 'Too many requests; try again in a minute', { headers: { 'retry-after': '60' } })

export const createMcpRoutes = ({ env, createRateLimiter, clientIp, allowComment, ...deps }: McpRoutesContext) => {
  const { services, logger } = deps
  const mcp = createMcpServer(deps)
  const calls = createRateLimiter(CALLS_PER_MINUTE)
  const changes = createRateLimiter(CHANGES_PER_MINUTE)
  const failedSignIns = createRateLimiter(FAILED_SIGN_INS_PER_MINUTE)

  const authenticate = async (request: Request, server: RequestIpServer | null | undefined): Promise<ResolvedPersonalApiKey> => {
    const key = await services.personalApiKeys.resolve(bearerToken(request))
    if (key) return key
    if (!failedSignIns.check(`mcp:sign-in:${clientIp(request, server)}`)) throw tooMany()
    throw new RpcError(401, 401, 'A valid personal API key is required', {
      headers: { 'www-authenticate': 'Bearer realm="kawaii-wiki", error="invalid_token"' },
    })
  }

  const answer = async (request: Request, server: RequestIpServer | null | undefined): Promise<Response> => {
    requireKnownOrigin(request, env)
    const key = await authenticate(request, server)
    if (!calls.check(`mcp:call:${key.keyId}`)) throw tooMany()
    requireJson(request)
    const message = parseMessage(await readBody(request), request.headers)
    const result = await mcp.handle(message, {
      key,
      signal: request.signal,
      allowWrite: () => changes.check(`mcp:change:${key.keyId}`),
      allowComment: () => allowComment(request, server, key),
    })
    return result === null ? new Response(null, { status: 202 }) : Response.json({ jsonrpc: '2.0', id: message.id, result })
  }

  const refusal = (error: unknown): Response => {
    if (!(error instanceof RpcError)) {
      logger.error({ type: 'mcp', action: 'request_failed', error: error instanceof Error ? error.message : String(error) })
    }
    const known = error instanceof RpcError ? error : new RpcError(500, INTERNAL_ERROR, 'Internal error')
    return Response.json(errorBody(known), { status: known.status, headers: { ...known.details.headers } })
  }

  const notAllowed = (): Response => new Response(null, { status: 405, headers: { allow: 'POST' } })

  return (app: BaseApp) =>
    app
      .post('/api/mcp', async ({ request, server, set }) => {
        const response = await answer(request, server).catch(refusal)
        response.headers.set('cache-control', 'no-store')
        set.status = response.status
        return response
      }, { parse: 'none' })
      .get('/api/mcp', notAllowed)
      .delete('/api/mcp', notAllowed)
}
