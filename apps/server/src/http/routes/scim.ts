/**
 * `/scim/v2`, for the identity provider that manages accounts. It authenticates
 * with its own bearer token and answers in the SCIM shape, errors included.
 */
import { audit, type StructuredLogger } from '../../observability/logging.ts'
import { ScimError, type ListQuery } from '../../services/identity/scim-protocol.ts'
import type { ScimService } from '../../services/identity/scim.ts'
import type { Services } from '../../services/index.ts'
import type { BaseApp } from '../base.ts'
import type { RateLimiterFactory, RequestIpServer } from '../rate-limit.ts'

const MAX_BODY_BYTES = 1024 * 1024
const FAILED_SIGN_INS_PER_MINUTE = 10
const CONTENT_TYPE = 'application/scim+json; charset=utf-8'

export interface ScimRoutesContext {
  readonly services: Services
  readonly logger: StructuredLogger
  readonly createRateLimiter: RateLimiterFactory
  readonly clientIp: (request: Request, server: RequestIpServer | null | undefined) => string
}

interface Answer {
  readonly status?: number
  readonly body?: object
  readonly location?: string
}

/** Counts while it reads, because a client can leave out or misstate the length. */
const readJson = async (request: Request): Promise<unknown> => {
  const type = request.headers.get('content-type')?.split(';', 1)[0]?.trim().toLowerCase()
  if (type !== 'application/scim+json' && type !== 'application/json') {
    throw new ScimError(415, 'The content type must be application/scim+json')
  }
  const chunks: Uint8Array[] = []
  let size = 0
  for await (const chunk of request.body ?? []) {
    size += chunk.byteLength
    if (size > MAX_BODY_BYTES) throw new ScimError(413, 'The request is larger than 1 MiB')
    chunks.push(chunk)
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'))
  } catch {
    throw new ScimError(400, 'The body is not JSON', 'invalidSyntax')
  }
}

const listQuery = (url: URL): ListQuery => ({
  filter: url.searchParams.get('filter') ?? undefined,
  startIndex: url.searchParams.get('startIndex') ?? undefined,
  count: url.searchParams.get('count') ?? undefined,
})

const attributeList = (url: URL, name: string): string[] | null =>
  url.searchParams.get(name)?.split(',').map((one) => one.trim().toLowerCase()) ?? null

/** Providers ask for groups without their members, which can be many. */
const withMembers = (url: URL): boolean =>
  !attributeList(url, 'excludedAttributes')?.includes('members')
  && (attributeList(url, 'attributes')?.includes('members') ?? true)

const found = <T>(items: ReadonlyArray<T & { id: string }>, id: string): T => {
  const item = items.find((one) => one.id === id)
  if (!item) throw new ScimError(404, 'Resource not found')
  return item
}

export const createScimRoutes = ({ services, logger, createRateLimiter, clientIp }: ScimRoutesContext) => {
  const failedSignIns = createRateLimiter(FAILED_SIGN_INS_PER_MINUTE)

  const authenticate = (request: Request, server: RequestIpServer | null | undefined): ScimService => {
    const scim = services.identity.scim
    if (!scim) throw new ScimError(404, 'SCIM provisioning is not configured')
    if (scim.authorized(request.headers.get('authorization'))) return scim
    if (!failedSignIns.check(`scim:sign-in:${clientIp(request, server)}`)) {
      throw new ScimError(429, 'Too many failed attempts; try again in a minute')
    }
    audit(logger, 'scim.auth.failed', { userId: null })
    throw new ScimError(401, 'A valid bearer token is required')
  }

  const respond = async (
    { request, server, set }: { request: Request; server: RequestIpServer | null | undefined; set: { status?: number | string } },
    work: (scim: ScimService, url: URL) => Promise<Answer>,
  ): Promise<Response> => {
    const headers: Record<string, string> = { 'cache-control': 'no-store', 'content-type': CONTENT_TYPE }
    let answer: Answer
    try {
      answer = await work(authenticate(request, server), new URL(request.url))
    } catch (error) {
      if (!(error instanceof ScimError)) {
        logger.error({ type: 'scim', action: 'request_failed', error: error instanceof Error ? error.message : String(error) })
      }
      const known = error instanceof ScimError ? error : new ScimError(500, 'Internal error')
      if (known.status === 401) headers['www-authenticate'] = 'Bearer realm="scim"'
      answer = { status: known.status, body: known.toJSON() }
    }
    set.status = answer.status ?? 200
    if (answer.location) headers.location = answer.location
    if (!answer.body) delete headers['content-type']
    return new Response(answer.body ? JSON.stringify(answer.body) : null, { status: answer.status ?? 200, headers })
  }

  const created = (body: object & { meta?: unknown }): Answer =>
    ({ status: 201, body, location: (body.meta as { location?: string } | undefined)?.location })

  const resource = (answer: object): Answer => ({ body: answer })
  const noContent: Answer = { status: 204 }
  const parseNone = { parse: 'none' as const }

  return (app: BaseApp) =>
    app
      .get('/scim/v2/ServiceProviderConfig', (context) => respond(context, async (scim) => resource(scim.discovery.serviceProviderConfig)))
      .get('/scim/v2/ResourceTypes', (context) => respond(context, async (scim) => resource(scim.discovery.resourceTypes)))
      .get('/scim/v2/ResourceTypes/:id', (context) => respond(context, async (scim) =>
        resource(found(scim.discovery.resourceTypes.Resources as Array<{ id: string }>, context.params.id))))
      .get('/scim/v2/Schemas', (context) => respond(context, async (scim) => resource(scim.discovery.schemas)))
      .get('/scim/v2/Schemas/:id', (context) => respond(context, async (scim) =>
        resource(found(scim.discovery.schemas.Resources as Array<{ id: string }>, context.params.id))))
      .get('/scim/v2/Users', (context) => respond(context, async (scim, url) => resource(await scim.listUsers(listQuery(url)))))
      .post('/scim/v2/Users', (context) => respond(context, async (scim) =>
        created(await scim.createUser(await readJson(context.request)))), parseNone)
      .get('/scim/v2/Users/:id', (context) => respond(context, async (scim) => resource(await scim.getUser(context.params.id))))
      .put('/scim/v2/Users/:id', (context) => respond(context, async (scim) =>
        resource(await scim.replaceUser(context.params.id, await readJson(context.request)))), parseNone)
      .patch('/scim/v2/Users/:id', (context) => respond(context, async (scim) =>
        resource(await scim.patchUser(context.params.id, await readJson(context.request)))), parseNone)
      .delete('/scim/v2/Users/:id', (context) => respond(context, async (scim) => {
        await scim.deleteUser(context.params.id)
        return noContent
      }), parseNone)
      .get('/scim/v2/Groups', (context) => respond(context, async (scim, url) =>
        resource(await scim.listGroups(listQuery(url), withMembers(url)))))
      .post('/scim/v2/Groups', (context) => respond(context, async (scim) =>
        created(await scim.createGroup(await readJson(context.request)))), parseNone)
      .get('/scim/v2/Groups/:id', (context) => respond(context, async (scim, url) =>
        resource(await scim.getGroup(context.params.id, withMembers(url)))))
      .put('/scim/v2/Groups/:id', (context) => respond(context, async (scim) =>
        resource(await scim.replaceGroup(context.params.id, await readJson(context.request)))), parseNone)
      .patch('/scim/v2/Groups/:id', (context) => respond(context, async (scim) =>
        resource(await scim.patchGroup(context.params.id, await readJson(context.request)))), parseNone)
      .delete('/scim/v2/Groups/:id', (context) => respond(context, async (scim) => {
        await scim.deleteGroup(context.params.id)
        return noContent
      }), parseNone)
}
