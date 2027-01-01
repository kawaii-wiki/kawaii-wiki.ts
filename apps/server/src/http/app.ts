/**
 * HTTP composition root. Cross-cutting concerns are declared once here; domain
 * routes live in focused Elysia callback plugins under `http/routes`.
 */
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { openapi } from '@elysia/openapi'
import {
  can,
  forbidden,
  isPersonalPath,
  type Principal,
  type PublicSettings,
  unauthorized,
  offersSyncedBlocks,
} from '@kawaii-wiki/core'
import type { Env } from '../env.ts'
import type { LdapConnector } from '../services/identity/ldap-client.ts'
import type { MailSender } from '../services/index.ts'
import { createCollabRuntime, createPresenceRuntime } from '../realtime/runtime.ts'
import { createAssetStorage, type AssetStorage } from '../storage/assets.ts'
import { createGitStorage, type GitConfig } from '../storage/git.ts'
import { createGitSyncHandlers, startGitSyncScheduler } from '../storage/git-sync.ts'
import { isUserActive } from '../services/users.ts'
import type { SearchIndexer } from '../services/search.ts'
import type { ElasticsearchHealth } from '../search/elasticsearch/search.ts'
import {
  audit,
  createAuditLogger,
  consoleStructuredLogger,
  requestLog,
  withoutPersonalPaths,
  type StructuredLogger,
} from '../observability/logging.ts'
import type { AutomationEvent, WebhookFetcher, WebhookHostnameResolver } from '../services/webhooks.ts'
import type { DatabaseAdapter } from './database-adapter.ts'
import { HttpError } from './errors.ts'
import { requireHttpPermission } from './permissions.ts'
import {
  authRateLimitError,
  clientIp,
  createRateLimiterFactory,
  rateLimitError,
  type RateLimiter,
  type RateLimiterFactory,
  type RequestIpServer,
} from './rate-limit.ts'
import { createBaseApp, type JwtVerifier } from './base.ts'
import { createAssetSessions, type AssetSession } from './asset-session.ts'
import { wasLiftedAt } from '../repositories/page-restrictions.ts'
import { pageSnapshot } from './representations.ts'
import { runPageWrite, sharedPageWrite, type PageChangedAction, type PageWriteEffectsInput, type SharedPageWrite } from './page-write.ts'
import { createPageCommands } from './page-commands.ts'
import { announceReviewReminder } from './review-events.ts'
import { unrefTimer } from '../utils/timers.ts'
import { createAdminRoutes } from './routes/admin.ts'
import { createAssetRoutes } from './routes/assets.ts'
import { createAuthRoutes } from './routes/auth.ts'
import { type BaseFlowRoutesContext, createBaseFlowRoutes } from './routes/base-flows.ts'
import { type BaseRoutesContext, createBaseRoutes } from './routes/bases.ts'
import { createExportImportRoutes } from './routes/export-import.ts'
import { createIdentityRoutes } from './routes/identity.ts'
import { createScimRoutes } from './routes/scim.ts'
import { createSsoRoutes } from './routes/sso.ts'
import { createGitRoutes } from './routes/git.ts'
import { createMcpRoutes } from './routes/mcp.ts'
import { createCommentRoutes } from './routes/comments.ts'
import { createPageRoutes } from './routes/pages.ts'
import { createSyncedBlockRoutes } from './routes/synced-blocks.ts'
import { createPersonalApiKeyRoutes } from './routes/personal-api-keys.ts'
import { createPreferenceRoutes } from './routes/preferences.ts'
import { createAiRoutes } from './routes/ai.ts'
import { scheduleAiWork } from '../ai/schedule.ts'
import { createNotificationRoutes } from './routes/notifications.ts'
import { createRealtimeRoutes } from './routes/realtime.ts'
import { createReviewRoutes } from './routes/reviews.ts'
import { createSearchRoutes } from './routes/search.ts'
import { createSetupRoutes } from './routes/setup.ts'
import { createSpaceRoutes } from './routes/spaces.ts'
import { createStaticRoutes } from './routes/static.ts'
import { createSystemRoutes } from './routes/system.ts'
import { APP_VERSION } from '../version.ts'
import { countProblems, processMetrics, type Metrics } from '../observability/metrics.ts'
import { createTracer } from '../observability/tracing.ts'
import type { MigrationAdapter } from '../migration/adapter.ts'
import { createMigrationPlatform } from '../migration/index.ts'
import { createMigrationTarget } from '../migration/target.ts'
import { createMigrationRoutes } from './routes/migrations.ts'
import { createNotionSendService } from '../notion-send/service.ts'
import { createNotionSendRoutes } from './routes/notion-send.ts'
import { createTemplateRoutes } from './routes/templates.ts'

export interface AppDeps {
  readonly database: DatabaseAdapter
  readonly env: Env
  readonly logger?: StructuredLogger
  readonly assetStorage?: AssetStorage
  readonly searchIndexer?: SearchIndexer
  readonly elasticsearchHealth?: () => Promise<ElasticsearchHealth>
  readonly mailSender?: MailSender
  /** How LDAP directories are reached, in place of the network. */
  readonly ldapConnector?: LdapConnector
  readonly webhookFetcher?: WebhookFetcher
  readonly webhookResolver?: WebhookHostnameResolver
  /**
   * Builds rate limiters for the app. Defaults to a SQLite-family strategy
   * (DB-backed when the realtime bus is `db`, else in-memory). Non-SQLite
   * drivers supply their own factory — Postgres uses in-memory limiters.
   */
  readonly rateLimiterFactory?: RateLimiterFactory
  /** Instead of the built-in sources for import jobs. */
  readonly migrationAdapters?: readonly MigrationAdapter[]
  /** Import jobs stop at a safe point when it aborts. */
  readonly stopping?: AbortSignal
  /** What `GET /api/metrics` reports. The workers beside the app count into the same one. */
  readonly metrics?: Metrics
}

interface TokenPrincipal {
  readonly id: string
  readonly issuedAtMs: number
  readonly expiresAt: number | null
  readonly mfaSetup: boolean
}

const AUTH_RATE_LIMIT_ATTEMPTS = 10
const CREDENTIAL_RATE_LIMIT_ATTEMPTS = 10
const ASSET_UPLOAD_RATE_LIMIT_ATTEMPTS = 20
const UNFURL_RATE_LIMIT_ATTEMPTS = 30
const PRIVATE_ANON_READ_RATE_LIMIT_ATTEMPTS = 120
const COMMENT_RATE_LIMIT_ATTEMPTS = 10
const AI_RATE_LIMIT_ATTEMPTS = 10
/** A shared page asks for itself and then for each of its pictures. */
const SHARE_RATE_LIMITS = { read: 600, write: 30 } as const
const SSO_RATE_LIMIT_ATTEMPTS = 100
/** Each can keep the server busy for seconds. The web app asks again after changes, so queries come often. */
const BASE_RATE_LIMITS = { query: 600, export: 20, import: 240, button: 120 } as const
/** `read` and `submit` are per visitor and form, `total` is what one form takes from everyone together. */
const FORM_RATE_LIMITS = { read: 60, submit: 5, total: 30 } as const
const RATE_LIMIT_WINDOW_MS = 60_000
const REALTIME_TICKET_TTL_MS = 30_000
const API_KEY_ACTOR = /^api-key:(.+)$/

/** A signed-in person, and when the token behind the session was issued. */
type SessionPrincipal = Principal & { readonly sessionAt?: number }

const tokenPrincipalFromPayload = (payload: unknown): TokenPrincipal | null => {
  const data = payload && typeof payload === 'object' ? (payload as Record<string, unknown>) : null
  if (!data) return null
  const id = data?.sub
  if (typeof id !== 'string') {
    return null
  }
  const issuedAtMs =
    typeof data.iatMs === 'number'
      ? data.iatMs
      : typeof data.iat === 'number'
        ? data.iat * 1000
        : 0
  return { id, issuedAtMs, expiresAt: typeof data.exp === 'number' ? data.exp : null, mfaSetup: data.mfaSetup === true }
}

const verifyTokenPrincipal = async (jwt: JwtVerifier, token: string | null | undefined): Promise<TokenPrincipal | null> => {
  if (!token) return null
  try {
    return tokenPrincipalFromPayload(await jwt.verify(token))
  } catch {
    return null
  }
}

export const createApp = ({
  database,
  env,
  logger: suppliedLogger = consoleStructuredLogger,
  assetStorage: suppliedAssetStorage,
  searchIndexer,
  elasticsearchHealth,
  mailSender,
  ldapConnector,
  webhookFetcher,
  webhookResolver,
  rateLimiterFactory: suppliedRateLimiterFactory,
  migrationAdapters,
  stopping,
  metrics = processMetrics,
}: AppDeps) => {
  const logger = createAuditLogger(database.auditLogRepo, countProblems(suppliedLogger, metrics), env.audit)
  const tracing = env.observability?.tracing
  const tracer = tracing ? createTracer(tracing, { version: APP_VERSION, logger }) : null
  stopping?.addEventListener('abort', () => tracer?.stop(), { once: true })
  const assetStorage = suppliedAssetStorage ?? createAssetStorage(env.assetStorage)
  const services = database.createServices({
    assetUrl: assetStorage.url,
    auth: env.auth,
    assetUpload: env.assetUpload,
    attachmentText: env.attachmentText,
    search: env.search,
    searchIndexer,
    branding: env.branding,
    localization: env.localization,
    mail: env.mail,
    mailSender,
    ldapConnector,
    logger,
    ...(tracer ? { tracer } : {}),
    webhookFetcher,
    webhookResolver,
    allowPrivateWebhookTargets: env.webhooks.allowPrivateTargets,
    webhookPolicy: {
      maxAttempts: env.webhooks.maxAttempts,
      backoffMs: env.webhooks.backoffMs,
      maxResponseBytes: env.webhooks.maxResponseBytes,
      maxErrorBytes: env.webhooks.maxErrorBytes,
    },
    formSecret: env.jwtSecret,
    ai: env.ai ?? null,
    automationRetry: { maxAttempts: env.webhooks.maxAttempts, backoffMs: env.webhooks.backoffMs },
    // Both are defined further down, and only used once rows are written.
    onAutomationPage: async (page, principal, baseId) => {
      await runPageWrite(pageWriteEffects, {
        action: 'created', page, principal, auditAction: 'page.create', auditData: { source: 'automation', base: baseId }, automationType: 'page.created',
      })
    },
    onBaseChange: ({ action, actorId, baseId, home, row, related = [], data }) => {
      const isPersonal = [home, row?.path, data?.page].some((path) => typeof path === 'string' && isPersonalPath(path))
      if (!isPersonal) audit(logger, action, { userId: actorId, path: row?.path ?? home, baseId, ...(row ? { rowId: row.id } : {}), ...data })
      if (action === 'base.export') return
      // With a row, only those who may see its page hear of it. The rows of an import are reported one by one.
      // Bases that link to this one may show something else now. Of a personal space they only hear with a row to name,
      // which only its owner receives.
      if (action !== 'base.import') {
        for (const base of [baseId, ...(row || !isPersonal ? related : [])]) bus.emit({ type: 'base:changed', base, ...(row ? { row: row.id } : {}) })
      }
      if (isPersonal) return
      // Webhooks and automation rules hear of it too. A row is a page, so rules find it like any other.
      void publishAutomation({
        type: action,
        actorId,
        data: { base: { id: baseId, page: home }, ...(row ? { page: { id: row.id, path: row.path } } : {}), changes: data ?? {} },
      })
    },
  })
  const settingsReady = services.settings.initialize()
  const corsOrigin = env.cors.origins === null ? true : [...env.cors.origins]
  const createAppRateLimiter: RateLimiterFactory = suppliedRateLimiterFactory ?? createRateLimiterFactory({
    windowMs: RATE_LIMIT_WINDOW_MS,
    database: env.realtime.eventBus === 'db' ? database.rateLimitDatabase : null,
  })
  const authLimiter = createAppRateLimiter(AUTH_RATE_LIMIT_ATTEMPTS)
  const credentialLimiter = createAppRateLimiter(CREDENTIAL_RATE_LIMIT_ATTEMPTS)
  const assetUploadLimiter = createAppRateLimiter(ASSET_UPLOAD_RATE_LIMIT_ATTEMPTS)
  const unfurlLimiter = createAppRateLimiter(UNFURL_RATE_LIMIT_ATTEMPTS)
  const privateAnonReadLimiter = createAppRateLimiter(PRIVATE_ANON_READ_RATE_LIMIT_ATTEMPTS)
  const commentLimiter = createAppRateLimiter(COMMENT_RATE_LIMIT_ATTEMPTS)
  const aiLimiter = createAppRateLimiter(env.ai?.requestsPerMinute ?? AI_RATE_LIMIT_ATTEMPTS)
  const shareLimiters = {
    read: createAppRateLimiter(SHARE_RATE_LIMITS.read),
    write: createAppRateLimiter(SHARE_RATE_LIMITS.write),
  }
  const ssoLimiter = createAppRateLimiter(SSO_RATE_LIMIT_ATTEMPTS)
  const baseLimiters = {
    query: createAppRateLimiter(BASE_RATE_LIMITS.query),
    export: createAppRateLimiter(BASE_RATE_LIMITS.export),
    import: createAppRateLimiter(BASE_RATE_LIMITS.import),
    button: createAppRateLimiter(BASE_RATE_LIMITS.button),
  }
  const formLimiters = {
    read: createAppRateLimiter(FORM_RATE_LIMITS.read),
    submit: createAppRateLimiter(FORM_RATE_LIMITS.submit),
    total: createAppRateLimiter(FORM_RATE_LIMITS.total),
  }
  const webIndex = join(env.webDistDir, 'index.html')
  const hasWebDist = existsSync(webIndex)
  const requestStartedAt = new WeakMap<Request, number>()
  const feedCache = new Map<string, { createdAt: number; xml: string }>()

  const logRequest = (
    request: Request,
    server: RequestIpServer | null | undefined,
    status: number,
    principal: Principal | null = null,
    error?: string,
    route?: string,
  ): void => {
    const startedAt = requestStartedAt.get(request) ?? Date.now()
    metrics.request({ method: request.method, route, status, seconds: (Date.now() - startedAt) / 1000 })
    tracer?.endRequest(request, route, status)
    const url = new URL(request.url)
    // The addresses of public links and forms are secrets.
    const safePath = withoutPersonalPaths(url.pathname
      .replace(/^\/api\/shared\/[^/]+/, '/api/shared/[redacted]')
      .replace(/^\/api\/forms\/[^/]+/, '/api/forms/[redacted]')
      .replace(/^((?:\/ui)?\/_form\/)[^/]+/, '$1[redacted]'))
    requestLog(logger, {
      method: request.method,
      path: safePath,
      status,
      durationMs: Date.now() - startedAt,
      ip: clientIp(request, server, env.trustProxyHeaders),
      userId: principal?.id ?? null,
      ...(error ? { error: withoutPersonalPaths(error) } : {}),
    })
  }

  const publicSettings = (): PublicSettings => ({
    ...services.settings.public(),
    mailConfigured: services.recovery.mailConfigured(),
  })

  const privateWiki = (): boolean => services.settings.public().privateWiki
  const authPolicy = () => {
    const settings = services.settings.public()
    return {
      registration: settings.registration,
      requireEmailVerification: settings.requireEmailVerification,
      requireTwoFactor: settings.requireTwoFactor,
      tokenTtlSeconds: settings.tokenTtlSeconds,
    }
  }
  const assetPolicy = () => ({ maxBytes: services.settings.public().assetMaxBytes })

  const principalForUserId = async (userId: string): Promise<Principal | null> => {
    const user = await services.users.findById(userId)
    if (!isUserActive(user)) return null
    return services.authz.principalForUser(user)
  }

  /** The account as far as it may act for a session that was signed in at `sessionAt`, or null. */
  const userOfSession = async (userId: string, sessionAt: number) => {
    const user = await services.users.findById(userId)
    return isUserActive(user) && user.tokenInvalidBefore <= sessionAt ? user : null
  }

  const renewPrincipal = async (principal: Principal): Promise<Principal | null> => {
    if (principal.id.startsWith('api-key:')) return services.authz.renewed(principal, null)
    const user = await services.users.findById(principal.id)
    return isUserActive(user) ? services.authz.renewed(principal, user) : null
  }

  /**
   * `renewPrincipal` for a connection that stays open: it also ends with the
   * session that opened it, as after "End sessions".
   */
  const renewConnection = async (principal: SessionPrincipal): Promise<SessionPrincipal | null> => {
    if (principal.sessionAt === undefined) return renewPrincipal(principal)
    const user = await userOfSession(principal.id, principal.sessionAt)
    return user ? { ...await services.authz.renewed(principal, user), sessionAt: principal.sessionAt } : null
  }

  /** The person as a session that was signed in at `sessionAt` may act for them now, or null. */
  const principalForSession = async (userId: string, sessionAt: number): Promise<SessionPrincipal | null> => {
    const user = await userOfSession(userId, sessionAt)
    return user ? { ...await services.authz.principalForUser(user), sessionAt } : null
  }

  const principalForToken = async (jwt: JwtVerifier, token: string | null | undefined): Promise<SessionPrincipal | null> => {
    const apiKeyPrincipal = await services.apiKeys.resolve(token)
    if (apiKeyPrincipal) return apiKeyPrincipal

    const tokenPrincipal = await verifyTokenPrincipal(jwt, token)
    if (!tokenPrincipal) return null
    if (tokenPrincipal.mfaSetup) return null
    return principalForSession(tokenPrincipal.id, tokenPrincipal.issuedAtMs)
  }

  const assetSessions = createAssetSessions(env.jwtSecret)

  /** What the cookie for files is to name, from the token of a person who is signed in. API keys get none. */
  const assetSessionForToken = async (jwt: JwtVerifier, token: string | null): Promise<AssetSession | null> => {
    const claims = await verifyTokenPrincipal(jwt, token)
    if (!claims || claims.mfaSetup || claims.expiresAt === null) return null
    if (!await userOfSession(claims.id, claims.issuedAtMs)) return null
    return { userId: claims.id, sessionAt: claims.issuedAtMs, expiresAt: claims.expiresAt }
  }

  const principalForAssetCookie = async (request: Request): Promise<SessionPrincipal | null> => {
    const session = assetSessions.read(request)
    return session ? principalForSession(session.userId, session.sessionAt) : null
  }

  const realtimeTicketRepo = database.realtimeTicketRepo

  const mintRealtimeTicket = async (principal: SessionPrincipal | null): Promise<{ ticket: string; expiresAt: number }> => {
    if (!principal) throw new HttpError(unauthorized())
    const now = Date.now()
    const ticket = `${crypto.randomUUID()}-${crypto.randomUUID()}`
    const expiresAt = now + REALTIME_TICKET_TTL_MS
    await realtimeTicketRepo.cleanupExpired(now)
    await realtimeTicketRepo.insert({ ticket, userId: principal.id, expiresAt, createdAt: principal.sessionAt ?? now })
    return { ticket, expiresAt }
  }

  const consumeRealtimeTicket = async (ticket: string | null | undefined): Promise<SessionPrincipal | null> => {
    if (!ticket) return null
    const row = await realtimeTicketRepo.consume(ticket)
    if (!row || row.expiresAt <= Date.now()) return null
    return principalForSession(row.userId, row.createdAt)
  }

  const canReadAssets = async (principal: Principal | null): Promise<boolean> =>
    principal ? can(principal, 'asset:read') : !privateWiki() && await services.authz.canAnonymous('asset:read')

  const requireAssetRead = async (principal: Principal | null): Promise<void> => {
    if (privateWiki() && !principal) throw new HttpError(unauthorized())
    if (!await canReadAssets(principal)) throw new HttpError(forbidden())
  }

  const requireSearchRead = (principal: Principal | null): void => {
    if (privateWiki() && !principal) throw new HttpError(unauthorized())
    requireHttpPermission(principal, 'search:read')
  }

  const isAdminRoute = (pathname: string): boolean =>
    pathname === '/api/admin' || pathname.startsWith('/api/admin/')

  const requireAdminRoute = (request: Request, principal: Principal | null): void => {
    if (!isAdminRoute(new URL(request.url).pathname)) return
    requireHttpPermission(principal, 'admin:access')
  }

  const rateLimitKey = (
    request: Request,
    server: RequestIpServer | null | undefined,
    scope: string,
    principal: Principal | null = null,
  ): string => {
    const subject = principal?.id ?? 'anonymous'
    return `${scope}:${subject}:${clientIp(request, server, env.trustProxyHeaders)}`
  }

  const enforceRateLimit = (
    limiter: RateLimiter,
    request: Request,
    server: RequestIpServer | null | undefined,
    scope: string,
    principal: Principal | null,
    message: string,
  ): void => {
    if (!limiter.check(rateLimitKey(request, server, scope, principal))) {
      throw new HttpError(rateLimitError(message))
    }
  }

  const enforceAuthLimit = (
    request: Request,
    server: RequestIpServer | null | undefined,
    scope: string,
  ): void => {
    if (!authLimiter.check(rateLimitKey(request, server, scope))) {
      throw new HttpError(authRateLimitError())
    }
  }

  const enforceCredentialLimit = (
    request: Request,
    server: RequestIpServer | null | undefined,
    scope: string,
    principal: Principal | null = null,
  ): void => {
    enforceRateLimit(
      credentialLimiter,
      request,
      server,
      `credential:${scope}`,
      principal,
      'Too many credential attempts; try again later',
    )
  }

  const enforceSsoLimit = (
    request: Request,
    server: RequestIpServer | null | undefined,
    scope: string,
  ): void => {
    enforceRateLimit(ssoLimiter, request, server, `sso:${scope}`, null, 'Too many authentication attempts; try again later')
  }

  const enforceAssetUploadLimit = (
    request: Request,
    server: RequestIpServer | null | undefined,
    principal: Principal | null,
  ): void => {
    enforceRateLimit(
      assetUploadLimiter,
      request,
      server,
      'asset:upload',
      principal,
      'Too many asset uploads; try again later',
    )
  }

  const enforceUnfurlLimit = (
    request: Request,
    server: RequestIpServer | null | undefined,
    principal: Principal | null,
  ): void => {
    enforceRateLimit(
      unfurlLimiter,
      request,
      server,
      'link:unfurl',
      principal,
      'Too many link preview requests; try again later',
    )
  }

  const enforceCommentLimit = (
    request: Request,
    server: RequestIpServer | null | undefined,
    principal: Principal | null,
    scope: 'comment:create' | 'comment:change' = 'comment:create',
  ): void => {
    enforceRateLimit(commentLimiter, request, server, scope, principal, 'Too many comments; try again later')
  }

  const enforceShareLimit = (
    kind: keyof typeof SHARE_RATE_LIMITS,
    request: Request,
    server: RequestIpServer | null | undefined,
    principal: Principal | null,
  ): void => {
    enforceRateLimit(shareLimiters[kind], request, server, `share:${kind}`, principal, 'Too many requests to public links; try again later')
  }

  const enforceBaseLimit: BaseRoutesContext['enforceBaseLimit'] = (kind, request, server, principal) =>
    enforceRateLimit(baseLimiters[kind], request, server, `base:${kind}`, principal, 'Too many requests to this Base; try again later')

  // One budget for all addresses: a made-up one must not open a new one, and push out those of others.
  const enforceFormLimit: BaseFlowRoutesContext['enforceFormLimit'] = (kind, request, server, principal) =>
    enforceRateLimit(formLimiters[kind], request, server, `form:${kind}`, principal, 'Too many requests to this form; try again later')
  const admitAnswer = (token: string): boolean => formLimiters.total.check(`form:total:${token}`)

  const privateAnonymousReadPaths = new Set([
    '/api/pages',
    '/api/page',
    '/api/page/insights',
    '/api/search',
    '/api/spaces',
    '/api/graph',
    '/api/synced-blocks',
    '/api/synced-blocks/search',
    '/api/events/index',
    '/api/assets',
    '/feed.xml',
  ])

  const isPrivateAnonymousReadPath = (pathname: string): boolean =>
    // The files of a public link count as reads of that link, which have their own limit.
    !/^\/api\/shared\/[^/]+\/assets\//.test(pathname)
    && (privateAnonymousReadPaths.has(pathname) || ['/api/spaces/', '/api/bases', '/assets/', '/api/shared/'].some((prefix) => pathname.startsWith(prefix)))

  const enforcePrivateAnonymousReadLimit = (
    request: Request,
    server: RequestIpServer | null | undefined,
    principal: Principal | null,
  ): void => {
    if (!privateWiki() || principal || request.method !== 'GET') return
    const pathname = new URL(request.url).pathname
    if (!isPrivateAnonymousReadPath(pathname)) return
    enforceRateLimit(
      privateAnonReadLimiter,
      request,
      server,
      'private:anonymous-read',
      null,
      'Too many anonymous read attempts; try again later',
    )
  }

  const publishAutomation = async (event: AutomationEvent): Promise<void> => {
    try {
      await services.webhooks.publish(event)
    } catch (error) {
      logger.warn({
        type: 'webhook',
        action: 'publish_failed',
        eventType: event.type,
        error: error instanceof Error ? error.message : String(error),
      })
    }
  }

  const webhookRetryTimer = setInterval(() => {
    void services.webhooks.processDueDeliveries().catch((error) => {
      logger.warn({
        type: 'webhook',
        action: 'retry_failed',
        error: error instanceof Error ? error.message : String(error),
      })
    })
  }, 60_000)
  unrefTimer(webhookRetryTimer)

  // Runs are started as soon as they are noted; this takes up those that are to be tried again.
  const automationTimer = setInterval(() => {
    void services.baseAutomations.processDue().catch((error) => {
      logger.warn({ type: 'bases', action: 'automation_retry_failed', error: error instanceof Error ? error.message : String(error) })
    })
  }, 60_000)
  unrefTimer(automationTimer)

  const reviewReminderTimer = setInterval(() => {
    void services.reviewReminders
      .sendDue((event) => announceReviewReminder(event, { logger, publish: services.webhooks.publish }))
      .catch((error) => logger.warn({
        type: 'review', action: 'reminder_failed', error: error instanceof Error ? error.message : String(error),
      }))
  }, 60_000)
  unrefTimer(reviewReminderTimer)

  for (const directory of services.identity.ldap.values()) {
    if (!directory.syncIntervalMs) continue
    unrefTimer(setInterval(() => {
      void services.identity.runScheduledSync(directory.id).catch((error) => logger.warn({
        type: 'ldap', action: 'sync_failed', provider: directory.id, error: error instanceof Error ? error.message : String(error),
      }))
    }, directory.syncIntervalMs))
  }

  const bus = database.createRealtimeBus(env.realtime)
  services.authz.onAccessChange(() => bus.emit({ type: 'access:changed' }))
  bus.subscribe((event) => { if (event.type === 'access:changed') feedCache.clear() })
  const aiSchedule = scheduleAiWork({ ai: services.ai, env: env.ai ?? null, logger, stopping })
  // A page or a space changed: bring the vectors in step without waiting for the next round.
  bus.subscribe((event) => { if (event.type === 'page:changed' || event.type === 'access:changed') aiSchedule.indexSoon() })
  const presenceRuntime = createPresenceRuntime()

  const gitConfig: GitConfig = {
    ...env.git,
    markerFile: join(env.dataDir, 'git-sync.json'),
    onError: (event) => {
      logger.warn({ type: 'git', action: event.operation, error: event.message })
      audit(logger, 'git.sync.error', { userId: null, ...event })
    },
  }
  const git = createGitStorage(gitConfig)

  const gitAuthor = async (id: string | undefined): Promise<{ name: string; email: string } | null> => {
    if (!id) return null
    const u = await services.users.findById(id)
    return u ? { name: u.name, email: u.email } : null
  }

  const emitPageChanged = (action: PageChangedAction, path: string, from?: string): void => {
    bus.emit({ type: 'page:changed', action, path, ...(from ? { from } : {}) })
  }

  const reportMirrorFailure = (operation: string, path: string, principal: Principal | null, error: unknown): void => {
    const message = error instanceof Error ? error.message : String(error)
    logger.warn({ type: 'git', action: 'mirror_failed', path, error: message })
    audit(logger, 'git.sync.error', { userId: principal?.id ?? null, path, operation, message })
  }

  const mirrorPageWrite = async ({ action, page, path, from, principal, mirror }: SharedPageWrite): Promise<void> => {
    const operation = mirror ?? (action === 'deleted' ? 'delete' : action === 'moved' ? 'move' : 'save')
    const author = await gitAuthor(principal?.id)
    const mirrorWrite = operation === 'save' && page
      ? git.savePage(page, author)
      : operation === 'delete'
        ? git.deletePage(path, author)
        : operation === 'move' && page && from
          ? git.movePage(from, page, author)
          : null
    if (!mirrorWrite) return
    if (!env.git.sourceOfTruth) {
      void mirrorWrite.catch((error) => reportMirrorFailure(operation, path, principal, error))
      return
    }
    try {
      await mirrorWrite
      await git.sync(gitSyncHandlers)
    } catch (error) {
      reportMirrorFailure(operation, path, principal, error)
      throw error
    }
  }

  const pageWriteEffects = async (input: PageWriteEffectsInput): Promise<void> => {
    const { action, page, from, principal } = input
    const path = input.path ?? page?.path
    if (!path) return
    feedCache.clear()
    // A move took a restriction along, or a purge dropped it. An event cannot tell apart the readers
    // whom it left out, so none hears of the old path. The others look again when access changes.
    const isLifted = input.held !== undefined && wasLiftedAt(input.held, (await services.authz.policy()).restrictions, from ?? path)
    // Each reader gets the event as they may see it, also about a personal space.
    if (!input.unseen && !(isLifted && action === 'deleted')) {
      emitPageChanged(isLifted ? 'created' : action, path, isLifted ? undefined : from)
    }
    if (page?.lifecycle === 'active') await services.assets.settle(page)
    const shared = sharedPageWrite(input)
    const told = shared ?? { action, path, from }
    if (!input.repeated) {
      await services.notifications.pageChanged(told.action, told.path, told.from, principal?.id ?? null, input.held)
      if (page && action !== 'deleted' && input.mentionsSince !== undefined) {
        await services.notifications.notifyPageMentions({ page, previous: input.mentionsSince, actorId: principal?.id ?? null })
      }
    }
    if (!shared) return
    await mirrorPageWrite(shared)
    if (shared.auditAction) audit(logger, shared.auditAction, { userId: principal?.id ?? null, path: shared.path, ...shared.auditData })
    if (shared.automation) await publishAutomation(shared.automation)
  }

  const gitSyncHandlers = createGitSyncHandlers({
    services,
    bus,
    authoritative: env.git.sourceOfTruth,
    onPageWrite: (write) => {
      void pageWriteEffects({
        action: write.action,
        page: write.page,
        path: write.path,
        principal: write.principal,
        auditAction: `git_sync.page.${write.action}`,
        auditData: { source: 'git-sync' },
        automation: write.page
          ? {
              type: write.action === 'created' ? 'page.created' : 'page.updated',
              actorId: write.principal.id,
              data: { page: pageSnapshot(write.page), source: 'git-sync' },
            }
          : undefined,
        mirror: 'none',
      }).catch((error) => logger.warn({
        type: 'git', action: 'sync_effects_failed', path: write.path, error: error instanceof Error ? error.message : String(error),
      }))
    },
  })

  const gitReady = env.git.sourceOfTruth
    ? git.init()
      .then(() => git.sync(gitSyncHandlers))
      .then(() => undefined)
      .catch((error) => {
        logger.error({ type: 'git', action: 'source_of_truth_initialization_failed', error })
        throw error
      })
    : Promise.resolve()

  if (git.enabled && !env.git.sourceOfTruth) {
    void git.init().catch((error) => logger.warn({ type: 'git', action: 'init_failed', error }))
  }

  startGitSyncScheduler(git, env.git, gitSyncHandlers, (error) =>
    logger.warn({ type: 'git', action: 'auto_sync_failed', error }),
  )

  const collabStore = database.createCollabStore(env.realtime)
  const collab = createCollabRuntime({
    sharing: collabStore && { store: collabStore, pollIntervalMs: env.realtime.pollIntervalMs },
    persist: async (room, text, expectedUpdatedAt, author, editors) => {
      const principal = author && await renewPrincipal(author)
      const previous = await services.pages.getByPath(room)
      // A block that other pages can show is published by Save alone. When a session comes to
      // hold one, it ends without saving, and each editor saves what they have by hand.
      if (offersSyncedBlocks(text) || (previous.ok && offersSyncedBlocks(previous.value.content))) return { stored: null }
      const result = await services.pages.saveContent(room, text, principal, expectedUpdatedAt, editors.map(({ id }) => id))
      if (result.ok) {
        void pageWriteEffects({
          action: 'updated',
          page: result.value,
          principal,
          mentionsSince: previous.ok ? previous.value : null,
          auditAction: 'collab.autosave',
          automation: {
            type: 'page.updated',
            actorId: principal?.id ?? null,
            data: { page: pageSnapshot(result.value) },
          },
        }).catch((error) => logger.warn({
          type: 'collab', action: 'autosave_effects_failed', room: withoutPersonalPaths(room), error: error instanceof Error ? error.message : String(error),
        }))
        return result.value.updatedAt
      }
      // Another save was first. The room knows whether it was one of its own; if not, it stops
      // autosaving and lets the editors decide, as it does when the page was moved or deleted.
      const isConflict = result.error.kind === 'conflict'
      logger[isConflict ? 'info' : 'warn']({ type: 'collab', action: 'autosave_refused', room: withoutPersonalPaths(room), error: withoutPersonalPaths(result.error.message) })
      const current = await services.pages.getByPath(room)
      return { stored: isConflict && current.ok ? current.value : null }
    },
  })

  const principalForActor = async (actorId: string): Promise<Principal | null> => {
    const key = API_KEY_ACTOR.exec(actorId)?.[1]
    return key ? await services.apiKeys.principalFor(key) : await principalForUserId(actorId)
  }

  const migrations = createMigrationPlatform({
    jobs: database.migrations,
    origins: database.contentOrigins,
    content: database.importedContent,
    env,
    assetStorage,
    logger,
    adapters: migrationAdapters,
    fetcher: webhookFetcher,
    resolver: webhookResolver,
    target: createMigrationTarget({ services, assetStorage, pageWriteEffects, publishAutomation, principalForActor }),
  })
  migrations.runner.start()
  stopping?.addEventListener('abort', () => migrations.runner.stop(), { once: true })

  const notionSend = createNotionSendService({
    bases: services.bases,
    access: services.pageAccess,
    accounts: async (principal) => {
      const found = await services.admin.listUsers(principal)
      return found.ok ? found.value : []
    },
    origin: env.auth.publicOrigin,
    logger,
    fetcher: webhookFetcher,
    resolver: webhookResolver,
    signal: stopping,
  })

  const commandsFor = (auditData?: Record<string, unknown>) => createPageCommands({
    services, logger, collab, emitPageChanged, pageWriteEffects, publishAutomation,
  }, auditData)

  return createBaseApp({
    env,
    services,
    corsOrigin,
    principalForToken,
    principalForAssetCookie,
    enforcePrivateAnonymousReadLimit,
    requireAdminRoute,
    logRequest,
    logUnhandledError: (error) => {
      logger.error({
        type: 'error',
        action: 'http.unhandled',
        error: error instanceof Error ? error.message : String(error),
      })
    },
    markRequestStarted: (request) => {
      requestStartedAt.set(request, Date.now())
      tracer?.startRequest(request)
    },
    waitUntilReady: () => Promise.all([gitReady, settingsReady]).then(() => undefined),
  })
    .use(openapi({
      path: '/api/docs',
      specPath: '/api/openapi.json',
      documentation: {
        info: {
          title: 'kawaii-wiki.ts API',
          version: APP_VERSION,
          description: 'The stable HTTP API for kawaii-wiki.ts v1.',
        },
      },
      exclude: { paths: ['/assets/*', '/ui/*', '/api/mcp'] },
    }))
    .use(createSystemRoutes({
      env,
      services,
      publicSettings,
      feedCache,
      enforceUnfurlLimit,
      metrics,
    }))
    .use(createSetupRoutes({
      logger,
      enforceAuthLimit,
      publishAutomation,
    }))
    .use(createAuthRoutes({
      authPolicy,
      logger,
      enforceAuthLimit,
      enforceCredentialLimit,
      publishAutomation,
      publicOrigin: env.auth.publicOrigin,
      assetSessions,
      assetSessionForToken,
      oidcRedirectUri: (id) => env.auth.oidcProviders.find((provider) => provider.id === id)?.redirectUri,
    }))
    .use(createSsoRoutes({
      authPolicy,
      logger,
      publicOrigin: env.auth.publicOrigin,
      oidcRedirectUris: env.auth.oidcProviders.map(({ redirectUri }) => redirectUri),
      samlEnabled: (env.auth.identity?.saml.length ?? 0) > 0,
      publishAutomation,
      enforceAuthLimit,
      enforceSsoLimit,
      createRateLimiter: createAppRateLimiter,
      clientIp: (request, server) => clientIp(request, server, env.trustProxyHeaders),
    }))
    .use(createScimRoutes({
      services,
      logger,
      createRateLimiter: createAppRateLimiter,
      clientIp: (request, server) => clientIp(request, server, env.trustProxyHeaders),
    }))
    .use(createIdentityRoutes({ logger }))
    .use(createPageRoutes({
      logger,
      commands: commandsFor(),
      pageWriteEffects,
      enforceShareLimit,
    }))
    .use(createCommentRoutes({
      logger,
      commands: commandsFor(),
      emitPageChanged,
      publishAutomation,
      enforceCommentLimit,
    }))
    .use(createBaseRoutes({ logger, pageWriteEffects, enforceBaseLimit }))
    .use(createSyncedBlockRoutes())
    .use(createBaseFlowRoutes({
      pageWriteEffects,
      enforceFormLimit,
      admitAnswer,
      trustedOrigins: [new URL(env.auth.publicOrigin).origin, ...env.cors.origins ?? []],
      trustProxyHeaders: env.trustProxyHeaders,
    }))
    .use(createReviewRoutes({ logger, emitPageChanged, publishAutomation }))
    .use(createPreferenceRoutes())
    .use(createAiRoutes({
      env: env.ai ?? null,
      logger,
      requireSearchRead,
      enforceAiLimit: (request, server, principal) =>
        enforceRateLimit(aiLimiter, request, server, 'ai:request', principal, 'Too many AI requests; try again in a minute'),
      indexSoon: aiSchedule.indexSoon,
    }))
    .use(createPersonalApiKeyRoutes({ logger, enforceCredentialLimit }))
    .use(createMcpRoutes({
      env,
      services,
      assetStorage,
      logger,
      version: APP_VERSION,
      commandsFor,
      createRateLimiter: createAppRateLimiter,
      clientIp: (request, server) => clientIp(request, server, env.trustProxyHeaders),
      allowComment: (request, server, { principal }) =>
        commentLimiter.check(rateLimitKey(request, server, 'comment:create', principal)),
    }))
    .use(createNotificationRoutes())
    .use(createTemplateRoutes({ logger }))
    .use(createExportImportRoutes({
      logger,
      publicOrigin: env.auth.publicOrigin,
      pageWriteEffects,
      assetStorage,
      consumeRealtimeTicket,
      contentOrigins: database.contentOrigins,
    }))
    .use(createSearchRoutes({ requireSearchRead, canReadAssets }))
    .use(createRealtimeRoutes({
      services,
      bus,
      presenceRuntime,
      collab,
      mintRealtimeTicket,
      consumeRealtimeTicket,
      renewPrincipal: renewConnection,
    }))
    .use(createAdminRoutes({
      logger,
      enforceCredentialLimit,
      publishAutomation,
      databaseDriver: database.driver,
      assetBackend: assetStorage.type,
      searchBackend: env.search.backend ?? 'fts5',
      elasticsearchHealth,
    }))
    .use(createGitRoutes({
      git,
      gitSyncHandlers,
      logger,
    }))
    .use(createAssetRoutes({
      logger,
      assetStorage,
      assetPolicy,
      requireAssetRead,
      enforceAssetUploadLimit,
      enforceShareLimit,
      publishAutomation,
    }))
    .use(createSpaceRoutes({
      logger,
      commands: commandsFor(),
      pageWriteEffects,
      publishAutomation,
      assetStorage,
    }))
    .use(createMigrationRoutes({ migrations: migrations.service }))
    .use(createNotionSendRoutes({ notion: notionSend }))
    .use(createStaticRoutes({
      env,
      services,
      hasWebDist,
      webIndex,
    }))
}

export type App = ReturnType<typeof createApp>
