import type { ServiceRepositories } from '../../../repositories/index.ts'
import type { MysqlDb } from '../client.ts'
import { createMysqlUserRepository } from './users.ts'
import { createMysqlAuthAccountRepository } from './auth-accounts.ts'
import { createMysqlIdentityRepository } from './identity.ts'
import { createMysqlAuthRecoveryRepository } from './auth-recovery.ts'
import { createMysqlUserPreferenceRepository } from './user-preferences.ts'
import { createMysqlAuthzRepository } from './authz.ts'
import { createMysqlOidcStateRepository } from './oidc-states.ts'
import { createMysqlPasskeyRepository } from './passkeys.ts'
import { createMysqlTotpRepository } from './totp.ts'
import { createMysqlApiKeyRepository } from './api-keys.ts'
import { createMysqlPersonalApiKeyRepository } from './personal-api-keys.ts'
import { createMysqlIdempotencyKeyRepository } from './idempotency-keys.ts'
import { createMysqlPageRestrictionRepository } from './page-restrictions.ts'
import { createMysqlPageShareRepository } from './page-shares.ts'
import { createMysqlAnalyticsRepository } from './analytics.ts'
import { createMysqlLinkPreviewRepository } from './link-previews.ts'
import { createMysqlAiRepository } from './ai.ts'
import { createMysqlNotificationRepository } from './notifications.ts'
import { createMysqlCommentRepository } from './comments.ts'
import { createMysqlAdminRepository } from './admin.ts'
import { createMysqlWebhookSubscriptionRepository } from './webhook-subscriptions.ts'
import { createMysqlWebhookDeliveryRepository } from './webhook-deliveries.ts'
import { createMysqlWebhookAutomationRepository } from './webhook-automation.ts'
import { createMysqlAssetRepository } from './assets.ts'
import { createMysqlAssetTextRepository } from './asset-texts.ts'
import { createMysqlAttachmentSearchRepository } from './attachment-search.ts'
import { createMysqlSettingsRepository } from './settings.ts'
import { createMysqlPageTemplateRepository } from './page-templates.ts'
import { createMysqlBaseSearchRepository } from './base-search.ts'
import { createMysqlBaseRepository } from './bases.ts'
import { createMysqlBaseFlowRepository } from './base-flows.ts'
import { createMysqlPageReadRepository } from './pages.ts'
import { createMysqlReviewRepository } from './reviews.ts'
import { createMysqlSpaceRepository } from './spaces.ts'
import { createMysqlImportedContentRepository } from './imported-content.ts'

/** MySQL composition of the driver-neutral repository surface. */
export const createMysqlDatabaseRepositories = (db: MysqlDb): ServiceRepositories => ({
  importedContent: createMysqlImportedContentRepository(db),
  userPreferences: createMysqlUserPreferenceRepository(db),
  pageTemplates: createMysqlPageTemplateRepository(db),
  users: createMysqlUserRepository(db),
  authAccounts: createMysqlAuthAccountRepository(db),
  identity: createMysqlIdentityRepository(db),
  authRecovery: createMysqlAuthRecoveryRepository(db),
  authz: createMysqlAuthzRepository(db),
  oidcStates: createMysqlOidcStateRepository(db),
  passkeys: createMysqlPasskeyRepository(db),
  totp: createMysqlTotpRepository(db),
  apiKeys: createMysqlApiKeyRepository(db),
  personalApiKeys: createMysqlPersonalApiKeyRepository(db),
  idempotencyKeys: createMysqlIdempotencyKeyRepository(db),
  pageShares: createMysqlPageShareRepository(db),
  pageRestrictions: createMysqlPageRestrictionRepository(db),
  analytics: createMysqlAnalyticsRepository(db),
  linkPreviews: createMysqlLinkPreviewRepository(db),
  ai: createMysqlAiRepository(db),
  notifications: createMysqlNotificationRepository(db),
  comments: createMysqlCommentRepository(db),
  admin: createMysqlAdminRepository(db),
  webhookSubscriptions: createMysqlWebhookSubscriptionRepository(db),
  webhookDeliveries: createMysqlWebhookDeliveryRepository(db),
  webhookAutomation: createMysqlWebhookAutomationRepository(db),
  assets: createMysqlAssetRepository(db),
  assetTexts: createMysqlAssetTextRepository(db),
  attachmentSearch: createMysqlAttachmentSearchRepository(db),
  settings: createMysqlSettingsRepository(db),
  pageReads: createMysqlPageReadRepository(db),
  bases: createMysqlBaseRepository(db),
  baseSearch: createMysqlBaseSearchRepository(db),
  baseFlows: createMysqlBaseFlowRepository(db),
  reviews: createMysqlReviewRepository(db),
  spaces: createMysqlSpaceRepository(db),
})
