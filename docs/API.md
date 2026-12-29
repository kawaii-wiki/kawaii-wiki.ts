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

## Bases

Bases are tables whose rows are pages. Their routes, the form of values and
filters, and the limits of queries are described in [BASES.md](BASES.md). They
follow the stability policy above. `GET /api/pages` lists rows like other pages;
`rows=exclude` leaves them out.

## Page reviews

`status` of a page is set by its editors and works as before. The state of a
review stands beside it, in the `review` field of `GET /api/page`. The field is
`null` for a page that was never submitted.

| `review.state` | Meaning |
| --- | --- |
| `draft` | Not approved: withdrawn, revoked, or, with `outdated: true`, changed since |
| `in-review` | Waits for approvals |
| `changes-requested` | A reviewer asked for changes; submit the page again after them |
| `approved` | Approved, but not public yet |
| `verified` | Approved and public |
| `expired` | The approval has ended |

`review.revisionId` is the revision that was submitted, and approved if the state
says so. The server compares its title, description, and content with the page on
every read. Any difference ends the approval, whoever or whatever made it.

| Route | Purpose |
| --- | --- |
| `GET /api/page/review?path=` | State, and for people who work on the page also decisions and possible actions |
| `GET /api/page/review/reviewers?path=` | People and groups that can review the page |
| `POST /api/page/review/submit` | `path`; optional `expectedUpdatedAt`, `reviewers`, `message` |
| `POST /api/page/review/approve` | `path`, `revisionId`; optional `comment` |
| `POST /api/page/review/request-changes` | `path`, `revisionId`, `comment` |
| `POST /api/page/review/withdraw` | `path`; optional `revisionId`, `comment` |
| `POST /api/page/review/revoke` | `path`, `comment`; optional `revisionId` |
| `GET /api/reviews/waiting` | Pages that wait for the signed-in person |
| `GET /api/admin/reviews` | All pages with `show` (`all`, `verified`, `unverified`, `stale`), `state`, `spaceKey`, `ownerId`, `limit`, `offset` |
| `GET`, `POST /api/admin/review-policies`, `DELETE /api/admin/review-policies/{id}` | Rules by path; `POST` with an `id` changes a policy |

Submitting and withdrawing need the permission `page:update`, the other decisions
`page:review`. Editors and administrators have both, and page rules can allow or
deny them by path. API keys can read reviews but not submit or decide, because an
approval has to come from a person. A decision answers `409` when the page or the
review changed in the meantime.

Webhooks and automation rules get the events `page.review_submitted`,
`page.review_approved` (once, when the last approval arrives),
`page.review_changes_requested`, `page.review_withdrawn`, `page.review_revoked`,
`page.review_expiring`, `page.review_expired`, and `page.review_outdated`. The
last one is sent when an approved page was changed. An event that is sent again
after a failure keeps its `id`, and is delivered to each webhook once.

`GET /api/export/site` includes `reviews` for each page, with the names of the
people who approved. After `POST /api/import/site` they appear under `external`
in `GET /api/page/review` with the address of the wiki they came from. They never
verify a page, not even on the wiki that they were exported from.

## Import jobs

Imports that run in the background, with a preview and a rollback, have routes
below `/api/admin/migrations`. They are described in
[MIGRATION.md](MIGRATION.md#http-api) and follow the stability policy above.
`code`, `reason` and the `metadata` of an item may get new values at any time.

`GET /api/export/site` includes `origins` for each page: the source, the id there,
the hash of the imported text, and when it was imported. `POST /api/import/site`
accepts them, so that a later import of the same source updates the page instead
of finding a stranger at its path. A page that was changed after its import is
still known as changed.

## Breaking changes

Breaking changes require a new major application release. Versioned webhook
payloads may introduce a new payload version independently while old supported
versions remain documented in the changelog.
