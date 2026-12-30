<!-- i18n: language-switcher -->
[English](CONFIGURATION.md) | [日本語](CONFIGURATION.ja.md)

# Configuration reference

The server reads environment variables at startup. Values marked **bootstrap**
seed database-backed settings on first setup and can later be changed in Admin.
Secrets and infrastructure values remain environment-only. `KAWAII_WIKI_*` is
the preferred prefix; legacy `TS_WIKI_*` aliases remain accepted for 1.x.

## Core and database

| Variable | Default | Purpose |
| --- | --- | --- |
| `PORT` | `4000` | HTTP listen port |
| `NODE_ENV` | unset | Use `production` in deployments |
| `JWT_SECRET` | random per process outside production | Required in production; use at least 32 random bytes. The official Docker image generates and persists one in `/data/.jwt-secret` when omitted. |
| `KAWAII_WIKI_JWT_SECRET_FILE` | `/data/.jwt-secret` in Docker | File used by the Docker entrypoint when `JWT_SECRET` is omitted |
| `DATA_DIR` | `./data` | Runtime files and local assets |
| `WEB_DIST_DIR` | `apps/web/dist` | Built SPA directory |
| `DATABASE_DRIVER` | `sqlite` | `sqlite`, `libsql`, `postgres`, or `mysql` |
| `DATABASE_PATH` | `DATA_DIR/ts-wiki.sqlite` | SQLite file |
| `LIBSQL_URL` | unset | Local or remote libSQL URL |
| `LIBSQL_AUTH_TOKEN` | unset | Remote libSQL credential |
| `LIBSQL_REPLICA_PATH` | under `DATA_DIR` | Embedded replica file |
| `DATABASE_URL` | unset | Connection string for `postgres` or `mysql`, e.g. `postgres://user:pass@host:5432/db` or `mysql://user:pass@host:3306/db` |
| `DATABASE_SSL` | `false` | Postgres/MySQL TLS: `false`, `true` (verify the certificate), or `require` (enforce TLS without verifying the chain — managed providers) |
| `DATABASE_POOL_MAX` | driver default | Upper bound on pooled Postgres or MySQL connections |
| `KAWAII_WIKI_FTS_TOKENIZER` | `unicode61` | `unicode61` or `trigram`; back up before changing an existing index |

MySQL without TLS can fail to log in with `PUBLIC_KEY_RETRIEVAL_NOT_ALLOWED`,
typically after the MySQL server restarts, because the client no longer fetches
the server's RSA key over an unencrypted connection. Set `DATABASE_SSL` to
`true` or `require`. If TLS is not available, pin the server's key by adding
`?serverPublicKey=<URL-encoded PEM>` to `DATABASE_URL`. Adding
`?allowPublicKeyRetrieval=true` instead restores the old behaviour, which lets
anyone on the network path recover the database password.

## Search

| Variable | Default | Purpose |
| --- | --- | --- |
| `SEARCH_BACKEND` | `fts5` | `fts5` (the selected database's built-in index) or `elasticsearch` |
| `ELASTICSEARCH_URL` | unset | Elasticsearch base URL; required when `SEARCH_BACKEND=elasticsearch` |
| `ELASTICSEARCH_API_KEY` | unset | API key sent with the `ApiKey` authorization scheme |
| `ELASTICSEARCH_USERNAME`, `ELASTICSEARCH_PASSWORD` | unset | Basic-auth alternative when no API key is set |
| `ELASTICSEARCH_INDEX_PREFIX` | `kawaii-wiki` | Prefix for versioned indices and the live alias |

Elasticsearch is a derived index, not the source of truth. Existing pages must
be rebuilt from Admin after enabling it; page writes continue through the
database-backed retry outbox while the cluster is unavailable. Search ACLs are
applied inside Elasticsearch before totals, pagination, and highlighting.

### Text of attachments

| Variable | Default | Purpose |
| --- | --- | --- |
| `KAWAII_WIKI_ATTACHMENT_TEXT` | `true` | Read the text of PDF and DOCX files and search it; `false` leaves only file names searchable |
| `KAWAII_WIKI_ATTACHMENT_TEXT_TIMEOUT_MS` | `30000` | The longest that reading one file may take |
| `KAWAII_WIKI_ATTACHMENT_TEXT_MEMORY_MB` | `512` | The most memory that reading one file may use; enforced on Linux only |

The server reads one file at a time in a separate process, in the background. After
an upgrade it also reads the files that were uploaded before. A typical PDF needs
about 250 MB while it is read, so leave that much memory free next to the server,
or lower the limit: files that need more are then listed as over the limit.

These limits are fixed: files up to 50 MiB, the first 500,000 characters of a
file, and for DOCX 10,000 parts, 64 MiB unpacked, and an expansion of 250 times.
Admin → Attachment text shows the state of every file and the reason when one
could not be read, and can read files again.

Text in images, such as scanned pages, is not recognized. OCR is not included; a
scan is listed as "No text". To make it searchable, add a text layer with an OCR
program and upload the result.

The text is stored in the wiki's database, also with Elasticsearch.

### Import jobs

| Variable | Default | Purpose |
| --- | --- | --- |
| `KAWAII_WIKI_MIGRATION_MAX_SOURCE_MB` | `2048` | The largest archive that can be uploaded for an [import job](MIGRATION.md) |
| `KAWAII_WIKI_MIGRATION_MAX_EXPANDED_MB` | `10240` | All files of an archive together, unpacked |
| `KAWAII_WIKI_MIGRATION_MAX_ITEMS` | `100000` | Pages, files and other things in one job |
| `KAWAII_WIKI_MIGRATION_RETENTION_DAYS` | `30` | Days until the uploaded and staged content of an unused job is deleted; it cannot be rolled back afterwards |
| `KAWAII_WIKI_MIGRATION_REQUESTS_PER_SECOND` | `5` | Requests to a source that is read over HTTP |
| `KAWAII_WIKI_MIGRATION_ALLOW_PRIVATE` | `false` | Let import jobs read from addresses in private networks |
| `KAWAII_WIKI_MIGRATION_SECRET` | `JWT_SECRET` | Encrypts the credentials of a source. Without either, a source that needs credentials is refused |

The archive is uploaded in parts of 8 MiB, so a proxy in front of the wiki has to
accept requests of that size. Uploaded and staged files are in
`DATA_DIR/migrations`, or below `migrations/` in the R2 bucket. Leave about twice
the size of the unpacked archive free.

These limits are fixed: 5 MiB for the text of a page, a ratio of 200 between the
unpacked and packed size of a file, and 20 open jobs. A single file may be as
large as an ordinary upload. When the secret changes, jobs that still need their
credentials stop and have to be created again.

## AI

AI writing help, answers and search by meaning are off unless `KAWAII_WIKI_AI_PROVIDER` is set. See
[AI features](AI.md) for every `KAWAII_WIKI_AI_*` variable and for what is sent where.

## Authentication and policy

| Variable | Default | Purpose |
| --- | --- | --- |
| `KAWAII_WIKI_PUBLIC_ORIGIN` | local server URL | HTTPS public origin for redirects and passkeys |
| `PASSKEY_RP_ID` | public-origin host | WebAuthn relying-party ID |
| `KAWAII_WIKI_SITE_NAME` | `kawaii-wiki.ts` | Auth issuer/display name |
| `KAWAII_WIKI_PRIVATE` | `false` | **Bootstrap:** require login for wiki reads |
| `KAWAII_WIKI_REGISTRATION` | `open` | **Bootstrap:** `open` or `off` |
| `KAWAII_WIKI_REQUIRE_EMAIL_VERIFICATION` | `false` | **Bootstrap:** verify local email before login |
| `KAWAII_WIKI_REQUIRE_2FA` | `false` | **Bootstrap:** require TOTP or passkey |
| `KAWAII_WIKI_JWT_TTL_SECONDS` | `2592000` | **Bootstrap:** session lifetime |
| `KAWAII_WIKI_SEED_ADMIN_PASSWORD` | generated | Optional password used only by `db:seed` |

OIDC supports `OIDC_ENABLED`, `OIDC_PROVIDER_ID`, `OIDC_PROVIDER_LABEL`,
`OIDC_ISSUER`, `OIDC_CLIENT_ID`, `OIDC_CLIENT_SECRET`, `OIDC_REDIRECT_URI`,
`OIDC_SCOPES`, `OIDC_ALLOW_REGISTRATION`, `OIDC_EMAIL_DOMAINS`, and
`OIDC_DEFAULT_ROLE`. Repeat them as `OIDC_1_*`, `OIDC_2_*`, or use the JSON
array `KAWAII_WIKI_OIDC_PROVIDERS`.

SAML, LDAP and SCIM are set with `SAML_*`, `LDAP_*` and `SCIM_*` variables. See
[SAML, LDAP and SCIM](ENTERPRISE_AUTH.md).

Who can read and edit the pages of a space, and whether people can have a personal
space, is set in the interface and not with variables. See [Spaces](SPACES.md).

## Mail

| Variable | Default | Purpose |
| --- | --- | --- |
| `SMTP_URL` | unset | SMTP connection URL; required to send verification/recovery mail |
| `SMTP_FROM` | site-derived address | RFC 5322 From value |
| `KAWAII_WIKI_SMTP_TIMEOUT_MS` | `10000` | SMTP operation timeout |

## Assets, network, and webhooks

| Variable | Default | Purpose |
| --- | --- | --- |
| `ASSET_MAX_BYTES` | `26214400` | **Bootstrap:** upload limit |
| `ASSET_STORAGE` | `local` | `local` or `r2` |
| `ASSET_PUBLIC_BASE_URL` | unset | Optional external asset URL prefix |
| `R2_ACCOUNT_ID`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`, `R2_BUCKET` | unset | R2 credentials and bucket |
| `R2_ENDPOINT` | Cloudflare endpoint | Optional S3-compatible endpoint |
| `KAWAII_WIKI_CORS_ORIGINS` | same-origin in production | Comma-separated allowed browser origins |
| `KAWAII_WIKI_TRUST_PROXY_HEADERS` | `false` | Trust forwarding headers only behind a trusted proxy |
| `KAWAII_WIKI_WEBHOOK_ALLOW_PRIVATE` | `false` | Allow private/link-local webhook targets; dangerous outside trusted networks |
| `KAWAII_WIKI_WEBHOOK_MAX_ATTEMPTS` | `3` | Delivery attempts |
| `KAWAII_WIKI_WEBHOOK_BACKOFF_MS` | `60000,120000,240000,480000,900000` | Retry delays |
| `KAWAII_WIKI_WEBHOOK_MAX_RESPONSE_BYTES` | `2000` | Stored response prefix |
| `KAWAII_WIKI_WEBHOOK_MAX_ERROR_BYTES` | `1000` | Stored error prefix |

## Appearance, audit, realtime, and Git

Appearance bootstrap variables are `KAWAII_WIKI_SITE_TITLE`,
`KAWAII_WIKI_ACCENT_COLOR`, `KAWAII_WIKI_THEME`,
`KAWAII_WIKI_ALLOW_HEAD_INJECTION`, `KAWAII_WIKI_DEFAULT_LOCALE`,
`KAWAII_WIKI_TIMEZONE`, and `KAWAII_WIKI_DATE_FORMAT`.

The Draw.io editor and the sites that pages may show in a frame are settings in
**Admin → Appearance**, both empty by default; see
[Tables, columns, labels, cards and diagrams](BLOCKS.md). The server sends a
`Content-Security-Policy` header with the pages of the web app that limits frames
to the video players, the Draw.io editor and the listed hosts. It is not sent
while custom head HTML is in use, whose scripts may need other frames. A reverse
proxy that sets its own policy must allow the same frames.

Audit retention uses `KAWAII_WIKI_AUDIT_DB`,
`KAWAII_WIKI_AUDIT_RETENTION_DAYS`, and `KAWAII_WIKI_AUDIT_MAX_ROWS`.
Multi-instance realtime, including shared editing, uses `KAWAII_WIKI_EVENT_BUS`,
`KAWAII_WIKI_INSTANCE_ID`, and `KAWAII_WIKI_EVENT_POLL_MS`. See
[Multi-instance mode](DESIGN.md#multi-instance-mode).

Git mirroring uses `KAWAII_WIKI_GIT_ENABLED`, `KAWAII_WIKI_GIT_DIR`,
`KAWAII_WIKI_GIT_BRANCH`, `KAWAII_WIKI_GIT_REMOTE`,
`KAWAII_WIKI_GIT_REMOTE_URL`,
`KAWAII_WIKI_GIT_SOURCE_OF_TRUTH`,
`KAWAII_WIKI_GIT_AUTHOR_NAME`, `KAWAII_WIKI_GIT_AUTHOR_EMAIL`, and
`KAWAII_WIKI_GIT_SYNC_INTERVAL_MS`. By default Git is a content mirror. Set
`KAWAII_WIKI_GIT_SOURCE_OF_TRUTH=true` when the remote repository must be the
authoritative page set: startup then waits for Git, imports tracked Markdown,
and removes active database pages that are absent from the repository. Git is
still not a database backup.

The files hold every page except those in personal spaces. Drafts and the pages of
members-only spaces are included, so a public repository publishes them. `status: draft` and `publishAt: <ISO 8601 date>` in the front matter mark
pages that are not public yet. With Git as the source of truth, a new or changed
file without `status` is a published page. Otherwise such a file leaves the
status of the page as it is.

When the wiki and the remote changed the same text, the sync undoes the merge,
imports and pushes nothing, and shows the file names in the admin Git panel. To
resolve it, run `git pull --no-rebase` in `KAWAII_WIKI_GIT_DIR`, fix the files,
commit, and sync again.

Example for a public content repository:

```env
KAWAII_WIKI_GIT_ENABLED=true
KAWAII_WIKI_GIT_SOURCE_OF_TRUTH=false
KAWAII_WIKI_GIT_REMOTE_URL=https://github.com/OWNER/wiki-content.git
KAWAII_WIKI_GIT_BRANCH=main
KAWAII_WIKI_GIT_AUTHOR_NAME=Wiki Editor
KAWAII_WIKI_GIT_AUTHOR_EMAIL=wiki@example.com
KAWAII_WIKI_GIT_SYNC_INTERVAL_MS=300000
```

Never embed a personal access token in `KAWAII_WIKI_GIT_REMOTE_URL`. Configure
an SSH deploy key at the host/container level for private or writable remotes.
The admin Git panel shows status and performs an explicit sync after the service
has been redeployed with these settings.

Database URLs, libSQL tokens, Elasticsearch credentials, R2 keys, SMTP URLs,
OIDC client secrets, and `JWT_SECRET` are environment-only secrets. Supply them
through the deployment platform's secret manager or mounted secret files; do
not commit them, paste them into Admin, or include them in support logs. Use
TLS and least-privilege credentials scoped to the selected database, index
prefix, or R2 bucket. See [Upgrading and rollback](UPGRADING.md) before changing
an active backend.
