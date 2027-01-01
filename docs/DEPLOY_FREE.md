<!-- i18n: language-switcher -->
[English](DEPLOY_FREE.md) | [日本語](DEPLOY_FREE.ja.md)

# Publish for Free (Render + Neon)

Neither asks for a card, so nothing can be billed. The price is waiting: the
server sleeps after 15 minutes without a visit and takes a while to wake.

| Part | Service | Free allowance |
| --- | --- | --- |
| Server | [Render](https://render.com/docs/free) free web service | 750 hours a month, 512 MB, no disk |
| Database | [Neon](https://neon.com/docs/introduction/plans) Postgres | 1 GB, 100 compute hours a month |
| Attachments | [Neon object storage](https://neon.com/docs/storage/overview) | 5 GB |

## Steps

1. In Neon, create a project with **Object storage** turned on and one private
   bucket. Pick the Singapore region (`render.yaml` puts the server there; change
   both if your readers are elsewhere. Object storage is not in every region).
2. Open Deploy to Render:
   [render.com/deploy](https://render.com/deploy?repo=https://github.com/kawaii-wiki/kawaii-wiki.ts)
   and enter these. Neon shows all but the bucket name under **Connect**.

   | Name | Value in Neon |
   | --- | --- |
   | `DATABASE_URL` | Postgres database: the connection string, with **Connection pooling turned off** |
   | `R2_ENDPOINT` | Storage, `.env`: `AWS_ENDPOINT_URL_S3` |
   | `R2_ACCESS_KEY_ID` | Storage, `.env`: `AWS_ACCESS_KEY_ID` |
   | `R2_SECRET_ACCESS_KEY` | Storage, `.env`: `AWS_SECRET_ACCESS_KEY` |
   | `R2_BUCKET` | the name of your bucket |

3. **Register your account as soon as the site is up.** The first account becomes
   the administrator, whoever it is.
4. Under Environment, add `KAWAII_WIKI_PUBLIC_ORIGIN` with the address Render
   shows (`https://….onrender.com`). Passkeys, single sign-on and the links in
   mail need it.

## Good to Know

- When a free allowance of Render or Neon is used up, that part stops until the
  next month.
- A free Render service cannot send mail on ports 25, 465 or 587.
- To update, deploy the latest image again from the service page. The `:1` tag
  follows compatible 1.x releases.

## Other Services

Turso can take the place of Neon Postgres, and any S3-compatible storage with
path-style addresses, such as Cloudflare R2, that of Neon object storage. R2
asks for a payment method. The Turso connection is a libSQL embedded replica, which is
tested here against local libSQL only, not against Turso Cloud.

### Current Support

| Surface | Status |
| --- | --- |
| SQLite database | Supported and still the default via `DATABASE_DRIVER=sqlite`. |
| Local assets | Supported and still the default via `ASSET_STORAGE=local`. |
| R2 assets | Supported through the server asset storage adapter. |
| Local libSQL | Supported via `DATABASE_DRIVER=libsql` and a local `file:` or `:memory:` URL. |
| Turso/libSQL | Supported as a libSQL embedded replica: the server opens a local replica file and syncs it with the remote Turso URL. |
| PostgreSQL | Supported via `DATABASE_DRIVER=postgres` and a `DATABASE_URL`; the schema migrates on boot. |
| MySQL | Supported via `DATABASE_DRIVER=mysql` and a `DATABASE_URL`; the schema migrates on boot. |

### Turso and R2

Render Free web services do not provide durable local disk. Use Turso for the
database and R2 for uploaded assets:

```env
NODE_ENV=production
JWT_SECRET=replace-with-a-long-random-secret

DATABASE_DRIVER=libsql
LIBSQL_URL=libsql://your-database.turso.io
LIBSQL_AUTH_TOKEN=your-turso-token
# Optional. Defaults to DATA_DIR/kawaii-wiki.ts-libsql-replica.db.
LIBSQL_REPLICA_PATH=/tmp/kawaii-wiki.ts-libsql-replica.db

ASSET_STORAGE=r2
ASSET_PUBLIC_BASE_URL=https://cdn.example.com/assets
R2_ACCOUNT_ID=your-cloudflare-account-id
R2_ACCESS_KEY_ID=your-r2-access-key
R2_SECRET_ACCESS_KEY=your-r2-secret-key
R2_BUCKET=kawaii-wiki.ts-assets
```

The replica file may be ephemeral on Render Free; the remote Turso database is
the durable side. `db:reset` removes only the local replica file and never
deletes the remote Turso database.

### Local libSQL

Use this to test the libSQL path without Turso credentials:

```env
DATABASE_DRIVER=libsql
LIBSQL_URL=file:./data/kawaii-wiki.ts-libsql.db
```

The same migrations, FTS5 search, page writes, comments, permissions,
webhooks, and passkey challenge storage run through the libSQL-compatible raw
client.

### R2 Assets

R2 can be used with either SQLite or libSQL:

```env
ASSET_STORAGE=r2
ASSET_PUBLIC_BASE_URL=https://cdn.example.com/assets
R2_ACCOUNT_ID=your-cloudflare-account-id
R2_ACCESS_KEY_ID=your-r2-access-key
R2_SECRET_ACCESS_KEY=your-r2-secret-key
R2_BUCKET=kawaii-wiki.ts-assets
```

Use `R2_ENDPOINT` instead of `R2_ACCOUNT_ID` when a custom S3-compatible
endpoint is needed.

## Operational Notes

- Run `bun --filter '@kawaii-wiki/server' db:migrate` before first boot or let the
  server run migrations on startup.
- Run `bun --filter '@kawaii-wiki/server' db:seed` once to create the first admin.
- Keep `KAWAII_WIKI_PUBLIC_ORIGIN` set to the HTTPS URL users open; passkeys and
  OIDC redirects depend on it.
- Keep `PASSKEY_RP_ID` unset unless your public origin hostname differs from the
  WebAuthn relying-party ID you want.
- For multi-instance realtime, keep `KAWAII_WIKI_EVENT_BUS=db`; page-change events
  are stored in the shared database.
