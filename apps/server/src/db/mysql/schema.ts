/**
 * MySQL schema — the mysql-core mirror of the PostgreSQL schema
 * (`../postgres/schema.ts`), which itself mirrors the canonical SQLite schema
 * (`../schema.ts`). Used by the MySQL repository implementations (#365).
 *
 * It is a table-for-table, column-for-column copy of the Postgres schema with
 * the pg-core -> mysql-core substitutions below applied per column so the data
 * semantics stay identical and the driver-neutral contract tests behave the same:
 *   - epoch-millis / counter `bigint` (`millis`) stays `bigint` (`mode: 'number'`),
 *     read/written as JS numbers (safe below 2^53).
 *   - `boolean` stays a native `boolean`.
 *   - `bigserial(...).primaryKey()` autoincrement PKs -> `bigint(...).autoincrement().primaryKey()`.
 *   - `text({ enum })` -> `varchar({ length: 32, enum })`: MySQL needs a bounded
 *     type, the enum stays a TS-level / app-enforced constraint like SQLite & PG.
 *   - plain `text` that is a PRIMARY KEY / `.unique()` / part of any index ->
 *     `varchar({ length: 255 })`: MySQL cannot index or key a TEXT column without
 *     a prefix length.
 *   - plain `text` carrying a literal string default -> `varchar({ length: 512 })`
 *     keeping the default: MySQL TEXT columns cannot hold a literal DEFAULT.
 *   - the large / unbounded body columns (page, revision & template content,
 *     rendered HTML, comment body, audit data) stay `text` and therefore lose
 *     their Postgres default, since MySQL TEXT cannot default.
 *
 * The DDL is generated from these declarations by `./migrate.ts`; a parity test
 * fails loudly on drift. Full-text search (SQLite FTS5 -> MySQL `FULLTEXT`) is
 * intentionally NOT here yet — it lands in a later search slice.
 */
import { customType, mysqlTable, varchar, text, longtext, bigint, boolean, index, primaryKey } from 'drizzle-orm/mysql-core'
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

/** A key that is compared by its characters. The usual collation takes か and が for the same one. */
const exactKey = customType<{ data: string }>({
  dataType: () => 'varchar(255) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin',
})

export const schemaMigrations = mysqlTable('schema_migrations', {
  version: millis('version').primaryKey(),
  appliedAt: millis('applied_at').notNull(),
})

export const users = mysqlTable('users', {
  id: varchar('id', { length: 255 }).primaryKey(),
  email: varchar('email', { length: 255 }).notNull().unique(),
  name: text('name').notNull(),
  passwordHash: text('password_hash').notNull(),
  role: varchar('role', { length: 32, enum: ROLES })
    .notNull()
    .default('viewer'),
  totpSecret: text('totp_secret'),
  totpEnabled: millis('totp_enabled').notNull().default(0),
  disabledAt: millis('disabled_at'),
  tokenInvalidBefore: millis('token_invalid_before').notNull().default(0),
  emailVerifiedAt: millis('email_verified_at'),
  profileBio: text('profile_bio').notNull(),
  profileCoverUrl: varchar('profile_cover_url', { length: 512 }).notNull().default(''),
  profileLinks: text('profile_links').notNull(),
  profileFavoritePages: text('profile_favorite_pages').notNull(),
  createdAt: millis('created_at').notNull(),
})

export const authAccounts = mysqlTable(
  'auth_accounts',
  {
    id: varchar('id', { length: 255 }).primaryKey(),
    userId: varchar('user_id', { length: 255 }).notNull(),
    provider: varchar('provider', { length: 255 }).notNull(),
    providerSubject: varchar('provider_subject', { length: 255 }).notNull(),
    email: text('email').notNull(),
    createdAt: millis('created_at').notNull(),
    updatedAt: millis('updated_at').notNull(),
  },
  (t) => [index('auth_accounts_user_idx').on(t.userId), index('auth_accounts_provider_idx').on(t.provider, t.providerSubject)],
)

export const oauthStates = mysqlTable('oauth_states', {
  state: varchar('state', { length: 255 }).primaryKey(),
  provider: text('provider').notNull(),
  nonce: text('nonce').notNull(),
  codeVerifier: text('code_verifier').notNull(),
  redirectAfter: text('redirect_after'),
  expiresAt: millis('expires_at').notNull(),
  createdAt: millis('created_at').notNull(),
})

export const passwordResets = mysqlTable(
  'password_resets',
  {
    token: varchar('token', { length: 255 }).primaryKey(),
    userId: varchar('user_id', { length: 255 }).notNull(),
    expiresAt: millis('expires_at').notNull(),
    createdAt: millis('created_at').notNull(),
  },
  (t) => [index('password_resets_user_idx').on(t.userId), index('password_resets_expires_idx').on(t.expiresAt)],
)

export const emailVerifications = mysqlTable(
  'email_verifications',
  {
    token: varchar('token', { length: 255 }).primaryKey(),
    userId: varchar('user_id', { length: 255 }).notNull(),
    email: text('email').notNull(),
    expiresAt: millis('expires_at').notNull(),
    createdAt: millis('created_at').notNull(),
  },
  (t) => [index('email_verifications_user_idx').on(t.userId), index('email_verifications_expires_idx').on(t.expiresAt)],
)

export const passkeys = mysqlTable(
  'passkeys',
  {
    id: varchar('id', { length: 255 }).primaryKey(),
    userId: varchar('user_id', { length: 255 }).notNull(),
    name: text('name').notNull(),
    publicKey: text('public_key').notNull(),
    counter: millis('counter').notNull().default(0),
    transports: varchar('transports', { length: 512 }).notNull().default('[]'),
    deviceType: varchar('device_type', { length: 512 }).notNull().default('unknown'),
    backedUp: boolean('backed_up').notNull().default(false),
    createdAt: millis('created_at').notNull(),
    lastUsedAt: millis('last_used_at'),
  },
  (t) => [index('passkeys_user_idx').on(t.userId)],
)

export const totpRecoveryCodes = mysqlTable(
  'totp_recovery_codes',
  {
    id: varchar('id', { length: 255 }).primaryKey(),
    userId: varchar('user_id', { length: 255 }).notNull(),
    codeHash: text('code_hash').notNull(),
    createdAt: millis('created_at').notNull(),
    usedAt: millis('used_at'),
  },
  (t) => [
    index('totp_recovery_codes_user_idx').on(t.userId),
    index('totp_recovery_codes_used_idx').on(t.usedAt),
  ],
)

export const webauthnChallenges = mysqlTable(
  'webauthn_challenges',
  {
    challenge: varchar('challenge', { length: 255 }).primaryKey(),
    userId: varchar('user_id', { length: 255 }),
    purpose: varchar('purpose', { length: 32, enum: WEBAUTHN_CHALLENGE_PURPOSES }).notNull(),
    expiresAt: millis('expires_at').notNull(),
    createdAt: millis('created_at').notNull(),
  },
  (t) => [
    index('webauthn_challenges_user_idx').on(t.userId),
    index('webauthn_challenges_expires_idx').on(t.expiresAt),
  ],
)

export const apiKeys = mysqlTable(
  'api_keys',
  {
    id: varchar('id', { length: 255 }).primaryKey(),
    name: text('name').notNull(),
    keyHash: varchar('key_hash', { length: 255 }).notNull().unique(),
    role: varchar('role', { length: 32, enum: ROLES })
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
export const personalApiKeys = mysqlTable(
  'personal_api_keys',
  {
    id: varchar('id', { length: 255 }).primaryKey(),
    userId: varchar('user_id', { length: 255 }).notNull(),
    name: text('name').notNull(),
    keyHash: varchar('key_hash', { length: 255 }).notNull().unique(),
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
export const idempotencyKeys = mysqlTable(
  'idempotency_keys',
  {
    id: varchar('id', { length: 255 }).primaryKey(),
    requestHash: varchar('request_hash', { length: 255 }).notNull(),
    result: longtext('result'),
    createdAt: millis('created_at').notNull(),
  },
  (t) => [index('idempotency_keys_created_idx').on(t.createdAt)],
)

export const groups = mysqlTable('groups', {
  id: varchar('id', { length: 255 }).primaryKey(),
  key: varchar('key', { length: 255 }).notNull().unique(),
  name: text('name').notNull(),
  description: varchar('description', { length: 512 }).notNull().default(''),
  createdAt: millis('created_at').notNull(),
})

export const groupMemberships = mysqlTable(
  'group_memberships',
  {
    id: varchar('id', { length: 255 }).primaryKey(),
    userId: varchar('user_id', { length: 255 }).notNull(),
    groupId: varchar('group_id', { length: 255 }).notNull(),
    createdAt: millis('created_at').notNull(),
  },
  (t) => [index('group_memberships_user_idx').on(t.userId), index('group_memberships_group_idx').on(t.groupId)],
)

export const permissionGrants = mysqlTable(
  'permission_grants',
  {
    id: varchar('id', { length: 255 }).primaryKey(),
    subjectType: varchar('subject_type', { length: 32, enum: SUBJECT_TYPES }).notNull(),
    subjectId: varchar('subject_id', { length: 255 }),
    action: text('action').notNull(),
    effect: varchar('effect', { length: 32, enum: PERMISSION_EFFECTS }).notNull(),
    createdAt: millis('created_at').notNull(),
  },
  (t) => [index('permission_grants_subject_idx').on(t.subjectType, t.subjectId)],
)

export const pageRules = mysqlTable(
  'page_rules',
  {
    id: varchar('id', { length: 255 }).primaryKey(),
    subjectType: varchar('subject_type', { length: 32, enum: SUBJECT_TYPES }).notNull(),
    subjectId: varchar('subject_id', { length: 255 }),
    action: text('action').notNull(),
    effect: varchar('effect', { length: 32, enum: PERMISSION_EFFECTS }).notNull(),
    matcher: varchar('matcher', { length: 32, enum: PAGE_RULE_MATCHERS }).notNull(),
    pattern: varchar('pattern', { length: 255 }).notNull(),
    createdAt: millis('created_at').notNull(),
  },
  (t) => [index('page_rules_subject_idx').on(t.subjectType, t.subjectId), index('page_rules_pattern_idx').on(t.pattern)],
)

export const pages = mysqlTable(
  'pages',
  {
    id: varchar('id', { length: 255 }).primaryKey(),
    path: varchar('path', { length: 255 }).notNull().unique(),
    title: text('title').notNull(),
    description: varchar('description', { length: 512 }).notNull().default(''),
    icon: varchar('icon', { length: 512 }).notNull().default(''),
    coverUrl: varchar('cover_url', { length: 512 }).notNull().default(''),
    coverPosition: varchar('cover_position', { length: 512 }).notNull().default('center'),
    content: longtext('content').notNull(),
    renderedHtml: longtext('rendered_html').notNull(),
    toc: longtext('toc').notNull(),
    contentType: varchar('content_type', { length: 512 }).notNull().default('markdown'),
    lifecycle: varchar('lifecycle', { length: 32, enum: PAGE_LIFECYCLES })
      .notNull()
      .default('active'),
    status: varchar('status', { length: 32, enum: PAGE_STATUSES })
      .notNull()
      .default('draft'),
    labels: text('labels').notNull(),
    ownerId: text('owner_id'),
    reviewAt: millis('review_at'),
    publishAt: millis('publish_at'),
    navOrder: millis('nav_order'),
    pinned: boolean('pinned').notNull().default(false),
    spaceKey: varchar('space_key', { length: 512 }).notNull().default('main'),
    locale: varchar('locale', { length: 512 }).notNull().default('und'),
    authorId: text('author_id'),
    createdAt: millis('created_at').notNull(),
    updatedAt: millis('updated_at').notNull(),
  },
  (t) => [index('pages_updated_idx').on(t.updatedAt), index('pages_nav_idx').on(t.pinned, t.navOrder, t.path)],
)

export const pageRevisions = mysqlTable(
  'page_revisions',
  {
    id: varchar('id', { length: 255 }).primaryKey(),
    pageId: varchar('page_id', { length: 255 }).notNull(),
    path: text('path').notNull(),
    title: text('title').notNull(),
    description: varchar('description', { length: 512 }).notNull().default(''),
    content: longtext('content').notNull(),
    authorId: text('author_id'),
    action: varchar('action', { length: 32, enum: PAGE_REVISION_ACTIONS }).notNull(),
    createdAt: millis('created_at').notNull(),
  },
  (t) => [index('revisions_page_idx').on(t.pageId), index('revisions_created_idx').on(t.createdAt)],
)

// One submission of a page for review. The highest number of a page is its current review.
export const pageReviews = mysqlTable(
  'page_reviews',
  {
    id: varchar('id', { length: 255 }).primaryKey(),
    pageId: varchar('page_id', { length: 255 }).notNull(),
    number: millis('number').notNull(),
    revisionId: varchar('revision_id', { length: 255 }).notNull(),
    step: varchar('step', { length: 32, enum: REVIEW_STEPS }).notNull(),
    version: millis('version').notNull(),
    requiredApprovals: millis('required_approvals').notNull(),
    separateDuties: boolean('separate_duties').notNull(),
    validDays: millis('valid_days'),
    remindDays: millis('remind_days').notNull(),
    submittedBy: varchar('submitted_by', { length: 255 }).notNull(),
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
export const pageReviewPeople = mysqlTable(
  'page_review_people',
  {
    reviewId: varchar('review_id', { length: 255 }).notNull(),
    role: varchar('role', { length: 32, enum: REVIEW_PERSON_ROLES }).notNull(),
    subjectType: varchar('subject_type', { length: 32, enum: REVIEWER_TYPES }).notNull(),
    subjectId: varchar('subject_id', { length: 255 }).notNull(),
  },
  (t) => [primaryKey({ columns: [t.reviewId, t.role, t.subjectType, t.subjectId] })],
)

export const pageReviewDecisions = mysqlTable(
  'page_review_decisions',
  {
    reviewId: varchar('review_id', { length: 255 }).notNull(),
    userId: varchar('user_id', { length: 255 }).notNull(),
    decision: varchar('decision', { length: 32, enum: REVIEW_DECISIONS }).notNull(),
    comment: text('comment').notNull(),
    createdAt: millis('created_at').notNull(),
  },
  (t) => [primaryKey({ columns: [t.reviewId, t.userId, t.decision] })],
)

// Reminders that were sent. The key makes sure that only one server instance sends each.
export const pageReviewReminders = mysqlTable(
  'page_review_reminders',
  {
    reviewId: varchar('review_id', { length: 255 }).notNull(),
    kind: varchar('kind', { length: 32, enum: REVIEW_REMINDER_KINDS }).notNull(),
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
export const pageTextAuthors = mysqlTable(
  'page_text_authors',
  {
    pageId: varchar('page_id', { length: 255 }).notNull(),
    userId: varchar('user_id', { length: 255 }).notNull(),
    changedAt: millis('changed_at').notNull(),
  },
  (t) => [primaryKey({ columns: [t.pageId, t.userId] })],
)

// Revisions of saves that left the text alone. The text can still differ from the next revision, because shared editing saves without one.
export const pageMetadataRevisions = mysqlTable('page_metadata_revisions', {
  revisionId: varchar('revision_id', { length: 255 }).primaryKey(),
  pageId: varchar('page_id', { length: 255 }).notNull(),
}, (t) => [index('page_metadata_revisions_page_idx').on(t.pageId)])

export const reviewPolicies = mysqlTable('review_policies', {
  id: varchar('id', { length: 255 }).primaryKey(),
  pathPrefix: varchar('path_prefix', { length: 255 }).notNull().unique(),
  requiredApprovals: millis('required_approvals').notNull(),
  separateDuties: boolean('separate_duties').notNull(),
  reviewers: text('reviewers').notNull(),
  validDays: millis('valid_days'),
  remindDays: millis('remind_days').notNull(),
  createdAt: millis('created_at').notNull(),
  updatedAt: millis('updated_at').notNull(),
})

// Reviews that came with an import. They are shown for reference and never verify a page.
export const pageExternalReviews = mysqlTable(
  'page_external_reviews',
  {
    id: varchar('id', { length: 255 }).primaryKey(),
    pageId: varchar('page_id', { length: 255 }).notNull(),
    origin: text('origin').notNull(),
    textHash: text('text_hash').notNull(),
    data: longtext('data').notNull(),
    importedBy: varchar('imported_by', { length: 255 }),
    importedAt: millis('imported_at').notNull(),
  },
  (t) => [index('page_external_reviews_page_idx').on(t.pageId)],
)

export const pageComments = mysqlTable(
  'page_comments',
  {
    id: varchar('id', { length: 255 }).primaryKey(),
    pageId: varchar('page_id', { length: 255 }).notNull(),
    path: varchar('path', { length: 255 }).notNull(),
    body: text('body').notNull(),
    authorId: text('author_id'),
    resolvedAt: millis('resolved_at'),
    createdAt: millis('created_at').notNull(),
    updatedAt: millis('updated_at').notNull(),
  },
  (t) => [index('comments_page_idx').on(t.pageId), index('comments_path_idx').on(t.path)],
)

/** The place on the page that a thread is about. Threads about the whole page have none. */
export const pageCommentAnchors = mysqlTable(
  'page_comment_anchors',
  {
    commentId: varchar('comment_id', { length: 255 }).primaryKey(),
    pageId: varchar('page_id', { length: 255 }).notNull(),
    blockId: varchar('anchor_id', { length: 255 }).notNull(),
    kind: varchar('kind', { length: 32, enum: BLOCK_KINDS }).notNull(),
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
export const pageCommentReplies = mysqlTable(
  'page_comment_replies',
  {
    commentId: varchar('comment_id', { length: 255 }).primaryKey(),
    threadId: varchar('thread_id', { length: 255 }).notNull(),
    pageId: varchar('page_id', { length: 255 }).notNull(),
  },
  (t) => [index('page_comment_replies_thread_idx').on(t.threadId), index('page_comment_replies_page_idx').on(t.pageId)],
)

/** Comments that came from another wiki, whose author may have no account here. */
export const pageCommentSources = mysqlTable(
  'page_comment_sources',
  {
    commentId: varchar('comment_id', { length: 255 }).primaryKey(),
    pageId: varchar('page_id', { length: 255 }).notNull(),
    authorName: text('author_name'),
    importedBy: varchar('imported_by', { length: 255 }),
    importedAt: millis('imported_at').notNull(),
  },
  (t) => [index('page_comment_sources_page_idx').on(t.pageId)],
)

export const pageWatchers = mysqlTable(
  'page_watchers',
  {
    userId: varchar('user_id', { length: 255 }).notNull(),
    path: varchar('path', { length: 255 }).notNull(),
    createdAt: millis('created_at').notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.userId, t.path] }),
    index('page_watchers_path_idx').on(t.path),
  ],
)

export const notifications = mysqlTable(
  'notifications',
  {
    id: varchar('id', { length: 255 }).primaryKey(),
    userId: varchar('user_id', { length: 255 }).notNull(),
    kind: text('kind').notNull(),
    path: text('path'),
    message: text('message').notNull(),
    payload: text('payload').notNull(),
    readAt: millis('read_at'),
    createdAt: millis('created_at').notNull(),
  },
  (t) => [
    index('notifications_user_idx').on(t.userId, t.createdAt),
    index('notifications_unread_idx').on(t.userId, t.readAt),
  ],
)

export const pageAnalytics = mysqlTable('page_analytics', {
  path: varchar('path', { length: 255 }).primaryKey(),
  views: millis('views').notNull().default(0),
  lastViewedAt: millis('last_viewed_at'),
})

export const pageRedirects = mysqlTable('page_redirects', {
  fromPath: varchar('from_path', { length: 255 }).primaryKey(),
  toPath: text('to_path').notNull(),
  createdAt: millis('created_at').notNull(),
})

export const pageShares = mysqlTable(
  'page_shares',
  {
    token: varchar('token', { length: 255 }).primaryKey(),
    path: varchar('path', { length: 255 }).notNull(),
    createdBy: varchar('created_by', { length: 255 }).notNull(),
    expiresAt: millis('expires_at'),
    revokedAt: millis('revoked_at'),
    createdAt: millis('created_at').notNull(),
  },
  (t) => [index('page_shares_path_idx').on(t.path), index('page_shares_created_by_idx').on(t.createdBy)],
)

/** Who may open a page, or a page and everything below it. */
export const pageRestrictions = mysqlTable(
  'page_restrictions',
  {
    id: varchar('id', { length: 255 }).primaryKey(),
    path: exactKey('path').notNull(),
    scope: varchar('scope', { length: 32, enum: RESTRICTION_SCOPES }).notNull(),
    /** JSON: the people and groups that get in, each with a role. */
    members: text('members').notNull(),
    createdBy: varchar('created_by', { length: 255 }),
    createdAt: millis('created_at').notNull(),
  },
  (t) => [index('page_restrictions_path_idx').on(t.path)],
)

/** What a public link does besides opening its page. */
export const pageShareOptions = mysqlTable('page_share_options', {
  token: varchar('token', { length: 255 }).primaryKey(),
  includeSubpages: boolean('include_subpages').notNull(),
  allowIndexing: boolean('allow_indexing').notNull(),
})

/** Pages that a public link with subpages does not open, because they moved after it was made. */
export const pageShareExclusions = mysqlTable(
  'page_share_exclusions',
  {
    token: varchar('token', { length: 255 }).notNull(),
    pageId: varchar('page_id', { length: 255 }).notNull(),
  },
  (t) => [primaryKey({ columns: [t.token, t.pageId] })],
)

export const pageTemplates = mysqlTable(
  'page_templates',
  {
    id: varchar('id', { length: 255 }).primaryKey(),
    name: varchar('name', { length: 255 }).notNull(),
    description: varchar('description', { length: 512 }).notNull().default(''),
    icon: varchar('icon', { length: 512 }).notNull().default(''),
    content: longtext('content').notNull(),
    metadata: text('metadata').notNull(),
    createdBy: text('created_by'),
    createdAt: millis('created_at').notNull(),
    updatedAt: millis('updated_at').notNull(),
  },
  (t) => [index('page_templates_name_idx').on(t.name), index('page_templates_updated_idx').on(t.updatedAt)],
)

export const siteSettings = mysqlTable('site_settings', {
  key: varchar('key', { length: 255 }).primaryKey(),
  value: text('value').notNull(),
  updatedAt: millis('updated_at').notNull(),
})

export const userPreferences = mysqlTable(
  'user_preferences',
  {
    userId: varchar('user_id', { length: 255 }).notNull(),
    key: varchar('key', { length: 255 }).notNull(),
    value: text('value').notNull(),
    updatedAt: millis('updated_at').notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.userId, t.key] }),
    index('user_preferences_user_idx').on(t.userId),
  ],
)

export const linkPreviews = mysqlTable(
  'link_previews',
  {
    url: varchar('url', { length: 255 }).primaryKey(),
    kind: varchar('kind', { length: 32, enum: LINK_PREVIEW_KINDS }).notNull(),
    provider: varchar('provider', { length: 512 }).notNull().default(''),
    title: varchar('title', { length: 512 }).notNull().default(''),
    description: varchar('description', { length: 512 }).notNull().default(''),
    image: text('image'),
    author: text('author'),
    siteName: text('site_name'),
    contentType: text('content_type'),
    data: text('data').notNull(),
    fetchedAt: millis('fetched_at').notNull(),
    expiresAt: millis('expires_at').notNull(),
  },
  (t) => [index('link_previews_expires_idx').on(t.expiresAt), index('link_previews_kind_idx').on(t.kind)],
)

export const assets = mysqlTable('assets', {
  id: varchar('id', { length: 255 }).primaryKey(),
  filename: text('filename').notNull(),
  storageName: varchar('storage_name', { length: 512 }).notNull().default(''),
  folder: varchar('folder', { length: 512 }).notNull().default(''),
  mime: text('mime').notNull(),
  size: millis('size').notNull(),
  authorId: text('author_id'),
  createdAt: millis('created_at').notNull(),
  deletedAt: millis('deleted_at'),
})

export const pageAssetRefs = mysqlTable(
  'page_asset_refs',
  {
    pageId: varchar('page_id', { length: 255 }).notNull(),
    assetId: varchar('asset_id', { length: 255 }).notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.pageId, t.assetId] }),
    index('page_asset_refs_asset_idx').on(t.assetId),
  ],
)

// The text of PDF and DOCX attachments, and the queue of those still to be read.
// One row per asset, for the version of the file with this hash. The words that
// are searched are in asset_words, which is derived from it.
export const assetTexts = mysqlTable(
  'asset_texts',
  {
    assetId: varchar('asset_id', { length: 255 }).primaryKey(),
    state: varchar('state', { length: 32, enum: ASSET_TEXT_STATES }).notNull(),
    reason: varchar('reason', { length: 32, enum: ASSET_TEXT_REASONS }),
    hash: varchar('hash', { length: 64 }),
    extractor: millis('extractor').notNull(),
    text: longtext('text').notNull(),
    characters: millis('characters').notNull(),
    truncated: boolean('truncated').notNull(),
    attempts: millis('attempts').notNull(),
    nextAttemptAt: millis('next_attempt_at').notNull(),
    claimId: varchar('claim_id', { length: 64 }),
    updatedAt: millis('updated_at').notNull(),
  },
  (t) => [index('asset_texts_due_idx').on(t.state, t.nextAttemptAt)],
)

export const wikiEvents = mysqlTable(
  'wiki_events',
  {
    id: bigint('id', { mode: 'number' }).autoincrement().primaryKey(),
    sourceId: text('source_id').notNull(),
    eventType: varchar('event_type', { length: 32, enum: WIKI_EVENT_TYPES }).notNull(),
    action: varchar('action', { length: 32, enum: WIKI_EVENT_ACTIONS }).notNull(),
    path: text('path').notNull(),
    fromPath: text('from_path'),
    createdAt: millis('created_at').notNull(),
  },
  (t) => [index('wiki_events_id_idx').on(t.id)],
)

// Shared editing sessions (one per page) and the changes made in them, so that
// several server processes can serve the same session. Pruned when unused.
export const collabSessions = mysqlTable('collab_sessions', {
  path: varchar('path', { length: 255 }).primaryKey(),
  id: varchar('id', { length: 255 }).notNull(),
  activeAt: millis('active_at').notNull(),
})

export const collabChanges = mysqlTable(
  'collab_changes',
  {
    id: bigint('id', { mode: 'number' }).autoincrement().primaryKey(),
    sessionId: varchar('session_id', { length: 255 }).notNull(),
    sourceId: varchar('source_id', { length: 255 }).notNull(),
    kind: varchar('kind', { length: 32, enum: COLLAB_CHANGE_KINDS }).notNull(),
    // The first update holds the whole page in base64, which TEXT (64 KiB) may not fit.
    data: longtext('data').notNull(),
    createdAt: millis('created_at').notNull(),
  },
  (t) => [index('collab_changes_session_idx').on(t.sessionId, t.id)],
)

// Bases: tables whose rows are pages. One record per cell, so that a column can
// be read on its own and an edit does not rewrite the row.
export const bases = mysqlTable(
  'bases',
  {
    id: varchar('id', { length: 255 }).primaryKey(),
    pageId: varchar('page_id', { length: 255 }).notNull(),
    name: text('name').notNull(),
    description: text('description').notNull(),
    kind: varchar('kind', { length: 32, enum: BASE_KINDS }).notNull(),
    lifecycle: varchar('lifecycle', { length: 32, enum: BASE_LIFECYCLES }).notNull(),
    schemaVersion: millis('schema_version').notNull(),
    createdBy: varchar('created_by', { length: 255 }),
    createdAt: millis('created_at').notNull(),
    updatedAt: millis('updated_at').notNull(),
  },
  (t) => [index('bases_page_idx').on(t.pageId)],
)

export const baseProperties = mysqlTable(
  'base_properties',
  {
    id: varchar('id', { length: 255 }).primaryKey(),
    baseId: varchar('base_id', { length: 255 }).notNull(),
    name: text('name').notNull(),
    type: varchar('type', { length: 255 }).notNull(),
    config: longtext('config').notNull(),
    position: varchar('position', { length: 255 }).notNull(),
    createdAt: millis('created_at').notNull(),
    updatedAt: millis('updated_at').notNull(),
  },
  (t) => [index('base_properties_base_idx').on(t.baseId)],
)

export const baseViews = mysqlTable(
  'base_views',
  {
    id: varchar('id', { length: 255 }).primaryKey(),
    baseId: varchar('base_id', { length: 255 }).notNull(),
    pageId: varchar('page_id', { length: 255 }),
    name: text('name').notNull(),
    type: varchar('type', { length: 255 }).notNull(),
    config: longtext('config').notNull(),
    position: varchar('position', { length: 255 }).notNull(),
    version: millis('version').notNull(),
    createdBy: varchar('created_by', { length: 255 }),
    createdAt: millis('created_at').notNull(),
    updatedAt: millis('updated_at').notNull(),
  },
  (t) => [index('base_views_base_idx').on(t.baseId)],
)

export const baseRows = mysqlTable(
  'base_rows',
  {
    pageId: varchar('page_id', { length: 255 }).primaryKey(),
    baseId: varchar('base_id', { length: 255 }).notNull(),
    position: varchar('position', { length: 255 }).notNull(),
    version: millis('version').notNull(),
    updatedBy: varchar('updated_by', { length: 255 }),
    updatedAt: millis('updated_at').notNull(),
  },
  (t) => [index('base_rows_order_idx').on(t.baseId, t.position, t.pageId)],
)

export const baseCells = mysqlTable(
  'base_cells',
  {
    rowId: varchar('row_id', { length: 255 }).notNull(),
    propertyId: varchar('property_id', { length: 255 }).notNull(),
    value: longtext('value').notNull(),
  },
  (t) => [primaryKey({ columns: [t.rowId, t.propertyId] }), index('base_cells_property_idx').on(t.propertyId)],
)

export const baseLinks = mysqlTable(
  'base_links',
  {
    propertyId: varchar('property_id', { length: 255 }).notNull(),
    rowId: varchar('row_id', { length: 255 }).notNull(),
    targetId: varchar('target_id', { length: 255 }).notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.propertyId, t.rowId, t.targetId] }),
    index('base_links_row_idx').on(t.rowId),
    index('base_links_target_idx').on(t.targetId),
  ],
)

export const baseSettings = mysqlTable(
  'base_settings',
  {
    baseId: varchar('base_id', { length: 255 }).primaryKey(),
    locked: boolean('locked').notNull(),
    defaultTemplate: varchar('default_template', { length: 255 }),
  },
)

export const baseRowLayouts = mysqlTable(
  'base_row_layouts',
  {
    baseId: varchar('base_id', { length: 255 }).primaryKey(),
    layout: text('layout').notNull(),
  },
)

export const baseTemplates = mysqlTable(
  'base_templates',
  {
    id: varchar('id', { length: 255 }).primaryKey(),
    baseId: varchar('base_id', { length: 255 }).notNull(),
    name: text('name').notNull(),
    title: text('title').notNull(),
    content: longtext('content').notNull(),
    cells: longtext('cells').notNull(),
    position: varchar('position', { length: 255 }).notNull(),
    createdAt: millis('created_at').notNull(),
    updatedAt: millis('updated_at').notNull(),
  },
  (t) => [index('base_templates_base_idx').on(t.baseId)],
)

export const baseForms = mysqlTable(
  'base_forms',
  {
    viewId: varchar('view_id', { length: 255 }).primaryKey(),
    baseId: varchar('base_id', { length: 255 }).notNull(),
    token: varchar('token', { length: 255 }).notNull().unique(),
    audience: varchar('audience', { length: 32 }).notNull(),
    ownerId: varchar('owner_id', { length: 255 }).notNull(),
    approved: longtext('approved').notNull(),
    submissions: millis('submissions').notNull(),
    maxSubmissions: millis('max_submissions').notNull(),
    createdAt: millis('created_at').notNull(),
    updatedAt: millis('updated_at').notNull(),
  },
  (t) => [index('base_forms_base_idx').on(t.baseId)],
)

export const baseAutomations = mysqlTable(
  'base_automations',
  {
    id: varchar('id', { length: 255 }).primaryKey(),
    baseId: varchar('base_id', { length: 255 }).notNull(),
    name: text('name').notNull(),
    enabled: boolean('enabled').notNull(),
    config: longtext('config').notNull(),
    ownerId: varchar('owner_id', { length: 255 }).notNull(),
    createdAt: millis('created_at').notNull(),
    updatedAt: millis('updated_at').notNull(),
  },
  (t) => [index('base_automations_base_idx').on(t.baseId)],
)

export const baseAutomationRuns = mysqlTable(
  'base_automation_runs',
  {
    id: varchar('id', { length: 255 }).primaryKey(),
    automationId: varchar('automation_id', { length: 255 }).notNull(),
    baseId: varchar('base_id', { length: 255 }).notNull(),
    rowId: varchar('row_id', { length: 255 }).notNull(),
    actorId: varchar('actor_id', { length: 255 }),
    originId: varchar('origin_id', { length: 255 }).notNull(),
    chain: text('chain').notNull(),
    status: varchar('status', { length: 32 }).notNull(),
    attempts: millis('attempts').notNull(),
    done: millis('done').notNull(),
    nextAttemptAt: millis('next_attempt_at'),
    errorKind: varchar('error_kind', { length: 32 }),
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

export const searchOutbox = mysqlTable(
  'search_outbox',
  {
    id: bigint('id', { mode: 'number' }).autoincrement().primaryKey(),
    pageId: varchar('page_id', { length: 255 }).notNull(),
    operation: varchar('operation', { length: 32, enum: SEARCH_OUTBOX_OPERATIONS }).notNull(),
    enqueuedAt: millis('enqueued_at').notNull(),
    attempts: millis('attempts').notNull().default(0),
    nextAttemptAt: millis('next_attempt_at').notNull(),
    lastError: text('last_error'),
  },
  (t) => [index('search_outbox_due_idx').on(t.nextAttemptAt)],
)

export const rateLimitHits = mysqlTable(
  'rate_limit_hits',
  {
    bucketKey: varchar('bucket_key', { length: 255 }).notNull(),
    hitAt: millis('hit_at').notNull(),
  },
  (t) => [
    index('rate_limit_hits_bucket_idx').on(t.bucketKey, t.hitAt),
    index('rate_limit_hits_time_idx').on(t.hitAt),
  ],
)

export const realtimeTickets = mysqlTable(
  'realtime_tickets',
  {
    ticket: varchar('ticket', { length: 255 }).primaryKey(),
    userId: text('user_id').notNull(),
    expiresAt: millis('expires_at').notNull(),
    createdAt: millis('created_at').notNull(),
  },
  (t) => [index('realtime_tickets_expires_idx').on(t.expiresAt)],
)

export const webhookSubscriptions = mysqlTable(
  'webhook_subscriptions',
  {
    id: varchar('id', { length: 255 }).primaryKey(),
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

export const webhookDeliveries = mysqlTable(
  'webhook_deliveries',
  {
    id: varchar('id', { length: 255 }).primaryKey(),
    subscriptionId: varchar('subscription_id', { length: 255 }).notNull(),
    eventId: text('event_id').notNull(),
    eventType: text('event_type').notNull(),
    payload: longtext('payload').notNull(),
    status: varchar('status', { length: 32, enum: WEBHOOK_DELIVERY_STATUSES }).notNull().default('pending'),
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

export const automationRules = mysqlTable(
  'automation_rules',
  {
    id: varchar('id', { length: 255 }).primaryKey(),
    name: text('name').notNull(),
    type: varchar('type', { length: 32, enum: AUTOMATION_RULE_TYPES }).notNull(),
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

export const auditLog = mysqlTable(
  'audit_log',
  {
    id: bigint('id', { mode: 'number' }).autoincrement().primaryKey(),
    action: varchar('action', { length: 255 }).notNull(),
    userId: varchar('user_id', { length: 255 }),
    path: text('path'),
    data: longtext('data').notNull(),
    createdAt: millis('created_at').notNull(),
  },
  (t) => [
    index('audit_log_created_idx').on(t.createdAt),
    index('audit_log_action_idx').on(t.action),
    index('audit_log_user_idx').on(t.userId),
  ],
)

export const spaces = mysqlTable('spaces', {
  /** The first path segment of every page in the space. */
  key: exactKey('key').primaryKey(),
  name: varchar('name', { length: 255 }).notNull(),
  description: varchar('description', { length: 512 }).notNull().default(''),
  icon: varchar('icon', { length: 512 }).notNull().default(''),
  type: varchar('type', { length: 32, enum: SPACE_TYPES }).notNull().default('team'),
  access: varchar('access', { length: 32, enum: SPACE_ACCESS_MODES }).notNull().default('site'),
  state: varchar('state', { length: 32, enum: SPACE_STATES }).notNull().default('active'),
  ownerId: varchar('owner_id', { length: 255 }),
  /** The owner of a personal space. Unique, so nobody has two. */
  personalOf: varchar('personal_of', { length: 255 }).unique(),
  /** JSON, see `SpaceSettings` in core. */
  settings: text('settings').notNull(),
  position: millis('position').notNull().default(0),
  /** Counts changes, so that two at once cannot overwrite each other. */
  version: millis('version').notNull().default(1),
  createdBy: varchar('created_by', { length: 255 }),
  createdAt: millis('created_at').notNull(),
  updatedAt: millis('updated_at').notNull(),
})

export const spaceMembers = mysqlTable(
  'space_members',
  {
    spaceKey: exactKey('space_key').notNull(),
    subjectType: varchar('subject_type', { length: 32, enum: SPACE_SUBJECT_TYPES }).notNull(),
    /** Empty for everyone. */
    subjectId: exactKey('subject_id').notNull(),
    role: varchar('role', { length: 32, enum: SPACE_ROLES }).notNull(),
    addedBy: varchar('added_by', { length: 255 }),
    createdAt: millis('created_at').notNull(),
  },
  (t) => [primaryKey({ columns: [t.spaceKey, t.subjectType, t.subjectId] })],
)

/** Imports from other systems, and how far they are. */
export const migrationJobs = mysqlTable(
  'migration_jobs',
  {
    id: varchar('id', { length: 255 }).primaryKey(),
    adapter: varchar('adapter', { length: 255 }).notNull(),
    adapterVersion: millis('adapter_version').notNull(),
    name: text('name').notNull(),
    options: longtext('options').notNull(),
    phase: varchar('phase', { length: 32, enum: MIGRATION_PHASES }).notNull(),
    status: varchar('status', { length: 32, enum: MIGRATION_STATUSES }).notNull(),
    outcome: varchar('outcome', { length: 32, enum: MIGRATION_OUTCOMES }),
    sourceKey: text('source_key').notNull(),
    sourceSize: millis('source_size').notNull(),
    sourceParts: longtext('source_parts').notNull(),
    sourceHash: text('source_hash'),
    source: text('source'),
    fingerprint: varchar('fingerprint', { length: 255 }),
    inventory: longtext('inventory'),
    checkpoint: longtext('checkpoint'),
    credentials: longtext('credentials'),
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
export const migrationItems = mysqlTable(
  'migration_items',
  {
    id: varchar('id', { length: 255 }).primaryKey(),
    jobId: varchar('job_id', { length: 64 }).notNull(),
    position: millis('position').notNull(),
    kind: varchar('kind', { length: 32, enum: MIGRATION_ITEM_KINDS }).notNull(),
    externalId: text('external_id').notNull(),
    title: text('title').notNull(),
    url: text('url'),
    targetId: text('target_id').notNull(),
    targetPath: varchar('target_path', { length: 512 }),
    data: longtext('data').notNull(),
    sourceHash: text('source_hash').notNull(),
    size: millis('size').notNull(),
    issues: longtext('issues').notNull(),
    issueCount: millis('issue_count').notNull(),
    fidelity: varchar('fidelity', { length: 32, enum: MIGRATION_FIDELITIES }).notNull(),
    included: boolean('included').notNull(),
    action: varchar('action', { length: 32, enum: MIGRATION_ITEM_ACTIONS }).notNull(),
    state: varchar('state', { length: 32, enum: MIGRATION_ITEM_STATES }).notNull(),
    reason: text('reason'),
    message: text('message'),
    retryable: boolean('retryable').notNull(),
    previous: longtext('previous'),
    updatedAt: millis('updated_at').notNull(),
  },
  (t) => [
    index('migration_items_order_idx').on(t.jobId, t.position),
    index('migration_items_state_idx').on(t.jobId, t.state, t.position),
    index('migration_items_path_idx').on(t.jobId, t.targetPath),
  ],
)

export const migrationLog = mysqlTable(
  'migration_log',
  {
    id: bigint('id', { mode: 'number' }).autoincrement().primaryKey(),
    jobId: varchar('job_id', { length: 64 }).notNull(),
    level: varchar('level', { length: 32, enum: MIGRATION_LOG_LEVELS }).notNull(),
    code: text('code').notNull(),
    message: longtext('message').notNull(),
    createdAt: millis('created_at').notNull(),
  },
  (t) => [
    index('migration_log_job_idx').on(t.jobId, t.id),
  ],
)

/** Where a page or a file was imported from: one row per thing in a source. */
export const contentOrigins = mysqlTable(
  'content_origins',
  {
    id: varchar('id', { length: 255 }).primaryKey(),
    source: text('source').notNull(),
    externalId: text('external_id').notNull(),
    kind: varchar('kind', { length: 32, enum: CONTENT_ORIGIN_KINDS }).notNull(),
    targetId: varchar('target_id', { length: 255 }).notNull(),
    targetVersion: millis('target_version').notNull(),
    sourceHash: text('source_hash').notNull(),
    appliedHash: text('applied_hash').notNull(),
    url: text('url'),
    metadata: longtext('metadata').notNull(),
    jobId: text('job_id'),
    importedAt: millis('imported_at').notNull(),
  },
  (t) => [
    index('content_origins_target_idx').on(t.targetId),
  ],
)

/** People of another system whose work was imported. `userId` is set only by an administrator. */
export const externalIdentities = mysqlTable(
  'external_identities',
  {
    id: varchar('id', { length: 255 }).primaryKey(),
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
export const externalGroups = mysqlTable(
  'external_groups',
  {
    id: varchar('id', { length: 255 }).primaryKey(),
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
export const contentAttributions = mysqlTable(
  'content_attributions',
  {
    id: varchar('id', { length: 255 }).primaryKey(),
    kind: varchar('kind', { length: 32, enum: ATTRIBUTION_KINDS }).notNull(),
    /** The page, the version or the comment. */
    refId: varchar('ref_id', { length: 255 }).notNull(),
    pageId: varchar('page_id', { length: 255 }).notNull(),
    identityId: varchar('identity_id', { length: 255 }),
    authorName: text('author_name'),
    sourceCreatedAt: millis('source_created_at'),
    /** A comment as it was imported, to tell whether a person has changed it since. */
    stateHash: text('state_hash'),
    jobId: varchar('job_id', { length: 255 }),
    createdAt: millis('created_at').notNull(),
  },
  (t) => [
    index('content_attributions_page_idx').on(t.pageId),
    index('content_attributions_identity_idx').on(t.identityId),
    index('content_attributions_job_idx').on(t.jobId),
  ],
)

/** Short-lived values of a sign-in that is under way, by the hash of their name. */
export const identityExchanges = mysqlTable(
  'identity_exchanges',
  {
    key: varchar('key', { length: 255 }).primaryKey(),
    value: text('value').notNull(),
    expiresAt: millis('expires_at').notNull(),
    createdAt: millis('created_at').notNull(),
  },
  (t) => [index('identity_exchanges_expires_idx').on(t.expiresAt)],
)

/** Accounts that a directory or SCIM made or switched off. */
export const provisionedUsers = mysqlTable('provisioned_users', {
  userId: varchar('user_id', { length: 255 }).primaryKey(),
  createdBy: varchar('created_by', { length: 100 }),
  deactivatedBy: varchar('deactivated_by', { length: 100 }),
  updatedAt: millis('updated_at').notNull(),
})

/** Group memberships that a directory or SCIM asks for. `managed` ones end when it stops asking. */
export const membershipClaims = mysqlTable(
  'membership_claims',
  {
    source: varchar('source', { length: 100 }).notNull(),
    userId: varchar('user_id', { length: 255 }).notNull(),
    groupKey: varchar('group_key', { length: 100 }).notNull(),
    managed: millis('managed').notNull(),
    createdAt: millis('created_at').notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.source, t.userId, t.groupKey] }),
    index('membership_claims_user_idx').on(t.userId, t.groupKey),
  ],
)

export const scimUsers = mysqlTable('scim_users', {
  userId: varchar('user_id', { length: 255 }).primaryKey(),
  userNameKey: varchar('user_name_key', { length: 255 }).notNull().unique(),
  userName: varchar('user_name', { length: 255 }).notNull(),
  externalId: varchar('external_id', { length: 255 }).unique(),
  data: text('data').notNull(),
  createdAt: millis('created_at').notNull(),
  updatedAt: millis('updated_at').notNull(),
})

export const scimGroups = mysqlTable('scim_groups', {
  id: varchar('id', { length: 255 }).primaryKey(),
  groupKey: varchar('group_key', { length: 100 }).notNull().unique(),
  displayName: varchar('display_name', { length: 255 }).notNull(),
  displayKey: varchar('display_key', { length: 255 }).notNull().unique(),
  externalId: varchar('external_id', { length: 255 }).unique(),
  createdAt: millis('created_at').notNull(),
  updatedAt: millis('updated_at').notNull(),
  deletedAt: millis('deleted_at'),
})

/** Sign-ins that matched an account which may not be linked without an administrator. */
export const identityLinkRequests = mysqlTable('identity_link_requests', {
  id: varchar('id', { length: 255 }).primaryKey(),
  requestKey: varchar('request_key', { length: 255 }).notNull().unique(),
  provider: varchar('provider', { length: 100 }).notNull(),
  providerSubject: varchar('provider_subject', { length: 255 }).notNull(),
  email: varchar('email', { length: 255 }).notNull(),
  name: varchar('name', { length: 255 }).notNull(),
  userId: varchar('user_id', { length: 255 }).notNull(),
  reason: varchar('reason', { length: 32 }).notNull(),
  createdAt: millis('created_at').notNull(),
  updatedAt: millis('updated_at').notNull(),
})

/** Vectors of the parts of a page, for search by meaning. No text of the page. */
export const aiIndex = mysqlTable('ai_index', {
  pageId: varchar('page_id', { length: 255 }).primaryKey(),
  version: millis('version').notNull(),
  model: varchar('model', { length: 255 }).notNull(),
  attempts: millis('attempts').notNull(),
  nextAttemptAt: millis('next_attempt_at').notNull(),
  chunks: longtext('chunks').notNull(),
})

export const aiUsage = mysqlTable(
  'ai_usage',
  {
    id: varchar('id', { length: 255 }).primaryKey(),
    userId: varchar('user_id', { length: 255 }),
    kind: varchar('kind', { length: 32, enum: AI_USAGE_KINDS }).notNull(),
    provider: varchar('provider', { length: 32 }).notNull(),
    model: varchar('model', { length: 255 }).notNull(),
    createdAt: millis('created_at').notNull(),
    durationMs: millis('duration_ms'),
    inputTokens: millis('input_tokens'),
    outputTokens: millis('output_tokens'),
    status: varchar('status', { length: 32, enum: AI_USAGE_STATUSES }).notNull(),
  },
  (t) => [index('ai_usage_created_idx').on(t.createdAt), index('ai_usage_user_idx').on(t.userId, t.createdAt)],
)

export const aiConversations = mysqlTable(
  'ai_conversations',
  {
    id: varchar('id', { length: 255 }).primaryKey(),
    userId: varchar('user_id', { length: 255 }).notNull(),
    title: text('title').notNull(),
    createdAt: millis('created_at').notNull(),
    updatedAt: millis('updated_at').notNull(),
  },
  (t) => [index('ai_conversations_user_idx').on(t.userId, t.updatedAt)],
)

export const aiMessages = mysqlTable(
  'ai_messages',
  {
    id: varchar('id', { length: 255 }).primaryKey(),
    conversationId: varchar('conversation_id', { length: 255 }).notNull(),
    position: millis('position').notNull(),
    role: varchar('role', { length: 32, enum: AI_MESSAGE_ROLES }).notNull(),
    content: longtext('content').notNull(),
    sources: longtext('sources').notNull(),
    createdAt: millis('created_at').notNull(),
  },
  (t) => [index('ai_messages_conversation_idx').on(t.conversationId, t.position)],
)
