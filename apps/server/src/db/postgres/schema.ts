/**
 * PostgreSQL schema — the pg-core mirror of the canonical SQLite schema
 * (`../schema.ts`), used by the PostgreSQL repository implementations (#364).
 *
 * Storage conventions are chosen so the data semantics match SQLite exactly and
 * the driver-neutral contract tests behave identically:
 *   - SQLite `integer` epoch-millis / counters -> `bigint` (`mode: 'number'`),
 *     which Drizzle reads/writes as JS numbers (safe below 2^53).
 *   - SQLite `integer({ mode: 'boolean' })` -> native `boolean` (both dialects
 *     surface JS booleans to the repositories).
 *   - SQLite autoincrement integer primary keys -> `bigserial`.
 *   - `text({ enum })` stays plain `text` with a TS-level enum, matching
 *     SQLite's app-enforced (not DB-enforced) enums.
 *
 * The DDL is generated from these declarations by `./migrate.ts`; a parity test
 * fails loudly on drift. Full-text search (SQLite FTS5 -> Postgres tsvector) is
 * intentionally NOT here yet — it lands in a later search slice (#364 / #366).
 */
import { pgTable, text, bigint, boolean, bigserial, index, primaryKey } from 'drizzle-orm/pg-core'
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
} from '../schema-enums'

/** SQLite epoch-millis / counter integers map to bigint read as a JS number. */
const millis = (name: string) => bigint(name, { mode: 'number' })

export const schemaMigrations = pgTable('schema_migrations', {
  version: millis('version').primaryKey(),
  appliedAt: millis('applied_at').notNull(),
})

export const users = pgTable('users', {
  id: text('id').primaryKey(),
  email: text('email').notNull().unique(),
  name: text('name').notNull(),
  passwordHash: text('password_hash').notNull(),
  role: text('role', { enum: ROLES })
    .notNull()
    .default('viewer'),
  totpSecret: text('totp_secret'),
  totpEnabled: millis('totp_enabled').notNull().default(0),
  disabledAt: millis('disabled_at'),
  tokenInvalidBefore: millis('token_invalid_before').notNull().default(0),
  emailVerifiedAt: millis('email_verified_at'),
  profileBio: text('profile_bio').notNull().default(''),
  profileCoverUrl: text('profile_cover_url').notNull().default(''),
  profileLinks: text('profile_links').notNull().default('[]'),
  profileFavoritePages: text('profile_favorite_pages').notNull().default('[]'),
  createdAt: millis('created_at').notNull(),
})

export const authAccounts = pgTable(
  'auth_accounts',
  {
    id: text('id').primaryKey(),
    userId: text('user_id').notNull(),
    provider: text('provider').notNull(),
    providerSubject: text('provider_subject').notNull(),
    email: text('email').notNull(),
    createdAt: millis('created_at').notNull(),
    updatedAt: millis('updated_at').notNull(),
  },
  (t) => [index('auth_accounts_user_idx').on(t.userId), index('auth_accounts_provider_idx').on(t.provider, t.providerSubject)],
)

export const oauthStates = pgTable('oauth_states', {
  state: text('state').primaryKey(),
  provider: text('provider').notNull(),
  nonce: text('nonce').notNull(),
  codeVerifier: text('code_verifier').notNull(),
  redirectAfter: text('redirect_after'),
  expiresAt: millis('expires_at').notNull(),
  createdAt: millis('created_at').notNull(),
})

export const passwordResets = pgTable(
  'password_resets',
  {
    token: text('token').primaryKey(),
    userId: text('user_id').notNull(),
    expiresAt: millis('expires_at').notNull(),
    createdAt: millis('created_at').notNull(),
  },
  (t) => [index('password_resets_user_idx').on(t.userId), index('password_resets_expires_idx').on(t.expiresAt)],
)

export const emailVerifications = pgTable(
  'email_verifications',
  {
    token: text('token').primaryKey(),
    userId: text('user_id').notNull(),
    email: text('email').notNull(),
    expiresAt: millis('expires_at').notNull(),
    createdAt: millis('created_at').notNull(),
  },
  (t) => [index('email_verifications_user_idx').on(t.userId), index('email_verifications_expires_idx').on(t.expiresAt)],
)

export const passkeys = pgTable(
  'passkeys',
  {
    id: text('id').primaryKey(),
    userId: text('user_id').notNull(),
    name: text('name').notNull(),
    publicKey: text('public_key').notNull(),
    counter: millis('counter').notNull().default(0),
    transports: text('transports').notNull().default('[]'),
    deviceType: text('device_type').notNull().default('unknown'),
    backedUp: boolean('backed_up').notNull().default(false),
    createdAt: millis('created_at').notNull(),
    lastUsedAt: millis('last_used_at'),
  },
  (t) => [index('passkeys_user_idx').on(t.userId)],
)

export const totpRecoveryCodes = pgTable(
  'totp_recovery_codes',
  {
    id: text('id').primaryKey(),
    userId: text('user_id').notNull(),
    codeHash: text('code_hash').notNull(),
    createdAt: millis('created_at').notNull(),
    usedAt: millis('used_at'),
  },
  (t) => [
    index('totp_recovery_codes_user_idx').on(t.userId),
    index('totp_recovery_codes_used_idx').on(t.usedAt),
  ],
)

export const webauthnChallenges = pgTable(
  'webauthn_challenges',
  {
    challenge: text('challenge').primaryKey(),
    userId: text('user_id'),
    purpose: text('purpose', { enum: WEBAUTHN_CHALLENGE_PURPOSES }).notNull(),
    expiresAt: millis('expires_at').notNull(),
    createdAt: millis('created_at').notNull(),
  },
  (t) => [
    index('webauthn_challenges_user_idx').on(t.userId),
    index('webauthn_challenges_expires_idx').on(t.expiresAt),
  ],
)

export const apiKeys = pgTable(
  'api_keys',
  {
    id: text('id').primaryKey(),
    name: text('name').notNull(),
    keyHash: text('key_hash').notNull().unique(),
    role: text('role', { enum: ROLES })
      .notNull()
      .default('viewer'),
    expiresAt: millis('expires_at'),
    lastUsedAt: millis('last_used_at'),
    revokedAt: millis('revoked_at'),
    createdAt: millis('created_at').notNull(),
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
export const personalApiKeys = pgTable(
  'personal_api_keys',
  {
    id: text('id').primaryKey(),
    userId: text('user_id').notNull(),
    name: text('name').notNull(),
    keyHash: text('key_hash').notNull().unique(),
    scopes: text('scopes').notNull(),
    expiresAt: millis('expires_at'),
    lastUsedAt: millis('last_used_at'),
    revokedAt: millis('revoked_at'),
    issuedAt: millis('issued_at').notNull(),
    createdAt: millis('created_at').notNull(),
  },
  (t) => [index('personal_api_keys_user_idx').on(t.userId)],
)

// Changes already made for a client-chosen key, so that a repeated request does
// not repeat them. `result` is null while the change is being made.
export const idempotencyKeys = pgTable(
  'idempotency_keys',
  {
    id: text('id').primaryKey(),
    requestHash: text('request_hash').notNull(),
    result: text('result'),
    createdAt: millis('created_at').notNull(),
  },
  (t) => [index('idempotency_keys_created_idx').on(t.createdAt)],
)

export const groups = pgTable('groups', {
  id: text('id').primaryKey(),
  key: text('key').notNull().unique(),
  name: text('name').notNull(),
  description: text('description').notNull().default(''),
  createdAt: millis('created_at').notNull(),
})

export const groupMemberships = pgTable(
  'group_memberships',
  {
    id: text('id').primaryKey(),
    userId: text('user_id').notNull(),
    groupId: text('group_id').notNull(),
    createdAt: millis('created_at').notNull(),
  },
  (t) => [index('group_memberships_user_idx').on(t.userId), index('group_memberships_group_idx').on(t.groupId)],
)

export const permissionGrants = pgTable(
  'permission_grants',
  {
    id: text('id').primaryKey(),
    subjectType: text('subject_type', { enum: SUBJECT_TYPES }).notNull(),
    subjectId: text('subject_id'),
    action: text('action').notNull(),
    effect: text('effect', { enum: PERMISSION_EFFECTS }).notNull(),
    createdAt: millis('created_at').notNull(),
  },
  (t) => [index('permission_grants_subject_idx').on(t.subjectType, t.subjectId)],
)

export const pageRules = pgTable(
  'page_rules',
  {
    id: text('id').primaryKey(),
    subjectType: text('subject_type', { enum: SUBJECT_TYPES }).notNull(),
    subjectId: text('subject_id'),
    action: text('action').notNull(),
    effect: text('effect', { enum: PERMISSION_EFFECTS }).notNull(),
    matcher: text('matcher', { enum: PAGE_RULE_MATCHERS }).notNull(),
    pattern: text('pattern').notNull(),
    createdAt: millis('created_at').notNull(),
  },
  (t) => [index('page_rules_subject_idx').on(t.subjectType, t.subjectId), index('page_rules_pattern_idx').on(t.pattern)],
)

export const pages = pgTable(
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
    reviewAt: millis('review_at'),
    publishAt: millis('publish_at'),
    navOrder: millis('nav_order'),
    pinned: boolean('pinned').notNull().default(false),
    spaceKey: text('space_key').notNull().default('main'),
    locale: text('locale').notNull().default('und'),
    authorId: text('author_id'),
    createdAt: millis('created_at').notNull(),
    updatedAt: millis('updated_at').notNull(),
  },
  (t) => [index('pages_updated_idx').on(t.updatedAt), index('pages_nav_idx').on(t.pinned, t.navOrder, t.path)],
)

export const pageRevisions = pgTable(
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
    createdAt: millis('created_at').notNull(),
  },
  (t) => [index('revisions_page_idx').on(t.pageId), index('revisions_created_idx').on(t.createdAt)],
)

// One submission of a page for review. The highest number of a page is its current review.
export const pageReviews = pgTable(
  'page_reviews',
  {
    id: text('id').primaryKey(),
    pageId: text('page_id').notNull(),
    number: millis('number').notNull(),
    revisionId: text('revision_id').notNull(),
    step: text('step', { enum: REVIEW_STEPS }).notNull(),
    version: millis('version').notNull(),
    requiredApprovals: millis('required_approvals').notNull(),
    separateDuties: boolean('separate_duties').notNull(),
    validDays: millis('valid_days'),
    remindDays: millis('remind_days').notNull(),
    submittedBy: text('submitted_by').notNull(),
    submittedAt: millis('submitted_at').notNull(),
    pageVersion: millis('page_version').notNull(),
    message: text('message').notNull(),
    decidedAt: millis('decided_at'),
    expiresAt: millis('expires_at'),
  },
  (t) => [
    index('page_reviews_page_idx').on(t.pageId, t.number),
    index('page_reviews_step_idx').on(t.step),
    index('page_reviews_revision_idx').on(t.revisionId),
  ],
)

// Who wrote the text under review, and who was asked to review it.
export const pageReviewPeople = pgTable(
  'page_review_people',
  {
    reviewId: text('review_id').notNull(),
    role: text('role', { enum: REVIEW_PERSON_ROLES }).notNull(),
    subjectType: text('subject_type', { enum: REVIEWER_TYPES }).notNull(),
    subjectId: text('subject_id').notNull(),
  },
  (t) => [primaryKey({ columns: [t.reviewId, t.role, t.subjectType, t.subjectId] })],
)

export const pageReviewDecisions = pgTable(
  'page_review_decisions',
  {
    reviewId: text('review_id').notNull(),
    userId: text('user_id').notNull(),
    decision: text('decision', { enum: REVIEW_DECISIONS }).notNull(),
    comment: text('comment').notNull(),
    createdAt: millis('created_at').notNull(),
  },
  (t) => [primaryKey({ columns: [t.reviewId, t.userId, t.decision] })],
)

// Reminders that were sent. The key makes sure that only one server instance sends each.
export const pageReviewReminders = pgTable(
  'page_review_reminders',
  {
    reviewId: text('review_id').notNull(),
    kind: text('kind', { enum: REVIEW_REMINDER_KINDS }).notNull(),
    dueAt: millis('due_at').notNull(),
    claimedAt: millis('claimed_at').notNull(),
    publishedAt: millis('published_at'),
  },
  (t) => [
    primaryKey({ columns: [t.reviewId, t.kind, t.dueAt] }),
    index('page_review_reminders_published_idx').on(t.publishedAt),
  ],
)

// Who changed the text of a page without a revision to show for it: shared editing saves without one, and old ones are purged.
export const pageTextAuthors = pgTable(
  'page_text_authors',
  {
    pageId: text('page_id').notNull(),
    userId: text('user_id').notNull(),
    changedAt: millis('changed_at').notNull(),
  },
  (t) => [primaryKey({ columns: [t.pageId, t.userId] })],
)

// Revisions of saves that left the text alone. The text can still differ from the next revision, because shared editing saves without one.
export const pageMetadataRevisions = pgTable('page_metadata_revisions', {
  revisionId: text('revision_id').primaryKey(),
  pageId: text('page_id').notNull(),
}, (t) => [index('page_metadata_revisions_page_idx').on(t.pageId)])

export const reviewPolicies = pgTable('review_policies', {
  id: text('id').primaryKey(),
  pathPrefix: text('path_prefix').notNull().unique(),
  requiredApprovals: millis('required_approvals').notNull(),
  separateDuties: boolean('separate_duties').notNull(),
  reviewers: text('reviewers').notNull(),
  validDays: millis('valid_days'),
  remindDays: millis('remind_days').notNull(),
  createdAt: millis('created_at').notNull(),
  updatedAt: millis('updated_at').notNull(),
})

// Reviews that came with an import. They are shown for reference and never verify a page.
export const pageExternalReviews = pgTable(
  'page_external_reviews',
  {
    id: text('id').primaryKey(),
    pageId: text('page_id').notNull(),
    origin: text('origin').notNull(),
    textHash: text('text_hash').notNull(),
    data: text('data').notNull(),
    importedBy: text('imported_by'),
    importedAt: millis('imported_at').notNull(),
  },
  (t) => [index('page_external_reviews_page_idx').on(t.pageId)],
)

export const pageComments = pgTable(
  'page_comments',
  {
    id: text('id').primaryKey(),
    pageId: text('page_id').notNull(),
    path: text('path').notNull(),
    body: text('body').notNull(),
    authorId: text('author_id'),
    resolvedAt: millis('resolved_at'),
    createdAt: millis('created_at').notNull(),
    updatedAt: millis('updated_at').notNull(),
  },
  (t) => [index('comments_page_idx').on(t.pageId), index('comments_path_idx').on(t.path)],
)

/** The place on the page that a thread is about. Threads about the whole page have none. */
export const pageCommentAnchors = pgTable(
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
    position: millis('position').notNull(),
    lost: boolean('lost').notNull(),
    /** Goes up with every change, so that two servers do not undo each other's. */
    version: millis('version').notNull(),
    createdAt: millis('created_at').notNull(),
    updatedAt: millis('updated_at').notNull(),
  },
  (t) => [index('page_comment_anchors_page_idx').on(t.pageId)],
)

/** Comments that answer another one. All others begin a thread. */
export const pageCommentReplies = pgTable(
  'page_comment_replies',
  {
    commentId: text('comment_id').primaryKey(),
    threadId: text('thread_id').notNull(),
    pageId: text('page_id').notNull(),
  },
  (t) => [index('page_comment_replies_thread_idx').on(t.threadId), index('page_comment_replies_page_idx').on(t.pageId)],
)

/** Comments that came from another wiki, whose author may have no account here. */
export const pageCommentSources = pgTable(
  'page_comment_sources',
  {
    commentId: text('comment_id').primaryKey(),
    pageId: text('page_id').notNull(),
    authorName: text('author_name'),
    importedBy: text('imported_by'),
    importedAt: millis('imported_at').notNull(),
  },
  (t) => [index('page_comment_sources_page_idx').on(t.pageId)],
)

export const pageWatchers = pgTable(
  'page_watchers',
  {
    userId: text('user_id').notNull(),
    path: text('path').notNull(),
    createdAt: millis('created_at').notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.userId, t.path] }),
    index('page_watchers_path_idx').on(t.path),
  ],
)

export const notifications = pgTable(
  'notifications',
  {
    id: text('id').primaryKey(),
    userId: text('user_id').notNull(),
    kind: text('kind').notNull(),
    path: text('path'),
    message: text('message').notNull(),
    payload: text('payload').notNull().default('{}'),
    readAt: millis('read_at'),
    createdAt: millis('created_at').notNull(),
  },
  (t) => [
    index('notifications_user_idx').on(t.userId, t.createdAt),
    index('notifications_unread_idx').on(t.userId, t.readAt),
  ],
)

export const pageAnalytics = pgTable('page_analytics', {
  path: text('path').primaryKey(),
  views: millis('views').notNull().default(0),
  lastViewedAt: millis('last_viewed_at'),
})

export const pageRedirects = pgTable('page_redirects', {
  fromPath: text('from_path').primaryKey(),
  toPath: text('to_path').notNull(),
  createdAt: millis('created_at').notNull(),
})

export const pageShares = pgTable(
  'page_shares',
  {
    token: text('token').primaryKey(),
    path: text('path').notNull(),
    createdBy: text('created_by').notNull(),
    expiresAt: millis('expires_at'),
    revokedAt: millis('revoked_at'),
    createdAt: millis('created_at').notNull(),
  },
  (t) => [index('page_shares_path_idx').on(t.path), index('page_shares_created_by_idx').on(t.createdBy)],
)

/** Who may open a page, or a page and everything below it. */
export const pageRestrictions = pgTable(
  'page_restrictions',
  {
    id: text('id').primaryKey(),
    path: text('path').notNull(),
    scope: text('scope', { enum: RESTRICTION_SCOPES }).notNull(),
    /** JSON: the people and groups that get in, each with a role. */
    members: text('members').notNull(),
    createdBy: text('created_by'),
    createdAt: millis('created_at').notNull(),
  },
  (t) => [index('page_restrictions_path_idx').on(t.path)],
)

/** What a public link does besides opening its page. */
export const pageShareOptions = pgTable('page_share_options', {
  token: text('token').primaryKey(),
  includeSubpages: boolean('include_subpages').notNull(),
  allowIndexing: boolean('allow_indexing').notNull(),
})

/** Pages that a public link with subpages does not open, because they moved after it was made. */
export const pageShareExclusions = pgTable(
  'page_share_exclusions',
  {
    token: text('token').notNull(),
    pageId: text('page_id').notNull(),
  },
  (t) => [primaryKey({ columns: [t.token, t.pageId] })],
)

export const pageTemplates = pgTable(
  'page_templates',
  {
    id: text('id').primaryKey(),
    name: text('name').notNull(),
    description: text('description').notNull().default(''),
    icon: text('icon').notNull().default(''),
    content: text('content').notNull().default(''),
    metadata: text('metadata').notNull().default('{}'),
    createdBy: text('created_by'),
    createdAt: millis('created_at').notNull(),
    updatedAt: millis('updated_at').notNull(),
  },
  (t) => [index('page_templates_name_idx').on(t.name), index('page_templates_updated_idx').on(t.updatedAt)],
)

export const siteSettings = pgTable('site_settings', {
  key: text('key').primaryKey(),
  value: text('value').notNull(),
  updatedAt: millis('updated_at').notNull(),
})

export const userPreferences = pgTable(
  'user_preferences',
  {
    userId: text('user_id').notNull(),
    key: text('key').notNull(),
    value: text('value').notNull(),
    updatedAt: millis('updated_at').notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.userId, t.key] }),
    index('user_preferences_user_idx').on(t.userId),
  ],
)

export const linkPreviews = pgTable(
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
    fetchedAt: millis('fetched_at').notNull(),
    expiresAt: millis('expires_at').notNull(),
  },
  (t) => [index('link_previews_expires_idx').on(t.expiresAt), index('link_previews_kind_idx').on(t.kind)],
)

export const assets = pgTable('assets', {
  id: text('id').primaryKey(),
  filename: text('filename').notNull(),
  storageName: text('storage_name').notNull().default(''),
  folder: text('folder').notNull().default(''),
  mime: text('mime').notNull(),
  size: millis('size').notNull(),
  authorId: text('author_id'),
  createdAt: millis('created_at').notNull(),
  deletedAt: millis('deleted_at'),
})

export const pageAssetRefs = pgTable(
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
export const assetTexts = pgTable(
  'asset_texts',
  {
    assetId: text('asset_id').primaryKey(),
    state: text('state', { enum: ASSET_TEXT_STATES }).notNull(),
    reason: text('reason', { enum: ASSET_TEXT_REASONS }),
    hash: text('hash'),
    extractor: millis('extractor').notNull(),
    text: text('text').notNull(),
    characters: millis('characters').notNull(),
    truncated: boolean('truncated').notNull(),
    attempts: millis('attempts').notNull(),
    nextAttemptAt: millis('next_attempt_at').notNull(),
    claimId: text('claim_id'),
    updatedAt: millis('updated_at').notNull(),
  },
  (t) => [index('asset_texts_due_idx').on(t.state, t.nextAttemptAt)],
)

export const wikiEvents = pgTable(
  'wiki_events',
  {
    id: bigserial('id', { mode: 'number' }).primaryKey(),
    sourceId: text('source_id').notNull(),
    eventType: text('event_type', { enum: WIKI_EVENT_TYPES }).notNull(),
    action: text('action', { enum: WIKI_EVENT_ACTIONS }).notNull(),
    path: text('path').notNull(),
    fromPath: text('from_path'),
    createdAt: millis('created_at').notNull(),
  },
  (t) => [index('wiki_events_id_idx').on(t.id)],
)

// Shared editing sessions (one per page) and the changes made in them, so that
// several server processes can serve the same session. Pruned when unused.
export const collabSessions = pgTable('collab_sessions', {
  path: text('path').primaryKey(),
  id: text('id').notNull(),
  activeAt: millis('active_at').notNull(),
})

export const collabChanges = pgTable(
  'collab_changes',
  {
    id: bigserial('id', { mode: 'number' }).primaryKey(),
    sessionId: text('session_id').notNull(),
    sourceId: text('source_id').notNull(),
    kind: text('kind', { enum: COLLAB_CHANGE_KINDS }).notNull(),
    data: text('data').notNull(),
    createdAt: millis('created_at').notNull(),
  },
  (t) => [index('collab_changes_session_idx').on(t.sessionId, t.id)],
)

// Bases: tables whose rows are pages. One record per cell, so that a column can
// be read on its own and an edit does not rewrite the row.
export const bases = pgTable(
  'bases',
  {
    id: text('id').primaryKey(),
    pageId: text('page_id').notNull(),
    name: text('name').notNull(),
    description: text('description').notNull(),
    kind: text('kind', { enum: BASE_KINDS }).notNull(),
    lifecycle: text('lifecycle', { enum: BASE_LIFECYCLES }).notNull(),
    schemaVersion: millis('schema_version').notNull(),
    createdBy: text('created_by'),
    createdAt: millis('created_at').notNull(),
    updatedAt: millis('updated_at').notNull(),
  },
  (t) => [index('bases_page_idx').on(t.pageId)],
)

export const baseProperties = pgTable(
  'base_properties',
  {
    id: text('id').primaryKey(),
    baseId: text('base_id').notNull(),
    name: text('name').notNull(),
    type: text('type').notNull(),
    config: text('config').notNull(),
    position: text('position').notNull(),
    createdAt: millis('created_at').notNull(),
    updatedAt: millis('updated_at').notNull(),
  },
  (t) => [index('base_properties_base_idx').on(t.baseId)],
)

export const baseViews = pgTable(
  'base_views',
  {
    id: text('id').primaryKey(),
    baseId: text('base_id').notNull(),
    pageId: text('page_id'),
    name: text('name').notNull(),
    type: text('type').notNull(),
    config: text('config').notNull(),
    position: text('position').notNull(),
    version: millis('version').notNull(),
    createdBy: text('created_by'),
    createdAt: millis('created_at').notNull(),
    updatedAt: millis('updated_at').notNull(),
  },
  (t) => [index('base_views_base_idx').on(t.baseId)],
)

export const baseRows = pgTable(
  'base_rows',
  {
    pageId: text('page_id').primaryKey(),
    baseId: text('base_id').notNull(),
    position: text('position').notNull(),
    version: millis('version').notNull(),
    updatedBy: text('updated_by'),
    updatedAt: millis('updated_at').notNull(),
  },
  (t) => [index('base_rows_order_idx').on(t.baseId, t.position, t.pageId)],
)

export const baseCells = pgTable(
  'base_cells',
  {
    rowId: text('row_id').notNull(),
    propertyId: text('property_id').notNull(),
    value: text('value').notNull(),
  },
  (t) => [primaryKey({ columns: [t.rowId, t.propertyId] }), index('base_cells_property_idx').on(t.propertyId)],
)

export const baseLinks = pgTable(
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

export const baseSettings = pgTable(
  'base_settings',
  {
    baseId: text('base_id').primaryKey(),
    locked: boolean('locked').notNull(),
    defaultTemplate: text('default_template'),
  },
)

export const baseRowLayouts = pgTable(
  'base_row_layouts',
  {
    baseId: text('base_id').primaryKey(),
    layout: text('layout').notNull(),
  },
)

export const baseTemplates = pgTable(
  'base_templates',
  {
    id: text('id').primaryKey(),
    baseId: text('base_id').notNull(),
    name: text('name').notNull(),
    title: text('title').notNull(),
    content: text('content').notNull(),
    cells: text('cells').notNull(),
    position: text('position').notNull(),
    createdAt: millis('created_at').notNull(),
    updatedAt: millis('updated_at').notNull(),
  },
  (t) => [index('base_templates_base_idx').on(t.baseId)],
)

export const baseForms = pgTable(
  'base_forms',
  {
    viewId: text('view_id').primaryKey(),
    baseId: text('base_id').notNull(),
    token: text('token').notNull().unique(),
    audience: text('audience').notNull(),
    ownerId: text('owner_id').notNull(),
    approved: text('approved').notNull(),
    submissions: millis('submissions').notNull(),
    maxSubmissions: millis('max_submissions').notNull(),
    createdAt: millis('created_at').notNull(),
    updatedAt: millis('updated_at').notNull(),
  },
  (t) => [index('base_forms_base_idx').on(t.baseId)],
)

export const baseAutomations = pgTable(
  'base_automations',
  {
    id: text('id').primaryKey(),
    baseId: text('base_id').notNull(),
    name: text('name').notNull(),
    enabled: boolean('enabled').notNull(),
    config: text('config').notNull(),
    ownerId: text('owner_id').notNull(),
    createdAt: millis('created_at').notNull(),
    updatedAt: millis('updated_at').notNull(),
  },
  (t) => [index('base_automations_base_idx').on(t.baseId)],
)

export const baseAutomationRuns = pgTable(
  'base_automation_runs',
  {
    id: text('id').primaryKey(),
    automationId: text('automation_id').notNull(),
    baseId: text('base_id').notNull(),
    rowId: text('row_id').notNull(),
    actorId: text('actor_id'),
    originId: text('origin_id').notNull(),
    chain: text('chain').notNull(),
    status: text('status').notNull(),
    attempts: millis('attempts').notNull(),
    done: millis('done').notNull(),
    nextAttemptAt: millis('next_attempt_at'),
    errorKind: text('error_kind'),
    error: text('error'),
    createdAt: millis('created_at').notNull(),
    updatedAt: millis('updated_at').notNull(),
  },
  (t) => [
    index('base_automation_runs_base_idx').on(t.baseId, t.createdAt),
    index('base_automation_runs_due_idx').on(t.nextAttemptAt),
    index('base_automation_runs_origin_idx').on(t.originId),
  ],
)

export const searchOutbox = pgTable(
  'search_outbox',
  {
    id: bigserial('id', { mode: 'number' }).primaryKey(),
    pageId: text('page_id').notNull(),
    operation: text('operation', { enum: SEARCH_OUTBOX_OPERATIONS }).notNull(),
    enqueuedAt: millis('enqueued_at').notNull(),
    attempts: millis('attempts').notNull().default(0),
    nextAttemptAt: millis('next_attempt_at').notNull(),
    lastError: text('last_error'),
  },
  (t) => [index('search_outbox_due_idx').on(t.nextAttemptAt)],
)

export const rateLimitHits = pgTable(
  'rate_limit_hits',
  {
    bucketKey: text('bucket_key').notNull(),
    hitAt: millis('hit_at').notNull(),
  },
  (t) => [
    index('rate_limit_hits_bucket_idx').on(t.bucketKey, t.hitAt),
    index('rate_limit_hits_time_idx').on(t.hitAt),
  ],
)

export const realtimeTickets = pgTable(
  'realtime_tickets',
  {
    ticket: text('ticket').primaryKey(),
    userId: text('user_id').notNull(),
    expiresAt: millis('expires_at').notNull(),
    createdAt: millis('created_at').notNull(),
  },
  (t) => [index('realtime_tickets_expires_idx').on(t.expiresAt)],
)

export const webhookSubscriptions = pgTable(
  'webhook_subscriptions',
  {
    id: text('id').primaryKey(),
    name: text('name').notNull(),
    targetUrl: text('target_url').notNull(),
    secret: text('secret').notNull(),
    eventTypes: text('event_types').notNull(),
    enabled: boolean('enabled').notNull().default(true),
    createdAt: millis('created_at').notNull(),
    updatedAt: millis('updated_at').notNull(),
  },
  (t) => [index('webhook_subscriptions_enabled_idx').on(t.enabled)],
)

export const webhookDeliveries = pgTable(
  'webhook_deliveries',
  {
    id: text('id').primaryKey(),
    subscriptionId: text('subscription_id').notNull(),
    eventId: text('event_id').notNull(),
    eventType: text('event_type').notNull(),
    payload: text('payload').notNull(),
    status: text('status', { enum: WEBHOOK_DELIVERY_STATUSES }).notNull().default('pending'),
    attempts: millis('attempts').notNull().default(0),
    nextAttemptAt: millis('next_attempt_at'),
    responseStatus: millis('response_status'),
    responseBody: text('response_body'),
    error: text('error'),
    createdAt: millis('created_at').notNull(),
    updatedAt: millis('updated_at').notNull(),
    deliveredAt: millis('delivered_at'),
  },
  (t) => [
    index('webhook_deliveries_subscription_idx').on(t.subscriptionId),
    index('webhook_deliveries_status_idx').on(t.status),
    index('webhook_deliveries_next_attempt_idx').on(t.nextAttemptAt),
  ],
)

export const automationRules = pgTable(
  'automation_rules',
  {
    id: text('id').primaryKey(),
    name: text('name').notNull(),
    type: text('type', { enum: AUTOMATION_RULE_TYPES }).notNull(),
    enabled: boolean('enabled').notNull().default(true),
    priority: millis('priority').notNull().default(0),
    stopOnMatch: boolean('stop_on_match').notNull().default(false),
    config: text('config').notNull(),
    createdAt: millis('created_at').notNull(),
    updatedAt: millis('updated_at').notNull(),
  },
  (t) => [
    index('automation_rules_enabled_idx').on(t.enabled),
    index('automation_rules_type_idx').on(t.type),
    index('automation_rules_order_idx').on(t.enabled, t.priority, t.createdAt),
  ],
)

export const auditLog = pgTable(
  'audit_log',
  {
    id: bigserial('id', { mode: 'number' }).primaryKey(),
    action: text('action').notNull(),
    userId: text('user_id'),
    path: text('path'),
    data: text('data').notNull().default('{}'),
    createdAt: millis('created_at').notNull(),
  },
  (t) => [
    index('audit_log_created_idx').on(t.createdAt),
    index('audit_log_action_idx').on(t.action),
    index('audit_log_user_idx').on(t.userId),
  ],
)

export const spaces = pgTable('spaces', {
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
  position: millis('position').notNull().default(0),
  /** Counts changes, so that two at once cannot overwrite each other. */
  version: millis('version').notNull().default(1),
  createdBy: text('created_by'),
  createdAt: millis('created_at').notNull(),
  updatedAt: millis('updated_at').notNull(),
})

export const spaceMembers = pgTable(
  'space_members',
  {
    spaceKey: text('space_key').notNull(),
    subjectType: text('subject_type', { enum: SPACE_SUBJECT_TYPES }).notNull(),
    /** Empty for everyone. */
    subjectId: text('subject_id').notNull(),
    role: text('role', { enum: SPACE_ROLES }).notNull(),
    addedBy: text('added_by'),
    createdAt: millis('created_at').notNull(),
  },
  (t) => [primaryKey({ columns: [t.spaceKey, t.subjectType, t.subjectId] })],
)

/** Imports from other systems, and how far they are. */
export const migrationJobs = pgTable(
  'migration_jobs',
  {
    id: text('id').primaryKey(),
    adapter: text('adapter').notNull(),
    adapterVersion: millis('adapter_version').notNull(),
    name: text('name').notNull(),
    options: text('options').notNull(),
    phase: text('phase', { enum: MIGRATION_PHASES }).notNull(),
    status: text('status', { enum: MIGRATION_STATUSES }).notNull(),
    outcome: text('outcome', { enum: MIGRATION_OUTCOMES }),
    sourceKey: text('source_key').notNull(),
    sourceSize: millis('source_size').notNull(),
    sourceParts: text('source_parts').notNull(),
    sourceHash: text('source_hash'),
    source: text('source'),
    fingerprint: text('fingerprint'),
    inventory: text('inventory'),
    checkpoint: text('checkpoint'),
    credentials: text('credentials'),
    reason: text('reason'),
    message: text('message'),
    cancelRequested: boolean('cancel_requested').notNull(),
    attempts: millis('attempts').notNull(),
    nextAttemptAt: millis('next_attempt_at').notNull(),
    claimId: text('claim_id'),
    actorId: text('actor_id'),
    createdBy: text('created_by'),
    createdAt: millis('created_at').notNull(),
    updatedAt: millis('updated_at').notNull(),
    finishedAt: millis('finished_at'),
    cleanedAt: millis('cleaned_at'),
  },
  (t) => [
    index('migration_jobs_due_idx').on(t.status, t.nextAttemptAt),
    index('migration_jobs_fingerprint_idx').on(t.fingerprint),
    index('migration_jobs_created_idx').on(t.createdAt),
  ],
)

/** What a job brings, kept apart from the wiki until it is applied. Only administrators can read it. */
export const migrationItems = pgTable(
  'migration_items',
  {
    id: text('id').primaryKey(),
    jobId: text('job_id').notNull(),
    position: millis('position').notNull(),
    kind: text('kind', { enum: MIGRATION_ITEM_KINDS }).notNull(),
    externalId: text('external_id').notNull(),
    title: text('title').notNull(),
    url: text('url'),
    targetId: text('target_id').notNull(),
    targetPath: text('target_path'),
    data: text('data').notNull(),
    sourceHash: text('source_hash').notNull(),
    size: millis('size').notNull(),
    issues: text('issues').notNull(),
    issueCount: millis('issue_count').notNull(),
    fidelity: text('fidelity', { enum: MIGRATION_FIDELITIES }).notNull(),
    included: boolean('included').notNull(),
    action: text('action', { enum: MIGRATION_ITEM_ACTIONS }).notNull(),
    state: text('state', { enum: MIGRATION_ITEM_STATES }).notNull(),
    reason: text('reason'),
    message: text('message'),
    retryable: boolean('retryable').notNull(),
    previous: text('previous'),
    updatedAt: millis('updated_at').notNull(),
  },
  (t) => [
    index('migration_items_order_idx').on(t.jobId, t.position),
    index('migration_items_state_idx').on(t.jobId, t.state, t.position),
    index('migration_items_path_idx').on(t.jobId, t.targetPath),
  ],
)

export const migrationLog = pgTable(
  'migration_log',
  {
    id: bigserial('id', { mode: 'number' }).primaryKey(),
    jobId: text('job_id').notNull(),
    level: text('level', { enum: MIGRATION_LOG_LEVELS }).notNull(),
    code: text('code').notNull(),
    message: text('message').notNull(),
    createdAt: millis('created_at').notNull(),
  },
  (t) => [
    index('migration_log_job_idx').on(t.jobId, t.id),
  ],
)

/** Where a page or a file was imported from: one row per thing in a source. */
export const contentOrigins = pgTable(
  'content_origins',
  {
    id: text('id').primaryKey(),
    source: text('source').notNull(),
    externalId: text('external_id').notNull(),
    kind: text('kind', { enum: CONTENT_ORIGIN_KINDS }).notNull(),
    targetId: text('target_id').notNull(),
    targetVersion: millis('target_version').notNull(),
    sourceHash: text('source_hash').notNull(),
    appliedHash: text('applied_hash').notNull(),
    url: text('url'),
    metadata: text('metadata').notNull(),
    jobId: text('job_id'),
    importedAt: millis('imported_at').notNull(),
  },
  (t) => [
    index('content_origins_target_idx').on(t.targetId),
  ],
)

/** People of another system whose work was imported. `userId` is set only by an administrator. */
export const externalIdentities = pgTable(
  'external_identities',
  {
    id: text('id').primaryKey(),
    /** Where the id means this person, such as the address of a site. */
    site: text('site').notNull(),
    externalId: text('external_id').notNull(),
    name: text('name').notNull(),
    deactivated: boolean('deactivated').notNull(),
    userId: text('user_id'),
    mappedBy: text('mapped_by'),
    mappedAt: millis('mapped_at'),
    createdAt: millis('created_at').notNull(),
  },
)

/** Groups of another system that restrictions name. `groupKey` is set only by an administrator. */
export const externalGroups = pgTable(
  'external_groups',
  {
    id: text('id').primaryKey(),
    site: text('site').notNull(),
    externalId: text('external_id').notNull(),
    name: text('name').notNull(),
    groupKey: text('group_key'),
    mappedBy: text('mapped_by'),
    mappedAt: millis('mapped_at'),
    createdAt: millis('created_at').notNull(),
  },
)

/** Who wrote what of an imported page, as the source says it. */
export const contentAttributions = pgTable(
  'content_attributions',
  {
    id: text('id').primaryKey(),
    kind: text('kind', { enum: ATTRIBUTION_KINDS }).notNull(),
    /** The page, the version or the comment. */
    refId: text('ref_id').notNull(),
    pageId: text('page_id').notNull(),
    identityId: text('identity_id'),
    authorName: text('author_name'),
    sourceCreatedAt: millis('source_created_at'),
    /** A comment as it was imported, to tell whether a person has changed it since. */
    stateHash: text('state_hash'),
    jobId: text('job_id'),
    createdAt: millis('created_at').notNull(),
  },
  (t) => [
    index('content_attributions_page_idx').on(t.pageId),
    index('content_attributions_identity_idx').on(t.identityId),
    index('content_attributions_job_idx').on(t.jobId),
  ],
)

/** Short-lived values of a sign-in that is under way, by the hash of their name. */
export const identityExchanges = pgTable(
  'identity_exchanges',
  {
    key: text('key').primaryKey(),
    value: text('value').notNull(),
    expiresAt: millis('expires_at').notNull(),
    createdAt: millis('created_at').notNull(),
  },
  (t) => [index('identity_exchanges_expires_idx').on(t.expiresAt)],
)

/** Accounts that a directory or SCIM made or switched off. */
export const provisionedUsers = pgTable('provisioned_users', {
  userId: text('user_id').primaryKey(),
  createdBy: text('created_by'),
  deactivatedBy: text('deactivated_by'),
  updatedAt: millis('updated_at').notNull(),
})

/** Group memberships that a directory or SCIM asks for. `managed` ones end when it stops asking. */
export const membershipClaims = pgTable(
  'membership_claims',
  {
    source: text('source').notNull(),
    userId: text('user_id').notNull(),
    groupKey: text('group_key').notNull(),
    managed: millis('managed').notNull(),
    createdAt: millis('created_at').notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.source, t.userId, t.groupKey] }),
    index('membership_claims_user_idx').on(t.userId, t.groupKey),
  ],
)

export const scimUsers = pgTable('scim_users', {
  userId: text('user_id').primaryKey(),
  userNameKey: text('user_name_key').notNull().unique(),
  userName: text('user_name').notNull(),
  externalId: text('external_id').unique(),
  data: text('data').notNull(),
  createdAt: millis('created_at').notNull(),
  updatedAt: millis('updated_at').notNull(),
})

export const scimGroups = pgTable('scim_groups', {
  id: text('id').primaryKey(),
  groupKey: text('group_key').notNull().unique(),
  displayName: text('display_name').notNull(),
  displayKey: text('display_key').notNull().unique(),
  externalId: text('external_id').unique(),
  createdAt: millis('created_at').notNull(),
  updatedAt: millis('updated_at').notNull(),
  deletedAt: millis('deleted_at'),
})

/** Sign-ins that matched an account which may not be linked without an administrator. */
export const identityLinkRequests = pgTable('identity_link_requests', {
  id: text('id').primaryKey(),
  requestKey: text('request_key').notNull().unique(),
  provider: text('provider').notNull(),
  providerSubject: text('provider_subject').notNull(),
  email: text('email').notNull(),
  name: text('name').notNull(),
  userId: text('user_id').notNull(),
  reason: text('reason').notNull(),
  createdAt: millis('created_at').notNull(),
  updatedAt: millis('updated_at').notNull(),
})

/** Vectors of the parts of a page, for search by meaning. No text of the page. */
export const aiIndex = pgTable('ai_index', {
  pageId: text('page_id').primaryKey(),
  version: bigint('version', { mode: 'number' }).notNull(),
  model: text('model').notNull(),
  attempts: bigint('attempts', { mode: 'number' }).notNull(),
  nextAttemptAt: bigint('next_attempt_at', { mode: 'number' }).notNull(),
  chunks: text('chunks').notNull(),
})

export const aiUsage = pgTable(
  'ai_usage',
  {
    id: text('id').primaryKey(),
    userId: text('user_id'),
    kind: text('kind', { enum: AI_USAGE_KINDS }).notNull(),
    provider: text('provider').notNull(),
    model: text('model').notNull(),
    createdAt: bigint('created_at', { mode: 'number' }).notNull(),
    durationMs: bigint('duration_ms', { mode: 'number' }),
    inputTokens: bigint('input_tokens', { mode: 'number' }),
    outputTokens: bigint('output_tokens', { mode: 'number' }),
    status: text('status', { enum: AI_USAGE_STATUSES }).notNull(),
  },
  (t) => [index('ai_usage_created_idx').on(t.createdAt), index('ai_usage_user_idx').on(t.userId, t.createdAt)],
)

export const aiConversations = pgTable(
  'ai_conversations',
  {
    id: text('id').primaryKey(),
    userId: text('user_id').notNull(),
    title: text('title').notNull(),
    createdAt: bigint('created_at', { mode: 'number' }).notNull(),
    updatedAt: bigint('updated_at', { mode: 'number' }).notNull(),
  },
  (t) => [index('ai_conversations_user_idx').on(t.userId, t.updatedAt)],
)

export const aiMessages = pgTable(
  'ai_messages',
  {
    id: text('id').primaryKey(),
    conversationId: text('conversation_id').notNull(),
    position: bigint('position', { mode: 'number' }).notNull(),
    role: text('role', { enum: AI_MESSAGE_ROLES }).notNull(),
    content: text('content').notNull(),
    sources: text('sources').notNull(),
    createdAt: bigint('created_at', { mode: 'number' }).notNull(),
  },
  (t) => [index('ai_messages_conversation_idx').on(t.conversationId, t.position)],
)
