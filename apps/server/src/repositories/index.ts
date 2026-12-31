import type { AdminRepository } from './admin.ts'
import type { AnalyticsRepository } from './analytics.ts'
import type { ApiKeyRepository } from './api-keys.ts'
import type { PersonalApiKeyRepository } from './personal-api-keys.ts'
import type { IdempotencyKeyRepository } from './idempotency-keys.ts'
import type { IdentityRepository } from './identity.ts'
import type { AssetRepository } from './assets.ts'
import type { AssetTextRepository } from './asset-texts.ts'
import type { AttachmentSearchRepository } from './attachment-search.ts'
import type { AuthAccountRepository } from './auth-accounts.ts'
import type { AuthRecoveryRepository } from './auth-recovery.ts'
import type { AuthzRepository } from './authz.ts'
import type { BaseFlowRepository } from './base-flows.ts'
import type { BaseSearchRepository } from './base-search.ts'
import type { BaseRepository } from './bases.ts'
import type { CommentRepository } from './comments.ts'
import type { LinkPreviewRepository } from './link-previews.ts'
import type { AiRepository } from './ai.ts'
import type { NotificationRepository } from './notifications.ts'
import type { OidcStateRepository } from './oidc-states.ts'
import type { PageReadRepository, PageWriteRepository } from './pages.ts'
import type { PageRestrictionRepository } from './page-restrictions.ts'
import type { PageShareRepository } from './page-shares.ts'
import type { PageTemplateRepository } from './page-templates.ts'
import type { PasskeyRepository } from './passkeys.ts'
import type { ReviewRepository } from './reviews.ts'
import type { SettingsRepository } from './settings.ts'
import type { SpaceRepository } from './spaces.ts'
import type { TotpRepository } from './totp.ts'
import type { UserPreferenceRepository } from './user-preferences.ts'
import type { UserRepository } from './users.ts'
import type { WebhookAutomationRepository, WebhookDeliveryRepository, WebhookSubscriptionRepository } from './webhooks.ts'
import type { ImportedContentRepository } from './imported-content.ts'

/** Complete driver-neutral persistence surface consumed by the service layer. */
export interface ServiceRepositories {
  /** The names of people in the systems that pages were imported from. */
  readonly importedContent: ImportedContentRepository
  readonly userPreferences: UserPreferenceRepository
  readonly pageTemplates: PageTemplateRepository
  readonly users: UserRepository
  readonly authAccounts: AuthAccountRepository
  readonly identity: IdentityRepository
  readonly authRecovery: AuthRecoveryRepository
  readonly authz: AuthzRepository
  readonly oidcStates: OidcStateRepository
  readonly passkeys: PasskeyRepository
  readonly totp: TotpRepository
  readonly apiKeys: ApiKeyRepository
  readonly personalApiKeys: PersonalApiKeyRepository
  readonly idempotencyKeys: IdempotencyKeyRepository
  readonly pageShares: PageShareRepository
  readonly pageRestrictions: PageRestrictionRepository
  readonly analytics: AnalyticsRepository
  readonly linkPreviews: LinkPreviewRepository
  readonly ai: AiRepository
  readonly notifications: NotificationRepository
  readonly comments: CommentRepository
  readonly admin: AdminRepository
  readonly webhookSubscriptions: WebhookSubscriptionRepository
  readonly webhookDeliveries: WebhookDeliveryRepository
  readonly baseFlows: BaseFlowRepository
  readonly webhookAutomation: WebhookAutomationRepository
  readonly assets: AssetRepository
  readonly assetTexts: AssetTextRepository
  readonly attachmentSearch: AttachmentSearchRepository
  readonly settings: SettingsRepository
  readonly pageReads: PageReadRepository
  readonly bases: BaseRepository
  readonly baseSearch: BaseSearchRepository
  readonly reviews: ReviewRepository
  readonly spaces: SpaceRepository
}

export interface ServiceDataLayer {
  readonly repositories: ServiceRepositories
  readonly pageWrites: PageWriteRepository
}
