import type { ServiceRepositories } from '../../../repositories/index.ts'
import type { PostgresDb } from '../client.ts'
import { createPostgresUserRepository } from './users.ts'
import { createPostgresAuthAccountRepository } from './auth-accounts.ts'
import { createPostgresIdentityRepository } from './identity.ts'
import { createPostgresAuthRecoveryRepository } from './auth-recovery.ts'
import { createPostgresUserPreferenceRepository } from './user-preferences.ts'
import { createPostgresAuthzRepository } from './authz.ts'
import { createPostgresOidcStateRepository } from './oidc-states.ts'
import { createPostgresPasskeyRepository } from './passkeys.ts'
import { createPostgresTotpRepository } from './totp.ts'
import { createPostgresApiKeyRepository } from './api-keys.ts'
import { createPostgresPersonalApiKeyRepository } from './personal-api-keys.ts'
import { createPostgresIdempotencyKeyRepository } from './idempotency-keys.ts'
import { createPostgresPageRestrictionRepository } from './page-restrictions.ts'
import { createPostgresPageShareRepository } from './page-shares.ts'
import { createPostgresAnalyticsRepository } from './analytics.ts'
import { createPostgresLinkPreviewRepository } from './link-previews.ts'
import { createPostgresAiRepository } from './ai.ts'
import { createPostgresNotificationRepository } from './notifications.ts'
import { createPostgresCommentRepository } from './comments.ts'
import { createPostgresAdminRepository } from './admin.ts'
import { createPostgresWebhookSubscriptionRepository } from './webhook-subscriptions.ts'
import { createPostgresWebhookDeliveryRepository } from './webhook-deliveries.ts'
import { createPostgresWebhookAutomationRepository } from './webhook-automation.ts'
import { createPostgresAssetRepository } from './assets.ts'
import { createPostgresAssetTextRepository } from './asset-texts.ts'
import { createPostgresAttachmentSearchRepository } from './attachment-search.ts'
import { createPostgresSettingsRepository } from './settings.ts'
import { createPostgresPageTemplateRepository } from './page-templates.ts'
import { createPostgresBaseSearchRepository } from './base-search.ts'
import { createPostgresBaseRepository } from './bases.ts'
import { createPostgresBaseFlowRepository } from './base-flows.ts'
import { createPostgresPageReadRepository } from './pages.ts'
import { createPostgresReviewRepository } from './reviews.ts'
import { createPostgresSpaceRepository } from './spaces.ts'
import { createPostgresImportedContentRepository } from './imported-content.ts'

/** PostgreSQL composition of the driver-neutral repository surface. */
export const createPostgresDatabaseRepositories = (db: PostgresDb): ServiceRepositories => ({
  importedContent: createPostgresImportedContentRepository(db),
  userPreferences: createPostgresUserPreferenceRepository(db),
  pageTemplates: createPostgresPageTemplateRepository(db),
  users: createPostgresUserRepository(db),
  authAccounts: createPostgresAuthAccountRepository(db),
  identity: createPostgresIdentityRepository(db),
  authRecovery: createPostgresAuthRecoveryRepository(db),
  authz: createPostgresAuthzRepository(db),
  oidcStates: createPostgresOidcStateRepository(db),
  passkeys: createPostgresPasskeyRepository(db),
  totp: createPostgresTotpRepository(db),
  apiKeys: createPostgresApiKeyRepository(db),
  personalApiKeys: createPostgresPersonalApiKeyRepository(db),
  idempotencyKeys: createPostgresIdempotencyKeyRepository(db),
  pageShares: createPostgresPageShareRepository(db),
  pageRestrictions: createPostgresPageRestrictionRepository(db),
  analytics: createPostgresAnalyticsRepository(db),
  linkPreviews: createPostgresLinkPreviewRepository(db),
  ai: createPostgresAiRepository(db),
  notifications: createPostgresNotificationRepository(db),
  comments: createPostgresCommentRepository(db),
  admin: createPostgresAdminRepository(db),
  webhookSubscriptions: createPostgresWebhookSubscriptionRepository(db),
  webhookDeliveries: createPostgresWebhookDeliveryRepository(db),
  webhookAutomation: createPostgresWebhookAutomationRepository(db),
  assets: createPostgresAssetRepository(db),
  assetTexts: createPostgresAssetTextRepository(db),
  attachmentSearch: createPostgresAttachmentSearchRepository(db),
  settings: createPostgresSettingsRepository(db),
  pageReads: createPostgresPageReadRepository(db),
  bases: createPostgresBaseRepository(db),
  baseSearch: createPostgresBaseSearchRepository(db),
  baseFlows: createPostgresBaseFlowRepository(db),
  reviews: createPostgresReviewRepository(db),
  spaces: createPostgresSpaceRepository(db),
})
