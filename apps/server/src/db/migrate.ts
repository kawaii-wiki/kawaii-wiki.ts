/**
 * Schema DDL — including the FTS5 full-text index that Drizzle can't express.
 *
 * The pattern, learned from Wiki.js's PostgreSQL `tsvector` setup: weight the
 * title above the description above the body, and keep the search index in sync
 * with the source rows. Here we do that with a standalone FTS5 table that the
 * PageService updates inside the same transaction as the page write — explicit
 * effects, no hidden triggers.
 */
import { getTableConfig } from 'drizzle-orm/sqlite-core'
import * as drizzleSchema from './schema.ts'
import { createAiTables } from './migrate-ai.ts'
interface MigratableStatement {
  all(...params: unknown[]): unknown[]
}

interface MigratableDatabase {
  prepare(sql: string): MigratableStatement
  exec(sql: string): unknown
  close?(): unknown
}

export type FtsTokenizer = 'unicode61' | 'trigram'

/** FTS5 tokenizer names exposed through TS_WIKI_FTS_TOKENIZER. */
export const DEFAULT_FTS_TOKENIZER: FtsTokenizer = 'unicode61'
export const FTS_TOKENIZER_SQL: Record<FtsTokenizer, string> = {
  unicode61: 'unicode61 remove_diacritics 2',
  trigram: 'trigram',
}
/** Back-compat constant for older docs/tests. */
export const FTS_TOKENIZER = FTS_TOKENIZER_SQL[DEFAULT_FTS_TOKENIZER]

export interface MigrationOptions {
  readonly ftsTokenizer?: FtsTokenizer
  /** Verify Drizzle schema after migration. Remote replicas verify after sync. */
  readonly verifySchema?: boolean
}

const hasColumn = (sqlite: MigratableDatabase, table: string, column: string): boolean =>
  sqlite
    .prepare(`PRAGMA table_info(${table})`)
    .all()
    .some((row) => (row as { name?: string }).name?.toLowerCase() === column.toLowerCase())

const addColumn = (sqlite: MigratableDatabase, table: string, column: string, definition: string): boolean => {
  if (!hasColumn(sqlite, table, column)) {
    sqlite.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition};`)
    return true
  }
  return false
}

const assertSchemaMatchesDatabase = (sqlite: MigratableDatabase): void => {
  type ConfigTable = Parameters<typeof getTableConfig>[0]
  for (const candidate of Object.values(drizzleSchema)) {
    let config: ReturnType<typeof getTableConfig>
    try {
      config = getTableConfig(candidate as ConfigTable)
    } catch {
      continue
    }
    if (!config.name || !config.columns.length) continue
    const existingColumns = new Set(
      sqlite.prepare(`PRAGMA table_info("${config.name}")`).all()
        .map((row) => (row as { name?: string }).name?.toLowerCase())
        .filter((name): name is string => Boolean(name)),
    )
    const missingColumns = config.columns.map((column) => column.name).filter((name) => !existingColumns.has(name.toLowerCase()))
    if (missingColumns.length) {
      throw new Error(`Database schema drift: ${config.name} is missing columns ${missingColumns.join(', ')}`)
    }
    const existingIndexes = new Set(
      sqlite.prepare(`PRAGMA index_list("${config.name}")`).all()
        .map((row) => (row as { name?: string }).name)
        .filter((name): name is string => Boolean(name)),
    )
    const missingIndexes = config.indexes.map((index) => index.config.name).filter((name) => !existingIndexes.has(name))
    if (missingIndexes.length) {
      throw new Error(`Database index drift: ${config.name} is missing indexes ${missingIndexes.join(', ')}`)
    }
  }
}

const sqlString = (value: string): string => `'${value.replace(/'/g, "''")}'`

const slugifyPathSegment = (value: string): string =>
  value
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, '-')
    .replace(/-{2,}/g, '-')
    .replace(/^-+|-+$/g, '')

const normalizePathLike = (value: unknown): string => {
  const path = typeof value === 'string' ? value : ''
  return path.split('/').map(slugifyPathSegment).filter(Boolean).join('/')
}

const normalizeLabelLike = (value: unknown): string => slugifyPathSegment(typeof value === 'string' ? value : '')

const migrateLegacyAutomationRules = (sqlite: MigratableDatabase): void => {
  const rows = sqlite
    .prepare("SELECT id, config FROM automation_rules WHERE type = 'page-updated-metadata'")
    .all() as Array<{ id?: unknown; config?: unknown }>
  for (const row of rows) {
    if (typeof row.id !== 'string' || typeof row.config !== 'string') continue
    let parsed: Record<string, unknown>
    try {
      parsed = JSON.parse(row.config) as Record<string, unknown>
    } catch {
      parsed = {}
    }
    const pathPrefix = normalizePathLike(parsed.pathPrefix)
    const label = normalizeLabelLike(parsed.label)
    const status = typeof parsed.status === 'string' ? parsed.status : undefined
    const actions: Record<string, unknown> = {}
    if (label) actions.addLabel = label
    if (status) actions.setStatus = status
    const config = {
      trigger: 'page.updated',
      conditions: pathPrefix ? { pathPrefix } : {},
      actions: Object.keys(actions).length ? actions : { addLabel: 'invalid' },
    }
    sqlite.exec(`
      UPDATE automation_rules
      SET type = 'event-rule',
          config = ${sqlString(JSON.stringify(config))}
      WHERE id = ${sqlString(row.id)};
    `)
  }
}

const createSearchTable = (sqlite: MigratableDatabase, ftsTokenizer: string): void => {
  sqlite.exec(`
    CREATE VIRTUAL TABLE IF NOT EXISTS pages_fts USING fts5(
      page_id UNINDEXED,
      title,
      description,
      content,
      comments,
      assets,
      tokenize = '${ftsTokenizer}'
    );
  `)
}

const populateSearchTable = (sqlite: MigratableDatabase): void => {
  sqlite.exec(`
    DELETE FROM pages_fts;
    INSERT INTO pages_fts(page_id, title, description, content, comments, assets)
    SELECT
      p.id,
      p.title,
      p.description,
      p.content,
      coalesce((
        SELECT group_concat(pc.body, char(10))
        FROM page_comments pc
        WHERE pc.page_id = p.id
      ), ''),
      coalesce((
        SELECT group_concat(trim(a.filename || ' ' || a.folder), char(10))
        FROM assets a
        WHERE a.deleted_at IS NULL
          AND (
            p.content LIKE '%' || a.storage_name || '%'
            OR p.content LIKE '%' || a.filename || '%'
          )
      ), '')
    FROM pages p
    WHERE p.lifecycle = 'active';
  `)
}

export const runMigrations = (sqlite: MigratableDatabase, options: MigrationOptions = {}): void => {
  const ftsTokenizer = FTS_TOKENIZER_SQL[options.ftsTokenizer ?? DEFAULT_FTS_TOKENIZER]

  sqlite.exec(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      version    INTEGER PRIMARY KEY,
      applied_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS users (
      id            TEXT PRIMARY KEY,
      email         TEXT NOT NULL UNIQUE,
      name          TEXT NOT NULL,
      password_hash TEXT NOT NULL,
      role          TEXT NOT NULL DEFAULT 'viewer',
      totp_secret   TEXT,
	      totp_enabled  INTEGER NOT NULL DEFAULT 0,
	      disabled_at   INTEGER,
	      token_invalid_before INTEGER NOT NULL DEFAULT 0,
	      email_verified_at INTEGER,
	      profile_bio TEXT NOT NULL DEFAULT '',
	      profile_cover_url TEXT NOT NULL DEFAULT '',
	      profile_links TEXT NOT NULL DEFAULT '[]',
	      profile_favorite_pages TEXT NOT NULL DEFAULT '[]',
	      created_at    INTEGER NOT NULL
	    );

    CREATE TABLE IF NOT EXISTS auth_accounts (
      id               TEXT PRIMARY KEY,
      user_id          TEXT NOT NULL,
      provider         TEXT NOT NULL,
      provider_subject TEXT NOT NULL,
      email            TEXT NOT NULL,
      created_at       INTEGER NOT NULL,
      updated_at       INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS auth_accounts_user_idx ON auth_accounts(user_id);
    CREATE INDEX IF NOT EXISTS auth_accounts_provider_idx ON auth_accounts(provider, provider_subject);

	    CREATE TABLE IF NOT EXISTS oauth_states (
	      state          TEXT PRIMARY KEY,
	      provider       TEXT NOT NULL,
	      nonce          TEXT NOT NULL,
      code_verifier  TEXT NOT NULL,
      redirect_after TEXT,
      expires_at     INTEGER NOT NULL,
	      created_at     INTEGER NOT NULL
	    );

	    CREATE TABLE IF NOT EXISTS password_resets (
	      token      TEXT PRIMARY KEY,
	      user_id    TEXT NOT NULL,
	      expires_at INTEGER NOT NULL,
	      created_at INTEGER NOT NULL
	    );
	    CREATE INDEX IF NOT EXISTS password_resets_user_idx ON password_resets(user_id);
	    CREATE INDEX IF NOT EXISTS password_resets_expires_idx ON password_resets(expires_at);

	    CREATE TABLE IF NOT EXISTS email_verifications (
	      token      TEXT PRIMARY KEY,
	      user_id    TEXT NOT NULL,
	      email      TEXT NOT NULL,
	      expires_at INTEGER NOT NULL,
	      created_at INTEGER NOT NULL
	    );
	    CREATE INDEX IF NOT EXISTS email_verifications_user_idx ON email_verifications(user_id);
	    CREATE INDEX IF NOT EXISTS email_verifications_expires_idx ON email_verifications(expires_at);

	    CREATE TABLE IF NOT EXISTS passkeys (
      id           TEXT PRIMARY KEY,
      user_id      TEXT NOT NULL,
      name         TEXT NOT NULL,
      public_key   TEXT NOT NULL,
      counter      INTEGER NOT NULL DEFAULT 0,
      transports   TEXT NOT NULL DEFAULT '[]',
      device_type  TEXT NOT NULL DEFAULT 'unknown',
      backed_up    INTEGER NOT NULL DEFAULT 0,
      created_at   INTEGER NOT NULL,
      last_used_at INTEGER
    );
    CREATE INDEX IF NOT EXISTS passkeys_user_idx ON passkeys(user_id);

    CREATE TABLE IF NOT EXISTS totp_recovery_codes (
      id         TEXT PRIMARY KEY,
      user_id    TEXT NOT NULL,
      code_hash  TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      used_at    INTEGER
    );
    CREATE INDEX IF NOT EXISTS totp_recovery_codes_user_idx ON totp_recovery_codes(user_id);
    CREATE INDEX IF NOT EXISTS totp_recovery_codes_used_idx ON totp_recovery_codes(used_at);

    CREATE TABLE IF NOT EXISTS webauthn_challenges (
      challenge  TEXT PRIMARY KEY,
      user_id    TEXT,
      purpose    TEXT NOT NULL,
      expires_at INTEGER NOT NULL,
      created_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS webauthn_challenges_user_idx ON webauthn_challenges(user_id);
    CREATE INDEX IF NOT EXISTS webauthn_challenges_expires_idx ON webauthn_challenges(expires_at);

    CREATE TABLE IF NOT EXISTS api_keys (
      id           TEXT PRIMARY KEY,
      name         TEXT NOT NULL,
      key_hash     TEXT NOT NULL UNIQUE,
      role         TEXT NOT NULL DEFAULT 'viewer',
      expires_at   INTEGER,
      last_used_at INTEGER,
      revoked_at   INTEGER,
      created_at   INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS api_keys_hash_idx ON api_keys(key_hash);
    CREATE INDEX IF NOT EXISTS api_keys_expires_idx ON api_keys(expires_at);
    CREATE INDEX IF NOT EXISTS api_keys_revoked_idx ON api_keys(revoked_at);

    CREATE TABLE IF NOT EXISTS personal_api_keys (
      id           TEXT PRIMARY KEY,
      user_id      TEXT NOT NULL,
      name         TEXT NOT NULL,
      key_hash     TEXT NOT NULL UNIQUE,
      scopes       TEXT NOT NULL,
      expires_at   INTEGER,
      last_used_at INTEGER,
      revoked_at   INTEGER,
      issued_at    INTEGER NOT NULL,
      created_at   INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS personal_api_keys_user_idx ON personal_api_keys(user_id);

    CREATE TABLE IF NOT EXISTS idempotency_keys (
      id           TEXT PRIMARY KEY,
      request_hash TEXT NOT NULL,
      result       TEXT,
      created_at   INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idempotency_keys_created_idx ON idempotency_keys(created_at);

    CREATE TABLE IF NOT EXISTS groups (
      id          TEXT PRIMARY KEY,
      key         TEXT NOT NULL UNIQUE,
      name        TEXT NOT NULL,
      description TEXT NOT NULL DEFAULT '',
      created_at  INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS group_memberships (
      id         TEXT PRIMARY KEY,
      user_id    TEXT NOT NULL,
      group_id   TEXT NOT NULL,
      created_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS group_memberships_user_idx ON group_memberships(user_id);
    CREATE INDEX IF NOT EXISTS group_memberships_group_idx ON group_memberships(group_id);

    CREATE TABLE IF NOT EXISTS permission_grants (
      id           TEXT PRIMARY KEY,
      subject_type TEXT NOT NULL,
      subject_id   TEXT,
      action       TEXT NOT NULL,
      effect       TEXT NOT NULL,
      created_at   INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS permission_grants_subject_idx ON permission_grants(subject_type, subject_id);

    CREATE TABLE IF NOT EXISTS page_rules (
      id           TEXT PRIMARY KEY,
      subject_type TEXT NOT NULL,
      subject_id   TEXT,
      action       TEXT NOT NULL,
      effect       TEXT NOT NULL,
      matcher      TEXT NOT NULL,
      pattern      TEXT NOT NULL,
      created_at   INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS page_rules_subject_idx ON page_rules(subject_type, subject_id);
    CREATE INDEX IF NOT EXISTS page_rules_pattern_idx ON page_rules(pattern);

    CREATE TABLE IF NOT EXISTS pages (
      id            TEXT PRIMARY KEY,
      path          TEXT NOT NULL UNIQUE,
      title         TEXT NOT NULL,
      description   TEXT NOT NULL DEFAULT '',
      icon          TEXT NOT NULL DEFAULT '',
      cover_url     TEXT NOT NULL DEFAULT '',
      cover_position TEXT NOT NULL DEFAULT 'center',
      content       TEXT NOT NULL DEFAULT '',
      rendered_html TEXT NOT NULL DEFAULT '',
      toc           TEXT NOT NULL DEFAULT '[]',
      content_type  TEXT NOT NULL DEFAULT 'markdown',
      lifecycle     TEXT NOT NULL DEFAULT 'active',
      status        TEXT NOT NULL DEFAULT 'draft',
      labels        TEXT NOT NULL DEFAULT '[]',
      owner_id      TEXT,
      review_at     INTEGER,
      nav_order     INTEGER,
      pinned        INTEGER NOT NULL DEFAULT 0,
      space_key     TEXT NOT NULL DEFAULT 'main',
      locale        TEXT NOT NULL DEFAULT 'und',
      author_id     TEXT,
      created_at    INTEGER NOT NULL,
      updated_at    INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS pages_updated_idx ON pages(updated_at);
    CREATE INDEX IF NOT EXISTS pages_nav_idx ON pages(pinned, nav_order, path);

    CREATE TABLE IF NOT EXISTS page_revisions (
      id          TEXT PRIMARY KEY,
      page_id     TEXT NOT NULL,
      path        TEXT NOT NULL,
      title       TEXT NOT NULL,
      description TEXT NOT NULL DEFAULT '',
      content     TEXT NOT NULL DEFAULT '',
      author_id   TEXT,
      action      TEXT NOT NULL,
      created_at  INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS revisions_page_idx ON page_revisions(page_id);
    CREATE INDEX IF NOT EXISTS revisions_created_idx ON page_revisions(created_at);

    CREATE TABLE IF NOT EXISTS page_reviews (
      id                 TEXT PRIMARY KEY,
      page_id            TEXT NOT NULL,
      number             INTEGER NOT NULL,
      revision_id        TEXT NOT NULL,
      step               TEXT NOT NULL,
      version            INTEGER NOT NULL,
      required_approvals INTEGER NOT NULL,
      separate_duties    INTEGER NOT NULL,
      valid_days         INTEGER,
      remind_days        INTEGER NOT NULL,
      submitted_by       TEXT NOT NULL,
      submitted_at       INTEGER NOT NULL,
      page_version       INTEGER NOT NULL,
      message            TEXT NOT NULL,
      decided_at         INTEGER,
      expires_at         INTEGER
    );
    CREATE INDEX IF NOT EXISTS page_reviews_page_idx ON page_reviews(page_id, number);
    CREATE INDEX IF NOT EXISTS page_reviews_step_idx ON page_reviews(step);
    CREATE INDEX IF NOT EXISTS page_reviews_revision_idx ON page_reviews(revision_id);

    CREATE TABLE IF NOT EXISTS page_review_people (
      review_id    TEXT NOT NULL,
      role         TEXT NOT NULL,
      subject_type TEXT NOT NULL,
      subject_id   TEXT NOT NULL,
      PRIMARY KEY (review_id, role, subject_type, subject_id)
    );

    CREATE TABLE IF NOT EXISTS page_review_decisions (
      review_id  TEXT NOT NULL,
      user_id    TEXT NOT NULL,
      decision   TEXT NOT NULL,
      comment    TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      PRIMARY KEY (review_id, user_id, decision)
    );

    CREATE TABLE IF NOT EXISTS page_review_reminders (
      review_id    TEXT NOT NULL,
      kind         TEXT NOT NULL,
      due_at       INTEGER NOT NULL,
      claimed_at   INTEGER NOT NULL,
      published_at INTEGER,
      PRIMARY KEY (review_id, kind, due_at)
    );
    CREATE INDEX IF NOT EXISTS page_review_reminders_published_idx ON page_review_reminders(published_at);

    CREATE TABLE IF NOT EXISTS page_text_authors (
      page_id    TEXT NOT NULL,
      user_id    TEXT NOT NULL,
      changed_at INTEGER NOT NULL,
      PRIMARY KEY (page_id, user_id)
    );

    CREATE TABLE IF NOT EXISTS page_metadata_revisions (
      revision_id TEXT PRIMARY KEY,
      page_id     TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS page_metadata_revisions_page_idx ON page_metadata_revisions(page_id);

    CREATE TABLE IF NOT EXISTS review_policies (
      id                 TEXT PRIMARY KEY,
      path_prefix        TEXT NOT NULL UNIQUE,
      required_approvals INTEGER NOT NULL,
      separate_duties    INTEGER NOT NULL,
      reviewers          TEXT NOT NULL,
      valid_days         INTEGER,
      remind_days        INTEGER NOT NULL,
      created_at         INTEGER NOT NULL,
      updated_at         INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS page_external_reviews (
      id          TEXT PRIMARY KEY,
      page_id     TEXT NOT NULL,
      origin      TEXT NOT NULL,
      text_hash   TEXT NOT NULL,
      data        TEXT NOT NULL,
      imported_by TEXT,
      imported_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS page_external_reviews_page_idx ON page_external_reviews(page_id);

    CREATE TABLE IF NOT EXISTS page_comments (
      id          TEXT PRIMARY KEY,
      page_id     TEXT NOT NULL,
      path        TEXT NOT NULL,
      body        TEXT NOT NULL,
      author_id   TEXT,
      resolved_at INTEGER,
      created_at  INTEGER NOT NULL,
      updated_at  INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS comments_page_idx ON page_comments(page_id);
    CREATE INDEX IF NOT EXISTS comments_path_idx ON page_comments(path);

    CREATE TABLE IF NOT EXISTS page_comment_anchors (
      comment_id TEXT PRIMARY KEY,
      page_id    TEXT NOT NULL,
      anchor_id  TEXT NOT NULL,
      kind       TEXT NOT NULL,
      quote      TEXT NOT NULL,
      exact      TEXT NOT NULL,
      prefix     TEXT NOT NULL,
      suffix     TEXT NOT NULL,
      block_text TEXT NOT NULL,
      position   INTEGER NOT NULL,
      lost       INTEGER NOT NULL,
      version    INTEGER NOT NULL,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS page_comment_anchors_page_idx ON page_comment_anchors(page_id);

    CREATE TABLE IF NOT EXISTS page_comment_replies (
      comment_id TEXT PRIMARY KEY,
      thread_id  TEXT NOT NULL,
      page_id    TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS page_comment_replies_thread_idx ON page_comment_replies(thread_id);
    CREATE INDEX IF NOT EXISTS page_comment_replies_page_idx ON page_comment_replies(page_id);

    CREATE TABLE IF NOT EXISTS page_comment_sources (
      comment_id  TEXT PRIMARY KEY,
      page_id     TEXT NOT NULL,
      author_name TEXT,
      imported_by TEXT,
      imported_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS page_comment_sources_page_idx ON page_comment_sources(page_id);

    CREATE TABLE IF NOT EXISTS page_watchers (
      user_id   TEXT NOT NULL,
      path      TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      PRIMARY KEY (user_id, path)
    );
    CREATE INDEX IF NOT EXISTS page_watchers_path_idx ON page_watchers(path);

    CREATE TABLE IF NOT EXISTS notifications (
      id         TEXT PRIMARY KEY,
      user_id    TEXT NOT NULL,
      kind       TEXT NOT NULL,
      path       TEXT,
      message    TEXT NOT NULL,
      payload    TEXT NOT NULL DEFAULT '{}',
      read_at    INTEGER,
      created_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS notifications_user_idx ON notifications(user_id, created_at);
    CREATE INDEX IF NOT EXISTS notifications_unread_idx ON notifications(user_id, read_at);

    CREATE TABLE IF NOT EXISTS page_analytics (
      path           TEXT PRIMARY KEY,
      views          INTEGER NOT NULL DEFAULT 0,
      last_viewed_at INTEGER
    );

    CREATE TABLE IF NOT EXISTS page_redirects (
      from_path  TEXT PRIMARY KEY,
      to_path    TEXT NOT NULL,
      created_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS page_shares (
      token      TEXT PRIMARY KEY,
      path       TEXT NOT NULL,
      created_by TEXT NOT NULL,
      expires_at INTEGER,
      revoked_at INTEGER,
      created_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS page_shares_path_idx ON page_shares(path);
    CREATE INDEX IF NOT EXISTS page_shares_created_by_idx ON page_shares(created_by);

    CREATE TABLE IF NOT EXISTS page_restrictions (
      id         TEXT PRIMARY KEY,
      path       TEXT NOT NULL,
      scope      TEXT NOT NULL,
      members    TEXT NOT NULL,
      created_by TEXT,
      created_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS page_restrictions_path_idx ON page_restrictions(path);

    CREATE TABLE IF NOT EXISTS page_share_options (
      token            TEXT PRIMARY KEY,
      include_subpages INTEGER NOT NULL,
      allow_indexing   INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS page_share_exclusions (
      token   TEXT NOT NULL,
      page_id TEXT NOT NULL,
      PRIMARY KEY (token, page_id)
    );

    CREATE TABLE IF NOT EXISTS page_templates (
      id          TEXT PRIMARY KEY,
      name        TEXT NOT NULL,
      description TEXT NOT NULL DEFAULT '',
      icon        TEXT NOT NULL DEFAULT '',
      content     TEXT NOT NULL DEFAULT '',
      metadata    TEXT NOT NULL DEFAULT '{}',
      created_by  TEXT,
      created_at  INTEGER NOT NULL,
      updated_at  INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS page_templates_name_idx ON page_templates(name);
    CREATE INDEX IF NOT EXISTS page_templates_updated_idx ON page_templates(updated_at);

    CREATE TABLE IF NOT EXISTS site_settings (
      key        TEXT PRIMARY KEY,
      value      TEXT NOT NULL,
      updated_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS user_preferences (
      user_id    TEXT NOT NULL,
      key        TEXT NOT NULL,
      value      TEXT NOT NULL,
      updated_at INTEGER NOT NULL,
      PRIMARY KEY(user_id, key)
    );
    CREATE INDEX IF NOT EXISTS user_preferences_user_idx ON user_preferences(user_id);

    CREATE TABLE IF NOT EXISTS link_previews (
      url          TEXT PRIMARY KEY,
      kind         TEXT NOT NULL,
      provider     TEXT NOT NULL DEFAULT '',
      title        TEXT NOT NULL DEFAULT '',
      description  TEXT NOT NULL DEFAULT '',
      image        TEXT,
      author       TEXT,
      site_name    TEXT,
      content_type TEXT,
      data         TEXT NOT NULL DEFAULT '{}',
      fetched_at   INTEGER NOT NULL,
      expires_at   INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS link_previews_expires_idx ON link_previews(expires_at);
    CREATE INDEX IF NOT EXISTS link_previews_kind_idx ON link_previews(kind);

    CREATE TABLE IF NOT EXISTS assets (
      id         TEXT PRIMARY KEY,
      filename   TEXT NOT NULL,
      storage_name TEXT NOT NULL DEFAULT '',
      folder     TEXT NOT NULL DEFAULT '',
      mime       TEXT NOT NULL,
      size       INTEGER NOT NULL,
      author_id  TEXT,
      created_at INTEGER NOT NULL,
      deleted_at INTEGER
    );

    CREATE TABLE IF NOT EXISTS page_asset_refs (
      page_id  TEXT NOT NULL,
      asset_id TEXT NOT NULL,
      PRIMARY KEY (page_id, asset_id)
    );
    CREATE INDEX IF NOT EXISTS page_asset_refs_asset_idx ON page_asset_refs(asset_id);

    CREATE TABLE IF NOT EXISTS asset_texts (
      asset_id        TEXT PRIMARY KEY,
      state           TEXT NOT NULL,
      reason          TEXT,
      hash            TEXT,
      extractor       INTEGER NOT NULL,
      text            TEXT NOT NULL,
      characters      INTEGER NOT NULL,
      truncated       INTEGER NOT NULL,
      attempts        INTEGER NOT NULL,
      next_attempt_at INTEGER NOT NULL,
      claim_id        TEXT,
      updated_at      INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS asset_texts_due_idx ON asset_texts(state, next_attempt_at);

    CREATE TABLE IF NOT EXISTS wiki_events (
      id         INTEGER PRIMARY KEY AUTOINCREMENT,
      source_id  TEXT NOT NULL,
      event_type TEXT NOT NULL,
      action     TEXT NOT NULL,
      path       TEXT NOT NULL,
      from_path  TEXT,
      created_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS wiki_events_id_idx ON wiki_events(id);

    CREATE TABLE IF NOT EXISTS collab_sessions (
      path      TEXT PRIMARY KEY,
      id        TEXT NOT NULL,
      active_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS collab_changes (
      id         INTEGER PRIMARY KEY AUTOINCREMENT,
      session_id TEXT NOT NULL,
      source_id  TEXT NOT NULL,
      kind       TEXT NOT NULL,
      data       TEXT NOT NULL,
      created_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS collab_changes_session_idx ON collab_changes(session_id, id);

    CREATE TABLE IF NOT EXISTS bases (
      id             TEXT PRIMARY KEY,
      page_id        TEXT NOT NULL,
      name           TEXT NOT NULL,
      description    TEXT NOT NULL,
      kind           TEXT NOT NULL,
      lifecycle      TEXT NOT NULL,
      schema_version INTEGER NOT NULL,
      created_by     TEXT,
      created_at     INTEGER NOT NULL,
      updated_at     INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS bases_page_idx ON bases(page_id);

    CREATE TABLE IF NOT EXISTS base_properties (
      id         TEXT PRIMARY KEY,
      base_id    TEXT NOT NULL,
      name       TEXT NOT NULL,
      type       TEXT NOT NULL,
      config     TEXT NOT NULL,
      position   TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS base_properties_base_idx ON base_properties(base_id);

    CREATE TABLE IF NOT EXISTS base_views (
      id         TEXT PRIMARY KEY,
      base_id    TEXT NOT NULL,
      page_id    TEXT,
      name       TEXT NOT NULL,
      type       TEXT NOT NULL,
      config     TEXT NOT NULL,
      position   TEXT NOT NULL,
      version    INTEGER NOT NULL,
      created_by TEXT,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS base_views_base_idx ON base_views(base_id);

    CREATE TABLE IF NOT EXISTS base_rows (
      page_id    TEXT PRIMARY KEY,
      base_id    TEXT NOT NULL,
      position   TEXT NOT NULL,
      version    INTEGER NOT NULL,
      updated_by TEXT,
      updated_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS base_rows_order_idx ON base_rows(base_id, position, page_id);

    CREATE TABLE IF NOT EXISTS base_cells (
      row_id      TEXT NOT NULL,
      property_id TEXT NOT NULL,
      value       TEXT NOT NULL,
      PRIMARY KEY (row_id, property_id)
    );
    CREATE INDEX IF NOT EXISTS base_cells_property_idx ON base_cells(property_id);

    CREATE TABLE IF NOT EXISTS base_links (
      property_id TEXT NOT NULL,
      row_id      TEXT NOT NULL,
      target_id   TEXT NOT NULL,
      PRIMARY KEY (property_id, row_id, target_id)
    );
    CREATE INDEX IF NOT EXISTS base_links_row_idx ON base_links(row_id);
    CREATE INDEX IF NOT EXISTS base_links_target_idx ON base_links(target_id);

    CREATE TABLE IF NOT EXISTS base_settings (
      base_id          TEXT PRIMARY KEY,
      locked           INTEGER NOT NULL,
      default_template TEXT
    );

    CREATE TABLE IF NOT EXISTS base_row_layouts (
      base_id TEXT PRIMARY KEY,
      layout  TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS base_templates (
      id         TEXT PRIMARY KEY,
      base_id    TEXT NOT NULL,
      name       TEXT NOT NULL,
      title      TEXT NOT NULL,
      content    TEXT NOT NULL,
      cells      TEXT NOT NULL,
      position   TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS base_templates_base_idx ON base_templates(base_id);

    CREATE TABLE IF NOT EXISTS base_forms (
      view_id         TEXT PRIMARY KEY,
      base_id         TEXT NOT NULL,
      token           TEXT NOT NULL UNIQUE,
      audience        TEXT NOT NULL,
      owner_id        TEXT NOT NULL,
      approved        TEXT NOT NULL,
      submissions     INTEGER NOT NULL,
      max_submissions INTEGER NOT NULL,
      created_at      INTEGER NOT NULL,
      updated_at      INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS base_forms_base_idx ON base_forms(base_id);

    CREATE TABLE IF NOT EXISTS base_automations (
      id         TEXT PRIMARY KEY,
      base_id    TEXT NOT NULL,
      name       TEXT NOT NULL,
      enabled    INTEGER NOT NULL,
      config     TEXT NOT NULL,
      owner_id   TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS base_automations_base_idx ON base_automations(base_id);

    CREATE TABLE IF NOT EXISTS base_automation_runs (
      id              TEXT PRIMARY KEY,
      automation_id   TEXT NOT NULL,
      base_id         TEXT NOT NULL,
      row_id          TEXT NOT NULL,
      actor_id        TEXT,
      origin_id       TEXT NOT NULL,
      chain           TEXT NOT NULL,
      status          TEXT NOT NULL,
      attempts        INTEGER NOT NULL,
      done            INTEGER NOT NULL,
      next_attempt_at INTEGER,
      error_kind      TEXT,
      error           TEXT,
      created_at      INTEGER NOT NULL,
      updated_at      INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS base_automation_runs_base_idx ON base_automation_runs(base_id, created_at);
    CREATE INDEX IF NOT EXISTS base_automation_runs_due_idx ON base_automation_runs(next_attempt_at);
    CREATE INDEX IF NOT EXISTS base_automation_runs_origin_idx ON base_automation_runs(origin_id);

    CREATE TABLE IF NOT EXISTS search_outbox (
      id              INTEGER PRIMARY KEY AUTOINCREMENT,
      page_id         TEXT NOT NULL,
      operation       TEXT NOT NULL,
      enqueued_at     INTEGER NOT NULL,
      attempts        INTEGER NOT NULL DEFAULT 0,
      next_attempt_at INTEGER NOT NULL,
      last_error      TEXT
    );
    CREATE INDEX IF NOT EXISTS search_outbox_due_idx ON search_outbox(next_attempt_at);

    CREATE TABLE IF NOT EXISTS rate_limit_hits (
      bucket_key TEXT NOT NULL,
      hit_at     INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS rate_limit_hits_bucket_idx ON rate_limit_hits(bucket_key, hit_at);
    CREATE INDEX IF NOT EXISTS rate_limit_hits_time_idx ON rate_limit_hits(hit_at);

    CREATE TABLE IF NOT EXISTS realtime_tickets (
      ticket     TEXT PRIMARY KEY,
      user_id    TEXT NOT NULL,
      expires_at INTEGER NOT NULL,
      created_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS realtime_tickets_expires_idx ON realtime_tickets(expires_at);

    CREATE TABLE IF NOT EXISTS webhook_subscriptions (
      id          TEXT PRIMARY KEY,
      name        TEXT NOT NULL,
      target_url  TEXT NOT NULL,
      secret      TEXT NOT NULL,
      event_types TEXT NOT NULL,
      enabled     INTEGER NOT NULL DEFAULT 1,
      created_at  INTEGER NOT NULL,
      updated_at  INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS webhook_subscriptions_enabled_idx ON webhook_subscriptions(enabled);

    CREATE TABLE IF NOT EXISTS webhook_deliveries (
      id              TEXT PRIMARY KEY,
      subscription_id TEXT NOT NULL,
      event_id        TEXT NOT NULL,
      event_type      TEXT NOT NULL,
      payload         TEXT NOT NULL,
      status          TEXT NOT NULL DEFAULT 'pending',
      attempts        INTEGER NOT NULL DEFAULT 0,
      next_attempt_at INTEGER,
      response_status INTEGER,
      response_body   TEXT,
      error           TEXT,
      created_at      INTEGER NOT NULL,
      updated_at      INTEGER NOT NULL,
      delivered_at    INTEGER
    );
    CREATE INDEX IF NOT EXISTS webhook_deliveries_subscription_idx ON webhook_deliveries(subscription_id);
    CREATE INDEX IF NOT EXISTS webhook_deliveries_status_idx ON webhook_deliveries(status);
    CREATE INDEX IF NOT EXISTS webhook_deliveries_next_attempt_idx ON webhook_deliveries(next_attempt_at);

    CREATE TABLE IF NOT EXISTS automation_rules (
      id         TEXT PRIMARY KEY,
      name       TEXT NOT NULL,
      type       TEXT NOT NULL,
      enabled    INTEGER NOT NULL DEFAULT 1,
      priority   INTEGER NOT NULL DEFAULT 0,
      stop_on_match INTEGER NOT NULL DEFAULT 0,
      config     TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS automation_rules_enabled_idx ON automation_rules(enabled);
    CREATE INDEX IF NOT EXISTS automation_rules_type_idx ON automation_rules(type);
    CREATE INDEX IF NOT EXISTS automation_rules_order_idx ON automation_rules(enabled, priority, created_at);

    CREATE TABLE IF NOT EXISTS audit_log (
      id         INTEGER PRIMARY KEY AUTOINCREMENT,
      action     TEXT NOT NULL,
      user_id    TEXT,
      path       TEXT,
      data       TEXT NOT NULL DEFAULT '{}',
      created_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS audit_log_created_idx ON audit_log(created_at);
    CREATE INDEX IF NOT EXISTS audit_log_action_idx ON audit_log(action);
    CREATE INDEX IF NOT EXISTS audit_log_user_idx ON audit_log(user_id);

    CREATE TABLE IF NOT EXISTS spaces (
      key         TEXT PRIMARY KEY,
      name        TEXT NOT NULL,
      description TEXT NOT NULL DEFAULT '',
      icon        TEXT NOT NULL DEFAULT '',
      type        TEXT NOT NULL DEFAULT 'team',
      access      TEXT NOT NULL DEFAULT 'site',
      state       TEXT NOT NULL DEFAULT 'active',
      owner_id    TEXT,
      personal_of TEXT UNIQUE,
      settings    TEXT NOT NULL,
      position    INTEGER NOT NULL DEFAULT 0,
      version     INTEGER NOT NULL DEFAULT 1,
      created_by  TEXT,
      created_at  INTEGER NOT NULL,
      updated_at  INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS space_members (
      space_key    TEXT NOT NULL,
      subject_type TEXT NOT NULL,
      subject_id   TEXT NOT NULL,
      role         TEXT NOT NULL,
      added_by     TEXT,
      created_at   INTEGER NOT NULL,
      PRIMARY KEY (space_key, subject_type, subject_id)
    );

    CREATE TABLE IF NOT EXISTS migration_jobs (
      id               TEXT PRIMARY KEY,
      adapter          TEXT NOT NULL,
      adapter_version  INTEGER NOT NULL,
      name             TEXT NOT NULL,
      options          TEXT NOT NULL,
      phase            TEXT NOT NULL,
      status           TEXT NOT NULL,
      outcome          TEXT,
      source_key       TEXT NOT NULL,
      source_size      INTEGER NOT NULL,
      source_parts     TEXT NOT NULL,
      source_hash      TEXT,
      source           TEXT,
      fingerprint      TEXT,
      inventory        TEXT,
      checkpoint       TEXT,
      credentials      TEXT,
      reason           TEXT,
      message          TEXT,
      cancel_requested INTEGER NOT NULL,
      attempts         INTEGER NOT NULL,
      next_attempt_at  INTEGER NOT NULL,
      claim_id         TEXT,
      actor_id         TEXT,
      created_by       TEXT,
      created_at       INTEGER NOT NULL,
      updated_at       INTEGER NOT NULL,
      finished_at      INTEGER,
      cleaned_at       INTEGER
    );
    CREATE INDEX IF NOT EXISTS migration_jobs_due_idx ON migration_jobs(status, next_attempt_at);
    CREATE INDEX IF NOT EXISTS migration_jobs_fingerprint_idx ON migration_jobs(fingerprint);
    CREATE INDEX IF NOT EXISTS migration_jobs_created_idx ON migration_jobs(created_at);

    CREATE TABLE IF NOT EXISTS migration_items (
      id          TEXT PRIMARY KEY,
      job_id      TEXT NOT NULL,
      position    INTEGER NOT NULL,
      kind        TEXT NOT NULL,
      external_id TEXT NOT NULL,
      title       TEXT NOT NULL,
      url         TEXT,
      target_id   TEXT NOT NULL,
      target_path TEXT,
      data        TEXT NOT NULL,
      source_hash TEXT NOT NULL,
      size        INTEGER NOT NULL,
      issues      TEXT NOT NULL,
      issue_count INTEGER NOT NULL,
      fidelity    TEXT NOT NULL,
      included    INTEGER NOT NULL,
      action      TEXT NOT NULL,
      state       TEXT NOT NULL,
      reason      TEXT,
      message     TEXT,
      retryable   INTEGER NOT NULL,
      previous    TEXT,
      updated_at  INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS migration_items_order_idx ON migration_items(job_id, position);
    CREATE INDEX IF NOT EXISTS migration_items_state_idx ON migration_items(job_id, state, position);
    CREATE INDEX IF NOT EXISTS migration_items_path_idx ON migration_items(job_id, target_path);

    CREATE TABLE IF NOT EXISTS migration_log (
      id         INTEGER PRIMARY KEY AUTOINCREMENT,
      job_id     TEXT NOT NULL,
      level      TEXT NOT NULL,
      code       TEXT NOT NULL,
      message    TEXT NOT NULL,
      created_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS migration_log_job_idx ON migration_log(job_id, id);

    CREATE TABLE IF NOT EXISTS content_origins (
      id             TEXT PRIMARY KEY,
      source         TEXT NOT NULL,
      external_id    TEXT NOT NULL,
      kind           TEXT NOT NULL,
      target_id      TEXT NOT NULL,
      target_version INTEGER NOT NULL,
      source_hash    TEXT NOT NULL,
      applied_hash   TEXT NOT NULL,
      url            TEXT,
      metadata       TEXT NOT NULL,
      job_id         TEXT,
      imported_at    INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS content_origins_target_idx ON content_origins(target_id);

    CREATE TABLE IF NOT EXISTS external_identities (
      id          TEXT PRIMARY KEY,
      site        TEXT NOT NULL,
      external_id TEXT NOT NULL,
      name        TEXT NOT NULL,
      deactivated INTEGER NOT NULL,
      user_id     TEXT,
      mapped_by   TEXT,
      mapped_at   INTEGER,
      created_at  INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS external_groups (
      id          TEXT PRIMARY KEY,
      site        TEXT NOT NULL,
      external_id TEXT NOT NULL,
      name        TEXT NOT NULL,
      group_key   TEXT,
      mapped_by   TEXT,
      mapped_at   INTEGER,
      created_at  INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS content_attributions (
      id                TEXT PRIMARY KEY,
      kind              TEXT NOT NULL,
      ref_id            TEXT NOT NULL,
      page_id           TEXT NOT NULL,
      identity_id       TEXT,
      author_name       TEXT,
      source_created_at INTEGER,
      state_hash        TEXT,
      job_id            TEXT,
      created_at        INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS content_attributions_page_idx ON content_attributions(page_id);
    CREATE INDEX IF NOT EXISTS content_attributions_identity_idx ON content_attributions(identity_id);
    CREATE INDEX IF NOT EXISTS content_attributions_job_idx ON content_attributions(job_id);

    CREATE TABLE IF NOT EXISTS identity_exchanges (
      key        TEXT PRIMARY KEY,
      value      TEXT NOT NULL,
      expires_at INTEGER NOT NULL,
      created_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS identity_exchanges_expires_idx ON identity_exchanges(expires_at);

    CREATE TABLE IF NOT EXISTS provisioned_users (
      user_id        TEXT PRIMARY KEY,
      created_by     TEXT,
      deactivated_by TEXT,
      updated_at     INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS membership_claims (
      source     TEXT NOT NULL,
      user_id    TEXT NOT NULL,
      group_key  TEXT NOT NULL,
      managed    INTEGER NOT NULL,
      created_at INTEGER NOT NULL,
      PRIMARY KEY (source, user_id, group_key)
    );
    CREATE INDEX IF NOT EXISTS membership_claims_user_idx ON membership_claims(user_id, group_key);

    CREATE TABLE IF NOT EXISTS scim_users (
      user_id       TEXT PRIMARY KEY,
      user_name_key TEXT NOT NULL UNIQUE,
      user_name     TEXT NOT NULL,
      external_id   TEXT UNIQUE,
      data          TEXT NOT NULL,
      created_at    INTEGER NOT NULL,
      updated_at    INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS scim_groups (
      id           TEXT PRIMARY KEY,
      group_key    TEXT NOT NULL UNIQUE,
      display_name TEXT NOT NULL,
      display_key  TEXT NOT NULL UNIQUE,
      external_id  TEXT UNIQUE,
      created_at   INTEGER NOT NULL,
      updated_at   INTEGER NOT NULL,
      deleted_at   INTEGER
    );

    CREATE TABLE IF NOT EXISTS identity_link_requests (
      id               TEXT PRIMARY KEY,
      request_key      TEXT NOT NULL UNIQUE,
      provider         TEXT NOT NULL,
      provider_subject TEXT NOT NULL,
      email            TEXT NOT NULL,
      name             TEXT NOT NULL,
      user_id          TEXT NOT NULL,
      reason           TEXT NOT NULL,
      created_at       INTEGER NOT NULL,
      updated_at       INTEGER NOT NULL
    );
  `)

  // The words of attachments, already split by attachments/words.ts. The tokenizer
  // only has to keep them apart, so it does not follow the configured one. The id
  // is indexed too, because deleting by an unindexed column reads the whole table.
  // The prefix index keeps the first letters of a search from reading every word.
  sqlite.exec(`
    CREATE VIRTUAL TABLE IF NOT EXISTS asset_words USING fts5(
      asset_id, words, prefix = '1 2',
      tokenize = "unicode61 remove_diacritics 0 categories 'L* M* N*'"
    );
  `)

  // Full-text search index. Columns: page_id (returned, not searched), then
  // weighted title/summary/body plus lower-weight comment and asset metadata.
  createSearchTable(sqlite, ftsTokenizer)
  if (!hasColumn(sqlite, 'pages_fts', 'comments') || !hasColumn(sqlite, 'pages_fts', 'assets')) {
    sqlite.exec('DROP TABLE IF EXISTS pages_fts;')
    createSearchTable(sqlite, ftsTokenizer)
    populateSearchTable(sqlite)
  }

  addColumn(sqlite, 'pages', 'lifecycle', "TEXT NOT NULL DEFAULT 'active'")
  addColumn(sqlite, 'pages', 'status', "TEXT NOT NULL DEFAULT 'draft'")
  addColumn(sqlite, 'pages', 'labels', "TEXT NOT NULL DEFAULT '[]'")
  addColumn(sqlite, 'pages', 'icon', "TEXT NOT NULL DEFAULT ''")
  addColumn(sqlite, 'pages', 'cover_url', "TEXT NOT NULL DEFAULT ''")
  addColumn(sqlite, 'pages', 'cover_position', "TEXT NOT NULL DEFAULT 'center'")
  addColumn(sqlite, 'pages', 'owner_id', 'TEXT')
  addColumn(sqlite, 'pages', 'review_at', 'INTEGER')
  addColumn(sqlite, 'pages', 'publish_at', 'INTEGER')
  addColumn(sqlite, 'pages', 'nav_order', 'INTEGER')
  addColumn(sqlite, 'pages', 'pinned', 'INTEGER NOT NULL DEFAULT 0')
  addColumn(sqlite, 'pages', 'space_key', "TEXT NOT NULL DEFAULT 'main'")
  // Pages from before this column have its default, but belong to the space their path names.
  const firstSegment = "substr(path, 1, instr(path || '/', '/') - 1)"
  sqlite.exec(`UPDATE pages SET space_key = ${firstSegment} WHERE space_key <> ${firstSegment};`)
  addColumn(sqlite, 'pages', 'locale', "TEXT NOT NULL DEFAULT 'und'")
  sqlite.exec('CREATE INDEX IF NOT EXISTS pages_nav_idx ON pages(pinned, nav_order, path);')
  addColumn(sqlite, 'assets', 'storage_name', "TEXT NOT NULL DEFAULT ''")
  addColumn(sqlite, 'assets', 'folder', "TEXT NOT NULL DEFAULT ''")
  addColumn(sqlite, 'assets', 'deleted_at', 'INTEGER')
  addColumn(sqlite, 'users', 'totp_secret', 'TEXT')
  addColumn(sqlite, 'users', 'totp_enabled', 'INTEGER NOT NULL DEFAULT 0')
  addColumn(sqlite, 'users', 'disabled_at', 'INTEGER')
  addColumn(sqlite, 'users', 'token_invalid_before', 'INTEGER NOT NULL DEFAULT 0')
  const addedEmailVerifiedAt = addColumn(sqlite, 'users', 'email_verified_at', 'INTEGER')
  addColumn(sqlite, 'users', 'profile_bio', "TEXT NOT NULL DEFAULT ''")
  addColumn(sqlite, 'users', 'profile_cover_url', "TEXT NOT NULL DEFAULT ''")
  addColumn(sqlite, 'users', 'profile_links', "TEXT NOT NULL DEFAULT '[]'")
  addColumn(sqlite, 'users', 'profile_favorite_pages', "TEXT NOT NULL DEFAULT '[]'")
  addColumn(sqlite, 'link_previews', 'kind', "TEXT NOT NULL DEFAULT 'unfurl'")
  addColumn(sqlite, 'link_previews', 'provider', "TEXT NOT NULL DEFAULT ''")
  addColumn(sqlite, 'link_previews', 'title', "TEXT NOT NULL DEFAULT ''")
  addColumn(sqlite, 'link_previews', 'description', "TEXT NOT NULL DEFAULT ''")
  addColumn(sqlite, 'link_previews', 'image', 'TEXT')
  addColumn(sqlite, 'link_previews', 'author', 'TEXT')
  addColumn(sqlite, 'link_previews', 'site_name', 'TEXT')
  addColumn(sqlite, 'link_previews', 'content_type', 'TEXT')
  addColumn(sqlite, 'link_previews', 'data', "TEXT NOT NULL DEFAULT '{}'")
  addColumn(sqlite, 'link_previews', 'fetched_at', 'INTEGER NOT NULL DEFAULT 0')
  addColumn(sqlite, 'link_previews', 'expires_at', 'INTEGER NOT NULL DEFAULT 0')
  sqlite.exec('CREATE INDEX IF NOT EXISTS link_previews_expires_idx ON link_previews(expires_at);')
  sqlite.exec('CREATE INDEX IF NOT EXISTS link_previews_kind_idx ON link_previews(kind);')
  addColumn(sqlite, 'automation_rules', 'priority', 'INTEGER NOT NULL DEFAULT 0')
  addColumn(sqlite, 'automation_rules', 'stop_on_match', 'INTEGER NOT NULL DEFAULT 0')
  sqlite.exec('CREATE INDEX IF NOT EXISTS automation_rules_order_idx ON automation_rules(enabled, priority, created_at);')
  migrateLegacyAutomationRules(sqlite)
  // Existing accounts predate verification policy and are grandfathered once,
  // only when this migration actually introduces the column. Pending accounts
  // created after that must stay pending across restarts and search rebuilds.
  if (addedEmailVerifiedAt) {
    sqlite.exec('UPDATE users SET email_verified_at = created_at WHERE email_verified_at IS NULL;')
  }
  createAiTables(sqlite)
  sqlite.exec(`INSERT OR IGNORE INTO schema_migrations(version, applied_at) VALUES (1, ${Date.now()});`)
  if (options.verifySchema !== false) assertSchemaMatchesDatabase(sqlite)
}

export const verifyDatabaseSchema = (sqlite: MigratableDatabase): void => {
  assertSchemaMatchesDatabase(sqlite)
}

export const runMigrationsAtomically = (sqlite: MigratableDatabase, options: MigrationOptions = {}): void => {
  sqlite.exec('BEGIN IMMEDIATE;')
  try {
    runMigrations(sqlite, options)
    sqlite.exec('COMMIT;')
  } catch (error) {
    try {
      sqlite.exec('ROLLBACK;')
    } catch {
      /* preserve the migration error */
    }
    throw error
  }
}

/** Run migrations standalone: `bun src/db/migrate.ts`. */
if (import.meta.main) {
  const { loadEnv } = await import('../env.ts')
  const { createDb } = await import('./client.ts')
  const env = loadEnv()
  const db = createDb(env.database, { ftsTokenizer: env.search.ftsTokenizer })
  db.$client.close()
  const target =
    env.database.driver === 'sqlite'
      ? env.database.path
      : env.database.driver === 'libsql'
        ? env.database.replicaPath ?? env.database.url
        : env.database.url
  console.log(`✓ Migrations applied to ${target}`)
}
