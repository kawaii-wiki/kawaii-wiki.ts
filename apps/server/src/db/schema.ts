/**
 * Drizzle schema — the typed surface for database queries. Column types flow
 * from here into the services, out through Elysia routes, and via Eden Treaty
 * all the way into the Vue app, with no codegen step.
 *
 * NOTE: the actual DDL (including the FTS5 virtual table, which Drizzle can't
 * express) lives in ./migrate.ts. Every migration finishes by comparing these
 * column/index declarations with SQLite and fails loudly on drift.
 */
import { sqliteTable, text, integer, index, primaryKey } from 'drizzle-orm/sqlite-core'
import {
  ROLES,
  WEBAUTHN_CHALLENGE_PURPOSES,
  SUBJECT_TYPES,
  PERMISSION_EFFECTS,
  PAGE_RULE_MATCHERS,
  PAGE_LIFECYCLES,
  PAGE_STATUSES,
  PAGE_REVISION_ACTIONS,
  LINK_PREVIEW_KINDS,
  WIKI_EVENT_TYPES,
  WIKI_EVENT_ACTIONS,
  COLLAB_CHANGE_KINDS,
  WEBHOOK_DELIVERY_STATUSES,
  AUTOMATION_RULE_TYPES,
  SEARCH_OUTBOX_OPERATIONS,
  BASE_KINDS,
  BASE_LIFECYCLES,
  REVIEW_STEPS,
  REVIEW_PERSON_ROLES,
  REVIEWER_TYPES,
  REVIEW_DECISIONS,
  REVIEW_REMINDER_KINDS,
  ASSET_TEXT_STATES,
  ASSET_TEXT_REASONS,
  RESTRICTION_SCOPES,
  SPACE_ACCESS_MODES,
  SPACE_ROLES,
  SPACE_STATES,
  SPACE_SUBJECT_TYPES,
  SPACE_TYPES,
  MIGRATION_PHASES,
  MIGRATION_STATUSES,
  MIGRATION_OUTCOMES,
  MIGRATION_ITEM_KINDS,
  MIGRATION_ITEM_STATES,
  MIGRATION_ITEM_ACTIONS,
  MIGRATION_FIDELITIES,
  MIGRATION_LOG_LEVELS,
  ATTRIBUTION_KINDS,
  CONTENT_ORIGIN_KINDS,
  BLOCK_KINDS,
  AI_MESSAGE_ROLES,
  AI_USAGE_KINDS,
  AI_USAGE_STATUSES,
} from './schema-enums'

export const schemaMigrations = sqliteTable('schema_migrations', {
  version: integer('version').primaryKey(),
  appliedAt: integer('applied_at').notNull(),
})

export const users = sqliteTable('users', {
  id: text('id').primaryKey(),
  email: text('email').notNull().unique(),
  name: text('name').notNull(),
  passwordHash: text('password_hash').notNull(),
  role: text('role', { enum: ROLES })
    .notNull()
    .default('viewer'),
  totpSecret: text('totp_secret'),
  totpEnabled: integer('totp_enabled').notNull().default(0),
  disabledAt: integer('disabled_at'),
  tokenInvalidBefore: integer('token_invalid_before').notNull().default(0),
  emailVerifiedAt: integer('email_verified_at'),
  profileBio: text('profile_bio').notNull().default(''),
  profileCoverUrl: text('profile_cover_url').notNull().default(''),
  profileLinks: text('profile_links').notNull().default('[]'),
  profileFavoritePages: text('profile_favorite_pages').notNull().default('[]'),
  createdAt: integer('created_at').notNull(),
})

export const authAccounts = sqliteTable(
  'auth_accounts',
  {
    id: text('id').primaryKey(),
    userId: text('user_id').notNull(),
    provider: text('provider').notNull(),
    providerSubject: text('provider_subject').notNull(),
    email: text('email').notNull(),
    createdAt: integer('created_at').notNull(),
    updatedAt: integer('updated_at').notNull(),
  },
  (t) => [index('auth_accounts_user_idx').on(t.userId), index('auth_accounts_provider_idx').on(t.provider, t.providerSubject)],
)

export const oauthStates = sqliteTable('oauth_states', {
  state: text('state').primaryKey(),
  provider: text('provider').notNull(),
  nonce: text('nonce').notNull(),
  codeVerifier: text('code_verifier').notNull(),
  redirectAfter: text('redirect_after'),
  expiresAt: integer('expires_at').notNull(),
  createdAt: integer('created_at').notNull(),
})

export const passwordResets = sqliteTable(
  'password_resets',
  {
    token: text('token').primaryKey(),
    userId: text('user_id').notNull(),
    expiresAt: integer('expires_at').notNull(),
    createdAt: integer('created_at').notNull(),
  },
  (t) => [index('password_resets_user_idx').on(t.userId), index('password_resets_expires_idx').on(t.expiresAt)],
)

export const emailVerifications = sqliteTable(
  'email_verifications',
  {
    token: text('token').primaryKey(),
    userId: text('user_id').notNull(),
    email: text('email').notNull(),
    expiresAt: integer('expires_at').notNull(),
    createdAt: integer('created_at').notNull(),
  },
  (t) => [index('email_verifications_user_idx').on(t.userId), index('email_verifications_expires_idx').on(t.expiresAt)],
)

export const passkeys = sqliteTable(
  'passkeys',
  {
    id: text('id').primaryKey(),
    userId: text('user_id').notNull(),
    name: text('name').notNull(),
    publicKey: text('public_key').notNull(),
    counter: integer('counter').notNull().default(0),
    transports: text('transports').notNull().default('[]'),
    deviceType: text('device_type').notNull().default('unknown'),
    backedUp: integer('backed_up', { mode: 'boolean' }).notNull().default(false),
    createdAt: integer('created_at').notNull(),
    lastUsedAt: integer('last_used_at'),
  },
  (t) => [index('passkeys_user_idx').on(t.userId)],
)

export const totpRecoveryCodes = sqliteTable(
  'totp_recovery_codes',
  {
    id: text('id').primaryKey(),
    userId: text('user_id').notNull(),
    codeHash: text('code_hash').notNull(),
    createdAt: integer('created_at').notNull(),
    usedAt: integer('used_at'),
  },
  (t) => [
    index('totp_recovery_codes_user_idx').on(t.userId),
    index('totp_recovery_codes_used_idx').on(t.usedAt),
  ],
)

export const webauthnChallenges = sqliteTable(
  'webauthn_challenges',
  {
    challenge: text('challenge').primaryKey(),
    userId: text('user_id'),
    purpose: text('purpose', { enum: WEBAUTHN_CHALLENGE_PURPOSES }).notNull(),
    expiresAt: integer('expires_at').notNull(),
    createdAt: integer('created_at').notNull(),
  },
  (t) => [
    index('webauthn_challenges_user_idx').on(t.userId),
    index('webauthn_challenges_expires_idx').on(t.expiresAt),
  ],
)

export const apiKeys = sqliteTable(
  'api_keys',
  {
    id: text('id').primaryKey(),
    name: text('name').notNull(),
    keyHash: text('key_hash').notNull().unique(),
    role: text('role', { enum: ROLES })
      .notNull()
      .default('viewer'),
    expiresAt: integer('expires_at'),
    lastUsedAt: integer('last_used_at'),
    revokedAt: integer('revoked_at'),
    createdAt: integer('created_at').notNull(),
  },
  (t) => [
    index('api_keys_hash_idx').on(t.keyHash),
    index('api_keys_expires_idx').on(t.expiresAt),
    index('api_keys_revoked_idx').on(t.revokedAt),
  ],
)

// Keys that people make for themselves. `scopes` is a JSON array; `issued_at` is
// when the current secret was made. Apart from `api_keys` on purpose: a server
// version that does not know these keys must not take them for role keys.
export const personalApiKeys = sqliteTable(
  'personal_api_keys',
  {
    id: text('id').primaryKey(),
    userId: text('user_id').notNull(),
    name: text('name').notNull(),
    keyHash: text('key_hash').notNull().unique(),
    scopes: text('scopes').notNull(),
    expiresAt: integer('expires_at'),
    lastUsedAt: integer('last_used_at'),
    revokedAt: integer('revoked_at'),
    issuedAt: integer('issued_at').notNull(),
    createdAt: integer('created_at').notNull(),
  },
  (t) => [index('personal_api_keys_user_idx').on(t.userId)],
)

// Changes already made for a client-chosen key, so that a repeated request does
// not repeat them. `result` is null while the change is being made.
export const idempotencyKeys = sqliteTable(
  'idempotency_keys',
  {
    id: text('id').primaryKey(),
    requestHash: text('request_hash').notNull(),
    result: text('result'),
    createdAt: integer('created_at').notNull(),
  },
  (t) => [index('idempotency_keys_created_idx').on(t.createdAt)],
)

export const groups = sqliteTable('groups', {
  id: text('id').primaryKey(),
  key: text('key').notNull().unique(),
  name: text('name').notNull(),
  description: text('description').notNull().default(''),
  createdAt: integer('created_at').notNull(),
})

export const groupMemberships = sqliteTable(
  'group_memberships',
  {
    id: text('id').primaryKey(),
    userId: text('user_id').notNull(),
    groupId: text('group_id').notNull(),
    createdAt: integer('created_at').notNull(),
  },
  (t) => [index('group_memberships_user_idx').on(t.userId), index('group_memberships_group_idx').on(t.groupId)],
)

export const permissionGrants = sqliteTable(
  'permission_grants',
  {
    id: text('id').primaryKey(),
    subjectType: text('subject_type', { enum: SUBJECT_TYPES }).notNull(),
    subjectId: text('subject_id'),
    action: text('action').notNull(),
    effect: text('effect', { enum: PERMISSION_EFFECTS }).notNull(),
    createdAt: integer('created_at').notNull(),
  },
  (t) => [index('permission_grants_subject_idx').on(t.subjectType, t.subjectId)],
)

export const pageRules = sqliteTable(
  'page_rules',
  {
    id: text('id').primaryKey(),
    subjectType: text('subject_type', { enum: SUBJECT_TYPES }).notNull(),
    subjectId: text('subject_id'),
    action: text('action').notNull(),
    effect: text('effect', { enum: PERMISSION_EFFECTS }).notNull(),
    matcher: text('matcher', { enum: PAGE_RULE_MATCHERS }).notNull(),
    pattern: text('pattern').notNull(),
    createdAt: integer('created_at').notNull(),
  },
  (t) => [index('page_rules_subject_idx').on(t.subjectType, t.subjectId), index('page_rules_pattern_idx').on(t.pattern)],
)

export const pages = sqliteTable(
  'pages',
  {
    id: text('id').primaryKey(),
    path: text('path').notNull().unique(),
    title: text('title').notNull(),
    description: text('description').notNull().default(''),
    icon: text('icon').notNull().default(''),
    coverUrl: text('cover_url').notNull().default(''),
    coverPosition: text('cover_position').notNull().default('center'),
    content: text('content').notNull().default(''),
    renderedHtml: text('rendered_html').notNull().default(''),
    toc: text('toc').notNull().default('[]'),
    contentType: text('content_type').notNull().default('markdown'),
    lifecycle: text('lifecycle', { enum: PAGE_LIFECYCLES })
      .notNull()
      .default('active'),
    status: text('status', { enum: PAGE_STATUSES })
      .notNull()
      .default('draft'),
    labels: text('labels').notNull().default('[]'),
    ownerId: text('owner_id'),
    reviewAt: integer('review_at'),
    publishAt: integer('publish_at'),
    navOrder: integer('nav_order'),
    pinned: integer('pinned', { mode: 'boolean' }).notNull().default(false),
    spaceKey: text('space_key').notNull().default('main'),
    locale: text('locale').notNull().default('und'),
    authorId: text('author_id'),
    createdAt: integer('created_at').notNull(),
    updatedAt: integer('updated_at').notNull(),
  },
  (t) => [index('pages_updated_idx').on(t.updatedAt), index('pages_nav_idx').on(t.pinned, t.navOrder, t.path)],
)

export const pageRevisions = sqliteTable(
  'page_revisions',
  {
    id: text('id').primaryKey(),
    pageId: text('page_id').notNull(),
    path: text('path').notNull(),
    title: text('title').notNull(),
    description: text('description').notNull().default(''),
    content: text('content').notNull().default(''),
    authorId: text('author_id'),
    action: text('action', { enum: PAGE_REVISION_ACTIONS }).notNull(),
    createdAt: integer('created_at').notNull(),
  },
  (t) => [index('revisions_page_idx').on(t.pageId), index('revisions_created_idx').on(t.createdAt)],
)

// One submission of a page for review. The highest number of a page is its current review.
export const pageReviews = sqliteTable(
  'page_reviews',
  {
    id: text('id').primaryKey(),
    pageId: text('page_id').notNull(),
    number: integer('number').notNull(),
    revisionId: text('revision_id').notNull(),
    step: text('step', { enum: REVIEW_STEPS }).notNull(),
    version: integer('version').notNull(),
    requiredApprovals: integer('required_approvals').notNull(),
    separateDuties: integer('separate_duties', { mode: 'boolean' }).notNull(),
    validDays: integer('valid_days'),
    remindDays: integer('remind_days').notNull(),
    submittedBy: text('submitted_by').notNull(),
    submittedAt: integer('submitted_at').notNull(),
    pageVersion: integer('page_version').notNull(),
    message: text('message').notNull(),
    decidedAt: integer('decided_at'),
    expiresAt: integer('expires_at'),
  },
  (t) => [
    index('page_reviews_page_idx').on(t.pageId, t.number),
    index('page_reviews_step_idx').on(t.step),
    index('page_reviews_revision_idx').on(t.revisionId),
  ],
)

// Who wrote the text under review, and who was asked to review it.
export const pageReviewPeople = sqliteTable(
  'page_review_people',
  {
    reviewId: text('review_id').notNull(),
    role: text('role', { enum: REVIEW_PERSON_ROLES }).notNull(),
    subjectType: text('subject_type', { enum: REVIEWER_TYPES }).notNull(),
    subjectId: text('subject_id').notNull(),
  },
  (t) => [primaryKey({ columns: [t.reviewId, t.role, t.subjectType, t.subjectId] })],
)

export const pageReviewDecisions = sqliteTable(
  'page_review_decisions',
  {
    reviewId: text('review_id').notNull(),
    userId: text('user_id').notNull(),
    decision: text('decision', { enum: REVIEW_DECISIONS }).notNull(),
    comment: text('comment').notNull(),
    createdAt: integer('created_at').notNull(),
  },
  (t) => [primaryKey({ columns: [t.reviewId, t.userId, t.decision] })],
)

// Reminders that were sent. The key makes sure that only one server instance sends each.
export const pageReviewReminders = sqliteTable(
  'page_review_reminders',
  {
    reviewId: text('review_id').notNull(),
    kind: text('kind', { enum: REVIEW_REMINDER_KINDS }).notNull(),
    dueAt: integer('due_at').notNull(),
    claimedAt: integer('claimed_at').notNull(),
    publishedAt: integer('published_at'),
  },
  (t) => [
    primaryKey({ columns: [t.reviewId, t.kind, t.dueAt] }),
    index('page_review_reminders_published_idx').on(t.publishedAt),
  ],
)

// Who changed the text of a page without a revision to show for it: shared editing saves without one, and old ones are purged.
export const pageTextAuthors = sqliteTable(
  'page_text_authors',
  {
    pageId: text('page_id').notNull(),
    userId: text('user_id').notNull(),
    changedAt: integer('changed_at').notNull(),
  },
  (t) => [primaryKey({ columns: [t.pageId, t.userId] })],
)

// Revisions of saves that left the text alone. The text can still differ from the next revision, because shared editing saves without one.
export const pageMetadataRevisions = sqliteTable('page_metadata_revisions', {
  revisionId: text('revision_id').primaryKey(),
  pageId: text('page_id').notNull(),
}, (t) => [index('page_metadata_revisions_page_idx').on(t.pageId)])

export const reviewPolicies = sqliteTable('review_policies', {
  id: text('id').primaryKey(),
  pathPrefix: text('path_prefix').notNull().unique(),
  requiredApprovals: integer('required_approvals').notNull(),
  separateDuties: integer('separate_duties', { mode: 'boolean' }).notNull(),
  reviewers: text('reviewers').notNull(),
  validDays: integer('valid_days'),
  remindDays: integer('remind_days').notNull(),
  createdAt: integer('created_at').notNull(),
  updatedAt: integer('updated_at').notNull(),
})

// Reviews that came with an import. They are shown for reference and never verify a page.
export const pageExternalReviews = sqliteTable(
  'page_external_reviews',
  {
    id: text('id').primaryKey(),
    pageId: text('page_id').notNull(),
    origin: text('origin').notNull(),
    textHash: text('text_hash').notNull(),
    data: text('data').notNull(),
    importedBy: text('imported_by'),
    importedAt: integer('imported_at').notNull(),
  },
  (t) => [index('page_external_reviews_page_idx').on(t.pageId)],
)

export const pageComments = sqliteTable(
  'page_comments',
  {
    id: text('id').primaryKey(),
    pageId: text('page_id').notNull(),
    path: text('path').notNull(),
    body: text('body').notNull(),
    authorId: text('author_id'),
    resolvedAt: integer('resolved_at'),
    createdAt: integer('created_at').notNull(),
    updatedAt: integer('updated_at').notNull(),
  },
  (t) => [index('comments_page_idx').on(t.pageId), index('comments_path_idx').on(t.path)],
)

/** The place on the page that a thread is about. Threads about the whole page have none. */
export const pageCommentAnchors = sqliteTable(
  'page_comment_anchors',
  {
    commentId: text('comment_id').primaryKey(),
    pageId: text('page_id').notNull(),
    blockId: text('anchor_id').notNull(),
    kind: text('kind', { enum: BLOCK_KINDS }).notNull(),
    quote: text('quote').notNull(),
    exact: text('exact').notNull(),
    prefix: text('prefix').notNull(),
    suffix: text('suffix').notNull(),
    blockText: text('block_text').notNull(),
    position: integer('position').notNull(),
    lost: integer('lost', { mode: 'boolean' }).notNull(),
    /** Goes up with every change, so that two servers do not undo each other's. */
    version: integer('version').notNull(),
    createdAt: integer('created_at').notNull(),
    updatedAt: integer('updated_at').notNull(),
  },
  (t) => [index('page_comment_anchors_page_idx').on(t.pageId)],
)

/** Comments that answer another one. All others begin a thread. */
export const pageCommentReplies = sqliteTable(
  'page_comment_replies',
  {
    commentId: text('comment_id').primaryKey(),
    threadId: text('thread_id').notNull(),
    pageId: text('page_id').notNull(),
  },
  (t) => [index('page_comment_replies_thread_idx').on(t.threadId), index('page_comment_replies_page_idx').on(t.pageId)],
)

/** Comments that came from another wiki, whose author may have no account here. */
export const pageCommentSources = sqliteTable(
  'page_comment_sources',
  {
    commentId: text('comment_id').primaryKey(),
    pageId: text('page_id').notNull(),
    authorName: text('author_name'),
    importedBy: text('imported_by'),
    importedAt: integer('imported_at').notNull(),
  },
  (t) => [index('page_comment_sources_page_idx').on(t.pageId)],
)

export const pageWatchers = sqliteTable(
  'page_watchers',
  {
    userId: text('user_id').notNull(),
    path: text('path').notNull(),
    createdAt: integer('created_at').notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.userId, t.path] }),
    index('page_watchers_path_idx').on(t.path),
  ],
)

export const notifications = sqliteTable(
  'notifications',
  {
    id: text('id').primaryKey(),
    userId: text('user_id').notNull(),
    kind: text('kind').notNull(),
    path: text('path'),
    message: text('message').notNull(),
    payload: text('payload').notNull().default('{}'),
    readAt: integer('read_at'),
    createdAt: integer('created_at').notNull(),
  },
  (t) => [
    index('notifications_user_idx').on(t.userId, t.createdAt),
    index('notifications_unread_idx').on(t.userId, t.readAt),
  ],
)

export const pageAnalytics = sqliteTable('page_analytics', {
  path: text('path').primaryKey(),
  views: integer('views').notNull().default(0),
  lastViewedAt: integer('last_viewed_at'),
})

export const pageRedirects = sqliteTable('page_redirects', {
  fromPath: text('from_path').primaryKey(),
  toPath: text('to_path').notNull(),
  createdAt: integer('created_at').notNull(),
})

export const pageShares = sqliteTable(
  'page_shares',
  {
    token: text('token').primaryKey(),
    path: text('path').notNull(),
    createdBy: text('created_by').notNull(),
    expiresAt: integer('expires_at'),
    revokedAt: integer('revoked_at'),
    createdAt: integer('created_at').notNull(),
  },
  (t) => [index('page_shares_path_idx').on(t.path), index('page_shares_created_by_idx').on(t.createdBy)],
)

/** Who may open a page, or a page and everything below it. See `restrictions.ts` in core. */
export const pageRestrictions = sqliteTable(
  'page_restrictions',
  {
    id: text('id').primaryKey(),
    path: text('path').notNull(),
    scope: text('scope', { enum: RESTRICTION_SCOPES }).notNull(),
    /** JSON: the people and groups that get in, each with a role. */
    members: text('members').notNull(),
    createdBy: text('created_by'),
    createdAt: integer('created_at').notNull(),
  },
  (t) => [index('page_restrictions_path_idx').on(t.path)],
)

/** What a public link does besides opening its page. Without a row it opens that page alone and asks search engines to stay away. */
export const pageShareOptions = sqliteTable('page_share_options', {
  token: text('token').primaryKey(),
  includeSubpages: integer('include_subpages', { mode: 'boolean' }).notNull(),
  allowIndexing: integer('allow_indexing', { mode: 'boolean' }).notNull(),
})

/** Pages that a public link with subpages does not open, because they moved after it was made. */
export const pageShareExclusions = sqliteTable(
  'page_share_exclusions',
  {
    token: text('token').notNull(),
    pageId: text('page_id').notNull(),
  },
  (t) => [primaryKey({ columns: [t.token, t.pageId] })],
)

export const pageTemplates = sqliteTable(
  'page_templates',
  {
    id: text('id').primaryKey(),
    name: text('name').notNull(),
    description: text('description').notNull().default(''),
    icon: text('icon').notNull().default(''),
    content: text('content').notNull().default(''),
    metadata: text('metadata').notNull().default('{}'),
    createdBy: text('created_by'),
    createdAt: integer('created_at').notNull(),
    updatedAt: integer('updated_at').notNull(),
  },
  (t) => [index('page_templates_name_idx').on(t.name), index('page_templates_updated_idx').on(t.updatedAt)],
)

export const siteSettings = sqliteTable('site_settings', {
  key: text('key').primaryKey(),
  value: text('value').notNull(),
  updatedAt: integer('updated_at').notNull(),
})

export const userPreferences = sqliteTable(
  'user_preferences',
  {
    userId: text('user_id').notNull(),
    key: text('key').notNull(),
    value: text('value').notNull(),
    updatedAt: integer('updated_at').notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.userId, t.key] }),
    index('user_preferences_user_idx').on(t.userId),
  ],
)

export const linkPreviews = sqliteTable(
  'link_previews',
  {
    url: text('url').primaryKey(),
    kind: text('kind', { enum: LINK_PREVIEW_KINDS }).notNull(),
    provider: text('provider').notNull().default(''),
    title: text('title').notNull().default(''),
    description: text('description').notNull().default(''),
    image: text('image'),
    author: text('author'),
    siteName: text('site_name'),
    contentType: text('content_type'),
    data: text('data').notNull().default('{}'),
    fetchedAt: integer('fetched_at').notNull(),
    expiresAt: integer('expires_at').notNull(),
  },
  (t) => [index('link_previews_expires_idx').on(t.expiresAt), index('link_previews_kind_idx').on(t.kind)],
)

export const assets = sqliteTable('assets', {
  id: text('id').primaryKey(),
  filename: text('filename').notNull(),
  storageName: text('storage_name').notNull().default(''),
  folder: text('folder').notNull().default(''),
  mime: text('mime').notNull(),
  size: integer('size').notNull(),
  authorId: text('author_id'),
  createdAt: integer('created_at').notNull(),
  deletedAt: integer('deleted_at'),
})

export const pageAssetRefs = sqliteTable(
  'page_asset_refs',
  {
    pageId: text('page_id').notNull(),
    assetId: text('asset_id').notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.pageId, t.assetId] }),
    index('page_asset_refs_asset_idx').on(t.assetId),
  ],
)

// The text of PDF and DOCX attachments, and the queue of those still to be read.
// One row per asset, for the version of the file with this hash. The words that
// are searched are in asset_words, which is derived from it.
export const assetTexts = sqliteTable(
  'asset_texts',
  {
    assetId: text('asset_id').primaryKey(),
    state: text('state', { enum: ASSET_TEXT_STATES }).notNull(),
    reason: text('reason', { enum: ASSET_TEXT_REASONS }),
    hash: text('hash'),
    extractor: integer('extractor').notNull(),
    text: text('text').notNull(),
    characters: integer('characters').notNull(),
    truncated: integer('truncated', { mode: 'boolean' }).notNull(),
    attempts: integer('attempts').notNull(),
    nextAttemptAt: integer('next_attempt_at').notNull(),
    claimId: text('claim_id'),
    updatedAt: integer('updated_at').notNull(),
  },
  (t) => [index('asset_texts_due_idx').on(t.state, t.nextAttemptAt)],
)

export const wikiEvents = sqliteTable(
  'wiki_events',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    sourceId: text('source_id').notNull(),
    eventType: text('event_type', { enum: WIKI_EVENT_TYPES }).notNull(),
    action: text('action', { enum: WIKI_EVENT_ACTIONS }).notNull(),
    path: text('path').notNull(),
    fromPath: text('from_path'),
    createdAt: integer('created_at').notNull(),
  },
  (t) => [index('wiki_events_id_idx').on(t.id)],
)

// Shared editing sessions (one per page) and the changes made in them, so that
// several server processes can serve the same session. Pruned when unused.
export const collabSessions = sqliteTable('collab_sessions', {
  path: text('path').primaryKey(),
  id: text('id').notNull(),
  activeAt: integer('active_at').notNull(),
})

export const collabChanges = sqliteTable(
  'collab_changes',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    sessionId: text('session_id').notNull(),
    sourceId: text('source_id').notNull(),
    kind: text('kind', { enum: COLLAB_CHANGE_KINDS }).notNull(),
    data: text('data').notNull(),
    createdAt: integer('created_at').notNull(),
  },
  (t) => [index('collab_changes_session_idx').on(t.sessionId, t.id)],
)

// Durable queue of pending Elasticsearch index operations. Written in the page
// transaction and drained by the background worker, so a page save never fails
// or is lost when the search backend is unavailable.
// Bases: tables whose rows are pages. One record per cell, so that a column can
// be read on its own and an edit does not rewrite the row.
export const bases = sqliteTable(
  'bases',
  {
    id: text('id').primaryKey(),
    pageId: text('page_id').notNull(),
    name: text('name').notNull(),
    description: text('description').notNull(),
    kind: text('kind', { enum: BASE_KINDS }).notNull(),
    lifecycle: text('lifecycle', { enum: BASE_LIFECYCLES }).notNull(),
    schemaVersion: integer('schema_version').notNull(),
    createdBy: text('created_by'),
    createdAt: integer('created_at').notNull(),
    updatedAt: integer('updated_at').notNull(),
  },
  (t) => [index('bases_page_idx').on(t.pageId)],
)

export const baseProperties = sqliteTable(
  'base_properties',
  {
    id: text('id').primaryKey(),
    baseId: text('base_id').notNull(),
    name: text('name').notNull(),
    type: text('type').notNull(),
    config: text('config').notNull(),
    position: text('position').notNull(),
    createdAt: integer('created_at').notNull(),
    updatedAt: integer('updated_at').notNull(),
  },
  (t) => [index('base_properties_base_idx').on(t.baseId)],
)

export const baseViews = sqliteTable(
  'base_views',
  {
    id: text('id').primaryKey(),
    baseId: text('base_id').notNull(),
    pageId: text('page_id'),
    name: text('name').notNull(),
    type: text('type').notNull(),
    config: text('config').notNull(),
    position: text('position').notNull(),
    version: integer('version').notNull(),
    createdBy: text('created_by'),
    createdAt: integer('created_at').notNull(),
    updatedAt: integer('updated_at').notNull(),
  },
  (t) => [index('base_views_base_idx').on(t.baseId)],
)

export const baseRows = sqliteTable(
  'base_rows',
  {
    pageId: text('page_id').primaryKey(),
    baseId: text('base_id').notNull(),
    position: text('position').notNull(),
    version: integer('version').notNull(),
    updatedBy: text('updated_by'),
    updatedAt: integer('updated_at').notNull(),
  },
  (t) => [index('base_rows_order_idx').on(t.baseId, t.position, t.pageId)],
)

export const baseCells = sqliteTable(
  'base_cells',
  {
    rowId: text('row_id').notNull(),
    propertyId: text('property_id').notNull(),
    value: text('value').notNull(),
  },
  (t) => [primaryKey({ columns: [t.rowId, t.propertyId] }), index('base_cells_property_idx').on(t.propertyId)],
)

/**
 * The rows that a relation property of a row links to. Only the side that was
 * made first stores them; the other side reads them the other way round.
 */
export const baseLinks = sqliteTable(
  'base_links',
  {
    propertyId: text('property_id').notNull(),
    rowId: text('row_id').notNull(),
    targetId: text('target_id').notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.propertyId, t.rowId, t.targetId] }),
    index('base_links_row_idx').on(t.rowId),
    index('base_links_target_idx').on(t.targetId),
  ],
)

export const baseSettings = sqliteTable(
  'base_settings',
  {
    baseId: text('base_id').primaryKey(),
    locked: integer('locked', { mode: 'boolean' }).notNull(),
    defaultTemplate: text('default_template'),
  },
)

/** Which properties the pages of rows show, and in what order. A table of its own, which a start makes where it is missing. */
export const baseRowLayouts = sqliteTable(
  'base_row_layouts',
  {
    baseId: text('base_id').primaryKey(),
    layout: text('layout').notNull(),
  },
)

export const baseTemplates = sqliteTable(
  'base_templates',
  {
    id: text('id').primaryKey(),
    baseId: text('base_id').notNull(),
    name: text('name').notNull(),
    title: text('title').notNull(),
    content: text('content').notNull(),
    cells: text('cells').notNull(),
    position: text('position').notNull(),
    createdAt: integer('created_at').notNull(),
    updatedAt: integer('updated_at').notNull(),
  },
  (t) => [index('base_templates_base_idx').on(t.baseId)],
)

/** A form view that is open for answers. Its fields are settings of the view. */
export const baseForms = sqliteTable(
  'base_forms',
  {
    viewId: text('view_id').primaryKey(),
    baseId: text('base_id').notNull(),
    token: text('token').notNull().unique(),
    audience: text('audience').notNull(),
    /** Answers are written with their rights. */
    ownerId: text('owner_id').notNull(),
    /** What the settings of the view were when they opened it. */
    approved: text('approved').notNull(),
    submissions: integer('submissions').notNull(),
    maxSubmissions: integer('max_submissions').notNull(),
    createdAt: integer('created_at').notNull(),
    updatedAt: integer('updated_at').notNull(),
  },
  (t) => [index('base_forms_base_idx').on(t.baseId)],
)

export const baseAutomations = sqliteTable(
  'base_automations',
  {
    id: text('id').primaryKey(),
    baseId: text('base_id').notNull(),
    name: text('name').notNull(),
    enabled: integer('enabled', { mode: 'boolean' }).notNull(),
    config: text('config').notNull(),
    /** It acts with their rights. */
    ownerId: text('owner_id').notNull(),
    createdAt: integer('created_at').notNull(),
    updatedAt: integer('updated_at').notNull(),
  },
  (t) => [index('base_automations_base_idx').on(t.baseId)],
)

export const baseAutomationRuns = sqliteTable(
  'base_automation_runs',
  {
    id: text('id').primaryKey(),
    automationId: text('automation_id').notNull(),
    baseId: text('base_id').notNull(),
    rowId: text('row_id').notNull(),
    actorId: text('actor_id'),
    /** The change by a person that it goes back to, and the automations that ran since. */
    originId: text('origin_id').notNull(),
    chain: text('chain').notNull(),
    status: text('status').notNull(),
    attempts: integer('attempts').notNull(),
    /** How many of the actions are done, so that a retry does not do them again. */
    done: integer('done').notNull(),
    nextAttemptAt: integer('next_attempt_at'),
    errorKind: text('error_kind'),
    error: text('error'),
    createdAt: integer('created_at').notNull(),
    updatedAt: integer('updated_at').notNull(),
  },
  (t) => [
    index('base_automation_runs_base_idx').on(t.baseId, t.createdAt),
    index('base_automation_runs_due_idx').on(t.nextAttemptAt),
    index('base_automation_runs_origin_idx').on(t.originId),
  ],
)

export const searchOutbox = sqliteTable(
  'search_outbox',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    pageId: text('page_id').notNull(),
    operation: text('operation', { enum: SEARCH_OUTBOX_OPERATIONS }).notNull(),
    enqueuedAt: integer('enqueued_at').notNull(),
    attempts: integer('attempts').notNull().default(0),
    nextAttemptAt: integer('next_attempt_at').notNull(),
    lastError: text('last_error'),
  },
  (t) => [index('search_outbox_due_idx').on(t.nextAttemptAt)],
)

export const rateLimitHits = sqliteTable(
  'rate_limit_hits',
  {
    bucketKey: text('bucket_key').notNull(),
    hitAt: integer('hit_at').notNull(),
  },
  (t) => [
    index('rate_limit_hits_bucket_idx').on(t.bucketKey, t.hitAt),
    index('rate_limit_hits_time_idx').on(t.hitAt),
  ],
)

export const realtimeTickets = sqliteTable(
  'realtime_tickets',
  {
    ticket: text('ticket').primaryKey(),
    userId: text('user_id').notNull(),
    expiresAt: integer('expires_at').notNull(),
    createdAt: integer('created_at').notNull(),
  },
  (t) => [index('realtime_tickets_expires_idx').on(t.expiresAt)],
)

export const webhookSubscriptions = sqliteTable(
  'webhook_subscriptions',
  {
    id: text('id').primaryKey(),
    name: text('name').notNull(),
    targetUrl: text('target_url').notNull(),
    secret: text('secret').notNull(),
    eventTypes: text('event_types').notNull(),
    enabled: integer('enabled', { mode: 'boolean' }).notNull().default(true),
    createdAt: integer('created_at').notNull(),
    updatedAt: integer('updated_at').notNull(),
  },
  (t) => [index('webhook_subscriptions_enabled_idx').on(t.enabled)],
)

export const webhookDeliveries = sqliteTable(
  'webhook_deliveries',
  {
    id: text('id').primaryKey(),
    subscriptionId: text('subscription_id').notNull(),
    eventId: text('event_id').notNull(),
    eventType: text('event_type').notNull(),
    payload: text('payload').notNull(),
    status: text('status', { enum: WEBHOOK_DELIVERY_STATUSES }).notNull().default('pending'),
    attempts: integer('attempts').notNull().default(0),
    nextAttemptAt: integer('next_attempt_at'),
    responseStatus: integer('response_status'),
    responseBody: text('response_body'),
    error: text('error'),
    createdAt: integer('created_at').notNull(),
    updatedAt: integer('updated_at').notNull(),
    deliveredAt: integer('delivered_at'),
  },
  (t) => [
    index('webhook_deliveries_subscription_idx').on(t.subscriptionId),
    index('webhook_deliveries_status_idx').on(t.status),
    index('webhook_deliveries_next_attempt_idx').on(t.nextAttemptAt),
  ],
)

export const automationRules = sqliteTable(
  'automation_rules',
  {
    id: text('id').primaryKey(),
    name: text('name').notNull(),
    type: text('type', { enum: AUTOMATION_RULE_TYPES }).notNull(),
    enabled: integer('enabled', { mode: 'boolean' }).notNull().default(true),
    priority: integer('priority').notNull().default(0),
    stopOnMatch: integer('stop_on_match', { mode: 'boolean' }).notNull().default(false),
    config: text('config').notNull(),
    createdAt: integer('created_at').notNull(),
    updatedAt: integer('updated_at').notNull(),
  },
  (t) => [
    index('automation_rules_enabled_idx').on(t.enabled),
    index('automation_rules_type_idx').on(t.type),
    index('automation_rules_order_idx').on(t.enabled, t.priority, t.createdAt),
  ],
)

export const auditLog = sqliteTable(
  'audit_log',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    action: text('action').notNull(),
    userId: text('user_id'),
    path: text('path'),
    data: text('data').notNull().default('{}'),
    createdAt: integer('created_at').notNull(),
  },
  (t) => [
    index('audit_log_created_idx').on(t.createdAt),
    index('audit_log_action_idx').on(t.action),
    index('audit_log_user_idx').on(t.userId),
  ],
)

export const spaces = sqliteTable('spaces', {
  /** The first path segment of every page in the space. */
  key: text('key').primaryKey(),
  name: text('name').notNull(),
  description: text('description').notNull().default(''),
  icon: text('icon').notNull().default(''),
  type: text('type', { enum: SPACE_TYPES }).notNull().default('team'),
  access: text('access', { enum: SPACE_ACCESS_MODES }).notNull().default('site'),
  state: text('state', { enum: SPACE_STATES }).notNull().default('active'),
  ownerId: text('owner_id'),
  /** The owner of a personal space. Unique, so nobody has two. */
  personalOf: text('personal_of').unique(),
  /** JSON, see `SpaceSettings` in core. */
  settings: text('settings').notNull(),
  position: integer('position').notNull().default(0),
  /** Counts changes, so that two at once cannot overwrite each other. */
  version: integer('version').notNull().default(1),
  createdBy: text('created_by'),
  createdAt: integer('created_at').notNull(),
  updatedAt: integer('updated_at').notNull(),
})

export const spaceMembers = sqliteTable(
  'space_members',
  {
    spaceKey: text('space_key').notNull(),
    subjectType: text('subject_type', { enum: SPACE_SUBJECT_TYPES }).notNull(),
    /** Empty for everyone. */
    subjectId: text('subject_id').notNull(),
    role: text('role', { enum: SPACE_ROLES }).notNull(),
    addedBy: text('added_by'),
    createdAt: integer('created_at').notNull(),
  },
  (t) => [primaryKey({ columns: [t.spaceKey, t.subjectType, t.subjectId] })],
)

/** Imports from other systems, and how far they are. */
export const migrationJobs = sqliteTable(
  'migration_jobs',
  {
    id: text('id').primaryKey(),
    adapter: text('adapter').notNull(),
    adapterVersion: integer('adapter_version').notNull(),
    name: text('name').notNull(),
    options: text('options').notNull(),
    phase: text('phase', { enum: MIGRATION_PHASES }).notNull(),
    status: text('status', { enum: MIGRATION_STATUSES }).notNull(),
    outcome: text('outcome', { enum: MIGRATION_OUTCOMES }),
    sourceKey: text('source_key').notNull(),
    sourceSize: integer('source_size').notNull(),
    sourceParts: text('source_parts').notNull(),
    sourceHash: text('source_hash'),
    source: text('source'),
    fingerprint: text('fingerprint'),
    inventory: text('inventory'),
    checkpoint: text('checkpoint'),
    credentials: text('credentials'),
    reason: text('reason'),
    message: text('message'),
    cancelRequested: integer('cancel_requested', { mode: 'boolean' }).notNull(),
    attempts: integer('attempts').notNull(),
    nextAttemptAt: integer('next_attempt_at').notNull(),
    claimId: text('claim_id'),
    actorId: text('actor_id'),
    createdBy: text('created_by'),
    createdAt: integer('created_at').notNull(),
    updatedAt: integer('updated_at').notNull(),
    finishedAt: integer('finished_at'),
    cleanedAt: integer('cleaned_at'),
  },
  (t) => [
    index('migration_jobs_due_idx').on(t.status, t.nextAttemptAt),
    index('migration_jobs_fingerprint_idx').on(t.fingerprint),
    index('migration_jobs_created_idx').on(t.createdAt),
  ],
)

/** What a job brings, kept apart from the wiki until it is applied. Only administrators can read it. */
export const migrationItems = sqliteTable(
  'migration_items',
  {
    id: text('id').primaryKey(),
    jobId: text('job_id').notNull(),
    position: integer('position').notNull(),
    kind: text('kind', { enum: MIGRATION_ITEM_KINDS }).notNull(),
    externalId: text('external_id').notNull(),
    title: text('title').notNull(),
    url: text('url'),
    targetId: text('target_id').notNull(),
    targetPath: text('target_path'),
    data: text('data').notNull(),
    sourceHash: text('source_hash').notNull(),
    size: integer('size').notNull(),
    issues: text('issues').notNull(),
    issueCount: integer('issue_count').notNull(),
    fidelity: text('fidelity', { enum: MIGRATION_FIDELITIES }).notNull(),
    included: integer('included', { mode: 'boolean' }).notNull(),
    action: text('action', { enum: MIGRATION_ITEM_ACTIONS }).notNull(),
    state: text('state', { enum: MIGRATION_ITEM_STATES }).notNull(),
    reason: text('reason'),
    message: text('message'),
    retryable: integer('retryable', { mode: 'boolean' }).notNull(),
    previous: text('previous'),
    updatedAt: integer('updated_at').notNull(),
  },
  (t) => [
    index('migration_items_order_idx').on(t.jobId, t.position),
    index('migration_items_state_idx').on(t.jobId, t.state, t.position),
    index('migration_items_path_idx').on(t.jobId, t.targetPath),
  ],
)

export const migrationLog = sqliteTable(
  'migration_log',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    jobId: text('job_id').notNull(),
    level: text('level', { enum: MIGRATION_LOG_LEVELS }).notNull(),
    code: text('code').notNull(),
    message: text('message').notNull(),
    createdAt: integer('created_at').notNull(),
  },
  (t) => [
    index('migration_log_job_idx').on(t.jobId, t.id),
  ],
)

/** Where a page or a file was imported from: one row per thing in a source. */
export const contentOrigins = sqliteTable(
  'content_origins',
  {
    id: text('id').primaryKey(),
    source: text('source').notNull(),
    externalId: text('external_id').notNull(),
    kind: text('kind', { enum: CONTENT_ORIGIN_KINDS }).notNull(),
    targetId: text('target_id').notNull(),
    targetVersion: integer('target_version').notNull(),
    sourceHash: text('source_hash').notNull(),
    appliedHash: text('applied_hash').notNull(),
    url: text('url'),
    metadata: text('metadata').notNull(),
    jobId: text('job_id'),
    importedAt: integer('imported_at').notNull(),
  },
  (t) => [
    index('content_origins_target_idx').on(t.targetId),
  ],
)

/** People of another system whose work was imported. `userId` is set only by an administrator. */
export const externalIdentities = sqliteTable(
  'external_identities',
  {
    id: text('id').primaryKey(),
    /** Where the id means this person, such as the address of a site. */
    site: text('site').notNull(),
    externalId: text('external_id').notNull(),
    name: text('name').notNull(),
    deactivated: integer('deactivated', { mode: 'boolean' }).notNull(),
    userId: text('user_id'),
    mappedBy: text('mapped_by'),
    mappedAt: integer('mapped_at'),
    createdAt: integer('created_at').notNull(),
  },
)

/** Groups of another system that restrictions name. `groupKey` is set only by an administrator. */
export const externalGroups = sqliteTable(
  'external_groups',
  {
    id: text('id').primaryKey(),
    site: text('site').notNull(),
    externalId: text('external_id').notNull(),
    name: text('name').notNull(),
    groupKey: text('group_key'),
    mappedBy: text('mapped_by'),
    mappedAt: integer('mapped_at'),
    createdAt: integer('created_at').notNull(),
  },
)

/** Who wrote what of an imported page, as the source says it. */
export const contentAttributions = sqliteTable(
  'content_attributions',
  {
    id: text('id').primaryKey(),
    kind: text('kind', { enum: ATTRIBUTION_KINDS }).notNull(),
    /** The page, the version or the comment. */
    refId: text('ref_id').notNull(),
    pageId: text('page_id').notNull(),
    identityId: text('identity_id'),
    authorName: text('author_name'),
    sourceCreatedAt: integer('source_created_at'),
    /** A comment as it was imported, to tell whether a person has changed it since. */
    stateHash: text('state_hash'),
    jobId: text('job_id'),
    createdAt: integer('created_at').notNull(),
  },
  (t) => [
    index('content_attributions_page_idx').on(t.pageId),
    index('content_attributions_identity_idx').on(t.identityId),
    index('content_attributions_job_idx').on(t.jobId),
  ],
)

export type User = typeof users.$inferSelect
export type NewUser = typeof users.$inferInsert
export type AuthAccount = typeof authAccounts.$inferSelect
export type OAuthState = typeof oauthStates.$inferSelect
export type PasswordReset = typeof passwordResets.$inferSelect
export type EmailVerification = typeof emailVerifications.$inferSelect
export type Passkey = typeof passkeys.$inferSelect
export type TotpRecoveryCode = typeof totpRecoveryCodes.$inferSelect
export type WebauthnChallenge = typeof webauthnChallenges.$inferSelect
export type ApiKey = typeof apiKeys.$inferSelect
export type Group = typeof groups.$inferSelect
export type GroupMembership = typeof groupMemberships.$inferSelect
export type PermissionGrantRow = typeof permissionGrants.$inferSelect
export type PageRuleRow = typeof pageRules.$inferSelect
export type Page = typeof pages.$inferSelect
export type NewPage = typeof pages.$inferInsert
export type PageRevision = typeof pageRevisions.$inferSelect
export type PageComment = typeof pageComments.$inferSelect
export type PageAnalytics = typeof pageAnalytics.$inferSelect
export type PageRedirect = typeof pageRedirects.$inferSelect
export type PageShare = typeof pageShares.$inferSelect
export type PageTemplate = typeof pageTemplates.$inferSelect
export type SiteSetting = typeof siteSettings.$inferSelect
export type UserPreference = typeof userPreferences.$inferSelect
export type LinkPreviewRow = typeof linkPreviews.$inferSelect
export type Asset = typeof assets.$inferSelect
export type WikiEventRow = typeof wikiEvents.$inferSelect
export type RateLimitHit = typeof rateLimitHits.$inferSelect
export type RealtimeTicket = typeof realtimeTickets.$inferSelect
export type WebhookSubscription = typeof webhookSubscriptions.$inferSelect
export type WebhookDelivery = typeof webhookDeliveries.$inferSelect
export type AutomationRule = typeof automationRules.$inferSelect
export type AuditLogRow = typeof auditLog.$inferSelect
export type SpaceRow = typeof spaces.$inferSelect
export type SpaceMemberRow = typeof spaceMembers.$inferSelect

/** Short-lived values of a sign-in that is under way, by the hash of their name. */
export const identityExchanges = sqliteTable(
  'identity_exchanges',
  {
    key: text('key').primaryKey(),
    value: text('value').notNull(),
    expiresAt: integer('expires_at').notNull(),
    createdAt: integer('created_at').notNull(),
  },
  (t) => [index('identity_exchanges_expires_idx').on(t.expiresAt)],
)

/** Accounts that a directory or SCIM made or switched off. */
export const provisionedUsers = sqliteTable('provisioned_users', {
  userId: text('user_id').primaryKey(),
  createdBy: text('created_by'),
  deactivatedBy: text('deactivated_by'),
  updatedAt: integer('updated_at').notNull(),
})

/** Group memberships that a directory or SCIM asks for. `managed` ones end when it stops asking. */
export const membershipClaims = sqliteTable(
  'membership_claims',
  {
    source: text('source').notNull(),
    userId: text('user_id').notNull(),
    groupKey: text('group_key').notNull(),
    managed: integer('managed').notNull(),
    createdAt: integer('created_at').notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.source, t.userId, t.groupKey] }),
    index('membership_claims_user_idx').on(t.userId, t.groupKey),
  ],
)

export const scimUsers = sqliteTable('scim_users', {
  userId: text('user_id').primaryKey(),
  userNameKey: text('user_name_key').notNull().unique(),
  userName: text('user_name').notNull(),
  externalId: text('external_id').unique(),
  data: text('data').notNull(),
  createdAt: integer('created_at').notNull(),
  updatedAt: integer('updated_at').notNull(),
})

export const scimGroups = sqliteTable('scim_groups', {
  id: text('id').primaryKey(),
  groupKey: text('group_key').notNull().unique(),
  displayName: text('display_name').notNull(),
  displayKey: text('display_key').notNull().unique(),
  externalId: text('external_id').unique(),
  createdAt: integer('created_at').notNull(),
  updatedAt: integer('updated_at').notNull(),
  deletedAt: integer('deleted_at'),
})

/** Sign-ins that matched an account which may not be linked without an administrator. */
export const identityLinkRequests = sqliteTable('identity_link_requests', {
  id: text('id').primaryKey(),
  requestKey: text('request_key').notNull().unique(),
  provider: text('provider').notNull(),
  providerSubject: text('provider_subject').notNull(),
  email: text('email').notNull(),
  name: text('name').notNull(),
  userId: text('user_id').notNull(),
  reason: text('reason').notNull(),
  createdAt: integer('created_at').notNull(),
  updatedAt: integer('updated_at').notNull(),
})

/** Vectors of the parts of a page, for search by meaning. No text of the page. */
export const aiIndex = sqliteTable('ai_index', {
  pageId: text('page_id').primaryKey(),
  version: integer('version').notNull(),
  model: text('model').notNull(),
  attempts: integer('attempts').notNull(),
  nextAttemptAt: integer('next_attempt_at').notNull(),
  chunks: text('chunks').notNull(),
})

export const aiUsage = sqliteTable(
  'ai_usage',
  {
    id: text('id').primaryKey(),
    userId: text('user_id'),
    kind: text('kind', { enum: AI_USAGE_KINDS }).notNull(),
    provider: text('provider').notNull(),
    model: text('model').notNull(),
    createdAt: integer('created_at').notNull(),
    durationMs: integer('duration_ms'),
    inputTokens: integer('input_tokens'),
    outputTokens: integer('output_tokens'),
    status: text('status', { enum: AI_USAGE_STATUSES }).notNull(),
  },
  (t) => [index('ai_usage_created_idx').on(t.createdAt), index('ai_usage_user_idx').on(t.userId, t.createdAt)],
)

export const aiConversations = sqliteTable(
  'ai_conversations',
  {
    id: text('id').primaryKey(),
    userId: text('user_id').notNull(),
    title: text('title').notNull(),
    createdAt: integer('created_at').notNull(),
    updatedAt: integer('updated_at').notNull(),
  },
  (t) => [index('ai_conversations_user_idx').on(t.userId, t.updatedAt)],
)

export const aiMessages = sqliteTable(
  'ai_messages',
  {
    id: text('id').primaryKey(),
    conversationId: text('conversation_id').notNull(),
    position: integer('position').notNull(),
    role: text('role', { enum: AI_MESSAGE_ROLES }).notNull(),
    content: text('content').notNull(),
    sources: text('sources').notNull(),
    createdAt: integer('created_at').notNull(),
  },
  (t) => [index('ai_messages_conversation_idx').on(t.conversationId, t.position)],
)
