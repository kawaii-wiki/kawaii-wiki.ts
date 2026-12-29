<!-- i18n: language-switcher -->
[English](API.md) | [日本語](API.ja.md)

# HTTP API contract

kawaii-wiki.ts 1.x treats the HTTP routes under `/api` as a public integration
surface. Interactive documentation is served at `/api/docs`; the generated
OpenAPI document is available at `/api/docs/openapi.json`. Runtime schemas in the
Elysia routes and the exported TypeScript contracts in `@kawaii-wiki/server`
remain the source of truth.

GraphQL is not part of the 1.x contract yet; integrations should use the REST
routes so role checks,
page rules, rate limits, and audit behavior remain identical to the web app.

## Stability policy

Within the 1.x release line:

- existing route methods, required request fields, and response fields will not
  be removed or renamed;
- new optional request fields, response fields, routes, and enum values may be
  added in minor releases;
- security fixes may reject input that was always invalid or unsafe;
- a deprecation is documented in the changelog for at least one minor release
  before removal in the next major release.

Clients should ignore unknown response fields and enum values they do not yet
understand. Browser-only setup, OAuth callback, realtime, and static asset
routes may be excluded from the OpenAPI document even though they remain tested.

API keys use `Authorization: Bearer <key>` and are limited by their assigned
role. Session JWTs use the same header but are intended for the bundled web app.
Never put either credential in a URL. Webhook payloads have their own explicit
`version` field and HMAC signature contract.

Members can create personal API keys on their profile page. These work only at
the [MCP server](MCP.md) under `/api/mcp`, which has a contract of its own; every
other route treats them as an unknown credential.

To avoid overwriting someone else's edit, send the `updatedAt` of the version you
read as `expectedUpdatedAt` in `PUT /api/page`. The answer is `409` with the
error kind `conflict` when the page has changed since; read it again and
reapply your change. Without the field, the last write wins.

Page lists (`GET /api/pages`, `/api/pages/popular`, and
`/api/users/{id}/profile`) return whole pages. Add `fields=summary` to leave out
`content`, `renderedHtml`, and `toc`, which makes the answer much smaller. A list
returns at most 1,000 entries at a time; use `limit`, `offset`, and the `total`
in the answer to read the rest.

`GET /api/search` finds pages and attachments. `type=page` or `type=attachment`
limits it to one of them, `fileType=pdf` or `fileType=docx` to one kind of file. A
match in a file has an `attachment` object (`id`, `filename`, `mime`, `url`); the
other fields of the hit describe a page that uses the file. Results, snippets,
and `total` only cover files that the caller may download, on pages that the
caller may read. Filters such as `pathPrefix`, `label`, and `spaceKey` apply to
those pages.

Administrators read the state of each file's text with
`GET /api/admin/attachment-texts` (`state`, `limit`, `offset`). `state` is
`pending`, `done`, `no-text`, `encrypted`, `corrupt`, `too-large`, or `failed`;
`reason` says more where there is more to say.
`POST /api/admin/attachment-texts/retry` reads files again: send `assetIds` (up
to 100) or `states`.

Breaking changes require a new major application release. Versioned webhook
payloads may introduce a new payload version independently while old supported
versions remain documented in the changelog.
