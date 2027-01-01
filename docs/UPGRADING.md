<!-- i18n: language-switcher -->
[English](UPGRADING.md) | [日本語](UPGRADING.ja.md)

# Upgrading and rollback

## Image name since 1.0.35

Images are published as `ghcr.io/kawaii-wiki/kawaii-wiki.ts`. The former name,
`ghcr.io/hjosugi/kawaii-wiki.ts`, stops at 1.0.34, so its `:1` and `:latest` tags
no longer receive updates. Change the image name in your Compose file or
`docker run` command. The `/data` volume stays the same.

## Before upgrading

1. Read `CHANGELOG.md` and verify the target image tag.
2. Back up the active primary database **and** asset storage using the matching
   procedure below. Test the restore before proceeding.
3. Stop additional application instances so only one process performs startup
   migrations.
4. Pull and start the new image with the same persistent `/data` volume.
5. Check `/api/health`, which now performs a database query, then verify login,
   page read, asset access, and search. Check Admin → Backends for the active
   database, search index, retry backlog, and asset backend.

Schema migrations run automatically at startup and are verified against the
selected driver. Do not rely on a down migration: database rollback is
restore-based. Built-in and Elasticsearch search data are derived and can be
rebuilt from the primary database.

The first start with attachment text search reads the PDF and DOCX files that are
already in the wiki, one at a time in the background. Pages stay available
meanwhile; Admin → Attachment text shows how many files are waiting. See
[Text of attachments](CONFIGURATION.md#text-of-attachments) for its memory use and
how to switch it off.

### Spaces

The version with [spaces](SPACES.md) adds two empty tables at startup and leaves
the pages, their addresses, and their `spaceKey` as they are. The first path parts
that you use become spaces that are open to the site and have no members, so
everybody can read and edit what they could before.
Access changes only when somebody sets up a space. The one exception for
`spaceKey`: SQLite pages from before that field existed had `main` there and now
get the first part of their path.

- Personal spaces are off after an upgrade. Turn them on under **Spaces** in the
  administration.
- A public link stops working if another page has come to its path since somebody
  made it, or if its page was moved away and back. Until now, such a link opened
  whatever page was there. Make a new link where one is still needed.
- A site export contains the spaces with members and settings, but personal spaces
  only if you choose so. A database backup contains everything.
- An older version does not know about spaces: it would show the pages of
  members-only and personal spaces to everybody who can read the wiki. Do not start
  one on the upgraded database, not even together with the new version for a
  moment, once such a space exists. Restore the backup instead, as described under
  [Rollback](#rollback).

### Page restrictions and public links with subpages

The version with [page restrictions](PAGE_ACCESS.md) adds three empty tables at
startup. Who can read what stays as it is, and the public links that exist keep
opening their one page, without the pages below.

- The pages behind public links now tell search engines not to list them. Turn
  **Let search engines list it** on for a link that should be found.
- Requests through links are limited for each address; see
  [public links](PAGE_ACCESS.md#public-links). Behind a reverse proxy, check that
  `KAWAII_WIKI_TRUST_PROXY_HEADERS` is set as [configuration](CONFIGURATION.md) describes, or
  all readers count as one.
- A small preview of an uploaded image is no longer served from an address of its
  own that nothing in the wiki points to.
- An older version does not know about restrictions: it would show restricted
  pages to everybody who can read their space. Do not start one on the upgraded
  database, not even together with the new version for a moment, once a page is
  restricted. Restore the backup instead, as described under
  [Rollback](#rollback).

## Backup and restore matrix

Keep database and asset backups from the same maintenance window. A Git content
mirror and an Elasticsearch snapshot are not full wiki backups.

### SQLite and local libSQL

For SQLite, make an online backup and copy local assets:

```bash
sqlite3 /data/ts-wiki.sqlite ".backup '/backups/kawaii-wiki.sqlite'"
rsync -a /data/assets/ /backups/assets/
```

For a local libSQL file, stop all application instances before copying the
database file and its adjacent WAL/SHM files. Restore into an empty data
directory, keep the original permissions, and start the same image/config that
created the backup.

For remote libSQL/Turso, use the provider's backup, point-in-time recovery, or
export facility. `LIBSQL_REPLICA_PATH` and its `.bus-reader` file are caches,
not authoritative backups. After restoring the server, delete both on every
instance before starting it, since they are ahead of the restored data.

### PostgreSQL

Use a managed snapshot or `pg_dump --format=custom` with a credential service
file/secret injection. Test `pg_restore` into a separate empty database. Keep
the dump, the exact image tag, and the non-secret configuration together in the
recovery record.

### MySQL/MariaDB

Use a managed snapshot or `mysqldump --single-transaction --routines --triggers`
with credentials supplied by `--defaults-extra-file` or the platform secret
store. Test the dump by restoring it into a separate empty database.

MariaDB works from the version after 1.23.0. Up to 1.23.0 the server stops while
starting on it (`Function 'ngram' is not defined`). MariaDB has no `ngram`
parser, so text without spaces, such as Japanese, is found there by the slower
substring search.

### Local assets and R2

Local assets live under `DATA_DIR/assets` and must be copied with the database
backup. For R2, enable bucket versioning/retention where available and export or
replicate the bucket independently. The database contains asset metadata; R2
contains the bytes, so both are required for a complete restore.

`DATA_DIR/migrations`, or `migrations/` in the bucket, holds the files of
[import jobs](MIGRATION.md). It is not needed for a restore of the wiki. Without
it, a job that was being prepared stops and has to be created again, and one that
was being applied cannot write its remaining files.

## Moving SQLite to PostgreSQL or MySQL

`db:migrate-to` copies every canonical table from SQLite into a **fresh, empty**
PostgreSQL or MySQL database, rebuilds the target search index, and can verify
per-table row counts and checksums. It does not copy local/R2 asset bytes. The
text of attachments is not copied either: the target reads the files again.

1. Stop every application instance and back up the SQLite source and assets.
2. Create an empty target database and a least-privilege application account.
3. Set `DATABASE_DRIVER`, `DATABASE_URL`, `DATABASE_SSL`, and optionally
   `DATABASE_POOL_MAX` for the target in a maintenance shell.
4. Run dry-run, apply, then verify:

```bash
bun run db:migrate-to --to postgres --from /data/ts-wiki.sqlite --dry-run
bun run db:migrate-to --to postgres --from /data/ts-wiki.sqlite
bun run db:migrate-to --to postgres --from /data/ts-wiki.sqlite --verify
```

Use `--to mysql` with `DATABASE_DRIVER=mysql` for MySQL/MariaDB. The apply step
refuses a non-empty target. After verification, start exactly one application
instance on the target, check health/auth/pages/assets/search, and then restore
the normal replica count.

There is no automatic PostgreSQL ↔ MySQL migration or reverse migration to
SQLite/libSQL. Export a remote libSQL primary to a verified SQLite-compatible
file before using this command. Keep the source read-only and intact until the
new backend has passed a full backup/restore drill.

## Switching search backends

To enable Elasticsearch, back up the primary database, set `SEARCH_BACKEND` and
the `ELASTICSEARCH_*` variables, restart, then run the Admin search rebuild. The
rebuild writes a versioned index and atomically swaps the live alias. Monitor
pending/dead-letter outbox counts before declaring the switch complete.

To return to built-in search, set `SEARCH_BACKEND=fts5`, restart, and rebuild the
active built-in index from Admin. Elasticsearch can be removed after the
built-in results and ACL behavior are verified. It is always a derived copy;
database writes remain authoritative during an Elasticsearch outage.

## Secret handling

- Store `DATABASE_URL`, `LIBSQL_AUTH_TOKEN`, `ELASTICSEARCH_*` credentials,
  `R2_*` credentials, `JWT_SECRET`, and `KAWAII_WIKI_MIGRATION_SECRET` in the platform secret manager or mounted
  secret files. Never put real values in Git, Admin config templates, shell
  history, or issue logs.
- Use TLS for remote services and credentials restricted to the application
  database/schema, Elasticsearch index prefix, or R2 bucket.
- Rotate credentials after a suspected disclosure and before deleting the old
  backend. Keep backups encrypted and restrict restore permissions.

## Rollback

Application rollback is **restore-based**: stop the new image, restore the
pre-upgrade database and assets, then start the previous immutable image tag.
Do not point an older image at a database already migrated by a newer major or
minor release unless that changelog explicitly says it is supported.

CI takes this way back on SQLite, a libSQL server, PostgreSQL, MySQL and MariaDB
with every change: the previous release fills a wiki, the new code upgrades it,
the backup is restored, and the previous release has to answer as before and take
new writes. To run it yourself (Docker is needed for all but SQLite):

```bash
git fetch --tags
bun scripts/test-upgrade.ts postgres
```

It uses a database of its own, never yours. On MariaDB it compares the new code
with itself until there is a release that starts there.

Keep the old image and backup until the upgraded wiki has passed normal traffic
and a fresh post-upgrade backup has completed.

For a database-backend cutover, switching the environment variable back is safe
only while the old source has remained read-only. Once the new backend accepts
writes, stop traffic and restore a consistent backup; do not alternate between
divergent databases. A search-backend rollback does not roll back page data, but
the selected search index must be rebuilt after restart.

For the repository's Compose setup:

```bash
docker compose pull
docker compose up -d
```

The default `:1` tag follows compatible 1.x releases. Set
`KAWAII_WIKI_VERSION` to an exact version when every update must be approved
manually. Never run `docker compose down -v` during an update because `-v`
deletes the wiki data volume.
