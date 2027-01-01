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

A row of a Base is also found by its values. Such a hit has `kind: "property"`,
and its snippet names the value, for example `Status: <mark>Blocked</mark>`. Only
those who may read both the row and the page of its Base get it. See
[Finding rows in the search](BASES.md#finding-rows-in-the-search).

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

## Spaces

[Spaces](SPACES.md) explains the roles and what applies to personal spaces. The
key of a space is the first part of the page paths and the `spaceKey` of its
pages. Every first path part works as a key, also without a space that somebody
set up.

| Route | Purpose |
| --- | --- |
| `GET /api/spaces` | Spaces that the caller can open, with `limit` and `offset`; `state=deleted` lists deleted ones that the caller can restore |
| `POST /api/spaces` | `name`; optional `key`, `description`, `icon`, `access` (`site`, `members`), `publicSharing`, `aiPolicy` (`off`, `local`, `any`) |
| `POST /api/spaces/personal` | The personal space of the caller, created if there is none; optional `name` |
| `PUT /api/spaces/order` | `keys` in the order of the list; administrators only |
| `GET`, `PATCH /api/spaces/{key}` | One space; `PATCH` takes the fields of `POST` except `key`, and `ownerId`. Changing `access` to `members` turns `publicSharing` off, unless the same request sets it to `true` |
| `POST /api/spaces/{key}/archive`, `/unarchive`, `/restore`, `DELETE /api/spaces/{key}` | Change the state |
| `DELETE /api/spaces/{key}/purge` | Remove a deleted space with its pages for good. A space that is not open to the site takes its files along, and the versions that pages had there before they moved out |
| `GET`, `PUT`, `DELETE /api/spaces/{key}/members` | `subjectType` (`everyone`, `group`, `user`), `subjectId`, and for `PUT` the `role` (`viewer`, `editor`, `full`) |
| `GET /api/spaces/{key}/candidates` | People and groups that can become members |
| `GET /api/spaces/{key}/export` | The space with its pages; `format=zip` for an archive with the files |
| `POST /api/spaces/{key}/import` | `pages` and `bases` of an export, the pages with their `comments`; optional `conflictPolicy` (`upsert`, `skip`) |
| `GET /api/admin/personal-spaces` | Personal spaces of deactivated accounts |
| `POST /api/admin/personal-spaces/{key}/hand-over`, `DELETE /api/admin/personal-spaces/{key}` | Move the pages to `toPath`, or remove the space for good |

`GET /api/spaces` keeps the fields `key`, `pages`, and `updatedAt`, and adds the
others. `pages` counts the pages that the caller can read, so it can be `0`.
`role` is the role of the caller, or `null` if only single pages are open to them.
A space that the caller cannot open answers `404`, like one that does not exist.
Taking the last person with full access away answers `409`.

`POST /api/page/move` and `POST /api/page/copy` take `subtree: true` to include the
pages below. The answer then has all of them in `pages`. A move with `subtree` is
made completely or not at all. `POST /api/page/move/preview` and
`POST /api/page/copy/preview` take the same body and change nothing. The preview of
a move names the `pages`, how many `subpages` there are, what stands in the way
(`conflicts`, `refused`), how many people gain or lose `access`, and the pages whose
public link ends (`shares`, also for a move within a space) or that stop being rows
of their Base (`endedRows`). Its `links` name the other pages whose links follow
(`rewritten`), keep the old path that leads to the new one (`redirected`), or lead
nowhere (`broken`). Both previews have `restrictionProblem`: `null`, or why the
restrictions of the pages cannot go along. With `space` they would close a space
that the caller does not manage, and the move or copy answers `403`. With `pages`
they would also hold on pages that are already there, and it answers `422`.

`POST /api/assets` takes the `path` of the page that the file is for. Send it for a
page in a members-only or personal space: only then does the file belong to that
space from the start. Without it, a file that no page uses yet belongs to the
whole site, and uploading it needs `asset:write` on the site. A role in a space is
not enough. The same goes for `GET /api/redirects` with `page:update`.

`GET /api/export/site` has `spaces` with members and settings, and
`personalSpaces`, which is `left-out` unless the request has
`personalSpaces=include`. `POST /api/import/site` takes `spaces` and answers with
those it restored and the `skippedMembers` it did not find.

The event stream sends `{"type":"access:changed"}` when somebody changed who can
read or edit what. It does not say what changed; load again what you show.

Webhooks and automation rules get `space.created`, `space.updated`,
`space.archived`, `space.unarchived`, `space.deleted`, `space.restored`, and
`space.purged`. They get nothing about personal spaces or the pages in them.

## Files in the browser

`POST /api/auth/asset-session` with a session token answers `204` and sets the
cookie that reads `/assets/*` without the header. The web app asks for it after
signing in. `DELETE /api/auth/asset-session` takes it away. See
[Files in the browser](PAGE_ACCESS.md#files-in-the-browser).

## Page restrictions and public links

[Page restrictions and public links](PAGE_ACCESS.md#api) lists the routes under
`/api/page/access`, `/api/page/share` and `/api/shared/{token}`, and what a
restricted page answers to people who are left out. `GET /api/pages` adds
`restricted: true` to the pages that a restriction holds on. Site and space
exports carry `restrictions`, and the imports take them.

## Synced blocks

[Synced blocks](SYNCED_BLOCKS.md#api) lists `/api/synced-blocks` and what it
answers. `GET /api/page` and the page list return references to blocks as they
are stored; `renderedHtml` holds a place for each, not the text of the block.
`GET /api/export/page?format=markdown` takes `synced=references` (default) or
`synced=expand`, and answers with the header `x-synced-blocks` when the page
refers to blocks.

## Single sign-on and provisioning

[SAML, LDAP and SCIM](ENTERPRISE_AUTH.md) add `GET /api/auth/discovery?email=`,
`POST /api/auth/ldap/{provider}/login` (the answer of `/api/auth/login`), the
browser routes `/api/auth/saml/{provider}/metadata`, `acs` and `finish`, and for
administrators `/api/admin/identity`. `GET /api/auth/providers` lists the new
providers with `kind` `saml` or `ldap`. SCIM 2.0 is under `/scim/v2` and follows
RFC 7643 and 7644, with their error format, instead of the rules of `/api`.

## Import jobs

Imports that run in the background, with a preview and a rollback, have routes
below `/api/admin/migrations`. They are described in
[MIGRATION.md](MIGRATION.md#http-api) and follow the stability policy above.
`code`, `reason` and the `metadata` of an item may get new values at any time.

`GET /api/export/site` includes `origins` for each page: the source, the id there,
the hash of the imported text, and when it was imported. `POST /api/import/site`
accepts them, so that a newer version of the same source can still update the
page. A page that was changed after its import is still known as changed.

## Sending a Base to Notion

For administrators: `GET /api/admin/bases/{id}/notion` (the run and its report),
`POST …/notion/preview` with `token` and `parent`, and `POST …/notion/send` with
also the `confirm` of the preview; `POST …/notion/stop` stops a run. See [NOTION.md](NOTION.md#send-a-base-to-notion).

## Comments

A comment is about the whole page, about one block of it (a heading, paragraph,
list item, table, code block, or embed), or about words in a block. A thread is a
comment and the replies to it; replies have no replies of their own.

| Route | Purpose |
| --- | --- |
| `GET /api/page/comments?path=` | All comments, oldest first, and what the caller may do (`policy`). In an [archived space](SPACES.md) nobody changes a comment (`archived: true`) |
| `POST /api/page/comments` | `path`, `body`; optional `threadId` for a reply, or `anchor` for a place |
| `PUT /api/page/comments/{id}` | `body` |
| `POST /api/page/comments/{id}/resolve`, `/reopen` | Close a thread, or open it again |
| `PUT /api/page/comments/{id}/anchor` | Attach a thread to another place |
| `DELETE /api/page/comments/{id}` | Delete. A first comment with replies stays without its text (`deleted: true`) |
| `GET /api/mentions?path=&q=&in=` | People and pages to mention. `in` is `page` or `comment` |

A place is sent as `blockId`, with `exact` for the words and `prefix` and `suffix`
for what stands around them. Block ids are the ids of headings and hashes of the
text of other blocks; `annotateBlocks` in `@kawaii-wiki/core` puts them into the
rendered HTML. Without a known `blockId`, the server looks for `exact` on the
whole page. It takes the quote from the page itself, and answers `409` when the
saved page does not contain the words.

`anchor` in an answer is `null` for a comment on the whole page. Its `state` is

- `attached`: the text is there as it was;
- `changed`: it is there, but not the same as when the comment was written;
- `detached`: it is gone. The comment stays, with the words it was about in `quote`.

Anchors follow every change of a page, also from shared editing and from restored
revisions. A thread that lost its place returns to it when the same text does.

Comments can only be read by people who may read the page **now**. For everyone
else a comment does not exist, not even for its author, and notifications about it
are left out. A page rule or a grant that denies `comment:read` hides the comments
of a readable page in the same way, also from the search: the list is empty with
`visible: false`, and changes to a comment are answered with `403`. Adding a
comment depends on `comment:write` alone.

A mention is stored as a link that names one account or page:
`[@Name](/_u/{userId})`, `[Title](/path)`. A typed `@name` counts when it means
exactly one person who may read the comments. `mentionedUsers` lists the people a
comment mentions. `mentions` has the typed names, and the names of chosen people in
the same form (`ana.silva`), except names that are e-mail addresses. Each person gets one notification for a comment, and an edit
only tells people who were not mentioned before. A comment can mention 20 people.

A person can write 10 comments a minute from one address, and change 10. Visitors
without an account share these limits per address. Webhooks get
`comment.created`, `comment.updated`, `comment.resolved`, `comment.reopened`, and
`comment.deleted`, without the text of the comment or its quote.

`GET /api/export/site` includes `comments` for each page, with their threads,
anchors, and states. `POST /api/import/site` keeps their ids, so importing a backup
again adds no copies, and tells nobody about them. `importedAt` marks comments that
came with an import, because the wiki cannot check who wrote them.

## Breaking changes

Breaking changes require a new major application release. Versioned webhook
payloads may introduce a new payload version independently while old supported
versions remain documented in the changelog.
