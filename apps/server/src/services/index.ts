/**
 * Driver-neutral composition for the service layer. Concrete database adapters
 * are assembled outside this directory and passed in explicitly.
 */
import { createRenderer, type MarkdownRenderer, type Principal } from '@kawaii-wiki/core'
import type { AssetUploadEnv, AttachmentTextEnv, AuthEnv, BrandingEnv, LocalizationEnv, MailEnv, SearchEnv, WebhookEnv } from '../env.ts'
import type { StructuredLogger } from '../observability/logging.ts'
import { createPageAccessService, type PageAccessService } from './page-access.ts'
import { createPageService, type PageService } from './pages.ts'
import { createSearchService, type SearchIndexer, type SearchService } from './search.ts'
import { movesUnseenColumns } from './base-access.ts'
import { createBaseSearch } from './base-search.ts'
import { createUserService, isUserActive, type UserService } from './users.ts'
import { createAssetService, defaultAssetUrl, type AssetService } from './assets.ts'
import { createAttachmentSearch } from './attachment-search.ts'
import { createAttachmentTextService, type AttachmentTextService } from './attachment-texts.ts'
import { createAdminService, type AdminService } from './admin.ts'
import { createBaseBackupService, type BaseBackupService } from './base-backup.ts'
import { createBaseAutomationService, type AutomationRetry, type BaseAutomationService } from './base-automations.ts'
import { createBaseFormService, type BaseFormService } from './base-forms.ts'
import { rowsPartedBy } from './base-rows.ts'
import { createBaseService, type BaseChange, type BaseService } from './bases.ts'
import { followEdit } from './comment-anchors.ts'
import { createCommentService, type CommentService } from './comments.ts'
import { createAnalyticsService, type AnalyticsService } from './analytics.ts'
import { createSettingsService, type SettingsService } from './settings.ts'
import { createAuthzService, type AuthzService } from './authz.ts'
import { createAuthProviderService, type AuthProviderService } from './auth-providers.ts'
import { createOidcAuthProviders, createOidcService, type OidcService } from './oidc.ts'
import { NO_IDENTITY } from './identity/config.ts'
import { createIdentityService, type IdentityService } from './identity/index.ts'
import type { LdapConnector } from './identity/ldap-client.ts'
import { createPasskeyService, type PasskeyService } from './passkeys.ts'
import { createPageShareService, type PageShareService } from './shares.ts'
import { createRestrictionService, type RestrictionService } from './restrictions.ts'
import { createPageTemplateService, type PageTemplateService } from './templates.ts'
import { createUserPreferenceService, type UserPreferenceService } from './preferences.ts'
import { createLinkPreviewService, type LinkPreviewService } from './link-previews.ts'
import { createMailService, type MailSender, type MailService } from './mail.ts'
import { createAuthRecoveryService, type AuthRecoveryService } from './auth-recovery.ts'
import { createApiKeyService, type ApiKeyService } from './api-keys.ts'
import { createPersonalApiKeyService, type PersonalApiKeyService } from './personal-api-keys.ts'
import { createIdempotencyService, type IdempotencyService } from './idempotency.ts'
import { createTotpService, type TotpService } from './totp.ts'
import { createMentionService, type MentionService } from './mentions.ts'
import { createNotificationService, type NotificationService } from './notifications.ts'
import { createReviewReminderService, type ReviewReminderService } from './review-reminders.ts'
import { createReviewService, type ReviewService } from './reviews.ts'
import { createSpaceService, type SpaceService } from './spaces.ts'
import { createSyncedBlockService, type SyncedBlockService } from './synced-blocks.ts'
import { createPageMoveService, type PageMoveService } from './page-moves.ts'
import { createAiService, type AiService } from '../ai/service.ts'
import type { AiEnv } from '../ai/env.ts'
import {
  createWebhookService,
  type WebhookFetcher,
  type WebhookHostnameResolver,
  type WebhookService,
} from './webhooks.ts'
import type { ServiceDataLayer } from '../repositories/index.ts'
import { observedObject, type Tracer } from '../observability/tracing.ts'
import type { PageRecord } from '../repositories/pages.ts'

export interface ServiceOptions {
  readonly assetUrl?: (storageName: string) => string
  readonly auth?: AuthEnv
  readonly assetUpload?: AssetUploadEnv
  readonly attachmentText?: Pick<AttachmentTextEnv, 'enabled'>
  readonly search?: SearchEnv
  /** Composition-root override for an external search backend. */
  readonly searchIndexer?: SearchIndexer
  readonly branding?: BrandingEnv
  readonly localization?: LocalizationEnv
  readonly mail?: MailEnv
  readonly mailSender?: MailSender
  readonly logger?: StructuredLogger
  /** Times what requests ask of the data layer. Absent unless tracing is turned on. */
  readonly tracer?: Tracer
  readonly webhookFetcher?: WebhookFetcher
  readonly webhookResolver?: WebhookHostnameResolver
  readonly allowPrivateWebhookTargets?: boolean
  readonly webhookPolicy?: Omit<WebhookEnv, 'allowPrivateTargets'>
  /** Told about every change to a Base, for the audit log and for everyone who has it open. */
  readonly onBaseChange?: (change: BaseChange) => void
  /** How LDAP directories are reached, in place of the network. */
  readonly ldapConnector?: LdapConnector
  /** Signs the tickets of forms. Every instance that serves the same site needs the same one. */
  readonly formSecret?: string
  /** What follows the creation of a page, for the rows that an automation adds. */
  readonly onAutomationPage?: (page: PageRecord, principal: Principal, baseId: string) => Promise<void>
  /** How often a run of an automation is tried. */
  readonly automationRetry?: Partial<AutomationRetry>
  /** The AI providers of this installation. Without them every AI feature is off. */
  readonly ai?: AiEnv | null
}

export interface Services {
  readonly ai: AiService
  readonly pages: PageService
  readonly pageAccess: PageAccessService
  readonly syncedBlocks: SyncedBlockService
  readonly bases: BaseService
  readonly baseBackup: BaseBackupService
  readonly baseForms: BaseFormService
  readonly baseAutomations: BaseAutomationService
  readonly search: SearchService
  readonly users: UserService
  readonly assets: AssetService
  readonly attachmentTexts: AttachmentTextService
  readonly admin: AdminService
  readonly comments: CommentService
  readonly analytics: AnalyticsService
  readonly settings: SettingsService
  readonly authz: AuthzService
  readonly authProviders: AuthProviderService
  /** SAML, LDAP and SCIM. */
  readonly identity: IdentityService
  readonly oidc: OidcService
  readonly passkeys: PasskeyService
  readonly shares: PageShareService
  readonly restrictions: RestrictionService
  readonly templates: PageTemplateService
  readonly preferences: UserPreferenceService
  readonly linkPreviews: LinkPreviewService
  readonly mail: MailService
  readonly recovery: AuthRecoveryService
  readonly apiKeys: ApiKeyService
  readonly personalApiKeys: PersonalApiKeyService
  readonly idempotency: IdempotencyService
  readonly webhooks: WebhookService
  readonly totp: TotpService
  readonly notifications: NotificationService
  readonly reviews: ReviewService
  readonly reviewReminders: ReviewReminderService
  readonly spaces: SpaceService
  readonly pageMoves: PageMoveService
  readonly mentions: MentionService
  /** Lightweight, schema-free database connectivity probe for health checks. */
  readonly ping: () => Promise<void>
}

const defaultAuth: AuthEnv = {
  siteName: 'kawaii-wiki.ts',
  publicOrigin: 'http://localhost:4000',
  passkeyRpId: 'localhost',
  tokenTtlSeconds: 30 * 24 * 60 * 60,
  registration: 'open',
  privateWiki: false,
  requireEmailVerification: false,
  requireTwoFactor: false,
  oidcProviders: [],
}

const defaultMail: MailEnv = {
  smtpUrl: null,
  from: 'kawaii-wiki.ts <no-reply@localhost>',
  timeoutMs: 10_000,
}

const defaultAssetUpload: AssetUploadEnv = {
  maxBytes: 25 * 1024 * 1024,
}

const defaultBranding: BrandingEnv = {
  siteTitle: null,
  accentColor: null,
  theme: null,
  allowHeadInjection: false,
}

const defaultLocalization: LocalizationEnv = {
  defaultLocale: null,
  timezone: null,
  dateFormat: null,
}

const observedData = <T extends ServiceDataLayer & { readonly searchIndexer: SearchIndexer }>(data: T, tracer: Tracer): T => ({
  ...data,
  repositories: Object.fromEntries(Object.entries(data.repositories).map(([name, repository]) =>
    [name, observedObject(name, repository as object, tracer)])) as unknown as T['repositories'],
  pageWrites: observedObject('pageWrites', data.pageWrites, tracer),
  searchIndexer: observedObject('search', data.searchIndexer, tracer),
})

export const createServiceLayer = (
  data: ServiceDataLayer & { readonly searchIndexer: SearchIndexer; readonly ping: () => Promise<void> },
  options: ServiceOptions = {},
): Services => {
  const { repositories, pageWrites, searchIndexer } = options.tracer ? observedData(data, options.tracer) : data
  const authz = createAuthzService(repositories.authz, repositories.spaces, repositories.pageRestrictions)
  const auth = options.auth ?? defaultAuth
  const assetUpload = options.assetUpload ?? defaultAssetUpload
  const readsAttachments = options.attachmentText?.enabled ?? true
  const branding = options.branding ?? defaultBranding
  const localization = options.localization ?? defaultLocalization
  const settings = createSettingsService(repositories.settings, {
    defaults: {
      ...(branding.siteTitle ? { siteTitle: branding.siteTitle } : {}),
      ...(branding.accentColor ? { accentColor: branding.accentColor } : {}),
      ...(branding.theme ? { theme: branding.theme } : {}),
      registration: auth.registration,
      privateWiki: auth.privateWiki,
      requireEmailVerification: auth.requireEmailVerification,
      requireTwoFactor: auth.requireTwoFactor,
      tokenTtlSeconds: auth.tokenTtlSeconds,
      assetMaxBytes: assetUpload.maxBytes,
      ...(localization.defaultLocale ? { defaultLocale: localization.defaultLocale } : {}),
      ...(localization.timezone ? { timezone: localization.timezone } : {}),
      ...(localization.dateFormat ? { dateFormat: localization.dateFormat } : {}),
    },
    allowHeadInjection: branding.allowHeadInjection,
  })
  const rendererCache = new Map<string, MarkdownRenderer>()
  const rendererForSettings = (): MarkdownRenderer => {
    const publicSettings = settings.public()
    const key = [
      publicSettings.enableMath ? 'math' : 'no-math',
      publicSettings.enableEmoji ? 'emoji' : 'no-emoji',
      publicSettings.defaultLocale,
      publicSettings.timezone,
      publicSettings.dateFormat,
    ].join(':')
    const cached = rendererCache.get(key)
    if (cached) return cached
    const renderer = createRenderer({
      features: {
        math: publicSettings.enableMath,
        emoji: publicSettings.enableEmoji,
      },
      dateTime: {
        locale: publicSettings.defaultLocale,
        timezone: publicSettings.timezone,
        dateFormat: publicSettings.dateFormat,
      },
    })
    rendererCache.set(key, renderer)
    return renderer
  }
  const mail = createMailService(options.mail ?? defaultMail, {
    sender: options.mailSender,
    locale: () => settings.public().defaultLocale,
    logger: options.logger,
  })
  const pageService = createPageService(repositories.pageReads, pageWrites, {
    renderMarkdown: (content) => rendererForSettings().renderMarkdown(content),
    defaultLocale: () => settings.public().defaultLocale,
    hides: authz.hides,
    policy: authz.policy,
    partedRows: (moves) => rowsPartedBy(repositories.bases, moves),
    movesUnseenColumns: (principal, moves, parted) => movesUnseenColumns(principal, moves, parted, repositories.bases),
    // Names that imported versions of a page were written under, where no account here is that person.
    importedAuthors: async (pageId) => new Map((await repositories.importedContent.listByPage(pageId))
      .flatMap(({ kind, refId, authorName }) => (kind === 'revision' && authorName ? [[refId, authorName] as const] : []))),
    // The page is saved by now. An anchor that did not follow is still found by its words when it is read.
    onTextChange: (edit) => followEdit(repositories.comments, edit).catch((error: unknown) => {
      options.logger?.warn({ type: 'comments', action: 'follow_failed', pageId: edit.pageId, error: error instanceof Error ? error.message : String(error) })
    }),
  })
  const pageAccess = createPageAccessService({
    authz,
    pages: pageService,
    privateWiki: () => settings.public().privateWiki,
  })
  const spaces = createSpaceService({
    repository: repositories.spaces,
    users: repositories.admin,
    groups: repositories.authz,
    authz,
    listPages: () => pageService.list(),
    access: pageAccess,
    homePath: () => settings.public().homePath,
    personalSpaces: () => settings.public().personalSpaces,
  })
  const mentions = createMentionService({ users: repositories.admin, authz, access: pageAccess, pages: repositories.pageReads })
  const reviewPeople = { users: repositories.admin, groups: repositories.authz, authz, access: pageAccess }
  const identity = createIdentityService({
    env: auth.identity ?? NO_IDENTITY,
    publicOrigin: auth.publicOrigin,
    oidcProviders: auth.oidcProviders,
    identity: repositories.identity,
    users: repositories.users,
    authAccounts: repositories.authAccounts,
    groups: repositories.authz,
    rules: {
      authz: repositories.authz,
      spaces: repositories.spaces,
      restrictions: repositories.pageRestrictions,
      reviews: repositories.reviews,
      pages: repositories.pageReads,
    },
    admin: repositories.admin,
    authz,
    spaces,
    registration: () => settings.public().registration,
    requireEmailVerification: () => settings.public().requireEmailVerification,
    logger: options.logger,
    connect: options.ldapConnector,
  })
  const authProviders = createAuthProviderService(
    repositories.authAccounts,
    repositories.users,
    auth,
    authz,
    [...createOidcAuthProviders(repositories.oidcStates, auth), ...identity.providers],
    { registration: () => settings.public().registration },
    identity.accounts,
  )
  const assets = createAssetService(repositories.assets, {
    urlForStorageName: options.assetUrl,
    searchIndexer,
    texts: repositories.assetTexts,
    canSeePage: pageAccess.canSee,
    authz,
  })
  const users = createUserService(repositories.users)
  const apiKeys = createApiKeyService(repositories.apiKeys, authz)
  /** The person or key with the rights of now. Null once they can no longer sign in. */
  const principalOf = async (actorId: string): Promise<Principal | null> => {
    if (actorId.startsWith('api-key:')) return apiKeys.principalFor(actorId.slice('api-key:'.length))
    const user = await users.findById(actorId)
    return isUserActive(user) ? authz.principalForUser(user) : null
  }
  const nameOf = async (actorId: string): Promise<string> =>
    actorId.startsWith('api-key:') ? 'API key' : (await users.findById(actorId))?.name ?? ''
  const shares = createPageShareService(repositories.pageShares, {
    siteAllowsSharing: () => settings.public().publicSharing,
    spaceAllowsSharing: spaces.allowsSharing,
    policy: authz.policy,
    principalOf,
  })
  const idempotency = createIdempotencyService(repositories.idempotencyKeys)
  const webhooks = createWebhookService(
    repositories.webhookSubscriptions,
    repositories.webhookDeliveries,
    repositories.webhookAutomation,
    {
      fetcher: options.webhookFetcher,
      resolver: options.webhookResolver,
      allowPrivateTargets: options.allowPrivateWebhookTargets,
      policy: options.webhookPolicy,
      onDeliveryFailure: (deliveryId, status) => options.logger?.warn({ type: 'webhooks', action: 'delivery_failed', deliveryId, status }),
      pageService,
      automationPrincipal: () => authz.systemPrincipal('automation'),
    },
  )
  // Forms and automations are built on Bases, and Bases tell them what happens.
  const baseService: BaseService = createBaseService({
    repository: repositories.bases,
    pages: pageService,
    access: pageAccess,
    assets,
    users: () => repositories.admin.listUsers(),
    groups: () => repositories.authz.listGroups(),
    timeZone: () => settings.public().timezone,
    onChange: options.onBaseChange,
    onRowWritten: (written) => baseAutomations.rowWritten(written),
    automations: async (baseId) => (await repositories.baseFlows.listAutomations(baseId)).length,
    onViewSaved: (principal, view) => baseForms.viewSaved(principal, view),
    onViewRemoved: (viewId) => baseForms.viewRemoved(viewId),
  })
  const baseForms = createBaseFormService({
    repository: repositories.baseFlows,
    bases: repositories.bases,
    service: () => baseService,
    access: pageAccess,
    assets,
    principalOf,
    nameOf,
    siteAllowsSharing: () => settings.public().publicSharing,
    spaceAllowsSharing: spaces.allowsSharing,
    policy: authz.policy,
    idempotency,
    secret: options.formSecret ?? crypto.randomUUID(),
    onChange: options.onBaseChange,
    warn: (message, error) => options.logger?.warn({ type: 'bases', action: 'form_refused', message, error: error.message }),
  })
  const baseAutomations = createBaseAutomationService({
    repository: repositories.baseFlows,
    bases: repositories.bases,
    service: () => baseService,
    access: pageAccess,
    principalOf,
    nameOf,
    idempotency,
    publish: (event) => webhooks.publish(event),
    onPageMade: options.onAutomationPage,
    onChange: options.onBaseChange,
    warn: (message, error) => options.logger?.warn({ type: 'bases', action: 'automation_failed', message, error: error instanceof Error ? error.message : String(error) }),
    retry: options.automationRetry,
  })
  const restrictions = createRestrictionService({
    repository: repositories.pageRestrictions,
    users: repositories.admin,
    groups: repositories.authz,
    authz,
    pages: pageService,
    access: pageAccess,
    shares,
    privateWiki: () => settings.public().privateWiki,
  })
  const search = createSearchService(searchIndexer, createAttachmentSearch(repositories.attachmentSearch, {
    urlForStorageName: options.assetUrl ?? defaultAssetUrl,
    searchText: readsAttachments,
  }), createBaseSearch({ repository: repositories.baseSearch, bases: repositories.bases, users: () => repositories.admin.listUsers() }))
  const ai = createAiService({
    env: options.ai ?? null,
    repository: repositories.ai,
    pageReads: repositories.pageReads,
    pages: pageService,
    access: pageAccess,
    spaces,
    search,
    settings: repositories.settings,
    authz,
    users,
    resolver: options.webhookResolver,
    logger: options.logger,
  })
  return {
    ai,
    pages: pageService,
    pageAccess,
    syncedBlocks: createSyncedBlockService({
      pages: pageService,
      access: pageAccess,
      markdown: () => rendererForSettings().markdown,
      policy: authz.policy,
    }),
    bases: baseService,
    baseForms,
    baseAutomations,
    baseBackup: createBaseBackupService({
      repository: repositories.bases,
      flows: repositories.baseFlows,
      pages: pageService,
      access: pageAccess,
      assets,
      users: () => repositories.admin.listUsers(),
      onChange: options.onBaseChange,
    }),
    search,
    users,
    assets,
    attachmentTexts: createAttachmentTextService(repositories.assetTexts, readsAttachments),
    admin: createAdminService(repositories.admin, authz, identity.accounts),
    comments: createCommentService({ comments: repositories.comments, pages: pageService, access: pageAccess, authz, mentions, searchIndexer }),
    mentions,
    analytics: createAnalyticsService(repositories.analytics),
    settings,
    authz,
    authProviders,
    identity,
    oidc: createOidcService(repositories.oidcStates, repositories.authAccounts, repositories.users, auth, authz),
    passkeys: createPasskeyService(repositories.passkeys, repositories.users, auth),
    shares,
    restrictions,
    templates: createPageTemplateService(repositories.pageTemplates),
    preferences: createUserPreferenceService(repositories.userPreferences),
    linkPreviews: createLinkPreviewService(repositories.linkPreviews, {
      fetcher: options.webhookFetcher,
      resolver: options.webhookResolver,
    }),
    mail,
    recovery: createAuthRecoveryService(repositories.authRecovery, auth, mail),
    apiKeys,
    personalApiKeys: createPersonalApiKeyService(repositories.personalApiKeys, users, authz),
    idempotency,
    totp: createTotpService(repositories.totp, auth.siteName),
    notifications: createNotificationService(repositories.notifications, mentions),
    reviews: createReviewService({
      repository: repositories.reviews,
      pageReads: repositories.pageReads,
      people: reviewPeople,
      access: pageAccess,
    }),
    reviewReminders: createReviewReminderService({ repository: repositories.reviews, people: reviewPeople, access: pageAccess }),
    ping: data.ping,
    webhooks,
    spaces,
    pageMoves: createPageMoveService({
      pages: pageService,
      access: pageAccess,
      shares,
      users: repositories.admin,
      authz,
      spaces,
    }),
  }
}

export type { PageService, PageAccessService, SearchService, UserService, AssetService, AttachmentTextService, AdminService, BaseService, BaseChange, CommentService, AnalyticsService, SettingsService, AuthzService, AuthProviderService, OidcService, PasskeyService, PageShareService, RestrictionService, PageTemplateService, UserPreferenceService, LinkPreviewService, MailService, MailSender, AuthRecoveryService, ApiKeyService, PersonalApiKeyService, IdempotencyService, TotpService, NotificationService, ReviewService, ReviewReminderService, SpaceService, PageMoveService, WebhookService, WebhookFetcher, WebhookHostnameResolver, MentionService }
