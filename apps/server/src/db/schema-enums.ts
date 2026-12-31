/**
 * Shared column enum tuples — the single source of truth for the string-literal
 * enums that both Drizzle schemas declare (SQLite: `./schema.ts`, Postgres:
 * `./postgres/schema.ts`). Keeping them here guarantees the two dialects stay in
 * lockstep and can't drift a value or ordering apart.
 *
 * Each array is declared `as const` so it is a readonly literal tuple, which is
 * exactly what Drizzle's `text(name, { enum })` option expects.
 */

/** users.role, api_keys.role */
export const ROLES = ['admin', 'editor', 'viewer'] as const

/** webauthn_challenges.purpose */
export const WEBAUTHN_CHALLENGE_PURPOSES = ['registration', 'authentication'] as const

/** permission_grants.subject_type, page_rules.subject_type */
export const SUBJECT_TYPES = ['user', 'group', 'anonymous'] as const

/** permission_grants.effect, page_rules.effect */
export const PERMISSION_EFFECTS = ['allow', 'deny'] as const

/** page_rules.matcher */
export const PAGE_RULE_MATCHERS = ['exact', 'prefix', 'suffix', 'regex'] as const

/** pages.lifecycle */
export const PAGE_LIFECYCLES = ['active', 'archived', 'deleted'] as const

/** pages.status */
export const PAGE_STATUSES = ['draft', 'in-review', 'verified', 'outdated'] as const

/** page_revisions.action */
export const PAGE_REVISION_ACTIONS = ['created', 'updated', 'moved', 'deleted', 'archived', 'restored', 'purged', 'submitted'] as const

/** link_previews.kind */
export const LINK_PREVIEW_KINDS = ['unfurl', 'youtube-latest'] as const

/** wiki_events.event_type */
export const WIKI_EVENT_TYPES = ['page:changed', 'base:changed', 'access:changed'] as const

/** wiki_events.action */
export const WIKI_EVENT_ACTIONS = ['created', 'updated', 'moved', 'deleted'] as const

/** collab_changes.kind */
export const COLLAB_CHANGE_KINDS = ['update', 'awareness', 'saving', 'saved'] as const

/** webhook_deliveries.status */
export const WEBHOOK_DELIVERY_STATUSES = ['pending', 'succeeded', 'failed'] as const

/** automation_rules.type */
export const AUTOMATION_RULE_TYPES = ['event-rule', 'page-updated-metadata'] as const

/** search_outbox.operation */
export const SEARCH_OUTBOX_OPERATIONS = ['index', 'delete'] as const

/** bases.kind */
export const BASE_KINDS = ['page', 'inline'] as const

/** bases.lifecycle */
export const BASE_LIFECYCLES = ['active', 'archived'] as const

/** page_reviews.step */
export const REVIEW_STEPS = ['in-review', 'approved', 'changes-requested', 'withdrawn', 'revoked'] as const

/** page_review_people.role */
export const REVIEW_PERSON_ROLES = ['author', 'reviewer'] as const

/** page_review_people.subject_type */
export const REVIEWER_TYPES = ['user', 'group'] as const

/** page_review_decisions.decision */
export const REVIEW_DECISIONS = ['approved', 'changes-requested', 'withdrawn', 'revoked'] as const

/** page_review_reminders.kind */
export const REVIEW_REMINDER_KINDS = ['expiring', 'expired', 'outdated'] as const

/** asset_texts.state */
export const ASSET_TEXT_STATES = ['pending', 'done', 'no-text', 'encrypted', 'corrupt', 'too-large', 'failed'] as const

/** asset_texts.reason */
export const ASSET_TEXT_REASONS = [
  'damaged', 'wrong-type', 'doctype',
  'file-size', 'entry-count', 'expanded-size', 'expansion-ratio', 'memory',
  'timeout', 'crash', 'missing-file', 'storage',
] as const

/** spaces.type, spaces.access, spaces.state, space_members.subject_type, space_members.role */
export { RESTRICTION_SCOPES, SPACE_ACCESS_MODES, SPACE_ROLES, SPACE_STATES, SPACE_SUBJECT_TYPES, SPACE_TYPES } from '@kawaii-wiki/core'

/** migration_jobs.phase: what the job is at. */
export const MIGRATION_PHASES = ['source', 'preflight', 'stage', 'apply', 'rollback'] as const

/** migration_jobs.status: `waiting` waits for a person, `active` for a server process. */
export const MIGRATION_STATUSES = ['waiting', 'active', 'done', 'cancelled', 'failed'] as const

/** migration_jobs.outcome */
export const MIGRATION_OUTCOMES = ['complete', 'lossy', 'partial'] as const

/** migration_items.kind: `other` is something that this wiki has no place for. */
export const MIGRATION_ITEM_KINDS = ['page', 'asset', 'base', 'other'] as const

/** migration_items.state */
export const MIGRATION_ITEM_STATES = [
  'staged', 'writing', 'written', 'applied', 'skipped', 'failed', 'withdrawing', 'withdrawn', 'kept',
] as const

/** migration_items.action */
export const MIGRATION_ITEM_ACTIONS = ['create', 'update', 'none'] as const

/** migration_items.fidelity */
export const MIGRATION_FIDELITIES = ['exact', 'lossy', 'unsupported'] as const

/** migration_log.level */
export const MIGRATION_LOG_LEVELS = ['info', 'warning', 'error'] as const

/** content_attributions.kind: what of an imported page is attributed to somebody in the source. */
export const ATTRIBUTION_KINDS = ['author', 'owner', 'revision', 'comment'] as const

/** content_origins.kind */
export const CONTENT_ORIGIN_KINDS = ['page', 'asset', 'base', 'row', 'space'] as const

/** page_comment_anchors.kind */
export { BLOCK_KINDS } from '@kawaii-wiki/core'

/** ai_usage.kind */
export const AI_USAGE_KINDS = ['assist', 'ask', 'search', 'index'] as const

/** ai_usage.status */
export const AI_USAGE_STATUSES = ['pending', 'ok', 'error', 'cancelled', 'refused'] as const

/** ai_messages.role */
export const AI_MESSAGE_ROLES = ['user', 'assistant'] as const
