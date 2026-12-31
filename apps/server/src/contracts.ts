/** Plain response/view-model contracts shared with the browser client. */
export type { Page } from './db/schema.ts'
export type {
  PageSummary,
  PageGraphNode,
  PageGraphEdge,
  PageGraph,
  PageBacklink,
  LabelCount,
  BrokenLink,
  RecentChange,
  PageRedirectView,
  PageRevisionSummary,
  PageInsightContributor,
} from './services/pages.ts'
export type {
  SearchHit,
  SearchHitAttachment,
  SearchResponse,
  SearchScope,
  SearchSort,
  SearchResultType,
  SearchFileType,
  SearchTokenizerHint,
  SearchShortQueryHint,
  SearchIndexStatus,
} from './services/search.ts'
export type { AssetView, AssetUsagePage, AssetUsageView } from './services/assets.ts'
export type { IdentityWarning } from './services/identity/config.ts'
export type { IdentityLinkRequestView, IdentityOverview, IdentityProviderView } from './services/identity/index.ts'
export type { LdapSyncReport } from './services/identity/ldap.ts'
export type { AttachmentTextState, AttachmentTextView, AttachmentTextList } from './services/attachment-texts.ts'
export type { CommentView } from './services/comments.ts'
export type { ActivePageShareView, PageShareView, ShareBlock, SharedPage, SharedTreeEntry } from './services/shares.ts'
export type {
  AccessCheck,
  RestrictionImpact,
  RestrictionMemberView,
  RestrictionSubjectView,
  RestrictionView,
} from './services/restrictions.ts'
export type { PageTemplateMetadata, PageTemplateView } from './services/templates.ts'
export type { FoundSyncedBlock, FoundSyncedBlocks, PageSyncedBlocks, SyncedBlockAnswer, SyncedImpact, SyncedLimit } from './services/synced-blocks.ts'
export type {
  AdminUserView,
  AdminStats,
  AdminHistoryStats,
  PurgeHistoryResult,
  AdminPageView,
  AdminPageList,
  AdminAuditEvent,
  AdminAuditList,
} from './services/admin.ts'
export type { AuthzGroupView } from './services/authz.ts'
export type { ApiKeyView } from './services/api-keys.ts'
export type { OwnedPersonalApiKeyView, PersonalApiKeyView, PersonalApiKeyStatus } from './services/personal-api-keys.ts'
export type {
  AutomationTrigger,
  WebhookSubscriptionView,
  WebhookDeliveryView,
  AutomationRuleView,
} from './services/webhooks.ts'
export type { AnalyticsSummary, PageInsight } from './services/analytics.ts'
export type {
  PageReviewView,
  ReviewDecisionView,
  ReviewDetails,
  ReviewOverview,
  ReviewOverviewItem,
  ReviewOverviewShow,
  ReviewPolicyView,
  ReviewSummary,
  WaitingReview,
} from './services/reviews.ts'
export type { ReviewerView, ReviewPersonView } from './services/review-people.ts'
export type { ExternalReviewView } from './services/review-transfer.ts'
export type { NotificationView, NotificationList } from './services/notifications.ts'
export type { GitStatus } from './storage/git.ts'
export type {
  AbandonedSpace,
  SpaceMemberView,
  SpaceSubjectView,
  SpaceView,
} from './services/spaces.ts'
export type { AccessEffect, CopyPreview, MovePreview, MovePreviewPage } from './services/page-moves.ts'
export type {
  BaseDetail,
  BaseOfPage,
  BaseQueryAnswer,
  BaseReferences,
  BaseRowGroup,
  BaseRowView,
  BaseSummary,
  BaseTemplate,
  BaseView,
  PressedRow,
  PropertyAudience,
  PropertyChange,
} from './services/bases.ts'
export type { FormClosed, FormPublication, FormQuestion, FormToFill } from './services/base-forms.ts'
export type { AutomationRunView, AutomationView } from './services/base-automations.ts'
export type {
  MigrationAdapterView,
  MigrationImportedView,
  MigrationItemView,
  MigrationJobAction,
  MigrationJobDetails,
  MigrationJobView,
  MigrationLogView,
} from './migration/views.ts'
export type { MigrationComparison, MigrationGroupList, MigrationIdentityList, MigrationPublished } from './migration/service.ts'
export type { RollBackForecast } from './migration/rollback.ts'
export type { CheckSeverity, MigrationCheck, MigrationChecks, MigrationExpectation } from './migration/checks.ts'
export type { MigrationCapability, MigrationField, MigrationFinding, MigrationInventory, MigrationIssue } from './migration/adapter.ts'
export type { MigrationResult, MigrationSummary, MigrationTotals } from './migration/summary.ts'
export type {
  AiAdminView,
  AiAnswer,
  AiAssistResult,
  AiCitation,
  AiConversation,
  AiConversationMessage,
  AiConversationSummary,
  AiEndpointView,
  AiProviderDescription,
  AiSearchHit,
  AiSearchResult,
  AiStatus,
} from './ai/types.ts'
